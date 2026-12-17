import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { type Category, SEVERITIES } from "../shared/catalog";
import { DAY, SOON_WINDOW_DAYS } from "../shared/logic";
import { BUILDING_TYPES } from "../shared/walkthrough";
import { type DocLanguage, tr } from "../shared/i18n";
import { buildXlsx } from "../shared/xlsx";
import { getCategoryDef, listCategories } from "./categories";
import { findDuplicate } from "../shared/duplicates";
import { withLegacyDoorFields } from "../shared/asset-fields";
import { readCatalog } from "./catalog";
import { elementRefConflict, freeNumberCode, matchElementRef, numberCode, parseElementRef } from "../shared/vocab";
import { autoDefectTasks, closeVerificationsOf } from "./automation";
import { actionRequired } from "./smart";
import {
  type AppEnv,
  assertInScope,
  type Ctx,
  id,
  logActivity,
  notFound,
  now,
  parseJson,
  requireCreate,
  requireRole,
  requireStructure,
  scopeSql,
  walkScope,
} from "./lib";

export const data = new Hono<AppEnv>();

export const tid = (c: Ctx) => c.get("user").tenantId;
export const str = (max = 500) => z.string().trim().max(max);
const buildingTypeEnum = z.enum(
  Object.keys(BUILDING_TYPES) as [keyof typeof BUILDING_TYPES],
);
export const severityEnum = z.enum(
  Object.keys(SEVERITIES) as ["low", "medium", "high", "critical"],
);

/**
 * Mängel im Zugriffsbereich: Elementmängel über das Gebäude, Begehungsmängel wie ihre Begehung,
 * sonstige (am Objekt gemeldete) über das Objekt.
 */
export function defectScope(c: Ctx, d: string) {
  if (!c.get("user").scope) return "1=1";
  return `(CASE WHEN ${d}.asset_id IS NOT NULL THEN ${d}.asset_id IN (SELECT id FROM assets WHERE ${scopeSql(c, "building_id", "building")})
               WHEN ${d}.walkthrough_id IS NOT NULL THEN ${d}.walkthrough_id IN (SELECT ws.id FROM walkthroughs ws WHERE ${walkScope(c, "ws")})
               ELSE ${scopeSql(c, `${d}.property_id`, "property")} END)`;
}

/** Aufgaben im Zugriffsbereich: über Element, Mangel, Gebäude (Rundgang) bzw. Objekt; ohne Bezug nur eigene oder zugewiesene. */
export function taskScope(c: Ctx, t: string) {
  const u = c.get("user");
  if (!u.scope) return "1=1";
  const me = /^[a-z0-9]{1,40}$/.test(u.userId) ? `'${u.userId}'` : "''";
  return `(CASE WHEN ${t}.asset_id IS NOT NULL THEN ${t}.asset_id IN (SELECT id FROM assets WHERE ${scopeSql(c, "building_id", "building")})
               WHEN ${t}.defect_id IS NOT NULL THEN ${t}.defect_id IN (SELECT dd.id FROM defects dd WHERE ${defectScope(c, "dd")})
               WHEN ${t}.building_id IS NOT NULL THEN ${scopeSql(c, `${t}.building_id`, "building")}
               WHEN ${t}.property_id IS NOT NULL THEN ${scopeSql(c, `${t}.property_id`, "property")}
               ELSE ${t}.assignee_id = ${me} OR ${t}.created_by = ${me} END)`;
}

/**
 * Mangel ohne wirksame Aufgabe (Plan v6 B3): keine offene bzw. in Arbeit befindliche Aufgabe und keine, die nach dem
 * letzten Wiederöffnen erledigt wurde. Ein wieder geöffneter Mangel oder einer mit abgebrochener Aufgabe braucht also
 * eine neue – dieselbe Regel für „Jetzt“, Autopilot, `tasks_from_defects` und Berichte.
 */
export const noActiveTaskSql = (d: string) =>
  `NOT EXISTS (SELECT 1 FROM tasks k_ WHERE k_.defect_id = ${d}.id AND (k_.status IN ('open','in_progress') OR (k_.status = 'done' AND COALESCE(k_.closed_at, 0) >= COALESCE(${d}.reopened_at, 0))))`;

/** Element im Zugriffsbereich (und vorhanden)? Liefert das Gebäude. */
export async function assetInScope(c: Ctx, assetId: string) {
  const a = await c.env.DB.prepare(
    "SELECT id, building_id FROM assets WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
  )
    .bind(assetId, tid(c))
    .first<{ id: string; building_id: string }>();
  if (!a) notFound("Element");
  assertInScope(c, "building", a.building_id);
  return a;
}

// ---------- Dashboard ----------
data.get("/dashboard", async (c) => {
  const t = tid(c);
  const n = now();
  const soon = n + SOON_WINDOW_DAYS * DAY;
  const sa = `AND ${scopeSql(c, "building_id", "building")}`;
  const sp = `AND ${scopeSql(c, "id", "property")}`;
  const sd = `AND ${defectScope(c, "defects")}`;
  const si = c.get("user").scope
    ? `AND asset_id IN (SELECT id FROM assets WHERE ${scopeSql(c, "building_id", "building")})`
    : "";
  const [counts, props, recent, tasks] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM properties WHERE tenant_id = ?1 AND deleted_at IS NULL ${sp}) AS properties,
         (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL ${sa}) AS assets,
         (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL AND next_due_at < ?2 ${sa}) AS overdue,
         (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL AND next_due_at BETWEEN ?2 AND ?3 ${sa}) AS soon,
         (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL AND next_due_at IS NULL ${sa}) AS never,
         (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL AND last_result = 'not_inspectable' ${sa}) AS notInspectable,
         (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL AND created_at > ?4 ${sa}) AS newAssets,
         (SELECT COUNT(*) FROM defects WHERE tenant_id = ?1 AND status = 'open' AND hidden_at IS NULL AND asset_id IS NOT NULL ${sd}) AS openDefects,
         (SELECT COUNT(*) FROM defects WHERE tenant_id = ?1 AND status = 'open' AND hidden_at IS NULL AND walkthrough_id IS NOT NULL ${sd}) AS openWalkDefects,
         (SELECT COUNT(*) FROM defects WHERE tenant_id = ?1 AND status = 'open' AND hidden_at IS NULL AND severity = 'critical' ${sd}) AS criticalDefects,
         (SELECT COUNT(*) FROM inspections WHERE tenant_id = ?1 AND status = 'submitted' AND superseded_at IS NULL AND inspected_at > ?4 ${si}) AS inspections30d,
         (SELECT COUNT(*) FROM inspections WHERE tenant_id = ?1 AND status = 'draft' ${si}) AS drafts,
         (SELECT COUNT(*) FROM properties p WHERE p.tenant_id = ?1 AND p.deleted_at IS NULL AND ${scopeSql(c, "p.id", "fullProperty")} AND COALESCE(
            (SELECT MAX(w.next_due_at) FROM walkthroughs w WHERE w.property_id = p.id AND w.status = 'submitted'), 0) < ?3) AS walkDue`,
    ).bind(t, n, soon, n - 30 * DAY),
    propertyStatusQuery(c).bind(t, n, soon),
    c.env.DB.prepare(
      `SELECT i.id, i.result, i.inspected_at AS inspectedAt, a.code, a.category, a.location, u.name AS inspector
         FROM inspections i JOIN assets a ON a.id = i.asset_id JOIN users u ON u.id = i.inspector_id
        WHERE i.tenant_id = ? AND i.status = 'submitted' AND i.superseded_at IS NULL AND ${scopeSql(c, "a.building_id", "building")} ORDER BY i.inspected_at DESC LIMIT 8`,
    ).bind(t),
    c.env.DB.prepare(
      `SELECT id, title, priority, due_at AS dueAt, status FROM tasks
        WHERE tenant_id = ? AND status IN ('open','in_progress') AND ${taskScope(c, "tasks")} ORDER BY COALESCE(due_at, 9e15), created_at LIMIT 6`,
    ).bind(t),
  ]);
  return c.json({
    counts: counts.results[0],
    properties: props.results,
    recent: recent.results,
    tasks: tasks.results,
  });
});

/**
 * Objekte mit Prüfstatus und Ampel (Plan v8 1) in **einer** Abfrage: Elemente je Objekt über die Gebäude, Mängel,
 * wartende Unterschriften und Begehungen als je einmal gruppierte Unterabfragen (kein N+1, keine Unterabfrage je Zeile).
 * Ampel: `nextDue` (früheste Fälligkeit; in der Vergangenheit = „überfällig seit“), `overdue`, `openDefects`,
 * `criticalDefects`, `pendingSignatures` (eigene, zur Unterschrift bereite Prüfungen – nur die prüfende Person unterschreibt).
 * Bindungen: ?1 Workspace, ?2 jetzt, ?3 Ende des „bald fällig“-Fensters.
 */
function propertyStatusQuery(c: Ctx) {
  const me = c.get("user").userId;
  const meSql = /^[a-z0-9]{1,40}$/.test(me) ? `'${me}'` : "''";
  return c.env.DB.prepare(
    `SELECT p.id, p.name, p.address, p.contact_name AS contactName, p.building_type AS buildingType,
            COUNT(a.id) AS assets,
            SUM(CASE WHEN a.next_due_at < ?2 THEN 1 ELSE 0 END) AS overdue,
            SUM(CASE WHEN a.next_due_at BETWEEN ?2 AND ?3 THEN 1 ELSE 0 END) AS soon,
            SUM(CASE WHEN a.id IS NOT NULL AND a.next_due_at IS NULL THEN 1 ELSE 0 END) AS never,
            COALESCE(MAX(dd.open), 0) AS openDefects,
            COALESCE(MAX(dd.critical), 0) AS criticalDefects,
            COALESCE(MAX(ss.n), 0) AS pendingSignatures,
            MAX(ww.lastWalkAt) AS lastWalkAt,
            MAX(ww.nextWalkAt) AS nextWalkAt,
            MAX(a.last_inspected_at) AS lastInspectedAt,
            MIN(a.next_due_at) AS nextDueAt,
            MIN(a.next_due_at) AS nextDue
       FROM properties p
       LEFT JOIN buildings b ON b.property_id = p.id AND b.deleted_at IS NULL AND ${scopeSql(c, "b.id", "building")}
       LEFT JOIN assets a ON a.building_id = b.id AND a.deleted_at IS NULL
       LEFT JOIN (SELECT d.property_id, COUNT(*) AS open, SUM(CASE WHEN d.severity = 'critical' THEN 1 ELSE 0 END) AS critical
                    FROM defects d WHERE d.tenant_id = ?1 AND d.status = 'open' AND d.hidden_at IS NULL AND ${defectScope(c, "d")}
                   GROUP BY d.property_id) dd ON dd.property_id = p.id
       LEFT JOIN (SELECT sb.property_id, COUNT(*) AS n
                    FROM inspections si JOIN assets sa ON sa.id = si.asset_id JOIN buildings sb ON sb.id = sa.building_id
                   WHERE si.tenant_id = ?1 AND si.status = 'draft' AND si.ready_at IS NOT NULL AND si.inspector_id = ${meSql}
                     AND si.archived_at IS NULL AND si.superseded_at IS NULL
                     AND sa.deleted_at IS NULL AND sb.deleted_at IS NULL AND ${scopeSql(c, "sb.id", "building")}
                   GROUP BY sb.property_id) ss ON ss.property_id = p.id
       LEFT JOIN (SELECT property_id, MAX(inspected_at) AS lastWalkAt, MAX(next_due_at) AS nextWalkAt
                    FROM walkthroughs WHERE tenant_id = ?1 AND status = 'submitted' GROUP BY property_id) ww ON ww.property_id = p.id
      WHERE p.tenant_id = ?1 AND p.deleted_at IS NULL AND ${scopeSql(c, "p.id", "property")}
      GROUP BY p.id ORDER BY p.name`,
  );
}

// ---------- Suche ----------
data.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  if (q.length < 2)
    return c.json({ properties: [], buildings: [], assets: [] });
  const like = `%${q}%`;
  const [props, builds, assets] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, name, address FROM properties WHERE tenant_id = ?1 AND deleted_at IS NULL AND ${scopeSql(c, "id", "property")} AND (lower(name) LIKE ?2 OR lower(address) LIKE ?2) LIMIT 6`,
    ).bind(tid(c), like),
    c.env.DB.prepare(
      `SELECT b.id, b.name, p.id AS propertyId, p.name AS propertyName FROM buildings b JOIN properties p ON p.id = b.property_id
        WHERE b.tenant_id = ?1 AND b.deleted_at IS NULL AND p.deleted_at IS NULL AND ${scopeSql(c, "b.id", "building")} AND lower(b.name) LIKE ?2 LIMIT 6`,
    ).bind(tid(c), like),
    c.env.DB.prepare(
      `SELECT a.id, a.code, a.category, a.location, b.name AS buildingName, p.name AS propertyName
         FROM assets a JOIN buildings b ON b.id = a.building_id JOIN properties p ON p.id = b.property_id
        WHERE a.tenant_id = ?1 AND a.deleted_at IS NULL AND ${scopeSql(c, "a.building_id", "building")} AND (lower(a.code) LIKE ?2 OR lower(a.location) LIKE ?2 OR lower(a.manufacturer) LIKE ?2 OR lower(COALESCE(a.label_code,'')) LIKE ?2)
        LIMIT 10`,
    ).bind(tid(c), like),
  ]);
  // „Tür 36“, „Nummer 36“, „36“: Element-Nummern (mit `propertyId` nur in diesem Objekt) zuerst
  const { hits: refs, conflict } = await assetsByRefDetail(c, q, c.req.query("propertyId"));
  const seen = new Set(refs.map((r) => r.id));
  return c.json({
    ...(conflict ? { refHint: conflict } : {}),
    properties: props.results,
    buildings: builds.results,
    assets: [...refs, ...(assets.results as { id: string }[]).filter((a) => !seen.has(a.id))].slice(0, 10),
  });
});

