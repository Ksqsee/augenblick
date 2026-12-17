import { withLegacyDoorFields } from "../shared/asset-fields";
import {
  ApiError,
  arr,
  assetId,
  bool,
  checkedFields,
  compact,
  DEFECT_STATUS,
  enc,
  errorText,
  int,
  Json,
  obj,
  s,
  str,
  Tool,
  ToolError,
  verifyMode,
} from "./mcp-core";
import { dateArg, resolvePerson } from "./mcp-help";

export const updateTools: Tool[] = [
  {
    name: "update_asset",
    title: "Stammdaten nachtragen",
    description:
      'Stammdaten eines Elements ergänzen oder korrigieren – typischerweise nach dem Lesen eines Typenschilds mit get_photo. `archive: true` (allein, optional mit `reason`) archiviert das Element statt dessen – nur mit einer Admin-Verbindung (Schlüssel bzw. Anmeldung einer Admin- oder Inhaber-Person), in der App 30 Tage im Papierkorb wiederherstellbar (Einstellungen → Firmendaten & Logo → Papierkorb). Nur genannte Felder ändern sich; Werte werden geprüft (Auswahllisten nur mit erlaubten Werten, Zahlen, Baujahr 1950 bis nächstes Jahr, Ja/Nein) – bei einem Fehler wird nichts gespeichert. Felder: manufacturer, model, year (Baujahr), serial (Seriennummer), approval (Zulassungsnummer), location, floor, label (Etikett/QR-Code); weitere Felder der Elementart über `fields` (Schlüssel aus search(type: "categories"), z. B. {rating: "T30"}). Antwort nennt jede Änderung „vorher → nachher“. Beispiel: {asset: "FL-3MX9", manufacturer: "Gloria", model: "PD 6 GA", year: 2019, serial: "A1234567"}.',
    inputSchema: obj(
      {
        asset: str(
          "Element-Code, z. B. „FL-3MX9“ – oder laufende Nummer wie „Tür 36“ zusammen mit `property`",
        ),
        property: str("Objekt (Name), wenn `asset` eine Nummer wie „Tür 36“ ist"),
        manufacturer: str("Hersteller"),
        model: str("Typ/Modell"),
        year: int("Baujahr (1950 bis nächstes Jahr)", 1950, 2100),
        serial: str("Seriennummer"),
        approval: str("Zulassungsnummer, z. B. „Z-6.20-1234“"),
        location: str("Standort"),
        floor: str("Etage"),
        label: str("Etikett/QR-Code"),
        fields: {
          type: "object",
          description: "weitere Felder der Elementart als {schlüssel: wert}",
          additionalProperties: {
            type: ["string", "number", "boolean", "null"],
          },
        },
        archive: bool("Element archivieren (Papierkorb, in der App 30 Tage wiederherstellbar) – nur Admin-Verbindung, allein senden"),
        reason: str("Grund fürs Archivieren, z. B. „Tür ausgebaut“"),
      },
      ["asset"],
    ),
    readOnly: false,
    run: async (a, x) => {
      const id = await assetId(x, a.asset, a.property);
      if (a.archive === true) {
        const other = ["manufacturer", "model", "year", "serial", "approval", "location", "floor", "label", "fields"].filter((k) => a[k] !== undefined);
        if (other.length)
          throw new ToolError(`archive allein senden (ohne ${other.join(", ")}). Nichts geändert.`);
        try {
          const r = (await x.api({
            method: "POST",
            path: `/assets/${enc(id)}/archive`,
            body: { reason: s(a.reason).trim() },
          })) as { code: string };
          return {
            asset: r.code,
            archived: true,
            restore: "In der App 30 Tage wiederherstellbar: Einstellungen → Firmendaten & Logo → Papierkorb (Admins).",
          };
        } catch (e) {
          if (e instanceof ApiError && e.status === 403)
            throw new ToolError(
              "Archivieren geht nur mit einer Admin-Verbindung (Schlüssel bzw. Anmeldung einer Admin- oder Inhaber-Person). Das können sonst nur Admins in der App. Nichts geändert.",
            );
          throw e;
        }
      }
      const r = (await x.api({
        method: "GET",
        path: `/assets/${enc(id)}`,
      })) as Json;
      const cat = (await x.categories()).find((c) => c.key === r.category);
      const fields = new Map(
        (cat?.attributes ?? []).map((f) => [f.key, f.label]),
      );
      const attrs = { ...((r.attributes ?? {}) as Json) };
      const next = {
        location: s(r.location),
        floor: s(r.floor),
        manufacturer: s(r.manufacturer),
        model: s(r.model),
        labelCode: (r.labelCode as string | null) ?? undefined,
      };
      const changes: string[] = [];
      const ignored: string[] = [];
      const set = (label: string, before: unknown, after: unknown) => {
        if (s(before) !== s(after))
          changes.push(`${label}: ${s(before) || "–"} → ${s(after) || "–"}`);
      };
      for (const k of ["manufacturer", "model", "location", "floor"] as const) {
        if (a[k] === undefined) continue;
        set(
          {
            manufacturer: "Hersteller",
            model: "Modell",
            location: "Standort",
            floor: "Etage",
          }[k],
          next[k],
          a[k],
        );
        next[k] = s(a[k]).trim();
      }
      if (a.label !== undefined) {
        set("Etikett", next.labelCode, s(a.label).toUpperCase());
        next.labelCode = s(a.label).trim() || undefined;
      }
      const extra: Json = { ...((a.fields ?? {}) as Json) };
      if (a.year !== undefined) extra.year = a.year;
      if (a.approval !== undefined) extra.approval = a.approval;
      if (a.serial !== undefined) {
        if (fields.has("serial")) extra.serial = a.serial;
        else if (!s(next.model).includes(s(a.serial))) {
          // Art ohne Feld „Seriennummer“: wie bisher am Modell anhängen
          const m = [next.model, `SN ${s(a.serial)}`]
            .filter(Boolean)
            .join(" · ");
          set("Modell", next.model, m);
          next.model = m;
        }
      }
      // Plan v7 (Paket V): alte Felder rating/smoke der Tür → Anforderung (vor dem Aussortieren unbekannter Felder)
      const legacy = withLegacyDoorFields([...fields.keys()].map((key) => ({ key })), extra);
      if (legacy.error) throw new ToolError(`Nichts gespeichert: ${legacy.error}`);
      const converted = { ...legacy.attrs } as Json;
      for (const k of Object.keys(extra)) delete extra[k];
      Object.assign(extra, converted);
      // Plan v6 D1: Auswahllisten, Zahlen, Baujahr und Ja/Nein prüfen – bei einem Fehler wird nichts gespeichert
      for (const k of Object.keys(extra)) if (!fields.has(k)) ignored.push(k);
      const checked = checkedFields(
        cat,
        Object.fromEntries(Object.entries(extra).filter(([k]) => fields.has(k))),
      );
      if (checked.errors.length)
        throw new ToolError(
          `Nichts gespeichert: ${checked.errors.map((e) => e.message).join(" ")}`,
        );
      for (const [k, v] of Object.entries(checked.values)) {
        set(fields.get(k)!, attrs[k], v);
        attrs[k] = v as never;
      }
      if (!changes.length)
        return compact({
          asset: r.code,
          changed: "nichts – Werte waren schon so",
          ignored: ignored.length
            ? `${ignored.join(", ")} (gibt es bei ${cat?.label ?? "dieser Art"} nicht)`
            : null,
        });
      await x.api({
        method: "PATCH",
        path: `/assets/${enc(id)}`,
        body: {
          buildingId: r.buildingId,
          ...next,
          attributes: attrs,
          warnDays: r.warnDays ?? null,
        },
      });
      return compact({
        asset: r.code,
        changed: changes,
        ignored: ignored.length
          ? `${ignored.join(", ")} (gibt es bei ${cat?.label ?? "dieser Art"} nicht; mögliche Felder: ${[...fields.keys()].join(", ")})`
          : null,
      });
    },
  },
  {
    name: "update_tasks",
    title: "Aufgaben ändern",
    description:
      'Eine oder mehrere Aufgaben ändern: Status (open, in_progress, done, cancelled), Zuständige (`assignee`: Name, E-Mail, „ich“ oder Partner-Firma – alle Mitglieder und Partner, siehe team; null = niemand), Frist (ISO, „30.11.“ oder relativ wie „morgen“, „Freitag“, „in 3 Tagen“; null = keine), Priorität, und/oder einen internen Kommentar (für Partner unsichtbar). „done“ an einer Mängelbehebung läuft wie in der App: Ist der Autopilot-Schritt „Nachprüfen“ an, bleibt der Mangel offen und es entsteht ein Nachprüf-Auftrag; sonst wird der Mangel behoben und der Kommentar zur Behebungsnotiz (`resolveDefect` erzwingt bzw. verhindert das). taskIds aus list(what: "tasks"), briefing oder get. Beispiel: {taskIds: ["k3x…"], status: "done", comment: "Schließer am 12.11. getauscht"}.',
    inputSchema: obj(
      {
        taskIds: arr({ type: "string" }, "IDs der Aufgaben", 200),
        status: str("neuer Status", {
          enum: ["open", "in_progress", "done", "cancelled"],
        }),
        assignee: {
          type: ["string", "null"],
          description:
            "zuständig: Name, E-Mail, „ich“ oder Partner (Firma) – über alle Mitglieder und Partner; null = niemand",
        },
        due: {
          type: ["string", "null"],
          description:
            "neue Frist: „2026-11-30“, „30.11.“, „morgen“, „Freitag“, „nächste Woche“, „in 3 Tagen“, „Ende des Monats“ (Zeitzone des Workspaces) oder null für keine",
        },
        allowPast: bool("Frist in der Vergangenheit ausdrücklich erlauben"),
        priority: str("Priorität", { enum: ["low", "medium", "high"] }),
        comment: str(
          "interner Kommentar für jede genannte Aufgabe; bei „done“ einer Mängelbehebung zugleich die Behebungsnotiz",
        ),
        resolveDefect: bool(
          "nur bei done: verknüpften Mangel sofort als behoben markieren (true) bzw. offen lassen (false). Ohne Angabe wie in der App: mit Nachprüfen-Schritt offen bis zur Nachprüfung, sonst behoben.",
        ),
      },
      ["taskIds"],
    ),
    readOnly: false,
    run: async (a, x) => {
      const ids = (Array.isArray(a.taskIds) ? a.taskIds : [])
        .map(String)
        .filter(Boolean);
      if (!ids.length)
        throw new ToolError('taskIds fehlt. IDs liefert list(what: "tasks").');
      const body: Json = {};
      if (a.status) body.status = a.status;
      if (a.priority) body.priority = a.priority;
      if (a.due !== undefined)
        body.dueAt =
          a.due === null
            ? null
            : await dateArg(x, a.due, "due", { allowPast: a.allowPast === true });
      let who: Awaited<ReturnType<typeof resolvePerson>> | null = null;
      if (a.assignee !== undefined) {
        if (a.assignee === null || a.assignee === "") {
          body.assigneeId = null;
          body.subcontractorId = null;
        } else {
          // v6 B1: über alle Mitglieder und Partner (nicht nur Namen, die schon an Aufgaben stehen)
          who = await resolvePerson(x, a.assignee);
          if (who.kind === "member") body.assigneeId = who.id;
          else body.subcontractorId = who.id;
        }
      }
      const out: Json = {};
      // Mängelbehebungen, die jetzt erledigt werden (v6 B3: derselbe Weg wie in der App)
      const done = a.status === "done";
      const before = done
        ? ((await x.api({ method: "GET", path: "/tasks" })) as Json[]).filter(
            (t) =>
              ids.includes(s(t.id)) &&
              t.status !== "done" &&
              t.kind === "defect" &&
              t.defectId &&
              t.defectStatus === "open",
          )
        : [];
      const verify = done && before.length ? await verifyMode(x) : "off";
      const resolveNow =
        a.resolveDefect === true || (a.resolveDefect !== false && verify === "off");
      // Kommentar zuerst: er steht im Verlauf vor dem Statuswechsel
      if (a.comment) {
        let n = 0;
        const fails: string[] = [];
        for (const id of ids) {
          try {
            await x.api({
              method: "POST",
              path: `/tasks/${enc(id)}/comments`,
              body: { body: s(a.comment), mentions: [] },
            });
            n++;
          } catch (e) {
            fails.push(`${id}: ${errorText(e)}`);
          }
        }
        out.commented = n;
        if (fails.length) out.commentErrors = fails;
      }
      if (Object.keys(body).length) {
        const r = (await x.api({
          method: "POST",
          path: "/tasks/bulk",
          // Mangel nie nebenbei schließen – das entscheidet der Schritt unten (wie der Dialog in der App)
          body: { ids, ...body, ...(done ? { resolveDefects: false } : {}) },
        })) as { updated: number; skipped: number };
        out.updated = r.updated;
        if (who) out.assignee = who.kind === "partner" ? `${who.name} (Partner)` : who.name;
        if (r.skipped)
          out.notFound = `${r.skipped} ID(s) unbekannt oder außerhalb deines Bereichs`;
      }
      if (before.length) {
        const defects: string[] = [];
        for (const t of before) {
          if (resolveNow) {
            await x.api({
              method: "PATCH",
              path: `/defects/${enc(s(t.defectId))}`,
              body: { status: "resolved", note: s(a.comment) },
            });
            defects.push(
              `Mangel „${s(t.defectTitle)}“ behoben${a.comment ? " (Kommentar als Behebungsnotiz)" : ""}`,
            );
          } else
            defects.push(
              verify === "auto"
                ? `Mangel „${s(t.defectTitle)}“ bleibt offen bis zur Nachprüfung – Nachprüf-Auftrag angelegt`
                : verify === "suggest"
                  ? `Mangel „${s(t.defectTitle)}“ bleibt offen – Nachprüfung steht als Vorschlag unter „Jetzt“`
                  : `Mangel „${s(t.defectTitle)}“ bleibt offen (resolveDefect: false)`,
            );
        }
        out.defects = defects;
      }
      if (!Object.keys(out).length)
        throw new ToolError(
          "Nichts zu ändern: status, assignee, due, priority oder comment angeben.",
        );
      return out;
    },
  },
  {
    name: "update_defect",
    title: "Mangel beheben, öffnen oder als ungültig markieren",
    description:
      'Einen Mangel als behoben markieren (`action: "resolve"`, mit Notiz wer/was/wann), wieder öffnen (`action: "reopen"` – braucht danach eine neue Aufgabe, siehe plan tasks_from_defects) oder als ungültig markieren (`action: "invalid"` mit `reason`, z. B. „Duplikat von …“ oder „Fehleintrag“ – zählt dann nicht in Behebungsquote und -dauer, offene Aufgaben dazu entfallen; mit reopen rückgängig). defectId aus list(what: "defects"), search oder get. Beispiel: {defectId: "d7…", action: "resolve", note: "Dichtung durch Fa. Hansen erneuert"}.',
    inputSchema: obj(
      {
        defectId: str("ID des Mangels"),
        action: str(
          "resolve = behoben, reopen = wieder offen, invalid = ungültig (Duplikat/Fehleintrag)",
          { enum: ["resolve", "reopen", "invalid"] },
        ),
        note: str(
          "Behebungsnotiz, z. B. „Schließer getauscht durch Fa. Hansen“",
        ),
        reason: str(
          "nur invalid (Pflicht): warum ungültig, z. B. „Duplikat von FST-004 Schließer“",
        ),
      },
      ["defectId", "action"],
    ),
    readOnly: false,
    run: async (a, x) => {
      const id = s(a.defectId);
      if (a.action === "invalid" && s(a.reason).trim().length < 3)
        throw new ToolError(
          "Für „ungültig“ bitte `reason` angeben, z. B. „Duplikat von FST-004 Schließer“ oder „Fehleintrag“.",
        );
      try {
        await x.api({
          method: "PATCH",
          path: `/defects/${enc(id)}`,
          body:
            a.action === "reopen"
              ? { status: "open" }
              : a.action === "invalid"
                ? { status: "invalid", reason: s(a.reason).trim() }
                : { status: "resolved", note: s(a.note) },
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404)
          throw new ToolError(
            `Mangel „${id}“ nicht gefunden. defectId aus list(what: "defects") nehmen.`,
          );
        throw e;
      }
      const d = (await x.api({
        method: "GET",
        path: `/defects/${enc(id)}`,
      })) as Json;
      return compact({
        defect: d.title,
        at: d.code,
        status: DEFECT_STATUS[s(d.status)] ?? s(d.status),
        note: d.resolutionNote,
        reason: d.status === "invalid" ? d.invalidReason : null,
        task:
          d.status === "open" && d.withoutTask
            ? 'ohne Aufgabe – plan(action: "tasks_from_defects") oder der Autopilot legt eine an'
            : null,
      });
    },
  },
];
