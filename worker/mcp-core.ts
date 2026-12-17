// Werkzeuge des MCP-Servers – nach Absicht geschnitten, nicht nach Tabellen (docs/plan/v4.md, 2.1 und 8.3).
// Jedes Werkzeug ruft die normale API mit dem Schlüssel/Token des Aufrufs auf: Rollen, Lese-/Schreibrecht,
// Zugriffsbereich und „darf anlegen“ gelten dadurch unverändert. Antworten sind knapp und nennen Codes und
// Namen statt interner IDs – IDs nur dort, wo ein Folgeaufruf sie braucht.
import {
  announcedAssetBody,
  findAnnounced,
  matchProductType,
  productLabel,
  type RawNote,
} from "../shared/announce";
import { allOkAnswers, conditionOf, conditionReason } from "../shared/applies";
import { validateAttributes } from "../shared/asset-fields";
import { SEVERITIES, type Severity } from "../shared/catalog";
import { groupCheckpoints } from "../shared/checkpoint-groups";
import { parseCategory } from "../shared/importing";
import { type Answer } from "../shared/logic";
import { matchCheckpoint } from "../shared/smart";
import { type CatalogProduct, foldText, parseElementRef } from "../shared/vocab";

export type Json = Record<string, unknown>;
export type Call = {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
};
/** Antwort der API als JSON; Fehler werfen ApiError. */
export type Api = (c: Call) => Promise<unknown>;
/** Rohdaten (z. B. Fotos) – Fehler werfen ApiError. */
export type ApiRaw = (
  path: string,
) => Promise<{ body: ArrayBuffer; type: string }>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
  }
}

/** Fehler, den das Modell lesen soll – mit Hinweis, was stattdessen geht. */
export class ToolError extends Error {}

/** MCP-Inhalt (Text oder Bild). */
export type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };
/** Werkzeuge liefern ein Objekt (wird als JSON-Text und structuredContent ausgegeben), reinen Text oder fertige Inhalte. */
export type ToolResult = Json | string | { content: Content[] };

export interface Ctx {
  origin?: string;
  api: Api;
  raw: ApiRaw;
  /** je Aufruf zwischengespeichert */
  categories: () => Promise<CategoryInfo[]>;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  readOnly: boolean;
  destructive?: boolean;
  run: (a: Json, x: Ctx) => Promise<ToolResult>;
}

export interface CategoryInfo {
  key: string;
  label: string;
  plural: string;
  prefix: string;
  norm: string;
  intervalMonths: number;
  checkpoints: CheckpointInfo[];
  attributes: {
    key: string;
    label: string;
    type?: "text" | "number" | "date" | "select" | "boolean";
    options?: string[];
  }[];
  maintenance: { key: string; label: string }[];
  schedulesEffective?: {
    key: string;
    label: string;
    checkpoints: CheckpointInfo[];
  }[];
}
export interface CheckpointInfo {
  id: string;
  label: string;
  group?: string;
  appliesIf?: { attr: string; equals?: string | boolean; in?: string[] };
}

// ---------- Schema-Bausteine ----------
export const str = (description: string, extra: Json = {}) => ({
  type: "string",
  description,
  ...extra,
});
export const int = (description: string, minimum: number, maximum: number) => ({
  type: "integer",
  description,
  minimum,
  maximum,
});
export const bool = (description: string) => ({ type: "boolean", description });
export const arr = (items: Json, description: string, maxItems = 50) => ({
  type: "array",
  items,
  description,
  maxItems,
});
export const obj = (
  properties: Json,
  required: string[] = [],
  description?: string,
) => ({
  type: "object",
  ...(description ? { description } : {}),
  properties,
  required,
  additionalProperties: false,
});
export const SEVERITY = str(
  "Schwere: low = optisch/gering, medium = Funktion eingeschränkt, high = Schutzfunktion gefährdet, critical = Gefahr im Verzug",
  {
    enum: ["low", "medium", "high", "critical"],
  },
);