// ---------- Objekte ----------
const propertyBody = z.object({
  name: str(160).min(1, "Name fehlt"),
  address: str(400).default(""),
  description: str(2000).default(""),
  contactName: str(160).default(""),
  contactPhone: str(60).default(""),
  contactEmail: z.union([z.literal(""), z.string().trim().email()]).default(""),
  /** Zugang: Schlüssel, Zeiten, Hinweise (Plan v6, F4) */
  access: str(1000).optional(),
  buildingType: buildingTypeEnum.default("general"),
  pdfPattern: z.string().trim().max(120).nullable().default(null),
});

data.get("/properties", async (c) => {
  const n = now();
  const rows = await propertyStatusQuery(c)
    .bind(tid(c), n, n + SOON_WINDOW_DAYS * DAY)
    .all();
  return c.json(rows.results);
});

/** Name des still mitangelegten Gebäudes (Plan v5 Q: Gebäude erst sichtbar, wenn es mehr als eines gibt). */
export const DEFAULT_BUILDING = "Hauptgebäude";

data.post("/properties", async (c) => {
  requireStructure(c); // Befund #33: auch Schreib-Schlüssel einer Admin-/Inhaber-Person
  const raw = await c.req.json();
  const b = propertyBody.parse(raw);
  // withBuilding: Objekt und ein Gebäude „Hauptgebäude“ in einem Aufruf (Einstieg im leeren Konto)
  const withBuilding = z.object({ withBuilding: z.boolean().default(false) }).parse(raw ?? {}).withBuilding;
  const pid = id();
  const bid = withBuilding ? id() : null;
  const t = now();
  const insert = c.env.DB.prepare(
    `INSERT INTO properties (id, tenant_id, name, address, description, contact_name, contact_phone, contact_email, building_type, access, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
    .bind(
      pid,
      tid(c),
      b.name,
      b.address,
      b.description,
      b.contactName,
      b.contactPhone,
      b.contactEmail,
      b.buildingType,
      b.access ?? "",
      t,
      t,
    );
  if (bid)
    await c.env.DB.batch([
      insert,
      c.env.DB.prepare(
        "INSERT INTO buildings (id, tenant_id, property_id, name, address, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      ).bind(bid, tid(c), pid, DEFAULT_BUILDING, "", t, t),
    ]);
  else await insert.run();
  await logActivity(
    c,
    "create",
    "property",
    pid,
    `Objekt „${b.name}“ angelegt`,
  );
  return c.json(bid ? { id: pid, buildingId: bid } : { id: pid });
});

data.get("/properties/:id", async (c) => {
  assertInScope(c, "property", c.req.param("id"));
  const p = await c.env.DB.prepare(
    `SELECT id, name, address, description, contact_name AS contactName, contact_phone AS contactPhone, contact_email AS contactEmail,
            building_type AS buildingType, pdf_pattern AS pdfPattern, access, created_at AS createdAt,
            (SELECT COUNT(*) FROM inspections si
               JOIN assets sa ON sa.id = si.asset_id JOIN buildings sb ON sb.id = sa.building_id
              WHERE sb.property_id = properties.id AND si.tenant_id = properties.tenant_id AND si.inspector_id = ?3
                AND si.status = 'draft' AND si.ready_at IS NOT NULL AND si.archived_at IS NULL AND si.superseded_at IS NULL
                AND sa.deleted_at IS NULL AND sb.deleted_at IS NULL AND ${scopeSql(c, "sb.id", "building")}) AS pendingSignatures
       FROM properties WHERE id = ?1 AND tenant_id = ?2 AND deleted_at IS NULL`,
  )
    .bind(c.req.param("id"), tid(c), c.get("user").userId)
    .first();
  if (!p) notFound("Objekt");
  const [buildings, plans, walks, officers, defectCount] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, name, address FROM buildings WHERE property_id = ? AND tenant_id = ? AND deleted_at IS NULL AND ${scopeSql(c, "id", "building")} ORDER BY name`,
    ).bind(p.id, tid(c)),
    c.env.DB.prepare(
      `SELECT f.id, f.building_id AS buildingId, f.name, f.level, f.width, f.height, f.file_key AS fileKey,
              (SELECT COUNT(*) FROM assets a WHERE a.floor_plan_id = f.id AND a.deleted_at IS NULL) AS markers
         FROM floor_plans f JOIN buildings b ON b.id = f.building_id
        WHERE b.property_id = ? AND f.tenant_id = ? AND f.deleted_at IS NULL AND ${scopeSql(c, "b.id", "building")} ORDER BY f.level, f.name`,
    ).bind(p.id, tid(c)),
    c.env.DB.prepare(
      `SELECT w.id, w.status, w.result, w.purpose, w.building_id AS buildingId, w.inspected_at AS inspectedAt, w.created_at AS createdAt, w.next_due_at AS nextDueAt, u.name AS inspector,
              (SELECT COUNT(*) FROM defects d WHERE d.walkthrough_id = w.id AND d.status = 'open' AND d.hidden_at IS NULL) AS openDefects
         FROM walkthroughs w JOIN users u ON u.id = w.inspector_id
        WHERE w.property_id = ? AND w.tenant_id = ? AND ${walkScope(c)} ORDER BY COALESCE(w.inspected_at, w.created_at) DESC LIMIT 20`,
    ).bind(p.id, tid(c)),
    c.env.DB.prepare(
      `SELECT id, name, company, phone, email, qualification, appointed_from AS appointedFrom, appointed_to AS appointedTo, notes
         FROM fire_officers WHERE property_id = ? AND tenant_id = ? ORDER BY appointed_from DESC`,
    ).bind(p.id, tid(c)),
    // offene Mängel des Objekts wie die Ampel in GET /properties (auch ohne Element: Objekt, Begehung) – Kopf und Reiter „Mängel“
    c.env.DB.prepare(
      `SELECT COUNT(*) AS open, COALESCE(SUM(CASE WHEN d.severity = 'critical' THEN 1 ELSE 0 END), 0) AS critical
         FROM defects d WHERE d.property_id = ? AND d.tenant_id = ? AND d.status = 'open' AND d.hidden_at IS NULL AND ${defectScope(c, "d")}`,
    ).bind(p.id, tid(c)),
  ]);
  const dc = (defectCount.results[0] ?? {}) as { open?: number; critical?: number };
  const assets = await assetQuery(c, "b.property_id = ?2")
    .bind(tid(c), p.id)
    .all();
  return c.json({
    ...p,
    buildings: buildings.results,
    floorPlans: plans.results,
    walkthroughs: walks.results,
    fireOfficers: officers.results,
    openDefects: Number(dc.open ?? 0),
    criticalDefects: Number(dc.critical ?? 0),
    assets: assets.results.map(mapAsset),
  });
});

