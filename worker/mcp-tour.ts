import {
  arr,
  bool,
  catLabel,
  checkpointBrief,
  clamp,
  compact,
  day,
  enc,
  int,
  Json,
  lc,
  list,
  obj,
  planRef,
  resolveBuilding,
  RESULT,
  s,
  scheduleCheckpoints,
  sevOut,
  SIGN_HINT,
  str,
  Tool,
} from "./mcp-core";

export const tourTools: Tool[] = [
  {
    name: "plan",
    title: "Planen",
    description:
      'Rundgänge planen. `action: "view"` (Standard): fällige Prüfungen je Gebäude als Rundgang – überfällig, in `days` Tagen fällig, nie geprüft – mit Elementen in Laufreihenfolge (Etage, Standort). `action: "plan_week"`: die Wochenplanung des Autopiloten jetzt einmal ausführen (Rundgang-Aufträge an die Zuständigen; nie geprüfte Elemente gelten als sofort fällig). `action: "tasks_from_defects"`: für offene Mängel ohne wirksame Aufgabe (auch wieder geöffnete) Aufgaben mit Frist anlegen (Standard: Schwere high und critical).',
    inputSchema: obj({
      action: str(
        "view = ansehen, plan_week = Wochenplanung auslösen, tasks_from_defects = Aufgaben aus Mängeln",
        { enum: ["view", "plan_week", "tasks_from_defects"] },
      ),
      days: int("Vorschau in Tagen (Standard 14)", 1, 365),
      building: str("nur dieses Gebäude (Name)"),
      severities: arr(
        { type: "string", enum: ["low", "medium", "high", "critical"] },
        "nur tasks_from_defects: Schweregrade (Standard high, critical)",
        4,
      ),
    }),
    readOnly: false,
    run: async (a, x) => {
      const action = s(a.action) || "view";
      if (action === "plan_week") {
        const r = (await x.api({
          method: "POST",
          path: "/automation/plan_week/run",
        })) as Json;
        return {
          done: r.done,
          // v6 B4: nie geprüfte Elemente gelten als sofort fällig und werden mit eingeplant
          text: Number(r.done)
            ? `${s(r.done)} Rundgang-Auftrag/-Aufträge angelegt (überfällig, in 14 Tagen fällig oder noch nie geprüft).`
            : "Nichts zu planen – nichts überfällig, nichts in 14 Tagen fällig, nichts nie geprüft, oder für die Gebäude gibt es schon offene Rundgang-Aufträge.",
        };
      }
      if (action === "tasks_from_defects") {
        const r = (await x.api({
          method: "POST",
          path: "/smart/tasks-from-defects",
          body:
            Array.isArray(a.severities) && a.severities.length
              ? { severities: a.severities }
              : {},
        })) as Json;
        return {
          created: r.created,
          text: Number(r.created)
            ? `${s(r.created)} Aufgabe(n) für Mängel ohne wirksame Aufgabe angelegt (auch wieder geöffnete und solche mit abgebrochener Aufgabe).`
            : "Keine offenen Mängel dieser Schwere ohne Aufgabe.",
        };
      }
      const days = clamp(a.days, 1, 365, 14);
      let rounds = (await x.api({
        method: "GET",
        path: `/smart/rounds?days=${days}`,
      })) as Json[];
      if (a.building) {
        const b = await resolveBuilding(x, a.building);
        rounds = rounds.filter((r) => r.buildingId === b.id);
      }
      return {
        days,
        rounds: await Promise.all(
          rounds.slice(0, 20).map(async (r) => {
            const els = list(r.assets);
            return compact({
              building: r.buildingName,
              property: r.propertyName,
              overdue: r.overdue,
              due: r.due,
              neverInspected: r.never,
              earliestDue: day(r.earliest),
              walk: await Promise.all(
                els
                  .slice(0, 25)
                  .map(
                    async (e) =>
                      `${s(e.code)} ${await catLabel(x, e.category)} – ${[e.floor, e.location].filter(Boolean).join(", ") || "ohne Standort"}`,
                  ),
              ),
              more: els.length > 25 ? els.length - 25 : null,
            });
          }),
        ),
        ...(rounds.length > 20 ? { moreRounds: rounds.length - 20 } : {}),
        ...(rounds.length
          ? {}
          : {
              hint: `Nichts fällig in den nächsten ${days} Tagen. Größeres days versuchen.`,
            }),
      };
    },
  },
  {
    name: "tour",
    title: "Rundgang führen",
    description:
      'Führt durch einen Rundgang vor Ort, Element für Element. Beim Start den Link tourUrl zur digitalen Tour und druckbaren Laufkarte anbieten. Planpositionen mit get_photo(ref: plan) lesen. Für inspect immer den Elementcode nutzen, nie die Stationsnummer. Nur ausdrücklich bestätigte Punkte als i. O. werten. Bei Netzverlust in der vorbereiteten Tour manuell prüfen und vor dem Fortsetzen synchronisieren. Laufreihenfolge: Etagen von unten nach oben (TG/UG, EG, 1. OG … DG), je Grundriss möglichst kurze Wege zwischen markierten Stationen (Luftlinie, keine Aussage über begehbare Wege). `action: "start"` mit `building` (Gebäude- oder Objektname): nennt Zugang und Ansprechperson des Objekts und das erste fällige Element mit Standort, den Prüfpunkten als Gruppen-Kurzfassung (Volltext mit `detail: true`), was nach den Stammdaten entfällt, Rückfragen bei fehlenden Stammdaten (`askFirst`) und bekannte offene Mängel. Nach jeder Prüfung (inspect) `action: "next"`; mit `after` (Code) wird ein Element übersprungen. `action: "status"`: x von y erledigt und was noch offen ist. Ein Element gilt als erledigt, sobald seine Prüfung zur Unterschrift bereitliegt oder abgeschlossen ist. Nur lesend.',
    inputSchema: obj(
      {
        action: str("start, next oder status", {
          enum: ["start", "next", "status"],
        }),
        building: str(
          "Gebäude (oder Objekt mit nur einem Gebäude), z. B. „Haupthaus“",
        ),
        doorsOnly: bool("Für reine Türwartung in jedem Aufruf true setzen (nur Kategorie Tür, ohne separate Feststellanlagen oder Antriebe)."),
        after: str(
          "nur next: Element-Code, nach dem es weitergehen soll (zum Überspringen)",
        ),
        days: int(
          "Vorschau in Tagen: was in so vielen Tagen fällig wird, gehört dazu (Standard 14)",
          1,
          365,
        ),
        detail: bool(
          "Prüfpunkte im Volltext (nummeriert) statt Gruppen-Kurzfassung",
        ),
      },
      ["action", "building"],
    ),
    readOnly: true,
    run: async (a, x) => {
      const b = await resolveBuilding(x, a.building);
      const days = clamp(a.days, 1, 365, 14);
      const [rounds, ready] = await Promise.all([
        x.api({ method: "GET", path: `/smart/rounds?days=${days}` }) as Promise<
          Json[]
        >,
        x
          .api({ method: "GET", path: "/inspections?status=ready" }) as Promise<Json[]>,
      ]);
      const include = (e: Json) => a.doorsOnly !== true || e.category === "fire_door";
      const due = list(rounds.find((r) => r.buildingId === b.id)?.assets).filter(include);
      const readyHere = (ready as Json[]).filter((i) => i.buildingId === b.id && include(i));
      const readyIds = new Set(readyHere.map((i) => s(i.assetId)));
      const open = due.filter((e) => !readyIds.has(s(e.id)));
      const total = open.length + readyHere.length;
      const progress = `${readyHere.length} von ${total} bereit zur Unterschrift`;
      const where = `${b.name} (${b.propertyName})`;
      const tourUrl = `${x.origin ?? ""}/offline?tour=${enc(b.id)}&tage=${days}${a.doorsOnly === true ? "&tueren=1" : ""}`;
      const objectUrl = b.propertyId ? `${x.origin ?? ""}/objekte/${enc(b.propertyId)}` : undefined;
      const pending = {
        building: where, progress, tourUrl,
        ...(objectUrl && readyHere.length && !open.length ? {
          signUrl: `${x.origin ?? ""}/unterschreiben?objekt=${enc(b.propertyId)}`,
          offerUrl: `${objectUrl}?tab=maengel&ansicht=angebot`,
          scope: "Unterschrift und Angebotsliste gelten für das Objekt. Vor dem Unterschreiben die Auswahl prüfen.",
        } : {}),
      };
      if (a.action === "status") {
        return compact({
          ...pending,
          remaining: await Promise.all(
            open.map(
              async (e) =>
                `${s(e.code)} ${await catLabel(x, e.category)} – ${[e.floor, e.location].filter(Boolean).join(", ")}`,
            ),
          ),
          readyToSign: readyHere.map((i) => s(i.code)),
          hint: readyHere.length ? SIGN_HINT : null,
        });
      }
      let queue = open;
      if (a.action === "next" && a.after) {
        const at = due.findIndex((e) => lc(e.code) === lc(a.after));
        if (at >= 0)
          queue = [...due.slice(at + 1), ...due.slice(0, at)].filter(
            (e) => !readyIds.has(s(e.id)) && lc(e.code) !== lc(a.after),
          );
      }
      // Plan v6 F4: beim Start Zugang und Ansprechperson des Objekts
      const onSite =
        a.action === "start"
          ? await x
              .api({ method: "GET", path: `/properties/${enc(b.propertyId)}` })
              .then((p) => {
                const r = p as Json;
                return compact({
                  access: r.access,
                  contact: [r.contactName, r.contactPhone]
                    .filter(Boolean)
                    .join(", "),
                });
              })
              .catch(() => ({}))
          : {};
      const e = queue[0];
      if (!e && open.length) return {
        ...pending, done: false, remaining: open.map(row => row.code),
        text: "Das übersprungene Element bleibt offen. Mit tour ohne after fortsetzen.",
      };
      if (!e)
        return compact({
          ...pending,
          ...onSite,
          done: true,
          text: total
            ? `Rundgang fertig – alles geprüft. ${SIGN_HINT}.`
            : `In ${b.name} ist in den nächsten ${days} Tagen nichts fällig.`,
        });
      const detail = (await x.api({
        method: "GET",
        path: `/assets/${enc(s(e.id))}`,
      })) as Json;
      const cat = (await x.categories()).find((c) => c.key === e.category);
      const cps = scheduleCheckpoints(cat, detail);
      const following = queue[1];
      return compact({
        ...pending,
        ...onSite,
        tourUrl: tourUrl + "&element=" + enc(s(e.id)),
        element: compact({
          code: e.code,
          plan: planRef(detail.floorPlanId),
          marker: detail.floorPlanId && detail.markerX != null && detail.markerY != null
            ? { x: detail.markerX, y: detail.markerY } : null,
          art: cat?.label ?? e.category,
          floor: e.floor,
          location: e.location,
          due: day(e.nextDueAt) ?? "nie geprüft",
          lastResult: detail.lastResult ? RESULT[s(detail.lastResult)] : null,
          // Plan v6 C5: Gruppen-Kurzfassung statt 8–20 Punkte im Volltext
          ...checkpointBrief(
            cps,
            s(e.category),
            (detail.attributes ?? {}) as Json,
            !!a.detail,
          ),
          door: e.category === "hold_open" ? (detail.attributes as Json)?.door : null,
          knownDefects: list(detail.defects)
            .filter((d) => d.status === "open" && !d.hiddenAt)
            .map((d) =>
              compact({
                title: d.title,
                ...sevOut(d.severity),
                since: day(d.createdAt),
              }),
            ),
        }),
        then: following
          ? `${s(following.code)} – ${[following.floor, following.location].filter(Boolean).join(", ")}`
          : "letztes Element",
        hint: `Befund mit inspect(asset: "${s(e.code)}", …) eintragen; bekannte Mängel als still/fixed angeben.`,
      });
    },
  },
];