// ---------- Hilfen ----------
export const enc = encodeURIComponent;
export const TZ = "Europe/Berlin";
export const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ });
export const timeFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TZ,
  dateStyle: "short",
  timeStyle: "short",
});
/** Datum als JJJJ-MM-TT (Zeitzone Berlin) */
export const day = (ms: unknown) =>
  typeof ms === "number" && ms > 0 ? dayFmt.format(ms) : null;
export const dayTime = (ms: unknown) =>
  typeof ms === "number" && ms > 0 ? timeFmt.format(ms) : null;
// Datumseingaben: dateArg (worker/mcp-help.ts, shared/dates.ts) – streng, relativ, in der Zeitzone des Workspaces
export const sev = (s: unknown) => SEVERITIES[s as Severity] ?? String(s ?? "");
/** Schwere mit Schlüssel und Wort (Plan v6, E6): {severity: "medium", severityLabel: "Mittel"} */
export const sevOut = (v: unknown) => ({ severity: s(v), severityLabel: sev(v) });
/** Ein Hinweistext fürs Unterschreiben (Plan v6, E8) */
export const SIGN_HINT = "In der App: Objekt → Prüfungen unterschreiben";
/** Status einer Prüfung (Plan v6, E7): draft = Entwurf, ready = wartet auf Unterschrift, submitted = abgeschlossen */
export const inspStatus = (i: { status?: unknown; readyAt?: unknown }) =>
  i.status === "submitted" ? "submitted" : i.readyAt ? "ready" : "draft";
export const INSP_STATUS: Record<string, string> = {
  draft: "Entwurf",
  ready: "wartet auf Unterschrift",
  submitted: "abgeschlossen",
};
export const RESULT: Record<string, string> = {
  ok: "ohne Mängel",
  defects: "mit Mängeln",
  critical: "kritisch",
  not_inspectable: "nicht prüfbar",
};
export const TASK_STATUS: Record<string, string> = {
  open: "offen",
  in_progress: "in Arbeit",
  done: "erledigt",
  cancelled: "abgebrochen",
};
export const PRIO: Record<string, string> = {
  low: "niedrig",
  medium: "mittel",
  high: "hoch",
};
export const s = (v: unknown) => (v == null ? "" : String(v));
export const lc = (v: unknown) => s(v).trim().toLowerCase();
/** Leere Felder weglassen – kürzere Antworten */
export function compact<T extends Json>(o: T): T {
  return Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) =>
        v !== null &&
        v !== undefined &&
        v !== "" &&
        !(Array.isArray(v) && !v.length),
    ),
  ) as T;
}
export const clamp = (v: unknown, min: number, max: number, def: number) =>
  Math.min(
    max,
    Math.max(
      min,
      Number.isFinite(Number(v)) && v != null ? Math.round(Number(v)) : def,
    ),
  );
export const list = (v: unknown): Json[] =>
  Array.isArray(v)
    ? (v.filter((x) => x && typeof x === "object") as Json[])
    : [];

export async function catLabel(x: Ctx, key: unknown) {
  return (await x.categories()).find((c) => c.key === key)?.label ?? s(key);
}

/** Elementart aus Schlüssel oder Bezeichnung („Feuerlöscher“, „feuerlöscher“, „extinguisher“). */
export async function resolveCategory(x: Ctx, v: unknown) {
  const cats = await x.categories();
  const q = lc(v);
  const hit =
    cats.find((c) => c.key === q) ??
    cats.find((c) => lc(c.label) === q || lc(c.plural) === q) ??
    // Plan v7: feste Synonyme („Feuerschutztür“ → Tür, „Türantrieb“ → Drehtürantrieb) vor der Teilwort-Suche
    cats.find((c) => c.key === parseCategory(s(v), cats)) ??
    cats.find(
      (c) =>
        lc(c.label).includes(q) ||
        q.includes(lc(c.label)) ||
        lc(c.plural).includes(q),
    );
  if (!hit)
    throw new ToolError(
      `Elementart „${s(v)}“ unbekannt. Möglich: ${cats.map((c) => `${c.key} (${c.label})`).join(", ")}.`,
    );
  return hit;
}