data.patch("/properties/:id", async (c) => {
  requireRole(c, "admin");
  const b = propertyBody.parse(await c.req.json());
  const r = await c.env.DB.prepare(
    `UPDATE properties SET name=?, address=?, description=?, contact_name=?, contact_phone=?, contact_email=?, building_type=?, pdf_pattern=?, access=COALESCE(?, access), updated_at=?
      WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL`,
  )
    .bind(
      b.name,
      b.address,
      b.description,
      b.contactName,
      b.contactPhone,
      b.contactEmail,
      b.buildingType,
      b.pdfPattern || null,
      b.access ?? null,
      now(),
      c.req.param("id"),
      tid(c),
    )
    .run();
  if (!r.meta.changes) notFound("Objekt");
  return c.json({ ok: true });
});

data.delete("/properties/:id", async (c) => {
  requireRole(c, "admin");
  const t = now();
  const pid = c.req.param("id");
  const r = await c.env.DB.prepare(
    "UPDATE properties SET deleted_at = ? WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
  )
    .bind(t, pid, tid(c))
    .run();
  if (!r.meta.changes) notFound("Objekt");
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE assets SET deleted_at = ? WHERE tenant_id = ? AND deleted_at IS NULL AND building_id IN (SELECT id FROM buildings WHERE property_id = ?)",
    ).bind(t, tid(c), pid),
    c.env.DB.prepare(
      "UPDATE buildings SET deleted_at = ? WHERE tenant_id = ? AND property_id = ? AND deleted_at IS NULL",
    ).bind(t, tid(c), pid),
  ]);
  await logActivity(c, "delete", "property", pid, "Objekt gelöscht");
  return c.json({ ok: true });
});

// ---------- Brandschutzbeauftragte ----------
const officerBody = z.object({
  name: str(160).min(1, "Name fehlt"),
  company: str(160).default(""),
  phone: str(60).default(""),
  email: z.union([z.literal(""), z.string().trim().email()]).default(""),
  qualification: str(200).default(""),
  appointedFrom: z.number().int(),
  appointedTo: z.number().int().nullable().default(null),
  notes: str(2000).default(""),
});

data.post("/properties/:id/fire-officers", async (c) => {
  requireRole(c, "admin");
  const b = officerBody.parse(await c.req.json());
  const p = await c.env.DB.prepare(
    "SELECT id FROM properties WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
  )
    .bind(c.req.param("id"), tid(c))
    .first();
  if (!p) notFound("Objekt");
  // Neue Bestellung beendet die bisher laufende automatisch
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE fire_officers SET appointed_to = ? WHERE property_id = ? AND tenant_id = ? AND appointed_to IS NULL AND appointed_from < ?",
    ).bind(b.appointedFrom, p.id, tid(c), b.appointedFrom),
    c.env.DB.prepare(
      `INSERT INTO fire_officers (id, tenant_id, property_id, name, company, phone, email, qualification, appointed_from, appointed_to, notes, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      id(),
      tid(c),
      p.id,
      b.name,
      b.company,
      b.phone,
      b.email,
      b.qualification,
      b.appointedFrom,
      b.appointedTo,
      b.notes,
      now(),
    ),
  ]);
  await logActivity(
    c,
    "create",
    "fire_officer",
    p.id as string,
    `Brandschutzbeauftragte/r ${b.name} bestellt`,
  );
  return c.json({ ok: true });
});

data.patch("/fire-officers/:id", async (c) => {
  requireRole(c, "admin");
  const b = officerBody.parse(await c.req.json());
  const r = await c.env.DB.prepare(
    "UPDATE fire_officers SET name=?, company=?, phone=?, email=?, qualification=?, appointed_from=?, appointed_to=?, notes=? WHERE id=? AND tenant_id=?",
  )
    .bind(
      b.name,
      b.company,
      b.phone,
      b.email,
      b.qualification,
      b.appointedFrom,
      b.appointedTo,
      b.notes,
      c.req.param("id"),
      tid(c),
    )
    .run();
  if (!r.meta.changes) notFound("Eintrag");
  return c.json({ ok: true });
});

data.delete("/fire-officers/:id", async (c) => {
  requireRole(c, "admin");
  await c.env.DB.prepare(
    "DELETE FROM fire_officers WHERE id = ? AND tenant_id = ?",
  )
    .bind(c.req.param("id"), tid(c))
    .run();
  return c.json({ ok: true });
});

// ---------- Gebäude ----------
/** Alle Gebäude im Zugriffsbereich (schlank, z. B. für Auswahllisten). */
data.get("/buildings", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT b.id, b.name, b.property_id AS propertyId FROM buildings b JOIN properties p ON p.id = b.property_id
      WHERE b.tenant_id = ? AND b.deleted_at IS NULL AND p.deleted_at IS NULL AND ${scopeSql(c, "b.id", "building")} ORDER BY b.name`,
  )
    .bind(tid(c))
    .all();
  return c.json(rows.results);
});

const buildingBody = z.object({
  name: str(160).min(1, "Name fehlt"),
  address: str(400).default(""),
});

data.post("/properties/:id/buildings", async (c) => {
  requireStructure(c); // Befund #33: auch Schreib-Schlüssel einer Admin-/Inhaber-Person
  const b = buildingBody.parse(await c.req.json());
  const p = await c.env.DB.prepare(
    "SELECT id FROM properties WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
  )
    .bind(c.req.param("id"), tid(c))
    .first();
  if (!p) notFound("Objekt");
  const bid = id();
  const t = now();
  await c.env.DB.prepare(
    "INSERT INTO buildings (id, tenant_id, property_id, name, address, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
  )
    .bind(bid, tid(c), p.id, b.name, b.address, t, t)
    .run();
  await logActivity(
    c,
    "create",
    "building",
    bid,
    `Gebäude „${b.name}“ angelegt`,
  );
  return c.json({ id: bid });
});

data.patch("/buildings/:id", async (c) => {
  requireRole(c, "admin");
  const b = buildingBody.parse(await c.req.json());
  const r = await c.env.DB.prepare(
    "UPDATE buildings SET name=?, address=?, updated_at=? WHERE id=? AND tenant_id=? AND deleted_at IS NULL",
  )
    .bind(b.name, b.address, now(), c.req.param("id"), tid(c))
    .run();
  if (!r.meta.changes) notFound("Gebäude");
  return c.json({ ok: true });
});

data.delete("/buildings/:id", async (c) => {
  requireRole(c, "admin");
  const t = now();
  const r = await c.env.DB.prepare(
    "UPDATE buildings SET deleted_at=? WHERE id=? AND tenant_id=? AND deleted_at IS NULL",
  )
    .bind(t, c.req.param("id"), tid(c))
    .run();
  if (!r.meta.changes) notFound("Gebäude");
  await c.env.DB.prepare(
    "UPDATE assets SET deleted_at=? WHERE building_id=? AND tenant_id=? AND deleted_at IS NULL",
  )
    .bind(t, c.req.param("id"), tid(c))
    .run();
  return c.json({ ok: true });
});

// ---------- Elemente ----------
export function assetQuery(c: Ctx, where = "1=1", order = "a.code") {
  return c.env.DB.prepare(
    `SELECT a.id, a.code, a.number, a.category, a.location, a.floor, a.manufacturer, a.model, a.attributes, a.label_code AS labelCode,
            a.floor_plan_id AS floorPlanId, a.marker_x AS markerX, a.marker_y AS markerY,
            a.last_inspection_id AS lastInspectionId, a.last_inspected_at AS lastInspectedAt, a.last_result AS lastResult,
            a.next_due_at AS nextDueAt, a.created_at AS createdAt, a.schedules, a.warn_days AS warnDays, a.sort_index AS sortIndex,
            b.id AS buildingId, b.name AS buildingName, p.id AS propertyId, p.name AS propertyName,
            (SELECT COUNT(*) FROM defects d WHERE d.asset_id = a.id AND d.status = 'open' AND d.hidden_at IS NULL) AS openDefects
       FROM assets a JOIN buildings b ON b.id = a.building_id JOIN properties p ON p.id = b.property_id
      WHERE a.tenant_id = ?1 AND a.deleted_at IS NULL AND ${scopeSql(c, "a.building_id", "building")} AND ${where}
      ORDER BY ${order}`,
  );
}
export const mapAsset = (r: Record<string, unknown>) => ({
  ...r,
  attributes: parseJson(r.attributes as string, {}),
  schedules: parseJson(r.schedules as string, {}),
});

data.get("/assets", async (c) => {
  const q = c.req.query();
  const where: string[] = [];
  const args: unknown[] = [tid(c)];
  const n = now();
  if (q.category) {
    args.push(q.category);
    where.push(`a.category = ?${args.length}`);
  }
  if (q.buildingId) {
    args.push(q.buildingId);
    where.push(`a.building_id = ?${args.length}`);
  }
  if (q.propertyId) {
    args.push(q.propertyId);
    where.push(`b.property_id = ?${args.length}`);
  }
  if (q.q) {
    args.push(`%${q.q.toLowerCase()}%`);
    const i = args.length;
    // „Tür 36“ / „36“: Element-Nummer (im Objekt, falls gefiltert)
    args.push(JSON.stringify((await assetsByRef(c, q.q, q.propertyId)).map((r) => r.id)));
    where.push(
      `(lower(a.code) LIKE ?${i} OR lower(a.location) LIKE ?${i} OR lower(a.manufacturer) LIKE ?${i} OR lower(b.name) LIKE ?${i} OR lower(p.name) LIKE ?${i} OR lower(COALESCE(a.label_code,'')) LIKE ?${i}
        OR a.id IN (SELECT value FROM json_each(?${i + 1})))`,
    );
  }
  // Filter nach Prüfart: Termin dieser Prüfart statt des frühesten Termins
  const sched =
    q.schedule && /^[a-zA-Z0-9_]{1,40}$/.test(q.schedule) ? q.schedule : null;
  const dueCol = sched
    ? `json_extract(a.schedules, '$.${sched}.nextDueAt')`
    : "a.next_due_at";
  if (sched) where.push(`json_extract(a.schedules, '$.${sched}.enabled') = 1`);
  if (q.due === "overdue") where.push(`${dueCol} < ${n}`);
  if (q.due === "soon")
    where.push(`${dueCol} BETWEEN ${n} AND ${n + SOON_WINDOW_DAYS * DAY}`);
  if (q.due === "never")
    where.push(
      sched
        ? `json_extract(a.schedules, '$.${sched}.lastAt') IS NULL`
        : "a.next_due_at IS NULL",
    );
  if (q.due === "new") where.push(`a.created_at > ${n - 30 * DAY}`);
  if (q.due === "not_inspectable")
    where.push(`a.last_result = 'not_inspectable'`);
  if (q.due === "defects")
    where.push(
      `EXISTS (SELECT 1 FROM defects d WHERE d.asset_id = a.id AND d.status = 'open' AND d.hidden_at IS NULL)`,
    );
  const order =
    q.due === "new"
      ? "a.created_at DESC"
      : q.due
        ? `COALESCE(${dueCol}, 0), a.code`
        : "p.name, b.name, COALESCE(a.number, 999999), a.code";
  const rows = await assetQuery(c, where.join(" AND ") || "1=1", order)
    .bind(...args)
    .all();
  return c.json(rows.results.map(mapAsset));
});

