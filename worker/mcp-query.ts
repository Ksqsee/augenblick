import { RAW_SOURCE_LABEL, type RawNote } from "../shared/announce";
import { parseElementRef } from "../shared/vocab";
import {
  assetLine,
  attrsShort,
  catLabel,
  clamp,
  compact,
  day,
  dayTime,
  defectLine,
  enc,
  INSP_STATUS,
  inspStatus,
  int,
  Json,
  lc,
  nowQueue,
  obj,
  properties,
  resolveBuilding,
  resolveCategory,
  resolveProperty,
  RESULT,
  s,
  sev,
  SEVERITY,
  sevOut,
  str,
  taskLine,
  Tool,
  ToolError,
} from "./mcp-core";
import { dateArg, fmt, roleLabel, team as teamOf, walkthroughsDue } from "./mcp-help";

export const queryTools: Tool[] = [
  {
    name: "briefing",
    title: "Lagebild",
    description:
      "Die Lage in einem Aufruf – der beste Einstieg ins Gespräch („Was steht heute an?“). Ganz oben `attention`: kritische und hohe Befunde in Prüfungen, die zur Unterschrift bereitliegen (noch kein Mangel – erst mit der Unterschrift in der App). Dann Kennzahlen (überfällig, bald fällig, nie geprüft, offene Mängel, kritische Mängel getrennt nach offen und wartend auf Unterschrift, offene Aufgaben, fällige Begehungen), die „Jetzt“-Liste (höchstens 12 Dinge, die eine Entscheidung oder Handlung brauchen, dringendstes zuerst), wie viele Prüfungen auf die Unterschrift warten, und was der Autopilot seit `since` getan hat (Standard: letzte 7 Tage). Zeiten ohne Zone gelten in der Zeitzone des Workspaces. Nur lesend.",
    inputSchema: obj({
      since: str(
        "Autopilot-Protokoll ab diesem Zeitpunkt, z. B. das letzte Briefing: „2026-11-10“, „2026-11-10T07:30“ (Ortszeit des Workspaces) oder „gestern“",
      ),
    }),
    readOnly: true,
    run: async (a, x) => {
      const f = await fmt(x);
      const since =
        (await dateArg(x, a.since, "since", { allowPast: true, time: "start" })) ??
        Date.now() - 7 * 86_400_000;
      const [dash, now, log, ready, findings, walks, dictation] = await Promise.all([
        x.api({ method: "GET", path: "/dashboard" }) as Promise<{
          counts: Json;
          tasks: Json[];
        }>,
        nowQueue(x),
        x.api({ method: "GET", path: "/automation/log?limit=200" }) as Promise<
          Json[]
        >,
        x
          .api({ method: "GET", path: "/inspections?status=ready" })
          .catch(() => []) as Promise<Json[]>,
        x
          .api({ method: "GET", path: "/inspections/pending-findings" })
          .catch(() => []) as Promise<Json[]>,
        walkthroughsDue(x),
        x
          .api({ method: "GET", path: "/inspections/raw-notes" })
          .catch(() => []) as Promise<Json[]>,
      ]);
      const c = dash.counts;
      const entries = log.filter((e) => Number(e.at) >= since);
      const critWaiting = findings.filter((d) => d.severity === "critical").length;
      const highWaiting = findings.length - critWaiting;
      return {
        asOf: f.dayTime(Date.now()),
        ...(findings.length
          ? {
              attention: {
                text: `${findings.length === 1 ? `Ein ${critWaiting ? "kritischer" : "hoher"} Befund wartet` : `${findings.length} ${critWaiting ? (highWaiting ? "kritische/hohe" : "kritische") : "hohe"} Befunde warten`} auf Unterschrift – bis dahin ist es kein Mangel und hat keine Aufgabe.`,
                criticalWaitingForSignature: critWaiting,
                highWaitingForSignature: highWaiting,
                findings: findings.slice(0, 20).map((d) =>
                  compact({
                    element: `${s(d.code)}${d.location ? ` (${s(d.location)})` : ""}`,
                    property: d.propertyName,
                    finding: d.title,
                    severity: d.severity,
                    severityLabel: sev(d.severity),
                    readyBy: d.inspector,
                    readySince: f.dayTime(d.readyAt),
                    inspectionId: d.inspectionId,
                  }),
                ),
                hint: "In der App: Objekt → Prüfungen unterschreiben (nur die prüfende Person).",
              },
            }
          : {}),
        counts: compact({
          properties: c.properties,
          elements: c.assets,
          overdue: c.overdue,
          dueWithin30Days: c.soon,
          neverInspected: c.never,
          notInspectable: c.notInspectable,
          openDefects:
            Number(c.openDefects ?? 0) + Number(c.openWalkDefects ?? 0),
          criticalDefects: {
            open: Number(c.criticalDefects ?? 0),
            waitingForSignature: critWaiting,
          },
          inspectionsLast30Days: c.inspections30d,
          drafts: c.drafts,
          walkthroughsDue: walks.length || null,
        }),
        readyToSign: ready.length
          ? `${ready.length} ${ready.length === 1 ? "Prüfung wartet" : "Prüfungen warten"} in der App auf die Unterschrift`
          : 0,
        // Plan v7 W: Rohdiktat (Tastatur-Diktat ohne Netz, Ansagen) wartet auf Auswertung durch Claude
        ...(dictation.length
          ? {
              dictation: {
                text: `${dictation.length} ${dictation.length === 1 ? "Prüfung mit unausgewertetem Diktat" : "Prüfungen mit unausgewertetem Diktat"}`,
                inspections: dictation.length,
                notes: dictation.reduce((n, r) => n + (Number(r.pending) || 0), 0),
                hint: 'Lesen mit list(what: "raw_notes"), auswerten mit inspect (inspection, Befunde, evaluated: true).',
              },
            }
          : {}),
        now,
        autopilot: {
          since: f.dayTime(since),
          entries: entries
            .slice(0, 30)
            .map((e) =>
              compact({
                id: e.id,
                at: f.dayTime(e.at),
                step: e.title,
                summary: e.summary,
                undone: e.undoneAt ? true : null,
                undoable: !!e.undoable,
              }),
            ),
          ...(entries.length > 30 ? { more: entries.length - 30 } : {}),
        },
      };
    },
  },
  {
    name: "search",
    title: "Suchen",
    description:
      'Suche über Elemente, Objekte, Gebäude, Mängel und Aufgaben (Code, Standort, Hersteller, Etikett, Titel). Ohne `query` und mit `type: "properties"` alle Objekte mit Prüfstatus; mit `type: "categories"` alle Elementarten mit Norm, Intervall und Prüfpunkten. Filter: `status` (Mängel/Aufgaben), `category` (Art, z. B. „Feuerlöscher“ oder extinguisher), `property` (Objektname). Beispiele: {query: "Treppenhaus Nord"}, {query: "Dichtung", type: "defects"}, {type: "properties"}.',
    inputSchema: obj({
      query: str(
        "Suchbegriff (mind. 2 Zeichen), z. B. „FST-7K“, „Keller“, „Hansen“",
      ),
      type: str("Worin suchen (Standard all)", {
        enum: [
          "all",
          "assets",
          "properties",
          "buildings",
          "defects",
          "tasks",
          "categories",
        ],
      }),
      status: str(
        "Mängel: open|resolved|all, Aufgaben: open|in_progress|done|cancelled|all (Standard: offen)",
        {
          enum: ["open", "in_progress", "resolved", "done", "cancelled", "all"],
        },
      ),
      category: str("Elementart (Schlüssel oder Bezeichnung)"),
      property: str("nur in diesem Objekt (Name)"),
    }),
    readOnly: true,
    run: async (a, x) => {
      const type = s(a.type) || "all";
      const q = lc(a.query);
      if (type === "categories") {
        const cats = await x.categories();
        return {
          categories: cats
            .filter((c) => !q || lc(c.label).includes(q) || c.key.includes(q))
            .map((c) =>
              compact({
                key: c.key,
                label: c.label,
                norm: c.norm,
                everyMonths: c.intervalMonths,
                checkpoints: c.checkpoints.length,
                fields: c.attributes.map((f) => f.key).join(", "),
              }),
            ),
        };
      }
      const prop = a.property ? await resolveProperty(x, a.property) : null;
      const cat = a.category ? await resolveCategory(x, a.category) : null;
      if (type === "properties" && q.length < 2) {
        return {
          properties: (await properties(x)).map((p) =>
            compact({
              name: p.name,
              address: p.address,
              elements: p.assets,
              overdue: p.overdue,
              dueSoon: p.soon,
              neverInspected: p.never,
              openDefects: p.openDefects,
              nextWalkthrough: day(p.nextWalkAt),
            }),
          ),
        };
      }
      if (q.length < 2 && !cat && !prop)
        throw new ToolError(
          'Suchbegriff mit mindestens 2 Zeichen angeben – oder Filter `category`/`property`, oder type "properties"/"categories" für Übersichten.',
        );
      const out: Json = {};
      const want = (t: string) => type === "all" || type === t;
      // „Tür 36“ im Objekt: Nummern-Suche auch mit property (Plan v6, A1: Art muss passen)
      const isRef =
        q.length >= 1 &&
        !!parseElementRef(
          q,
          (await x.categories()).map((k) => ({
            key: k.key,
            label: k.label,
            plural: k.plural,
            prefix: k.prefix,
          })),
        );
      if (want("assets") || want("properties") || want("buildings")) {
        if (q.length >= 2 && !cat && (!prop || isRef)) {
          const r = (await x.api({
            method: "GET",
            path: `/search?q=${enc(q)}${prop ? `&propertyId=${enc(prop.id)}` : ""}`,
          })) as {
            properties: Json[];
            buildings: Json[];
            assets: Json[];
            refHint?: string;
          };
          if (prop) r.assets = r.assets.filter((e) => e.propertyName === prop.name);
          // „Tür 4“, aber Nr. 4 ist ein Feuerlöscher: Hinweis statt still eines anderen Elements
          if (r.refHint) out.hint = r.refHint;
          if (want("properties") && r.properties.length)
            out.properties = r.properties.map((p) =>
              compact({ name: p.name, address: p.address }),
            );
          if (want("buildings") && r.buildings.length)
            out.buildings = r.buildings.map((b) => ({
              name: b.name,
              property: b.propertyName,
            }));
          if (want("assets") && r.assets.length)
            out.assets = await Promise.all(
              r.assets.map((e) =>
                assetLine(x, {
                  ...e,
                  propertyName: e.propertyName,
                  buildingName: e.buildingName,
                }),
              ),
            );
        } else if (want("assets")) {
          const qs = new URLSearchParams();
          if (q.length >= 2) qs.set("q", q);
          if (cat) qs.set("category", cat.key);
          if (prop) qs.set("propertyId", prop.id);
          const rows = (await x.api({
            method: "GET",
            path: `/assets?${qs}`,
          })) as Json[];
          out.assets = await Promise.all(
            rows.slice(0, 50).map((e) => assetLine(x, e)),
          );
          if (rows.length > 50) out.moreAssets = rows.length - 50;
        }
      }
      if (want("defects")) {
        const st = ["resolved", "all"].includes(s(a.status))
          ? s(a.status)
          : "open";
        const rows = (
          (await x.api({
            method: "GET",
            path: `/defects?status=${st}`,
          })) as Json[]
        ).filter(
          (d) =>
            (!q ||
              `${lc(d.title)} ${lc(d.note)} ${lc(d.code)} ${lc(d.location)}`.includes(
                q,
              )) &&
            (!prop || d.propertyId === prop.id) &&
            (!cat || d.category === cat.key),
        );
        if (rows.length || type === "defects")
          out.defects = rows.slice(0, 30).map(defectLine);
        if (rows.length > 30) out.moreDefects = rows.length - 30;
      }
      if (want("tasks")) {
        const st = s(a.status);
        const rows = (
          (await x.api({ method: "GET", path: "/tasks" })) as Json[]
        ).filter(
          (t) =>
            (st === "all"
              ? true
              : ["open", "in_progress", "done", "cancelled"].includes(st)
                ? t.status === st
                : t.status === "open" || t.status === "in_progress") &&
            (!q ||
              `${lc(t.title)} ${lc(t.description)} ${lc(t.assetCode)}`.includes(
                q,
              )) &&
            (!prop || t.propertyId === prop.id),
        );
        if (rows.length || type === "tasks")
          out.tasks = rows.slice(0, 30).map((t) => taskLine(t));
        if (rows.length > 30) out.moreTasks = rows.length - 30;
      }
      if (!Object.keys(out).length)
        return {
          found: 0,
          hint: 'Nichts gefunden. Kürzeren Begriff oder Code-Teil versuchen, oder list(what: "assets", due: "overdue").',
        };
      return out;
    },
  },
  {
    name: "list",
    title: "Auflisten",
    description:
      'Listen mit Filtern. `what`: assets (Elemente mit Fälligkeit), defects (Mängel), tasks (Aufgaben), inspections (Prüfungen; status "ready" = wartet auf Unterschrift), walkthroughs (Begehungen), raw_notes (Prüfungen mit noch nicht ausgewertetem Rohdiktat: je Prüfung Element, Stammdaten-Kurzform, die Rohtexte mit noteId und die bisherige Zuordnung durch den Regel-Parser – auswerten mit inspect {inspection, …, evaluated: true}; `status: "all"` zeigt auch schon ausgewertete). Filter je nach Liste: `due` (assets: overdue|soon|never|defects|new|not_inspectable), `status`, `severity`, `category`, `property`, `building`, `from`/`to` (ISO, für inspections), `limit` (Standard 50). Beispiele: {what: "assets", due: "overdue", property: "Rathaus"}, {what: "defects", severity: "critical"}, {what: "tasks", status: "open"}.',
    inputSchema: obj(
      {
        what: str("Welche Liste", {
          enum: ["assets", "defects", "tasks", "inspections", "walkthroughs", "raw_notes"],
        }),
        due: str(
          "nur Elemente: overdue = überfällig, soon = in 30 Tagen fällig, never = nie geprüft, defects = mit offenen Mängeln, new = in 30 Tagen angelegt, not_inspectable = zuletzt nicht prüfbar",
          {
            enum: [
              "overdue",
              "soon",
              "never",
              "defects",
              "new",
              "not_inspectable",
            ],
          },
        ),
        status: str(
          "Mängel: open|resolved|invalid|all (invalid = ungültig: Duplikat/Fehleintrag); Aufgaben: open|in_progress|done|cancelled|active|all (Standard active = offen + in Arbeit); Prüfungen: submitted|draft|ready",
          {
            enum: [
              "open",
              "resolved",
              "invalid",
              "all",
              "in_progress",
              "done",
              "cancelled",
              "active",
              "submitted",
              "draft",
              "ready",
            ],
          },
        ),
        severity: SEVERITY,
        category: str("Elementart (Schlüssel oder Bezeichnung)"),
        property: str("Objektname"),
        building: str("Gebäudename (nur Elemente)"),
        from: str("ab Datum (nur inspections): ISO wie „2026-11-01“ (Ortszeit des Workspaces), „01.11.“ oder relativ wie „gestern“"),
        to: str("bis Datum einschließlich, nur inspections"),
        limit: int("höchstens so viele Einträge (Standard 50)", 1, 200),
      },
      ["what"],
    ),
    readOnly: true,
    run: async (a, x) => {
      const limit = clamp(a.limit, 1, 200, 50);
      const prop = a.property ? await resolveProperty(x, a.property) : null;
      const cat = a.category ? await resolveCategory(x, a.category) : null;
      const cut = (rows: Json[], key: string) => ({
        total: rows.length,
        [key]: rows.slice(0, limit),
        ...(rows.length > limit
          ? {
              hint: `${rows.length - limit} weitere – Filter oder limit nutzen`,
            }
          : {}),
      });
      switch (a.what) {
        case "assets": {
          const b = a.building
            ? await resolveBuilding(x, a.building, a.property)
            : null;
          const qs = new URLSearchParams();
          if (a.due) qs.set("due", s(a.due));
          if (cat) qs.set("category", cat.key);
          if (prop) qs.set("propertyId", prop.id);
          if (b) qs.set("buildingId", b.id);
          const rows = (await x.api({
            method: "GET",
            path: `/assets?${qs}`,
          })) as Json[];
          return cut(
            await Promise.all(
              rows.slice(0, limit).map((r) => assetLine(x, r)),
            ).then((l) => [...l, ...rows.slice(limit)] as Json[]),
            "assets",
          );
        }
        case "defects": {
          const st = ["resolved", "invalid", "all"].includes(s(a.status))
            ? s(a.status)
            : "open";
          const rows = (
            (await x.api({
              method: "GET",
              path: `/defects?status=${st}`,
            })) as Json[]
          ).filter(
            (d) =>
              (!prop || d.propertyId === prop.id) &&
              (!a.severity || d.severity === a.severity) &&
              (!cat || d.category === cat.key),
          );
          return cut(rows.map(defectLine), "defects");
        }
        case "tasks": {
          const st = s(a.status) || "active";
          const rows = (
            (await x.api({ method: "GET", path: "/tasks" })) as Json[]
          ).filter(
            (t) =>
              (st === "all"
                ? true
                : st === "active"
                  ? t.status === "open" || t.status === "in_progress"
                  : t.status === st) &&
              (!prop || t.propertyId === prop.id),
          );
          return cut(
            rows.map((t) => taskLine(t)),
            "tasks",
          );
        }
        case "inspections": {
          const qs = new URLSearchParams();
          if (["submitted", "draft", "ready"].includes(s(a.status)))
            qs.set("status", s(a.status));
          if (prop) qs.set("propertyId", prop.id);
          if (cat) qs.set("category", cat.key);
          const from = await dateArg(x, a.from, "from", { allowPast: true, time: "start" });
          const to = await dateArg(x, a.to, "to", { allowPast: true, time: "end" });
          if (from) qs.set("from", String(from));
          if (to) qs.set("to", String(to));
          // Plan v6 E7: „draft“ nur Entwürfe, bereitgelegte haben den eigenen Status „ready“
          const rows = (
            (await x.api({
              method: "GET",
              path: `/inspections?${qs}`,
            })) as Json[]
          ).filter((i) => s(a.status) !== "draft" || !i.readyAt);
          return cut(
            await Promise.all(
              rows.map(async (i) =>
                compact({
                  inspectionId: i.id,
                  element: `${s(i.code)}${i.location ? ` (${i.location})` : ""}`,
                  art: await catLabel(x, i.category),
                  property: i.propertyName,
                  date: day(i.inspectedAt ?? i.createdAt),
                  status: inspStatus(i),
                  statusLabel: INSP_STATUS[inspStatus(i)],
                  result: i.result ? RESULT[s(i.result)] : null,
                  followUp: i.purpose === "follow_up" ? true : null,
                  inspector: i.inspector,
                }),
              ),
            ),
            "inspections",
          );
        }
        case "raw_notes": {
          const qs = new URLSearchParams();
          if (prop) qs.set("propertyId", prop.id);
          if (s(a.status) === "all") qs.set("all", "1");
          const rows = (await x.api({
            method: "GET",
            path: `/inspections/raw-notes?${qs}`,
          })) as Json[];
          const cats = await x.categories();
          const AN: Record<string, string> = { ok: "i. O.", defect: "Mangel", na: "entfällt" };
          return cut(
            rows.map((r) => {
              const cat = cats.find((c) => c.key === r.category);
              const cps = (r.checkpoints ?? []) as { id: string; label: string }[];
              const answers = (r.answers ?? {}) as Record<string, string>;
              const cpName = (id: unknown) => {
                const i = cps.findIndex((c) => c.id === id);
                return i >= 0 ? `${i + 1}. ${cps[i].label}` : null;
              };
              const counts = Object.values(answers).reduce<Record<string, number>>((m, v) => ((m[v] = (m[v] ?? 0) + 1), m), {});
              return compact({
                inspectionId: r.id,
                element: `${s(r.code)}${r.number != null ? ` (Nr. ${s(r.number)})` : ""}${r.location ? `, ${s(r.location)}` : ""}`,
                art: cat?.label ?? s(r.category),
                property: r.propertyName,
                type: [s(r.manufacturer), s(r.model)].filter(Boolean).join(" ") || null,
                data: attrsShort(cat, (r.attributes ?? {}) as Json) || null,
                status: r.status === "submitted" ? "submitted" : r.readyAt ? "ready" : "draft",
                statusLabel:
                  r.status === "submitted"
                    ? "abgeschlossen (unterschrieben) – nur noch als ausgewertet markieren"
                    : r.readyAt
                      ? "bereit zur Unterschrift"
                      : "Entwurf",
                date: day(r.inspectedAt ?? r.createdAt),
                inspector: r.inspector,
                rawNotes: ((r.rawNotes ?? []) as RawNote[])
                  .filter((nt) => s(a.status) === "all" || !nt.evaluated)
                  .map((nt) =>
                    compact({
                      noteId: nt.id,
                      text: nt.text,
                      at: dayTime(nt.at),
                      source: RAW_SOURCE_LABEL[nt.source] ?? nt.source,
                      kind: nt.kind === "announce" ? "Ansage" : nt.kind === "type" ? "Typ (nicht im Katalog)" : nt.kind === "finding" ? "Befund" : null,
                      parser: nt.summary ?? null,
                      critical: nt.critical ? "kritisches Wort erkannt" : null,
                      evaluated: nt.evaluated ? true : null,
                    }),
                  ),
                current: compact({
                  answers: Object.entries(counts)
                    .map(([k, v]) => `${v} ${AN[k] ?? k}`)
                    .join(", ") || "noch nichts bewertet",
                  open: cps.length - Object.keys(answers).length || null,
                  defects: ((r.defects ?? []) as Json[]).map((d) =>
                    compact({
                      title: d.title,
                      ...sevOut(d.severity),
                      checkpoint: cpName(d.checkpointId) ?? "ohne Prüfpunkt",
                      known: d.known ? "bekannter Mangel" : null,
                    }),
                  ),
                }),
              });
            }),
            "inspections",
          );
        }
        case "walkthroughs": {
          const rows = (
            (await x.api({ method: "GET", path: "/walkthroughs" })) as Json[]
          ).filter((w) => !prop || w.propertyId === prop.id);
          // v6 E4: fällige Begehungen aus derselben Quelle wie briefing.counts.walkthroughsDue
          const due = (await walkthroughsDue(x)).filter(
            (w) => !prop || w.propertyId === prop.id,
          );
          const dueList = due.map((w) =>
            compact({
              property: w.property,
              nextDue: day(w.nextDue) ?? "noch keine Begehung",
              overdue: w.overdue || null,
            }),
          );
          return {
            due: { total: due.length, properties: dueList },
            ...cut(
            rows.map((w) =>
              compact({
                walkthroughId: w.id,
                property: w.propertyName,
                building: w.buildingName,
                date: day(w.inspectedAt ?? w.createdAt),
                status: w.status === "draft" ? "Entwurf" : "abgeschlossen",
                result: w.result,
                openFindings: Number(w.openDefects) || null,
                nextDue: day(w.nextDueAt),
                inspector: w.inspector,
              }),
            ),
            "walkthroughs",
            ),
          };
        }
        default:
          throw new ToolError(
            "`what` muss assets, defects, tasks, inspections, walkthroughs oder raw_notes sein.",
          );
      }
    },
  },
  {
    name: "team",
    title: "Team",
    description:
      "Wer im Workspace Aufgaben übernehmen kann: Mitglieder mit Rolle (Inhaber, Admin, Prüfer, Lesezugriff) und E-Mail, dazu Partner (Subunternehmer, Firma und Gewerk), und wer „ich“ bin. Zuständige gibst du in capture und update_tasks per Name, E-Mail, „ich“ oder Partner-Firma an – aufgelöst über genau diese Liste. Nur lesend.",
    inputSchema: obj({
      query: str("nur Personen/Partner, deren Name, E-Mail oder Firma das enthält"),
    }),
    readOnly: true,
    run: async (a, x) => {
      const t = await teamOf(x);
      const q = lc(a.query);
      const hit = (...v: unknown[]) => !q || v.some((y) => lc(y).includes(q));
      const me = t.members.find((m) => m.id === t.me);
      return compact({
        me: me ? `${me.name} (${roleLabel(me.role)})` : null,
        members: t.members
          .filter((m) => hit(m.name, m.email))
          .map((m) =>
            compact({
              name: m.name,
              email: m.email,
              role: roleLabel(m.role),
              takesTasks: m.canTakeTasks ? null : "nein (nur Lesezugriff)",
              limitedTo: m.scoped ? "einzelne Objekte/Gebäude" : null,
            }),
          ),
        partners: t.partners
          .filter((p) => hit(p.company, p.contactName, p.trade))
          .map((p) =>
            compact({ company: p.company, contact: p.contactName, trade: p.trade }),
          ),
        hint: 'Zuweisen: update_tasks(assignee: "Name", "E-Mail", "ich" oder Partner-Firma).',
      });
    },
  },
];