/**
 * Element per Code oder Etikett → ID. Versteht auch laufende Nummern wie „Tür 36“, „Nummer 36“ oder „36“
 * (shared/vocab.ts): mit `property` im Objekt, sonst nur, wenn die Nummer im Workspace eindeutig ist.
 */
export async function assetId(x: Ctx, code: unknown, property?: unknown): Promise<string> {
  const c = s(code).trim();
  if (!c)
    throw new ToolError(
      'Element-Code fehlt, z. B. „FST-001“ oder „Tür 36“ mit property. Codes liefert search oder list(what: "assets").',
    );
  const cats = await x.categories();
  const ref = parseElementRef(
    c,
    cats.map((k) => ({ key: k.key, label: k.label, plural: k.plural, prefix: k.prefix })),
  );
  const prop = ref && lc(property) ? await resolveProperty(x, property) : null;
  try {
    return (
      (await x.api({
        method: "GET",
        path: `/assets/by-code/${enc(c)}${prop ? `?propertyId=${enc(prop.id)}` : ""}`,
      })) as { id: string }
    ).id;
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    // Plan v6 A1: „Tür 4“, aber Nr. 4 ist ein Feuerlöscher – nie still das falsche Element
    if (/^Nummer \d+ ist /.test(e.message))
      throw new ToolError(
        `${e.message} – „${c}“ passt nicht. Bitte Art und Nummer prüfen oder den Code nennen.`,
      );
  }
  if (ref) {
    // ohne Objekt: Nummer im ganzen Workspace – nur eindeutig verwendbar, Art muss passen
    const r = (await x.api({
      method: "GET",
      path: `/search?q=${enc(c)}${prop ? `&propertyId=${enc(prop.id)}` : ""}`,
    })) as { assets: Json[]; refHint?: string };
    const hits = r.assets.filter(
      (a) =>
        a.number === ref.number &&
        (!ref.category || a.category === ref.category),
    );
    if (!hits.length && r.refHint)
      throw new ToolError(
        `${r.refHint} – „${c}“ passt nicht. Bitte Art und Nummer prüfen oder den Code nennen.`,
      );
    if (hits.length === 1) return s(hits[0].id);
    if (hits.length > 1)
      throw new ToolError(
        `„${c}“ gibt es in mehreren Objekten: ${hits
          .slice(0, 8)
          .map((a) => `${s(a.code)} (${s(a.propertyName)})`)
          .join(", ")}. Bitte den Code nennen oder \`property\` angeben.`,
      );
  }
  throw new ToolError(
    `Kein Element „${c}“. Mit search nach Standort, Art, Nummer oder Code-Teil suchen.`,
  );
}

export interface PropertyRow {
  id: string;
  name: string;
  address: string;
  assets: number;
  overdue: number;
  soon: number;
  never: number;
  openDefects: number;
  nextWalkAt: number | null;
}
export interface BuildingRow {
  id: string;
  name: string;
  propertyId: string;
}

export function pickOne<T extends { id: string; name: string }>(
  rows: T[],
  q: unknown,
  what: string,
  hint: string,
): T {
  const v = lc(q);
  if (!v) throw new ToolError(`${what} fehlt. ${hint}`);
  const exact = rows.filter((r) => r.id === s(q) || lc(r.name) === v);
  if (exact.length === 1) return exact[0];
  const part = exact.length
    ? exact
    : rows.filter((r) => lc(r.name).includes(v));
  if (part.length === 1) return part[0];
  if (!part.length)
    throw new ToolError(`${what} „${s(q)}“ nicht gefunden. ${hint}`);
  throw new ToolError(
    `${what} „${s(q)}“ ist mehrdeutig: ${part
      .slice(0, 10)
      .map((r) => r.name)
      .join(", ")}. Bitte genauer angeben.`,
  );
}

export const properties = (x: Ctx) =>
  x.api({ method: "GET", path: "/properties" }) as Promise<PropertyRow[]>;
export async function resolveProperty(x: Ctx, q: unknown) {
  return pickOne(
    await properties(x),
    q,
    "Objekt",
    'Objekte liefert search(type: "properties").',
  );
}