const attrValue = z.union([
  z.string().max(200),
  z.number(),
  z.boolean(),
  z.null(),
]);
const assetBody = z.object({
  buildingId: z.string().min(1),
  category: z.string().min(1).max(40),
  location: str(200).default(""),
  floor: str(60).default(""),
  manufacturer: str(120).default(""),
  model: str(120).default(""),
  attributes: z.record(z.string(), attrValue).default({}),
  code: str(40).optional(),
  /** laufende Nummer im Objekt (Ident-Nr. aus Papierprotokollen); leer = nächste freie */
  number: z.number().int().min(1).max(99999).optional(),
  labelCode: str(60).optional(),
  /** eigene Vorwarnzeit in Tagen (sonst Vorgabe des Workspaces) */
  warnDays: z.number().int().min(1).max(365).nullable().default(null),
});

/**
 * Tür (Plan v7): alte Felder `rating`/`smoke` als Anforderung annehmen (API-Bestand, ältere Clients). Nicht
 * umrechenbare Werte ergeben 400 mit den erlaubten Anforderungen.
 */
function legacyAttributes(fields: { key: string }[], attrs: Record<string, string | number | boolean | null>) {
  const r = withLegacyDoorFields(fields, attrs);
  if (r.error) throw new HTTPException(400, { message: r.error });
  return r.attrs as Record<string, string | number | boolean | null>;
}

/** Zufälliger Code-Teil ohne verwechselbare Zeichen (0/O, 1/I). */
export function randomCode(len: number) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(
    crypto.getRandomValues(new Uint8Array(len)),
    (b) => alphabet[b % alphabet.length],
  ).join("");
}

/**
 * Nächste laufende Nummer im Objekt (über alle Arten). Der Zähler wird atomar hochgezählt (UPSERT … RETURNING) –
 * gleichzeitige Anlagen bekommen dadurch nie dieselbe Nummer. Beim ersten Mal beginnt er hinter der höchsten
 * vorhandenen Nummer; `atLeast` hebt ihn auf eine fest vergebene Nummer an.
 */
export async function nextAssetNumber(c: Ctx, propertyId: string, atLeast?: number): Promise<number> {
  const seed = `COALESCE((SELECT MAX(a.number) FROM assets a JOIN buildings b ON b.id = a.building_id WHERE a.tenant_id = ?1 AND b.property_id = ?2), 0)`;
  const sql =
    atLeast == null
      ? `INSERT INTO asset_counters (tenant_id, property_id, last) VALUES (?1, ?2, ${seed} + 1)
         ON CONFLICT (tenant_id, property_id) DO UPDATE SET last = last + 1 RETURNING last`
      : `INSERT INTO asset_counters (tenant_id, property_id, last) VALUES (?1, ?2, MAX(?3, ${seed}))
         ON CONFLICT (tenant_id, property_id) DO UPDATE SET last = MAX(last, excluded.last) RETURNING last`;
  const stmt = c.env.DB.prepare(sql);
  const n = await (atLeast == null ? stmt.bind(tid(c), propertyId) : stmt.bind(tid(c), propertyId, atLeast)).first<number>("last");
  return n ?? 1;
}

/** Ist die Nummer im Objekt frei (gelöschte Elemente zählen nicht)? */
async function numberFree(c: Ctx, propertyId: string, n: number, exceptAssetId = "") {
  const hit = await c.env.DB.prepare(
    "SELECT a.code FROM assets a JOIN buildings b ON b.id = a.building_id WHERE a.tenant_id = ? AND b.property_id = ? AND a.number = ? AND a.deleted_at IS NULL AND a.id != ?",
  )
    .bind(tid(c), propertyId, n, exceptAssetId)
    .first<{ code: string }>();
  return hit ? hit.code : null;
}

/** Freier Code zur Nummer (Codes sind im Workspace eindeutig, auch gelöschte bleiben belegt). */
async function codeForNumber(c: Ctx, prefix: string, n: number) {
  const base = numberCode(prefix, n);
  const rows = await c.env.DB.prepare("SELECT upper(code) AS code FROM assets WHERE tenant_id = ? AND (upper(code) = ? OR upper(code) LIKE ?)")
    .bind(tid(c), base, `${base}-%`)
    .all<{ code: string }>();
  const taken = new Set(rows.results.map((r) => r.code));
  return freeNumberCode(prefix, n, (x) => taken.has(x));
}

/** Gebäude im Workspace → Objekt (oder 404). */
async function buildingProperty(c: Ctx, buildingId: string) {
  const b = await c.env.DB.prepare("SELECT id, property_id AS propertyId FROM buildings WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL")
    .bind(buildingId, tid(c))
    .first<{ id: string; propertyId: string }>();
  if (!b) notFound("Gebäude");
  return b;
}

async function assertLabelFree(c: Ctx, label: string, exceptAssetId?: string) {
  const hit = await c.env.DB.prepare(
    "SELECT code FROM assets WHERE tenant_id = ? AND deleted_at IS NULL AND (upper(label_code) = upper(?) OR upper(code) = upper(?)) AND id != ?",
  )
    .bind(tid(c), label, label, exceptAssetId ?? "")
    .first<{ code: string }>();
  // Eingeschränkte Mitglieder erfahren nicht, welchem (evtl. fremden) Element das Etikett gehört
  if (hit)
    throw new HTTPException(409, {
      message: c.get("user").scope
        ? "Etikett ist bereits vergeben"
        : `Etikett ist bereits ${hit.code} zugeordnet`,
    });
}

data.post("/assets", async (c) => {
  requireRole(c, "inspector");
  requireCreate(c);
  const b = assetBody.parse(await c.req.json());
  assertInScope(c, "building", b.buildingId);
  const { propertyId } = await buildingProperty(c, b.buildingId);
  const def = await getCategoryDef(c, b.category);
  b.attributes = legacyAttributes(def.attributes, b.attributes);
  const label = b.labelCode?.toUpperCase() || null;
  if (label) await assertLabelFree(c, label);
  // Laufende Nummer je Objekt: fest angegeben (muss frei sein) oder die nächste; mit eigenem Code ohne Nummer
  let number: number | null = null;
  if (b.number != null) {
    const holder = await numberFree(c, propertyId, b.number);
    if (holder) throw new HTTPException(409, { message: c.get("user").scope ? `Nummer ${b.number} ist in diesem Objekt schon vergeben` : `Nummer ${b.number} hat in diesem Objekt schon ${holder}` });
    number = b.number;
  } else if (!b.code) number = await nextAssetNumber(c, propertyId);
  const aid = id();
  const t = now();
  for (let attempt = 0; ; attempt++) {
    const code = b.code?.toUpperCase() || (await codeForNumber(c, def.prefix, number!));
    if (b.code) {
      const dup = await c.env.DB.prepare("SELECT 1 FROM assets WHERE tenant_id = ? AND upper(code) = ?").bind(tid(c), code).first();
      if (dup) throw new HTTPException(409, { message: `Code ${code} ist bereits vergeben` });
    }
    try {
      // Feste Nummer: nur einfügen, wenn sie im Objekt noch frei ist (eine Anweisung = kein Wettlauf)
      const r = await c.env.DB.prepare(
        `INSERT INTO assets (id, tenant_id, building_id, category, code, number, location, floor, manufacturer, model, attributes, label_code, schedules, created_at, updated_at, warn_days, sort_index)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15,
                -- Laufreihenfolge: in der Reihenfolge der Anlage (shared/walk-order.ts)
                (SELECT COALESCE(MAX(s.sort_index), 0) + 1 FROM assets s WHERE s.building_id = ?3)
          WHERE ?6 IS NULL OR NOT EXISTS (SELECT 1 FROM assets x JOIN buildings y ON y.id = x.building_id
                                           WHERE x.tenant_id = ?2 AND y.property_id = ?16 AND x.number = ?6 AND x.deleted_at IS NULL)`,
      )
        .bind(aid, tid(c), b.buildingId, b.category, code, number, b.location, b.floor, b.manufacturer, b.model, JSON.stringify(b.attributes), label, JSON.stringify({ main: { enabled: true } }), t, b.warnDays, propertyId)
        .run();
      if (!r.meta.changes) throw new HTTPException(409, { message: `Nummer ${number} ist in diesem Objekt schon vergeben` });
      if (b.number != null) await nextAssetNumber(c, propertyId, b.number);
      await logActivity(c, "create", "asset", aid, `${def.label} ${code} angelegt`);
      return c.json({ id: aid, code, number });
    } catch (e) {
      // gleichzeitig vergebener Code (anderes Objekt mit derselben Nummer): neuen Zusatz wählen
      if (!b.code && attempt < 4 && e instanceof Error && /UNIQUE constraint failed: assets\.tenant_id, assets\.code/i.test(e.message)) continue;
      if (e instanceof Error && /UNIQUE constraint failed/i.test(e.message)) throw new HTTPException(409, { message: "Code oder Etikett ist bereits vergeben" });
      throw e;
    }
  }
});

/**
 * Elemente zu einem gesprochenen Verweis („Tür 36“, „Nummer 36“, „36“, „FSA 2“) – optional nur in einem Objekt.
 * Liefert die passenden Elemente im Zugriffsbereich (shared/vocab.ts matchElementRef).
 */
export async function assetsByRef(c: Ctx, q: string, propertyId?: string | null) {
  return (await assetsByRefDetail(c, q, propertyId)).hits;
}

