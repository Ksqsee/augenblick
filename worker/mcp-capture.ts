import { SEVERITIES, type Severity } from "../shared/catalog";
import { dayIn } from "../shared/dates";
import { suggestMeasure, suggestSeverity } from "../shared/smart";
import { type CatalogDefect } from "../shared/vocab";
import {
  ApiError,
  arr,
  assetId,
  bool,
  clamp,
  compact,
  day,
  enc,
  errorText,
  int,
  Json,
  lc,
  list,
  obj,
  onlyBuilding,
  resolveBuilding,
  resolveCategory,
  resolveProperty,
  s,
  sev,
  SEVERITY,
  str,
  Tool,
  ToolError,
} from "./mcp-core";
import { dateArg, resolvePerson, tzOf } from "./mcp-help";

export const captureTools: Tool[] = [
  {
    name: "capture",
    title: "Erfassen",
    description:
      'Mehrere Einträge auf einmal anlegen – genau so, wie jemand sie diktiert. Je Eintrag `kind`: defect (Mangel: title, severity, measure, note), task (Aufgabe: title, note, priority, due), note (Notiz, wird als Aufgabe mit niedriger Priorität gespeichert), asset (neue Elemente: category, building, floor, location, count – z. B. „5 Feuerlöscher EG Flur“). Ort: `asset` (Element-Code) je Eintrag oder als Vorgabe für alle; sonst `property` (Objektname). Ähnliche offene Mängel werden NICHT doppelt angelegt, sondern unter `skipped` gemeldet – nach Rückfrage mit `force: true` erneut senden. Schwere Mängel bekommen je nach Autopilot automatisch eine Aufgabe. Neue Elemente brauchen das Recht „darf anlegen“. Beispiel: {asset: "FST-7K2M", items: [{kind: "defect", title: "Obentürschließer zieht nicht zu", severity: "medium", measure: "Schließer einstellen"}, {kind: "task", title: "Hausmeister informieren", due: "2026-11-20"}]}.',
    inputSchema: obj(
      {
        asset: str(
          "Vorgabe-Element für alle Einträge (Code), z. B. „FST-7K2M“",
        ),
        property: str("Vorgabe-Objekt (Name), wenn kein Element passt"),
        force: bool(
          "auch anlegen, wenn ein ähnlicher Mangel schon offen ist (erst nach Rückfrage)",
        ),
        items: arr(
          obj(
            {
              kind: str("Art des Eintrags", {
                enum: ["defect", "task", "note", "asset"],
              }),
              title: str("Kurzer, sachlicher Titel (bei asset optional)"),
              note: str("Details"),
              severity: SEVERITY,
              measure: str(
                "Maßnahme zur Behebung (Mangel), z. B. „Dichtung erneuern“",
              ),
              priority: str("Aufgabe: Priorität", {
                enum: ["low", "medium", "high"],
              }),
              due: str(
                "Aufgabe: Frist – ISO „2026-11-20“, „20.11.“ oder relativ: heute, morgen, übermorgen, Freitag, nächste Woche, in 3 Tagen, Ende des Monats (Zeitzone des Workspaces). Ungültige Daten (30.02.) werden abgelehnt.",
              ),
              allowPast: bool(
                "Aufgabe: Frist in der Vergangenheit ausdrücklich erlauben (sonst Fehler)",
              ),
              assignee: str(
                "Aufgabe: zuständig – Name, E-Mail, „ich“ oder Partner (Firma); siehe team",
              ),
              asset: str(
                "Element-Code für diesen Eintrag – oder Nummer wie „Tür 36“ (mit `property`)",
              ),
              property: str("Objekt (Name) für diesen Eintrag"),
              category: str(
                "asset: Elementart (Schlüssel oder Bezeichnung, z. B. „Feuerlöscher“)",
              ),
              building: str(
                "asset: Gebäude (Name) – entfällt, wenn das Objekt nur ein Gebäude hat",
              ),
              floor: str("asset: Etage, z. B. „EG“, „1. OG“"),
              location: str("asset: Standort, z. B. „Flur vor Raum 1.04“"),
              count: int("asset: Anzahl gleicher Elemente", 1, 50),
            },
            ["kind"],
          ),
          "Einträge in Diktat-Reihenfolge",
        ),
      },
      ["items"],
    ),
    readOnly: false,
    run: async (a, x) => {
      const items = list(a.items);
      if (!items.length)
        throw new ToolError(
          '`items` ist leer. Beispiel: {items: [{kind: "defect", title: "…", severity: "medium"}], asset: "FST-7K2M"}',
        );
      if (items.length > 50)
        throw new ToolError(
          "Höchstens 50 Einträge je Aufruf – bitte aufteilen.",
        );
      const created: string[] = [];
      const skipped: Json[] = [];
      const failed: Json[] = [];
      let autoTasks = 0;
      const assetCache = new Map<
        string,
        Promise<{ id: string; propertyId: string }>
      >();
      // Katalog des Workspaces für Schwere/Maßnahme-Vorschläge (einmal je Aufruf)
      let vocab: Promise<{ defects: CatalogDefect[] }> | null = null;
      const catalogDefects = async () =>
        (
          await (vocab ??= x
            .api({ method: "GET", path: "/catalog" })
            .then((r) => r as { defects: CatalogDefect[] })
            .catch(() => ({ defects: [] })))
        ).defects;
      const assetOf = (code: string, property?: unknown) => {
        const key = `${code}|${s(property)}`;
        if (!assetCache.has(key))
          assetCache.set(
            key,
            assetId(x, code, property).then(async (id) => ({
              id,
              propertyId: s(
                (
                  (await x.api({
                    method: "GET",
                    path: `/assets/${enc(id)}`,
                  })) as Json
                ).propertyId,
              ),
            })),
          );
        return assetCache.get(key)!;
      };
      for (const [n, it] of items.entries()) {
        const label = `${n + 1}. ${s(it.title) || s(it.category) || it.kind}`;
        try {
          if (it.kind === "asset") {
            const cat = await resolveCategory(x, it.category ?? it.title);
            const b = lc(it.building)
              ? await resolveBuilding(x, it.building, it.property ?? a.property)
              : await onlyBuilding(x, it.property ?? a.property);
            const count = clamp(it.count, 1, 50, 1);
            const codes: string[] = [];
            for (let i = 0; i < count; i++) {
              const r = (await x.api({
                method: "POST",
                path: "/assets",
                body: {
                  buildingId: b.id,
                  category: cat.key,
                  floor: s(it.floor),
                  location: s(it.location),
                  attributes: {},
                },
              })) as { code: string };
              codes.push(r.code);
            }
            created.push(
              `${count} × ${cat.label} in ${b.name}${it.floor ? `, ${s(it.floor)}` : ""}${it.location ? `, ${s(it.location)}` : ""}: ${codes.join(", ")}`,
            );
            continue;
          }
          const title = s(it.title).trim();
          if (!title) throw new ToolError("Titel fehlt");
          const code = s(it.asset ?? (it.property ? "" : a.asset)).trim();
          const asset = code
            ? await assetOf(code, it.property ?? a.property)
            : null;
          const prop = asset
            ? null
            : it.property || a.property
              ? await resolveProperty(x, it.property ?? a.property)
              : null;
          if (it.kind === "defect") {
            if (!asset && !prop)
              throw new ToolError(
                "Wo? `asset` (Code) oder `property` (Objekt) angeben",
              );
            const severity = SEVERITIES[it.severity as Severity]
              ? s(it.severity)
              : suggestSeverity(
                  `${title} ${s(it.note)}`,
                  await catalogDefects(),
                );
            const body = {
              assetId: asset?.id ?? null,
              propertyId: asset?.propertyId ?? prop?.id ?? null,
              title,
              note: s(it.note),
              measure:
                s(it.measure) || suggestMeasure(title, await catalogDefects()),
              severity,
              force: !!a.force,
            };
            try {
              const r = (await x.api({
                method: "POST",
                path: "/defects",
                body,
              })) as { taskCreated?: boolean };
              if (r.taskCreated) autoTasks++;
              created.push(
                `Mangel „${title}“ (${sev(severity)})${code ? ` an ${code}` : prop ? ` in ${prop.name}` : ""}`,
              );
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) {
                const dup = (e.body as { duplicate?: Json })?.duplicate;
                skipped.push(
                  compact({
                    item: label,
                    reason: dup?.inDraft
                      ? dup.ready
                        ? "steht schon als Befund in einer Prüfung, die auf die Unterschrift wartet"
                        : "steht schon als Befund in einer angefangenen Prüfung"
                      : "ähnlicher Mangel schon offen",
                    existing: dup?.title,
                    existingDefectId: dup?.id,
                    inspectionId: dup?.inspectionId,
                    sameAs: dup?.via ? `beides „${s(dup.via)}“ (Katalog)` : null,
                    since: day(dup?.createdAt),
                  }),
                );
              } else throw e;
            }
          } else {
            // v6 A6/C1: Frist streng prüfen (30.02. → Fehler), relativ in der Zeitzone des Workspaces
            const due = await dateArg(x, it.due, "due", {
              allowPast: it.allowPast === true,
            });
            const who = lc(it.assignee)
              ? await resolvePerson(x, it.assignee)
              : null;
            await x.api({
              method: "POST",
              path: "/tasks",
              body: {
                title: it.kind === "note" ? `Notiz: ${title}` : title,
                description: s(it.note),
                priority:
                  it.kind === "note"
                    ? "low"
                    : ["low", "medium", "high"].includes(s(it.priority))
                      ? it.priority
                      : "medium",
                dueAt: due ?? null,
                assetId: asset?.id ?? null,
                // v6 B5: Objekt vom Element erben (Liste, Filter und Bericht finden die Aufgabe)
                propertyId: asset?.propertyId || prop?.id || null,
                assigneeId: who?.kind === "member" ? who.id : null,
                subcontractorId: who?.kind === "partner" ? who.id : null,
              },
            });
            created.push(
              `${it.kind === "note" ? "Notiz" : "Aufgabe"} „${title}“${code ? ` zu ${code}` : prop ? ` in ${prop.name}` : ""}${due ? `, fällig ${dayIn(due, await tzOf(x))}` : ""}${who ? `, an ${who.name}` : ""}`,
            );
          }
        } catch (e) {
          failed.push({ item: label, error: errorText(e) });
        }
      }
      const out = compact({
        created,
        autoTasks: autoTasks
          ? `Für ${autoTasks} schwere ${autoTasks === 1 ? "Mangel" : "Mängel"} hat der Autopilot eine Aufgabe angelegt.`
          : null,
        skipped,
        failed,
        hint: skipped.length
          ? "Übersprungene nur nach Rückfrage mit force: true erneut senden."
          : null,
      });
      if (!created.length && failed.length && !skipped.length)
        throw new ToolError(
          `Nichts angelegt. ${failed.map((f) => `${s(f.item)}: ${s(f.error)}`).join(" | ")}`,
        );
      return out;
    },
  },
];