/** Gebäude per Name oder ID; ohne Treffer auch per Objektname, wenn das Objekt genau ein Gebäude hat. */
export async function resolveBuilding(x: Ctx, q: unknown, propertyHint?: unknown) {
  const [bs, ps] = await Promise.all([
    x.api({ method: "GET", path: "/buildings" }) as Promise<BuildingRow[]>,
    properties(x),
  ]);
  const pName = new Map(ps.map((p) => [p.id, p.name]));
  if (!lc(q))
    throw new ToolError(
      'Gebäude fehlt (`building`), z. B. „Haupthaus“. Gebäude stehen in get(kind: "property").',
    );
  let pool = bs;
  if (propertyHint) {
    const p = pickOne(
      ps,
      propertyHint,
      "Objekt",
      'Objekte liefert search(type: "properties").',
    );
    pool = bs.filter((b) => b.propertyId === p.id);
  }
  const v = lc(q);
  const byName = pool.filter(
    (b) =>
      b.id === s(q) ||
      lc(b.name) === v ||
      lc(b.name).includes(v) ||
      `${lc(pName.get(b.propertyId))} ${lc(b.name)}`.includes(v),
  );
  if (byName.length === 1)
    return {
      ...byName[0],
      propertyName: pName.get(byName[0].propertyId) ?? "",
    };
  const exact = byName.filter((b) => lc(b.name) === v || b.id === s(q));
  if (exact.length === 1)
    return { ...exact[0], propertyName: pName.get(exact[0].propertyId) ?? "" };
  if (!byName.length) {
    const viaProp = ps.filter((p) => lc(p.name).includes(v));
    const only =
      viaProp.length === 1
        ? pool.filter((b) => b.propertyId === viaProp[0].id)
        : [];
    if (only.length === 1) return { ...only[0], propertyName: viaProp[0].name };
    if (only.length > 1)
      throw new ToolError(
        `Objekt „${viaProp[0].name}“ hat mehrere Gebäude: ${only.map((b) => b.name).join(", ")}. Bitte eines nennen.`,
      );
    throw new ToolError(
      `Gebäude „${s(q)}“ nicht gefunden. Gebäude stehen in get(kind: "property").`,
    );
  }
  throw new ToolError(
    `Gebäude „${s(q)}“ ist mehrdeutig: ${byName
      .slice(0, 10)
      .map((b) => `${b.name} (${pName.get(b.propertyId)})`)
      .join(", ")}. Bitte genauer angeben.`,
  );
}

/**
 * Gebäude ohne Angabe (v6 C2): hat das Objekt (bzw. ohne Objekt der ganze Zugriffsbereich) genau ein Gebäude, gilt
 * dieses – sonst Fehler mit Auswahl.
 */
export async function onlyBuilding(x: Ctx, propertyHint?: unknown) {
  const [bs, ps] = await Promise.all([
    x.api({ method: "GET", path: "/buildings" }) as Promise<BuildingRow[]>,
    properties(x),
  ]);
  const prop = lc(propertyHint)
    ? pickOne(ps, propertyHint, "Objekt", 'Objekte liefert search(type: "properties").')
    : null;
  const pool = prop ? bs.filter((b) => b.propertyId === prop.id) : bs;
  const pName = new Map(ps.map((p) => [p.id, p.name]));
  if (pool.length === 1)
    return { ...pool[0], propertyName: pName.get(pool[0].propertyId) ?? "" };
  if (!pool.length)
    throw new ToolError(
      prop
        ? `Objekt „${prop.name}“ hat noch kein Gebäude. Mit setup anlegen (oder in der App).`
        : "Kein Gebäude im Zugriffsbereich. Mit setup Objekt und Gebäude anlegen.",
    );
  throw new ToolError(
    `Welches Gebäude? ${prop ? `„${prop.name}“ hat` : "Es gibt"} mehrere: ${pool
      .slice(0, 10)
      .map((b) => (prop ? b.name : `${b.name} (${pName.get(b.propertyId)})`))
      .join(", ")}. Bitte \`building\` angeben.`,
  );
}

/** Verweis auf ein Bild für get_photo */
export const photoRef = (key: unknown) => (key ? `foto:${s(key)}` : null);
export const planRef = (id: unknown) => (id ? `plan:${s(id)}` : null);