/** Wie assetsByRef, dazu der Hinweis bei falscher Art („Nummer 4 ist ein Feuerlöscher (FL-004)“, Plan v6 A1). */
export async function assetsByRefDetail(c: Ctx, q: string, propertyId?: string | null) {
  const cats = await listCategories(c);
  const ref = parseElementRef(q, cats.map((x) => ({ key: x.key, label: x.label, plural: x.plural, prefix: x.prefix })));
  if (!ref) return { hits: [], conflict: null };
  // Kandidaten: gleiche Nummer oder älterer Code mit dieser Zahl am Ende
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.code, a.number, a.category, a.location, a.floor, b.name AS buildingName, p.id AS propertyId, p.name AS propertyName
       FROM assets a JOIN buildings b ON b.id = a.building_id JOIN properties p ON p.id = b.property_id
      WHERE a.tenant_id = ?1 AND a.deleted_at IS NULL AND b.deleted_at IS NULL AND p.deleted_at IS NULL
        AND ${scopeSql(c, "a.building_id", "building")} AND (?3 = '' OR p.id = ?3)
        AND (a.number = ?2 OR (a.number IS NULL AND (a.code LIKE '%-' || ?2 OR a.code LIKE '%-0' || ?2 OR a.code LIKE '%-00' || ?2)))
      ORDER BY p.name, a.code LIMIT 50`,
  )
    .bind(tid(c), ref.number, propertyId ?? "")
    .all<{ id: string; code: string; number: number | null; category: string }>();
  const label = (k: string) => cats.find((x) => x.key === k)?.label ?? k;
  // ohne Objekt nur dann ein Widerspruch, wenn die Nummer im ganzen Bereich nur bei anderen Arten vorkommt
  return { hits: matchElementRef(ref, rows.results), conflict: elementRefConflict(ref, rows.results, label) };
}

/** Code oder zugeordnetes Etikett auflösen; mit `propertyId` auch „Tür 36“/„36“ im Objekt (eindeutig, sonst 404). */
data.get("/assets/by-code/:code", async (c) => {
  const code = c.req.param("code");
  const row = await c.env.DB.prepare(
    `SELECT id FROM assets WHERE tenant_id = ? AND deleted_at IS NULL AND ${scopeSql(c, "building_id", "building")} AND (upper(code) = upper(?) OR upper(label_code) = upper(?))`,
  )
    .bind(tid(c), code, code)
    .first();
  if (row) return c.json(row);
  const propertyId = c.req.query("propertyId");
  if (propertyId) {
    const { hits, conflict } = await assetsByRefDetail(c, code, propertyId);
    if (hits.length === 1) return c.json({ id: hits[0]!.id });
    if (conflict) throw new HTTPException(404, { message: conflict });
  }
  notFound("Element");
});

data.get("/assets/:id", async (c) => {
  const a = await assetQuery(c, "a.id = ?2")
    .bind(tid(c), c.req.param("id"))
    .first();
  if (!a) notFound("Element");
  const [inspections, defects, plan, files] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT i.id, i.kind, i.kinds, i.purpose, i.schedule, i.status, i.result, i.inspected_at AS inspectedAt, i.created_at AS createdAt, i.archived_at AS archivedAt,
              i.superseded_at AS supersededAt, u.name AS inspector
         FROM inspections i JOIN users u ON u.id = i.inspector_id WHERE i.asset_id = ? AND i.tenant_id = ? ORDER BY COALESCE(i.inspected_at, i.created_at) DESC`,
    ).bind(a.id, tid(c)),
    c.env.DB.prepare(
      `SELECT id, title, note, severity, status, created_at AS createdAt, resolved_at AS resolvedAt, inspection_id AS inspectionId, photo_key AS photoKey, hidden_at AS hiddenAt, resolution_note AS resolutionNote
         FROM defects WHERE asset_id = ? AND tenant_id = ? ORDER BY status = 'open' DESC, created_at DESC`,
    ).bind(a.id, tid(c)),
    c.env.DB.prepare(
      "SELECT id, name, width, height, file_key AS fileKey FROM floor_plans WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
    ).bind(a.floorPlanId ?? "", tid(c)),
    c.env.DB.prepare(
      `SELECT id, file_key AS fileKey, name, content_type AS contentType, size, caption, inspection_id AS inspectionId, created_at AS createdAt
         FROM attachments WHERE asset_id = ? AND tenant_id = ? ORDER BY created_at DESC`,
    ).bind(a.id, tid(c)),
  ]);
  return c.json({
    ...mapAsset(a),
    inspections: (inspections.results as Record<string, unknown>[]).map(
      (r) => ({ ...r, kinds: parseJson<string[]>(r.kinds as string, []) }),
    ),
    defects: defects.results,
    floorPlan: plan.results[0] ?? null,
    attachments: files.results,
  });
});

data.patch("/assets/:id", async (c) => {
  requireRole(c, "inspector");
  const b = assetBody
    .omit({ category: true, code: true })
    .parse(await c.req.json());
  const cur = await assetInScope(c, c.req.param("id"));
  assertInScope(c, "building", b.buildingId);
  const { propertyId } = await buildingProperty(c, b.buildingId);
  const label = b.labelCode?.toUpperCase() || null;
  if (label) await assertLabelFree(c, label, c.req.param("id"));
  // Laufende Nummer: neu gesetzt (muss im Objekt frei sein) bzw. beim Umzug in ein anderes Objekt neu vergeben; Code bleibt
  const old = await c.env.DB.prepare("SELECT a.number, a.category, b.property_id AS propertyId FROM assets a JOIN buildings b ON b.id = a.building_id WHERE a.id = ?")
    .bind(cur.id)
    .first<{ number: number | null; category: string; propertyId: string }>();
  if (old) b.attributes = legacyAttributes((await getCategoryDef(c, old.category).catch(() => null))?.attributes ?? [], b.attributes);
  let number = old?.number ?? null;
  if (b.number != null && (b.number !== number || old?.propertyId !== propertyId)) {
    if (await numberFree(c, propertyId, b.number, cur.id)) throw new HTTPException(409, { message: `Nummer ${b.number} ist in diesem Objekt schon vergeben` });
    number = b.number;
    await nextAssetNumber(c, propertyId, b.number);
  } else if (b.number == null && number != null && old?.propertyId !== propertyId) {
    number = await nextAssetNumber(c, propertyId);
  }
  const r = await c.env.DB.prepare(
    `UPDATE assets SET building_id=?, location=?, floor=?, manufacturer=?, model=?, attributes=?, label_code=?, updated_at=?, warn_days=?,
            floor_plan_id = CASE WHEN building_id = ? THEN floor_plan_id ELSE NULL END, number=?
      WHERE id=? AND tenant_id=? AND deleted_at IS NULL`,
  )
    .bind(
      b.buildingId,
      b.location,
      b.floor,
      b.manufacturer,
      b.model,
      JSON.stringify(b.attributes),
      label,
      now(),
      b.warnDays,
      b.buildingId,
      number,
      c.req.param("id"),
      tid(c),
    )
    .run();
  if (!r.meta.changes) notFound("Element");
  return c.json({ ok: true, number });
});

/** Vorgedrucktes Etikett einem Element zuordnen (oder lösen mit null). */
data.put("/assets/:id/label", async (c) => {
  requireRole(c, "inspector");
  const { labelCode } = z
    .object({ labelCode: str(60).nullable() })
    .parse(await c.req.json());
  await assetInScope(c, c.req.param("id"));
  const label = labelCode?.toUpperCase() || null;
  if (label) await assertLabelFree(c, label, c.req.param("id"));
  const r = await c.env.DB.prepare(
    "UPDATE assets SET label_code=?, updated_at=? WHERE id=? AND tenant_id=? AND deleted_at IS NULL",
  )
    .bind(label, now(), c.req.param("id"), tid(c))
    .run();
  if (!r.meta.changes) notFound("Element");
  await logActivity(
    c,
    "label",
    "asset",
    c.req.param("id"),
    label ? `Etikett ${label} zugeordnet` : "Etikett gelöst",
  );
  return c.json({ ok: true });
});

/** Position auf dem Grundriss setzen (x/y relativ 0..1) oder entfernen. */
data.put("/assets/:id/marker", async (c) => {
  requireRole(c, "inspector");
  const b = z
    .object({
      floorPlanId: z.string().nullable(),
      x: z.number().min(0).max(1).nullable(),
      y: z.number().min(0).max(1).nullable(),
    })
    .parse(await c.req.json());
  await assetInScope(c, c.req.param("id"));
  if (b.floorPlanId) {
    const ok = await c.env.DB.prepare(
      `SELECT 1 FROM floor_plans f JOIN assets a ON a.building_id = f.building_id
        WHERE f.id = ? AND a.id = ? AND f.tenant_id = ? AND f.deleted_at IS NULL`,
    )
      .bind(b.floorPlanId, c.req.param("id"), tid(c))
      .first();
    if (!ok)
      throw new HTTPException(400, {
        message: "Grundriss gehört nicht zum Gebäude des Elements",
      });
  }
  const r = await c.env.DB.prepare(
    "UPDATE assets SET floor_plan_id=?, marker_x=?, marker_y=?, updated_at=? WHERE id=? AND tenant_id=? AND deleted_at IS NULL",
  )
    .bind(
      b.floorPlanId,
      b.floorPlanId ? b.x : null,
      b.floorPlanId ? b.y : null,
      now(),
      c.req.param("id"),
      tid(c),
    )
    .run();
  if (!r.meta.changes) notFound("Element");
  return c.json({ ok: true });
});

data.delete("/assets/:id", async (c) => {
  requireRole(c, "admin");
  const r = await c.env.DB.prepare(
    "UPDATE assets SET deleted_at=?, deleted_label=label_code, label_code=NULL WHERE id=? AND tenant_id=? AND deleted_at IS NULL",
  )
    .bind(now(), c.req.param("id"), tid(c))
    .run();
  if (!r.meta.changes) notFound("Element");
  await logActivity(
    c,
    "delete",
    "asset",
    c.req.param("id"),
    "Element gelöscht",
  );
  return c.json({ ok: true });
});

// ---------- Papierkorb ----------
export const TRASH_DAYS = 30;

/** Gelöschte Elemente der letzten 30 Tage (nur Admins). */
data.get("/trash/assets", async (c) => {
  requireRole(c, "admin");
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.code, a.category, a.location, a.deleted_at AS deletedAt, b.name AS buildingName, p.name AS propertyName,
            b.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL AS parentDeleted
       FROM assets a JOIN buildings b ON b.id = a.building_id JOIN properties p ON p.id = b.property_id
      WHERE a.tenant_id = ? AND a.deleted_at > ? ORDER BY a.deleted_at DESC LIMIT 500`,
  )
    .bind(tid(c), now() - TRASH_DAYS * DAY)
    .all();
  return c.json(rows.results);
});

/** Element aus dem Papierkorb wiederherstellen (innerhalb von 30 Tagen, Gebäude und Objekt müssen noch bestehen). */
data.post("/assets/:id/restore", async (c) => {
  requireRole(c, "admin");
  const a = await c.env.DB.prepare(
    `SELECT a.id, a.code, a.deleted_at, a.deleted_label, b.deleted_at AS bDel, p.deleted_at AS pDel
       FROM assets a JOIN buildings b ON b.id = a.building_id JOIN properties p ON p.id = b.property_id WHERE a.id = ? AND a.tenant_id = ?`,
  )
    .bind(c.req.param("id"), tid(c))
    .first<{
      id: string;
      code: string;
      deleted_at: number | null;
      deleted_label: string | null;
      bDel: number | null;
      pDel: number | null;
    }>();
  if (!a || !a.deleted_at) notFound("Gelöschtes Element");
  if (a.deleted_at < now() - TRASH_DAYS * DAY)
    throw new HTTPException(410, {
      message: `Nur innerhalb von ${TRASH_DAYS} Tagen wiederherstellbar`,
    });
  if (a.bDel || a.pDel)
    throw new HTTPException(409, {
      message: "Gebäude oder Objekt wurde ebenfalls gelöscht",
    });
  // Etikett nur zurückgeben, wenn es inzwischen nicht neu vergeben wurde
  let label = a.deleted_label;
  if (label) {
    const taken = await c.env.DB.prepare(
      "SELECT 1 FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL AND (upper(label_code) = upper(?2) OR upper(code) = upper(?2))",
    )
      .bind(tid(c), label)
      .first();
    if (taken) label = null;
  }
  await c.env.DB.prepare(
    "UPDATE assets SET deleted_at = NULL, deleted_label = NULL, label_code = ?, updated_at = ? WHERE id = ?",
  )
    .bind(label, now(), a.id)
    .run();
  await logActivity(
    c,
    "restore",
    "asset",
    a.id,
    `Element ${a.code} wiederhergestellt`,
  );
  return c.json({ ok: true, labelRestored: !!label || !a.deleted_label });
});

// ---------- Mängel ----------
const DEFECT_COLS = `d.id, d.title, d.note, d.measure, d.severity, d.status, d.created_at AS createdAt, d.resolved_at AS resolvedAt, d.inspection_id AS inspectionId,
            d.walkthrough_id AS walkthroughId, d.legal_basis AS legalBasis, d.checkpoint_id AS checkpointId,
            d.photo_key AS photoKey, d.resolution_note AS resolutionNote, d.resolution_photo_key AS resolutionPhotoKey, ru.name AS resolvedByName,
            d.hidden_at AS hiddenAt, d.hidden_reason AS hiddenReason, hu.name AS hiddenByName,
            d.invalid_at AS invalidAt, d.invalid_reason AS invalidReason, iu.name AS invalidByName, d.reopened_at AS reopenedAt,
            CASE WHEN d.status = 'open' AND ${noActiveTaskSql("d")} THEN 1 ELSE 0 END AS withoutTask,
            a.id AS assetId, a.code, a.category, a.location, b.name AS buildingName, p.id AS propertyId, p.name AS propertyName,
            (SELECT t.id FROM tasks t WHERE t.defect_id = d.id ORDER BY t.status IN ('done','cancelled'), t.created_at DESC LIMIT 1) AS taskId,
            (SELECT t.status FROM tasks t WHERE t.defect_id = d.id ORDER BY t.status IN ('done','cancelled'), t.created_at DESC LIMIT 1) AS taskStatus`;
const DEFECT_FROM = `defects d JOIN properties p ON p.id = d.property_id
       LEFT JOIN assets a ON a.id = d.asset_id LEFT JOIN buildings b ON b.id = a.building_id
       LEFT JOIN users ru ON ru.id = d.resolved_by LEFT JOIN users hu ON hu.id = d.hidden_by LEFT JOIN users iu ON iu.id = d.invalid_by`;

data.get("/defects", async (c) => {
  // open (Standard) · resolved · invalid (v6 B8: Duplikat/Fehleintrag) · all
  const q = c.req.query("status");
  const status = q === "resolved" || q === "invalid" ? q : q === "all" ? null : "open";
  const source = c.req.query("source");
  // Ausgeblendete zählen nicht mit und erscheinen nur mit ?hidden=1 (dann unabhängig vom Status)
  const hidden = c.req.query("hidden") === "1";
  const srcWhere =
    source === "walkthrough"
      ? "AND d.walkthrough_id IS NOT NULL"
      : source === "asset"
        ? "AND d.asset_id IS NOT NULL"
        : "";
  const rows = await c.env.DB.prepare(
    `SELECT ${DEFECT_COLS}
       FROM ${DEFECT_FROM}
      WHERE d.tenant_id = ?1 AND (?2 IS NULL OR d.status = ?2) AND ${hidden ? "d.hidden_at IS NOT NULL" : "d.hidden_at IS NULL"}
        AND p.deleted_at IS NULL AND ${defectScope(c, "d")} AND (a.id IS NULL OR a.deleted_at IS NULL) ${srcWhere}
      ORDER BY CASE d.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, d.created_at DESC`,
  )
    .bind(tid(c), hidden ? null : status)
    .all();
  return c.json(rows.results);
});

/** Handlungsbedarf (Mängel ohne Aufgabe, überfällige Aufgaben und Elemente) – auch unter /smart/action-required. */
data.get("/defects/action-required", async (c) =>
  c.json(await actionRequired(c)),
);

/** Mangel im Zugriffsbereich (und im Workspace)? Sonst 404. Liefert die Angaben des Mangels. */
export async function defectInScope(c: Ctx, defectId: string) {
  const d = await c.env.DB.prepare(
    `SELECT ${DEFECT_COLS} FROM ${DEFECT_FROM} WHERE d.id = ?1 AND d.tenant_id = ?2 AND p.deleted_at IS NULL AND ${defectScope(c, "d")}`,
  )
    .bind(defectId, tid(c))
    .first<Record<string, unknown>>();
  if (!d) notFound("Mangel");
  return d;
}

/** Mangel-Detail: alle Angaben, Fotos vorher/nachher, verknüpfte Aufgaben und Verlauf. */
data.get("/defects/:id", async (c) => {
  const d = await defectInScope(c, c.req.param("id"));
  const [tasks, history, origin] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT t.id, t.title, t.status, t.priority, t.due_at AS dueAt, u.name AS assigneeName FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.defect_id = ? AND t.tenant_id = ? ORDER BY t.created_at DESC`,
    ).bind(d.id, tid(c)),
    c.env.DB.prepare(
      `SELECT ac.action, ac.summary, ac.created_at AS createdAt, COALESCE(u.name, 'Extern') AS userName FROM activity ac LEFT JOIN users u ON u.id = ac.user_id
        WHERE ac.tenant_id = ?1 AND ((ac.entity = 'defect' AND ac.entity_id = ?2) OR (ac.entity = 'task' AND ac.entity_id IN (SELECT id FROM tasks WHERE defect_id = ?2 AND tenant_id = ?1)))
        ORDER BY ac.created_at LIMIT 100`,
    ).bind(tid(c), d.id),
    c.env.DB.prepare(
      `SELECT u.name, i.inspected_at AS at FROM inspections i JOIN users u ON u.id = i.inspector_id WHERE i.id = ?1 AND i.tenant_id = ?2
       UNION ALL SELECT u.name, w.inspected_at FROM walkthroughs w JOIN users u ON u.id = w.inspector_id WHERE w.id = ?3 AND w.tenant_id = ?2`,
    ).bind(d.inspectionId ?? "", tid(c), d.walkthroughId ?? ""),
  ]);
  const by = (origin.results[0] as { name: string } | undefined)?.name ?? null;
  const events = [
    {
      action: "create",
      summary: d.inspectionId
        ? "Bei der Prüfung erfasst"
        : d.walkthroughId
          ? "Bei der Begehung erfasst"
          : "Erfasst",
      createdAt: d.createdAt,
      userName: by,
    },
    ...(
      history.results as {
        action: string;
        summary: string;
        createdAt: number;
        userName: string;
      }[]
    ).filter((h) => !(h.action === "create" && h.summary.startsWith("Mangel"))),
  ];
  return c.json({ ...d, tasks: tasks.results, history: events });
});