// ---------- „Jetzt“-Liste ----------
/** Die „Jetzt“-Warteschlange der App (GET /now): je Zeile eine Aktion, nach Dringlichkeit. */
export async function nowQueue(x: Ctx, max = 12): Promise<Json[]> {
  const n = (await x.api({ method: "GET", path: "/now" })) as {
    items?: Json[];
  };
  return (n.items ?? []).slice(0, max);
}

// ---------- Darstellung ----------
export async function assetLine(x: Ctx, a: Json) {
  return compact({
    code: a.code,
    art: await catLabel(x, a.category),
    location: a.location,
    floor: a.floor,
    building: a.buildingName,
    property: a.propertyName,
    nextDue: day(a.nextDueAt) ?? "nie geprüft",
    last: a.lastResult
      ? `${day(a.lastInspectedAt)} ${RESULT[s(a.lastResult)] ?? a.lastResult}`
      : null,
    openDefects: Number(a.openDefects) || null,
  });
}
export const defectLine = (d: Json) =>
  compact({
    defectId: d.id,
    title: d.title,
    ...sevOut(d.severity),
    status: DEFECT_STATUS[s(d.status)] ?? "offen",
    at: d.code
      ? `${d.code}${d.location ? ` (${d.location})` : ""}`
      : "Objekt/Begehung",
    property: d.propertyName,
    since: day(d.createdAt),
    // „keine Aufgabe“ nach derselben Regel wie Autopilot und Bericht (v6 B3: wieder geöffnet → neue Aufgabe nötig)
    task:
      d.status === "open" && d.withoutTask
        ? "keine Aufgabe"
        : d.taskStatus
          ? TASK_STATUS[s(d.taskStatus)]
          : d.status === "open"
            ? "keine Aufgabe"
            : null,
    invalidReason: d.status === "invalid" ? d.invalidReason : null,
  });
export const DEFECT_STATUS: Record<string, string> = {
  open: "offen",
  resolved: "behoben",
  invalid: "ungültig",
};
export const taskLine = (t: Json, n = Date.now()) =>
  compact({
    taskId: t.id,
    title: t.title,
    status: TASK_STATUS[s(t.status)] ?? t.status,
    priority: PRIO[s(t.priority)] ?? t.priority,
    due: day(t.dueAt),
    overdue:
      (t.status === "open" || t.status === "in_progress") &&
      typeof t.dueAt === "number" &&
      t.dueAt < n
        ? true
        : null,
    assignee: t.assigneeName ?? t.subcontractorName ?? "niemand",
    element: t.assetCode,
    property: t.propertyName ?? t.buildingName,
  });

// ---------- Prüfung ausfüllen (inspect) ----------
export interface Draft {
  id: string;
  status: string;
  assetId: string;
  kinds: string[];
  kindLabels: string[];
  checkpoints: { id: string; label: string }[];
  answers: Record<string, Answer>;
  defects: Json[];
  maintenance: string[];
  notes: string;
  notInspectable: boolean;
  resultOverride: string | null;
  resultReason: string;
  resolvedDefects: string[];
  knownDefects: {
    id: string;
    checkpointId: string | null;
    title: string;
    note: string;
    measure: string;
    severity: Severity;
    createdAt: number;
  }[];
  photos: Json[];
  signerName: string;
  signature: string | null;
  readyAt: number | null;
  asset: { code: string; category: string; location: string };
  rawNotes?: RawNote[];
}

/**
 * Tür per Nummer und Typ (Plan v7 W): im Objekt finden (Nummer, auch alter Code mit dieser Zahl) oder anlegen –
 * feste Nummer, Standort „Raum <Nr.>“, Stammdaten aus dem Katalog-Typ. Unbekannter Typ: Tür mit Typ „unbekannt“,
 * allgemeine Checkliste, der genannte Typ wird Rohnotiz. Anlegen braucht wie capture das Recht „darf anlegen“.
 */
export async function announceAsset(
  x: Ctx,
  a: Json,
): Promise<{
  id: string;
  created: string | null;
  typeNote: string | null;
  general: boolean;
  rawNote: Json | null;
}> {
  const n = Number(a.number);
  if (!Number.isInteger(n) || n < 1 || n > 99999)
    throw new ToolError("`number` muss eine ganze Zahl von 1 bis 99999 sein (die Türnummer, z. B. 354).");
  if (!lc(a.property) && !lc(a.building))
    throw new ToolError(
      "Zu `number` gehört `property` (Objekt), z. B. {number: 354, type: \"SK32\", property: \"Hotel Seeblick\"}.",
    );
  const prop = lc(a.property) ? await resolveProperty(x, a.property) : null;
  const cats = await x.categories();
  const label = (k: string) => cats.find((c) => c.key === k)?.label ?? k;
  const typeText = s(a.type).trim();
  const catalog = (await x
    .api({ method: "GET", path: "/catalog" })
    .catch(() => ({ products: [] }))) as { products?: CatalogProduct[] };
  const products = catalog.products ?? [];
  const m = typeText ? matchProductType(typeText, products, "fire_door") : null;
  if (m && !m.product && m.candidates.length > 1)
    throw new ToolError(
      `Typ „${typeText}“ ist mehrdeutig: ${m.candidates.map((p) => productLabel(p)).join("; ")}. Bitte genauer nennen (Hersteller und Typ). Nichts angelegt.`,
    );
  const product = (m?.product ?? null) as CatalogProduct | null;
  const category = product?.category || "fire_door";
  // im Objekt suchen: alle Elemente mit dieser Nummer (Art muss passen, sonst Hinweis wie Plan v6 A1)
  const building = lc(a.building)
    ? await resolveBuilding(x, a.building, a.property)
    : null;
  const propertyId = prop?.id ?? building?.propertyId ?? "";
  const rows = (await x.api({
    method: "GET",
    path: `/assets?propertyId=${enc(propertyId)}`,
  })) as { id: string; code: string; number: number | null; category: string; model?: string }[];
  const hit = findAnnounced(n, rows, category, label);
  if (hit && "conflict" in hit)
    throw new ToolError(`${hit.conflict} – „Tür ${n}“ passt nicht. Bitte Nummer prüfen. Nichts angelegt.`);
  const unknownType = !!typeText && !product;
  const rawNote = unknownType
    ? {
        id: crypto.randomUUID().replace(/-/g, "").slice(0, 20),
        text: `Typ „${typeText}“ – nicht im Katalog`,
        at: Date.now(),
        source: "mcp",
        kind: "type",
      }
    : null;
  if (hit) {
    const cur = s((hit.asset as { model?: string }).model);
    const typeNote =
      product && cur && foldText(cur) !== foldText(product.model)
        ? `Am Element steht Typ „${cur}“, genannt wurde „${productLabel(product)}“ – Stammdaten bleiben; ändern mit update_asset.`
        : null;
    return { id: hit.asset.id, created: null, typeNote, general: false, rawNote };
  }
  const b = building ?? (await onlyBuilding(x, prop?.name ?? a.property));
  const cat = cats.find((c) => c.key === category);
  const body = announcedAssetBody(
    { number: n, location: s(a.location).trim() || `Raum ${n}` },
    product,
    cat?.attributes ?? [],
    category,
  );
  let created: { id: string; code: string };
  try {
    created = (await x.api({
      method: "POST",
      path: "/assets",
      body: { buildingId: b.id, ...body, floor: s(a.floor).trim() },
    })) as { id: string; code: string };
  } catch (e) {
    if (e instanceof ApiError && e.status === 403)
      throw new ToolError(
        "Neue Elemente anlegen darf diese Verbindung nicht (Recht „darf anlegen“ fehlt). Nichts angelegt.",
      );
    throw e;
  }
  return {
    id: created.id,
    created: `${created.code} angelegt (Nr. ${n}, ${body.location}${product ? `, ${productLabel(product)}` : ", Typ unbekannt – allgemeine Checkliste"})`,
    typeNote: unknownType
      ? `Typ „${typeText}“ steht nicht im Katalog – als Rohnotiz gespeichert; mit catalog anlegen und update_asset nachtragen.`
      : !typeText
        ? "Kein Typ genannt – Typ „unbekannt“, allgemeine Checkliste."
        : null,
    general: !product,
    rawNote,
  };
}