/** Mangel ohne Prüfung melden (z. B. per Diktat unterwegs) – am Element oder am Objekt. */
data.post("/defects", async (c) => {
  requireRole(c, "inspector");
  const b = z
    .object({
      assetId: z.string().max(40).nullable().default(null),
      propertyId: z.string().max(40).nullable().default(null),
      title: str(300).min(1, "Mangel ohne Beschreibung"),
      note: str(2000).default(""),
      measure: str(1000).default(""),
      severity: severityEnum,
      photoKey: z.string().max(200).nullable().default(null),
      /** trotz ähnlichem offenen Mangel anlegen */
      force: z.boolean().default(false),
    })
    .parse(await c.req.json());
  if (b.photoKey) await assertFileAccess(c, b.photoKey);
  let propertyId = b.propertyId;
  let code: string | null = null;
  let category: string | null = null;
  if (b.assetId) {
    const a = await c.env.DB.prepare(
      "SELECT a.code, a.category, a.building_id AS bid, b.property_id AS pid FROM assets a JOIN buildings b ON b.id = a.building_id WHERE a.id = ? AND a.tenant_id = ? AND a.deleted_at IS NULL",
    )
      .bind(b.assetId, tid(c))
      .first<{ code: string; category: string; bid: string; pid: string }>();
    if (!a) notFound("Element");
    assertInScope(c, "building", a.bid);
    propertyId = a.pid;
    code = a.code;
    category = a.category;
  } else {
    const p = propertyId
      ? await c.env.DB.prepare(
          "SELECT 1 FROM properties WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL",
        )
          .bind(propertyId, tid(c))
          .first()
      : null;
    if (!p)
      throw new HTTPException(400, {
        message: "Bitte Element oder Objekt angeben",
      });
    assertInScope(c, "property", propertyId);
  }
  // Duplikat-Warnung (v6 B2): gleicher Mangel schon offen oder als Befund in einem Entwurf bzw. einer bereitgelegten
  // Prüfung desselben Elements? Abkürzungen werden ausgeschrieben, Katalog-Synonyme zählen mit.
  if (!b.force) {
    const [open, drafts] = await c.env.DB.batch([
      c.env.DB.prepare(
        b.assetId
          ? "SELECT id, title, created_at AS createdAt FROM defects WHERE tenant_id = ? AND asset_id = ? AND status = 'open' AND hidden_at IS NULL LIMIT 50"
          : "SELECT id, title, created_at AS createdAt FROM defects WHERE tenant_id = ? AND property_id = ? AND asset_id IS NULL AND status = 'open' AND hidden_at IS NULL LIMIT 50",
      ).bind(tid(c), b.assetId ?? propertyId),
      c.env.DB.prepare(
        `SELECT i.id AS inspectionId, i.ready_at AS readyAt, i.updated_at AS createdAt, json_extract(j.value, '$.title') AS title
           FROM inspections i, json_each(COALESCE(json_extract(i.maintenance, '$.defects'), '[]')) j
          WHERE i.tenant_id = ? AND i.asset_id = ? AND i.status = 'draft' LIMIT 100`,
      ).bind(tid(c), b.assetId ?? ""),
    ]);
    type Cand = { id?: string; title: string; createdAt: number; inspectionId?: string; readyAt?: number | null };
    const candidates = [...(open.results as Cand[]), ...(drafts.results as Cand[]).filter((d) => d.title)];
    const vocab = candidates.length ? await readCatalog(c) : { terms: [], defects: [] };
    const hit = findDuplicate(b.title, candidates, vocab, category);
    if (hit) {
      const d = hit.candidate;
      const where = d.inspectionId ? (d.readyAt ? "steht als Befund in einer Prüfung, die auf die Unterschrift wartet" : "steht als Befund in einer angefangenen Prüfung") : "ist bereits offen";
      return c.json(
        {
          error: `Ähnlicher Mangel ${where}: „${d.title}“${hit.via ? ` (beides: ${hit.via})` : ""}`,
          duplicate: { ...d, id: d.id ?? null, inDraft: !!d.inspectionId, ready: !!d.readyAt, via: hit.via ?? null },
        },
        409,
      );
    }
  }
  const did = id();
  await c.env.DB.prepare(
    `INSERT INTO defects (id, tenant_id, property_id, asset_id, title, note, measure, severity, status, photo_key, created_at) VALUES (?,?,?,?,?,?,?,?,'open',?,?)`,
  )
    .bind(
      did,
      tid(c),
      propertyId,
      b.assetId,
      b.title,
      b.note,
      b.measure,
      b.severity,
      b.photoKey,
      now(),
    )
    .run();
  await logActivity(
    c,
    "create",
    "defect",
    did,
    `Mangel ${code ? `an ${code} ` : ""}gemeldet: ${b.title}`,
  );
  // Autopilot (assign_defect_tasks): Aufgabe sofort anlegen und nach den Zuweisungsregeln vergeben
  const taskCreated = (await autoDefectTasks(c, { defectId: did })) > 0;
  return c.json({ id: did, taskCreated });
});

/**
 * Mangel als behoben markieren (optional mit Behebungsnotiz und Nachher-Foto), als ungültig markieren (v6 B8: Duplikat
 * oder Fehleintrag, Grund Pflicht – zählt nicht in Quoten und Behebungsdauer) oder wieder öffnen.
 */
data.patch("/defects/:id", async (c) => {
  requireRole(c, "inspector");
  const b = z
    .object({
      status: z.enum(["open", "resolved", "invalid"]),
      note: str(2000).default(""),
      photoKey: z.string().max(200).nullable().default(null),
      /** nur „invalid“: warum (Duplikat von …, Fehleintrag, …) */
      reason: str(300).default(""),
    })
    .refine((x) => x.status !== "invalid" || x.reason.length >= 3, { message: "Bitte einen Grund angeben, warum der Mangel ungültig ist (z. B. „Duplikat von …“ oder „Fehleintrag“)", path: ["reason"] })
    .parse(await c.req.json());
  if (b.photoKey) await assertFileAccess(c, b.photoKey);
  const t = now();
  const resolved = b.status === "resolved";
  const invalid = b.status === "invalid";
  const r = await c.env.DB.prepare(
    `UPDATE defects SET status=?, resolved_at=?, resolved_by=?, resolution_note=?, resolution_photo_key=?,
            invalid_at=?, invalid_by=?, invalid_reason=?,
            reopened_at = CASE WHEN ? = 'open' AND status != 'open' THEN ? ELSE reopened_at END
      WHERE id=? AND tenant_id=? AND ${defectScope(c, "defects")}`,
  )
    .bind(
      b.status,
      resolved ? t : null,
      resolved ? c.get("user").userId : null,
      resolved ? b.note : "",
      resolved ? b.photoKey : null,
      invalid ? t : null,
      invalid ? c.get("user").userId : null,
      invalid ? b.reason : "",
      b.status,
      t,
      c.req.param("id"),
      tid(c),
    )
    .run();
  if (!r.meta.changes) notFound("Mangel");
  // Autopilot „Nachprüfen“: offener Nachprüf-Auftrag zu diesem Mangel entfällt
  if (resolved) await closeVerificationsOf(c, [c.req.param("id")], t);
  // Ungültig: offene Aufgaben zum Mangel sind gegenstandslos
  if (invalid) await cancelTasksOfInvalid(c, c.req.param("id"), b.reason, t);
  // Wieder geöffnet (v6 B3): ohne wirksame Aufgabe legt der Autopilot (Stufe „Automatisch“) gleich eine neue an
  const reopened = b.status === "open" && (await c.env.DB.prepare("SELECT reopened_at FROM defects WHERE id = ?").bind(c.req.param("id")).first<number | null>("reopened_at")) === t;
  const taskCreated = reopened ? (await autoDefectTasks(c, { defectId: c.req.param("id") })) > 0 : false;
  await logActivity(
    c,
    resolved ? "resolve" : invalid ? "invalidate" : "reopen",
    "defect",
    c.req.param("id"),
    resolved
      ? `Mangel behoben${b.note ? `: ${b.note.slice(0, 120)}` : ""}${b.photoKey ? " (mit Foto)" : ""}`
      : invalid
        ? `Mangel als ungültig markiert: ${b.reason.slice(0, 160)}`
        : "Mangel wieder geöffnet",
  );
  return c.json({ ok: true, ...(reopened ? { taskCreated } : {}) });
});

/** Offene Aufgaben eines ungültigen Mangels abbrechen (mit Kommentar), damit nichts ins Leere läuft. */
async function cancelTasksOfInvalid(c: Ctx, defectId: string, reason: string, t: number) {
  const done = await c.env.DB.prepare(
    `UPDATE tasks SET status = 'cancelled', closed_at = ?1, updated_at = ?1 WHERE tenant_id = ?2 AND defect_id = ?3 AND status IN ('open','in_progress') RETURNING id`,
  )
    .bind(t, tid(c), defectId)
    .all<{ id: string }>();
  if (!done.results.length) return;
  await c.env.DB.prepare(
    `INSERT INTO task_comments (id, tenant_id, task_id, user_id, author_name, body, created_at)
     SELECT lower(hex(randomblob(8))), ?1, value, ?2, ?3, ?4, ?5 FROM json_each(?6)`,
  )
    .bind(tid(c), c.get("user").userId, c.get("user").name, `Mangel als ungültig markiert – Aufgabe entfällt. Grund: ${reason}`, t, JSON.stringify(done.results.map((x) => x.id)))
    .run();
}

/** Ausblenden (z. B. Duplikat, nicht relevant) – nur Admins; zählt danach nicht mehr mit. */
data.post("/defects/:id/hide", async (c) => {
  requireRole(c, "admin");
  const { reason } = z
    .object({ reason: str(300).min(1, "Bitte einen Grund angeben") })
    .parse(await c.req.json());
  const r = await c.env.DB.prepare(
    "UPDATE defects SET hidden_at = ?, hidden_by = ?, hidden_reason = ? WHERE id = ? AND tenant_id = ? AND hidden_at IS NULL",
  )
    .bind(now(), c.get("user").userId, reason, c.req.param("id"), tid(c))
    .run();
  if (!r.meta.changes) notFound("Mangel");
  await logActivity(
    c,
    "hide",
    "defect",
    c.req.param("id"),
    `Mangel ausgeblendet: ${reason}`,
  );
  return c.json({ ok: true });
});

data.post("/defects/:id/unhide", async (c) => {
  requireRole(c, "admin");
  const r = await c.env.DB.prepare(
    "UPDATE defects SET hidden_at = NULL, hidden_by = NULL, hidden_reason = '' WHERE id = ? AND tenant_id = ? AND hidden_at IS NOT NULL",
  )
    .bind(c.req.param("id"), tid(c))
    .run();
  if (!r.meta.changes) notFound("Mangel");
  await logActivity(
    c,
    "unhide",
    "defect",
    c.req.param("id"),
    "Mangel wieder eingeblendet",
  );
  return c.json({ ok: true });
});

// ---------- Dateien (Fotos, Grundrisse) ----------
const MAX_UPLOAD = 10 * 1024 * 1024;

data.post("/files", async (c) => {
  requireRole(c, "inspector");
  const type = c.req.header("content-type") ?? "";
  if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(type))
    throw new HTTPException(415, { message: "Nur JPEG, PNG, WebP oder PDF" });
  if (Number(c.req.header("content-length")) > MAX_UPLOAD)
    throw new HTTPException(413, { message: "Datei zu groß (max. 10 MB)" });
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD)
    throw new HTTPException(413, { message: "Datei zu groß (max. 10 MB)" });
  const key = `${tid(c)}/${id(24)}`;
  await c.env.FILES.put(key, buf, { customMetadata: { uploaderId: c.get("user").userId }, httpMetadata: { contentType: type } });
  return c.json({ key });
});