/** Kurzform der Stammdaten (nur gesetzte Felder) für Listen. */
export function attrsShort(cat: CategoryInfo | undefined, attrs: Json): string {
  return (cat?.attributes ?? [])
    .filter((f) => attrs[f.key] != null && attrs[f.key] !== "")
    .slice(0, 10)
    .map((f) => `${f.label}: ${attrs[f.key] === true ? "ja" : attrs[f.key] === false ? "nein" : s(attrs[f.key])}`)
    .join(", ");
}

/** Prüfpunkt aus Nummer („3“), ID („p3“), Bezeichnungsteil oder – als Rückfall – aus dem Text. */
export function findCheckpoint(
  cps: { id: string; label: string }[],
  ref: unknown,
  text = "",
): string | null {
  const r = s(ref).trim();
  if (r) {
    if (/^\d+$/.test(r)) return cps[Number(r) - 1]?.id ?? null;
    const byId = cps.find((c) => c.id === r);
    if (byId) return byId.id;
    const byLabel = cps.find((c) => lc(c.label).includes(lc(r)));
    if (byLabel) return byLabel.id;
    return matchCheckpoint(r, cps);
  }
  return text ? matchCheckpoint(text, cps) : null;
}

/** Grund, warum Punkte entfallen (für die Kurzfassung) */
/** Grund, warum Punkte entfallen (Plan v7: Anforderung, Ausstattung – shared/applies.ts) */
export const naReason = (cond: Parameters<typeof conditionReason>[0]) => conditionReason(cond);

/**
 * Prüfpunkte als Gruppen-Kurzfassung (Plan v6, C5) – zum Vorlesen statt 8–20 Punkten im Volltext. Dazu, was nach den
 * Stammdaten entfällt, und die Rückfragen bei fehlendem Stammdatum (A4). Mit `detail` zusätzlich der Volltext.
 */
export function checkpointBrief(
  cps: CheckpointInfo[],
  category: string,
  attrs: Json,
  detail = false,
) {
  const r = allOkAnswers(cps, {}, category, attrs);
  const groups = groupCheckpoints(cps);
  const reasons = new Set(
    r.na.map((id) => {
      const c = conditionOf(cps.find((k) => k.id === id)!, category)!;
      return naReason(c);
    }),
  );
  return compact({
    checkpoints:
      groups.length === 1
        ? `${cps.length} Prüfpunkte`
        : `${cps.length} Prüfpunkte in ${groups.length} Gruppen: ${groups.map((g) => `${g.label} (${g.items.length})`).join(", ")}`,
    notApplicable: r.na.length
      ? `${r.na.length} ${r.na.length === 1 ? "Punkt entfällt" : "Punkte entfallen"} (${[...reasons].join(", ")})`
      : null,
    askFirst: [...new Set(r.unknown.map((u) => u.question))],
    checkpointList: detail
      ? cps.map(
          (c, n) =>
            `${n + 1}. ${c.label}${r.na.includes(c.id) ? " (entfällt)" : r.unknown.some((u) => u.id === c.id) ? " (nur wenn zutreffend)" : ""}`,
        )
      : null,
  });
}

/** Prüfpunkte des nächsten fälligen Prüfplans eines Elements (Hauptprüfung, sonst der früheste). */
export function scheduleCheckpoints(cat: CategoryInfo | undefined, detail: Json) {
  const sched = (detail.schedules ?? {}) as Record<
    string,
    { enabled?: boolean; nextDueAt?: number | null }
  >;
  const key = Object.entries(sched)
    .filter(([, v]) => v?.enabled)
    .sort((p, q) => (p[1].nextDueAt ?? 0) - (q[1].nextDueAt ?? 0))[0]?.[0];
  return (
    cat?.schedulesEffective?.find((sc) => sc.key === key)?.checkpoints ??
    cat?.checkpoints ??
    []
  );
}