/** Reports have a dedicated endpoint. Only an unlinked upload may use uploader ownership. */
export async function assertFileAccess(c: Ctx, key: string, reading = false) {
  if (!reading && !key.startsWith(`${tid(c)}/`)) throw new HTTPException(400, { message: "Ungültige Datei" });
  const [tenant, name, extra] = key.split("/");
  if (tenant !== tid(c) || !name || extra !== undefined || name.startsWith("report-")) notFound("Datei");
  const user = c.get("user");
  if (!user.scope) return;
  const allowed = await c.env.DB.prepare(`
    SELECT MAX(permitted) AS allowed FROM (
      SELECT 1 AS permitted FROM tenants WHERE id = ?1 AND logo_key = ?2
      UNION ALL
      SELECT f.deleted_at IS NULL AND ${scopeSql(c, "f.building_id", "building")}
        FROM floor_plans f WHERE f.tenant_id = ?1 AND f.file_key = ?2
      UNION ALL
      SELECT a.deleted_at IS NULL AND ${scopeSql(c, "a.building_id", "building")}
        FROM attachments t JOIN assets a ON a.id = t.asset_id AND a.tenant_id = t.tenant_id
        WHERE t.tenant_id = ?1 AND t.file_key = ?2
      UNION ALL
      SELECT d.hidden_at IS NULL AND ${defectScope(c, "d")}
        FROM defects d WHERE d.tenant_id = ?1 AND (d.photo_key = ?2 OR d.resolution_photo_key = ?2)
    )`).bind(tenant, key).first<number | null>("allowed");
  if (allowed === 1) return;
  if (allowed === null && (await c.env.FILES.head(key))?.customMetadata?.uploaderId === user.userId) return;
  notFound("Datei");
}

data.get("/files/:tenant/:name", async (c) => {
  const key = `${c.req.param("tenant")}/${c.req.param("name")}`;
  await assertFileAccess(c, key, true);
  const obj = await c.env.FILES.get(key);
  if (!obj) notFound("Datei");
  return new Response(obj.body, {
    headers: {
      "content-type":
        obj.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": "private, no-store",
    },
  });
});

// ---------- Export ----------
/** Spalten des Element-Exports – Kopfzeile passt zur Import-Vorlage (Wiederimport möglich). */
export const CSV_HEAD = [
  "Objekt",
  "Gebäude",
  "Art",
  "Code",
  "Etikett",
  "Standort",
  "Etage",
  "Hersteller",
  "Modell",
  "Baujahr",
  "Letzte Prüfung",
  "Ergebnis",
  "Nächste Prüfung",
  "Offene Mängel",
];
const RESULT_TEXT: Record<string, string> = {
  ok: "Ohne Mängel",
  defects: "Mit Mängeln",
  critical: "Kritisch",
  not_inspectable: "Nicht prüfbar",
};
const CSV_HEAD_EN = [
  "Property",
  "Building",
  "Type",
  "Code",
  "Label",
  "Location",
  "Floor",
  "Manufacturer",
  "Model",
  "Year",
  "Last inspection",
  "Result",
  "Next inspection",
  "Open defects",
];

async function docLanguage(c: Ctx): Promise<DocLanguage> {
  const l = await c.env.DB.prepare("SELECT language FROM tenants WHERE id = ?")
    .bind(tid(c))
    .first<string>("language");
  return l === "en" ? "en" : "de";
}

async function exportRows(c: Ctx, lang: DocLanguage = "de") {
  const rows = (
    await assetQuery(c, "1=1", "p.name, b.name, a.code")
      .bind(tid(c))
      .all<Record<string, unknown>>()
  ).results.map((r) => mapAsset(r) as Record<string, unknown>);
  const labels = new Map(
    (await listCategories(c)).map((d) => [d.key, d.label]),
  );
  return rows.map((r) => {
    const year = Number((r.attributes as Record<string, unknown>)?.year);
    return {
      cells: [
        r.propertyName,
        r.buildingName,
        tr(lang, labels.get(r.category as Category) ?? String(r.category)),
        r.code,
        r.labelCode ?? "",
        r.location,
        r.floor,
        r.manufacturer,
        r.model,
      ] as (string | number | null)[],
      year: Number.isFinite(year) && year > 0 ? year : null,
      lastAt: r.lastInspectedAt as number | null,
      result: r.lastResult
        ? tr(lang, RESULT_TEXT[r.lastResult as string] ?? String(r.lastResult))
        : "",
      nextAt: r.nextDueAt as number | null,
      defects: Number(r.openDefects ?? 0),
    };
  });
}

data.get("/export/assets.csv", async (c) => {
  const esc = (v: unknown) => {
    let s = v == null ? "" : String(v);
    // Formel-Injection in Tabellenprogrammen verhindern (Text, der mit = + - @ beginnt)
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const date = (v: number | null) =>
    v ? new Date(v).toISOString().slice(0, 10) : "";
  const lang = await docLanguage(c);
  const lines = (await exportRows(c, lang)).map((r) =>
    [
      ...r.cells,
      r.year ?? "",
      date(r.lastAt),
      r.result,
      date(r.nextAt),
      r.defects,
    ]
      .map(esc)
      .join(";"),
  );
  return new Response(
    "\uFEFF" +
      [(lang === "en" ? CSV_HEAD_EN : CSV_HEAD).join(";"), ...lines].join(
        "\r\n",
      ),
    {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="elemente.csv"',
      },
    },
  );
});

data.get("/export/assets.xlsx", async (c) => {
  const lang = await docLanguage(c);
  const rows = await exportRows(c, lang);
  const d = (v: number | null) => (v ? new Date(v) : null);
  const bytes = buildXlsx(
    lang === "en" ? "Items" : "Elemente",
    [
      lang === "en" ? CSV_HEAD_EN : CSV_HEAD,
      ...rows.map((r) => [
        ...r.cells,
        r.year,
        d(r.lastAt),
        r.result,
        d(r.nextAt),
        r.defects,
      ]),
    ],
    [28, 18, 20, 12, 12, 28, 10, 16, 16, 9, 14, 14, 14, 12],
  );
  return new Response(bytes, {
    headers: {
      "content-type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${lang === "en" ? "Items" : "Elemente"}_${new Date().toISOString().slice(0, 10)}.xlsx"`,
    },
  });
});

/** Vollständiges JSON-Backup des Workspaces (ohne Passwörter, Sitzungen und Tokens). */
data.get("/export/backup.json", async (c) => {
  requireRole(c, "admin");
  const t = tid(c);
  const tables: [string, string][] = [
    [
      "tenant",
      "SELECT id, name, address, phone, email, website, pdf_pattern, archive_after_months, created_at FROM tenants WHERE id = ?",
    ],
    [
      "members",
      "SELECT u.id, u.name, u.email, m.role, m.scope, m.can_create, m.fire_officer, m.fire_officer_qualification, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ?",
    ],
    [
      "memberFlagHistory",
      "SELECT * FROM member_flag_history WHERE tenant_id = ?",
    ],
    ["properties", "SELECT * FROM properties WHERE tenant_id = ?"],
    ["buildings", "SELECT * FROM buildings WHERE tenant_id = ?"],
    ["floorPlans", "SELECT * FROM floor_plans WHERE tenant_id = ?"],
    ["assets", "SELECT * FROM assets WHERE tenant_id = ?"],
    ["customCategories", "SELECT * FROM custom_categories WHERE tenant_id = ?"],
    [
      "templateOverrides",
      "SELECT * FROM template_overrides WHERE tenant_id = ?",
    ],
    // Unterschriften (Bilddaten) nicht im Backup – sonst sprengen große Workspaces den Worker-Speicher
    [
      "inspections",
      `SELECT id, tenant_id, asset_id, inspector_id, kind, reason, status, result, answers, maintenance, checkpoints, notes, signature IS NOT NULL AS signed, signer_name,
              next_due_at, inspected_at, created_at, updated_at, client_id, schedule, archived_at, kinds, purpose, supersedes_id, superseded_by, superseded_at, follow_up_of
              FROM inspections WHERE tenant_id = ?`,
    ],
    [
      "walkthroughs",
      `SELECT id, tenant_id, property_id, building_id, building_type, inspector_id, status, result, questions, answers, findings, notes, participants,
              signature IS NOT NULL AS signed, signer_name, inspected_at, next_due_at, created_at, updated_at, purpose, follow_up_of FROM walkthroughs WHERE tenant_id = ?`,
    ],
    ["defects", "SELECT * FROM defects WHERE tenant_id = ?"],
    [
      "reports",
      "SELECT id, kind, title, file_name, size, property_id, created_by, created_at FROM reports WHERE tenant_id = ?",
    ],
    ["attachments", "SELECT * FROM attachments WHERE tenant_id = ?"],
    [
      "tasks",
      "SELECT id, title, description, status, priority, due_at, assignee_id, subcontractor_id, asset_id, defect_id, property_id, building_id, labels, recurrence, recurs_from, external_note, external_done_at, first_response_at, closed_at, created_by, created_at, updated_at FROM tasks WHERE tenant_id = ?",
    ],
    ["taskComments", "SELECT * FROM task_comments WHERE tenant_id = ?"],
    [
      "taskWatchers",
      "SELECT task_id, user_id, created_at FROM task_watchers WHERE tenant_id = ?",
    ],
    ["taskLabels", "SELECT * FROM task_labels WHERE tenant_id = ?"],
    ["slaPolicies", "SELECT * FROM sla_policies WHERE tenant_id = ?"],
    ["subcontractors", "SELECT * FROM subcontractors WHERE tenant_id = ?"],
    ["fireOfficers", "SELECT * FROM fire_officers WHERE tenant_id = ?"],
    ["activity", "SELECT * FROM activity WHERE tenant_id = ?"],
    [
      "automationSettings",
      "SELECT key, mode, config, updated_at, updated_by FROM automation_settings WHERE tenant_id = ?",
    ],
    [
      "automationLog",
      "SELECT id, key, at, summary, entity_type, entity_id, building_id, property_id, assignee_id, link, undone_at, undone_by, actor FROM automation_log WHERE tenant_id = ?",
    ],
  ];
  const res = await c.env.DB.batch(
    tables.map(([, sql]) => c.env.DB.prepare(sql).bind(t)),
  );
  const out: Record<string, unknown> = {
    format: "pruefkompass-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
  };
  tables.forEach(
    ([k], i) => (out[k] = k === "tenant" ? res[i].results[0] : res[i].results),
  );
  await logActivity(c, "export", "tenant", null, "JSON-Backup heruntergeladen");
  return new Response(JSON.stringify(out), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="backup-${new Date().toISOString().slice(0, 10)}.json"`,
    },
  });
});