/** Stammdaten prüfen (Plan v6, D1) – Fehler als ToolError mit allen Feldern auf einmal. */
export function checkedFields(cat: CategoryInfo | undefined, input: Json) {
  const r = validateAttributes(
    (cat?.attributes ?? []).map((f) => ({ ...f })),
    input,
  );
  return r;
}
/** v6 E9: ein Satz für alles, was nur Admins in der App dürfen. */
export const ADMIN_ONLY = "Das können nur Admins in der App.";

export const NEW_STRUCTURE_NOTE =
  "neue Objekte und Gebäude anlegen darf dieser Zugang nicht – dafür braucht es einen Schreib-Schlüssel einer Admin- oder Inhaber-Person (oder in der App: Objekte → Neu).";
export const NEW_STRUCTURE_HINT = (what: string) =>
  `${what} konnte nicht angelegt werden: Neue Objekte und Gebäude legt nur ein Schreib-Schlüssel einer Admin- oder Inhaber-Person an (oder ein Admin in der App: Objekte → Neu). Danach setup erneut aufrufen – Elemente legt es dann an.`;

/**
 * Darf dieser Zugang neue Objekte/Gebäude anlegen (Befund #33)? Prüft ohne zu schreiben: Die Route prüft das
 * Recht vor dem Inhalt – ein leerer Name ergibt mit Recht 400, ohne Recht 403.
 */
export async function canCreateStructure(x: Ctx) {
  try {
    await x.api({ method: "POST", path: "/properties", body: { name: "" } });
    return true; // nicht erreichbar (leerer Name wird abgelehnt) – zur Sicherheit trotzdem „ja“
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return false;
    if (e instanceof ApiError && e.status === 400) return true;
    throw e;
  }
}

/** Wirksame Stufe des Autopilot-Schritts „Nachprüfen“ (off, wenn der Autopilot aus ist). */
export async function verifyMode(x: Ctx): Promise<string> {
  const steps = (await x.api({ method: "GET", path: "/automation" }).catch(() => [])) as Json[];
  return s(steps.find((v) => v.key === "verify_repairs")?.effectiveMode) || "off";
}

/** Fehlertext für das Modell: was schiefging und was stattdessen geht. */
export function errorText(e: unknown): string {
  if (e instanceof ToolError) return e.message;
  if (e instanceof ApiError) {
    if (e.status === 403)
      return `Keine Berechtigung: ${e.message}. Dieser Zugang darf das nicht (z. B. Schlüssel „Nur lesen“, kein Recht zum Anlegen oder Admin-Funktion). Schreiben geht mit einem Schlüssel „Lesen und schreiben“ (Prüfkompass → Einstellungen → KI verbinden). Admin-Funktionen: Das können nur Admins in der App.`;
    if (e.status === 404)
      return `${e.message} – nicht vorhanden oder außerhalb deines Zugriffsbereichs. Mit search oder list nachsehen.`;
    if (e.status === 409) return `${e.message}.`;
    if (e.status === 429) return `${e.message} (zu viele Anfragen).`;
    return e.message;
  }
  console.error("mcp tool", e);
  return "Interner Fehler – bitte später erneut versuchen.";
}

export function b64(buf: ArrayBuffer) {
  let out = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Werkzeug ausführen und als MCP-Ergebnis verpacken. */
export async function runTool(tool: Tool, args: Json, api: Api, raw: ApiRaw, origin?: string) {
  let cats: Promise<CategoryInfo[]> | null = null;
  const x: Ctx = {
    origin,
    api,
    raw,
    categories: () =>
      (cats ??= api({ method: "GET", path: "/categories" }) as Promise<
        CategoryInfo[]
      >),
  };
  try {
    const out = await tool.run(args ?? {}, x);
    if (typeof out === "string")
      return { content: [{ type: "text", text: out }], isError: false };
    if ("content" in out && Array.isArray(out.content))
      return { content: out.content, isError: false };
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      structuredContent: out,
      isError: false,
    };
  } catch (e) {
    return {
      content: [{ type: "text", text: `Fehler: ${errorText(e)}` }],
      isError: true,
    };
  }
}
