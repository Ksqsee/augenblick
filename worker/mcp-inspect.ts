import { allOkAnswers } from "../shared/applies";
import { SEVERITIES, type Severity } from "../shared/catalog";
import { assignCheckpoint, matchMaintenance, workContradiction } from "../shared/inspect-match";
import { type Answer, computeResult } from "../shared/logic";
import { similarity, suggestMeasure, suggestSeverity } from "../shared/smart";
import { type CatalogDefect } from "../shared/vocab";
import {
  announceAsset,
  arr,
  assetId,
  bool,
  checkedFields,
  compact,
  day,
  Draft,
  enc,
  findCheckpoint,
  int,
  Json,
  lc,
  list,
  obj,
  RESULT,
  s,
  SEVERITY,
  sevOut,
  SIGN_HINT,
  str,
  Tool,
  ToolError,
} from "./mcp-core";

export const inspectTools: Tool[] = [
  {
    name: "inspect",
    title: "Prüfung ausfüllen",
    description:
      'Füllt die Prüfung eines Elements aus dem Gesagten aus und legt sie in der App **zur Unterschrift** bereit. Schließt nie ab und unterschreibt nie – das macht die prüfende Person in der App (Objekt → Prüfungen unterschreiben). Element per `asset` (Code) – oder **angesagt** per `number` + `type` + `property` („Tür 354, Typ SK32“): findet die Tür mit dieser Nummer im Objekt oder legt sie an (feste Nummer, Standort „Raum 354“, Stammdaten aus dem Katalog-Typ; Typ nicht im Katalog → Typ „unbekannt“, allgemeine Checkliste, der Typ bleibt Rohnotiz; Anlegen braucht wie capture „darf anlegen“). Rohdiktat auswerten: `inspection` (inspectionId aus list(what: "raw_notes")) mit den daraus gelesenen Befunden und `evaluated: true` (alle Rohnotizen dieser Prüfung) bzw. `rawNoteIds` – eine schon unterschriebene Prüfung lässt sich nur noch als ausgewertet markieren. `allOk: true` setzt alle noch offenen Prüfpunkte auf „i. O.“ – Punkte, die nach den Stammdaten nicht zutreffen (keine Feststellanlage, einflügelig), auf „entfällt“; fehlt das Stammdatum, bleibt der Punkt offen und `ask` fragt gezielt nach (die Antwort gleich mit `fields` mitgeben, z. B. {holdOpen: false}). Ausnahmen als `defects` (title, severity, measure, note; Prüfpunkt per `checkpoint` = Nummer oder Stichwort; ohne Angabe nur bei eindeutigem Treffer zugeordnet, sonst fragt `ask` nach). Bekannte offene Mängel mit `known` (defectId oder Titel) als still (weiterhin vorhanden) oder fixed (behoben) melden; ein neuer Mangel mit demselben Titel wie ein offener wird mit diesem zusammengeführt. Weitere: `answers` (einzelne Punkte ok/defect/na), `maintenance` (durchgeführte Arbeiten, auch mit anderen Worten wie „Batterie gewechselt“), `notes`, `notInspectable` nur mit `reason` (spätere Befunde oder allOk heben „nicht prüfbar“ auf und melden das). Widersprüche (i. O. und Mangel am selben Punkt, Arbeit „Melder gereinigt“ und Mangel „Melder verschmutzt“) stehen in `ask`; die Prüfung bleibt dann Entwurf. Mehrfach aufrufbar – ergänzt denselben Entwurf. Antwort: Kurzfassung, Ergebnis, `status` (draft = Entwurf, ready = wartet auf Unterschrift) und was noch fehlt. Beispiel: {asset: "FST-7K2M", allOk: true, defects: [{title: "Obentürschließer zieht nicht ganz zu", severity: "medium", measure: "Schließer einstellen", checkpoint: "Schließer"}]}.',
    inputSchema: obj(
      {
        asset: str(
          "Element-Code, z. B. „FST-7K2M“ – oder Nummer wie „Tür 36“ zusammen mit `property`",
        ),
        property: str("Objekt (Name), wenn `asset` eine Nummer wie „Tür 36“ ist oder `number` angesagt wird"),
        number: int("angesagte Türnummer (Ident-Nr.) – findet oder legt die Tür im Objekt an", 1, 99999),
        type: str("angesagter Typ, z. B. „SK32“, „Novoferm Premio T30-RS“ (Katalog: Hersteller, Modell, Aliasse)"),
        building: str("Gebäude für eine neue Tür (nur nötig, wenn das Objekt mehrere hat)"),
        location: str("Standort einer neuen Tür (Standard „Raum <Nummer>“)"),
        inspection: str("inspectionId (aus list raw_notes): genau diese Prüfung bearbeiten"),
        evaluated: bool("alle Rohnotizen der Prüfung als ausgewertet markieren"),
        rawNoteIds: arr({ type: "string" }, "nur diese Rohnotizen (noteId) als ausgewertet markieren", 50),
        allOk: bool(
          "alle noch nicht bewerteten Prüfpunkte auf „i. O.“ setzen (nicht Zutreffendes auf „entfällt“)",
        ),
        defects: arr(
          obj(
            {
              title: str("Mangel, kurz und sachlich"),
              severity: SEVERITY,
              measure: str("Maßnahme, z. B. „Dichtung erneuern“"),
              note: str("Details"),
              checkpoint: str(
                "Prüfpunkt: Nummer (aus tour/get mit detail) oder Stichwort; leer = nur bei eindeutigem Treffer",
              ),
            },
            ["title"],
          ),
          "neue Mängel",
          30,
        ),
        known: arr(
          obj(
            {
              defect: str("bekannter Mangel: defectId oder Titel"),
              status: str("still = weiterhin vorhanden, fixed = behoben", {
                enum: ["still", "fixed"],
              }),
            },
            ["defect", "status"],
          ),
          "Stand bekannter offener Mängel",
          30,
        ),
        answers: arr(
          obj(
            {
              checkpoint: str("Nummer oder Stichwort"),
              answer: str("ok, defect oder na (entfällt)", {
                enum: ["ok", "defect", "na"],
              }),
            },
            ["checkpoint", "answer"],
          ),
          "einzelne Prüfpunkte gezielt setzen",
          60,
        ),
        maintenance: arr(
          { type: "string" },
          "durchgeführte Arbeiten (Bezeichnung oder Schlüssel der Elementart, auch mit anderen Worten), z. B. „Batterie gewechselt“",
          20,
        ),
        fields: {
          type: "object",
          description:
            "Stammdaten gleich mitsetzen (geprüft wie in update_asset), z. B. {holdOpen: false} oder {leaves: \"1-flügelig\"} als Antwort auf eine Rückfrage",
          additionalProperties: {
            type: ["string", "number", "boolean", "null"],
          },
        },
        notes: str("Bemerkung zum Protokoll"),
        notInspectable: bool(
          "nicht prüfbar (z. B. kein Zugang) – nur zusammen mit `reason`",
        ),
        reason: str("Grund für „nicht prüfbar“ (Pflicht)"),
      },
      [],
    ),
    readOnly: false,
    run: async (a, x) => {
      if (!lc(a.asset) && a.number == null && !lc(a.inspection))
        throw new ToolError(
          "Welches Element? `asset` (Code), `number` + `type` + `property` (angesagte Tür) oder `inspection` (aus list raw_notes).",
        );
      const markIds = Array.isArray(a.rawNoteIds) ? a.rawNoteIds.map(s).filter(Boolean) : [];
      const mark = a.evaluated === true || markIds.length > 0;
      // Plan v7 W: genau diese Prüfung (Rohdiktat auswerten)
      let given: Draft | null = null;
      if (lc(a.inspection)) {
        given = (await x.api({
          method: "GET",
          path: `/inspections/${enc(s(a.inspection))}`,
        })) as unknown as Draft;
        if (given.status !== "draft") {
          const findingsToo =
            !!a.allOk || list(a.answers).length || list(a.defects).length || list(a.known).length || a.notInspectable || a.fields;
          if (findingsToo)
            throw new ToolError(
              "Diese Prüfung ist schon unterschrieben – Befunde ändern geht nur als Berichtigung in der App. Rohnotizen lassen sich mit evaluated: true als ausgewertet markieren.",
            );
          if (!mark) throw new ToolError("Prüfung ist abgeschlossen. Mit evaluated: true die Rohnotizen als ausgewertet markieren.");
          const r = (await x.api({
            method: "PATCH",
            path: `/inspections/${enc(given.id)}/raw-notes`,
            body: markIds.length ? { ids: markIds, evaluated: true } : { all: true, evaluated: true },
          })) as { changed: number };
          return compact({
            asset: given.asset.code,
            inspectionId: given.id,
            status: "submitted",
            rawNotes: `${r.changed} ${r.changed === 1 ? "Rohnotiz" : "Rohnotizen"} als ausgewertet markiert`,
          });
        }
      }
      // Plan v6 B6: „nicht prüfbar“ nur mit Grund, und nicht zugleich mit Befunden
      const hasFindings =
        !!a.allOk ||
        list(a.answers).length > 0 ||
        list(a.defects).length > 0;
      if (a.notInspectable === true && !s(a.reason).trim())
        throw new ToolError(
          "„Nicht prüfbar“ braucht einen Grund (`reason`), z. B. „kein Zugang, Raum verschlossen“. Nichts geändert.",
        );
      if (a.notInspectable === true && hasFindings)
        throw new ToolError(
          "Entweder „nicht prüfbar“ (mit reason) oder Befunde/allOk – nicht beides in einem Aufruf. Nichts geändert.",
        );
      // Plan v7 W: angesagte Tür finden oder anlegen
      const announced =
        !given && !lc(a.asset) && a.number != null ? await announceAsset(x, a) : null;
      const id = given
        ? given.assetId
        : announced
          ? announced.id
          : await assetId(x, a.asset, a.property);
      const asset = (await x.api({
        method: "GET",
        path: `/assets/${enc(id)}`,
      })) as Json;
      const cat = (await x.categories()).find((c) => c.key === asset.category);
      const category = s(asset.category);
      let attrs = { ...((asset.attributes ?? {}) as Json) };
      // Stammdaten als Antwort auf eine Rückfrage (A4) – erst prüfen, dann speichern
      const dataChanges: string[] = [];
      const fieldsIn = (a.fields ?? {}) as Json;
      if (Object.keys(fieldsIn).length) {
        const v = checkedFields(cat, fieldsIn);
        if (v.unknown.length)
          throw new ToolError(
            `${v.unknown.join(", ")} gibt es bei ${cat?.label ?? "dieser Art"} nicht (möglich: ${(cat?.attributes ?? []).map((f) => f.key).join(", ")}). Nichts geändert.`,
          );
        if (v.errors.length)
          throw new ToolError(
            `${v.errors.map((e) => e.message).join(" ")} Nichts geändert.`,
          );
        const next = { ...attrs, ...v.values };
        for (const [k, val] of Object.entries(v.values))
          if (s(attrs[k]) !== s(val))
            dataChanges.push(
              `${cat?.attributes.find((f) => f.key === k)?.label ?? k}: ${s(attrs[k]) || "–"} → ${typeof val === "boolean" ? (val ? "ja" : "nein") : s(val) || "–"}`,
            );
        if (dataChanges.length) {
          await x.api({
            method: "PATCH",
            path: `/assets/${enc(id)}`,
            body: {
              buildingId: asset.buildingId,
              location: s(asset.location),
              floor: s(asset.floor),
              manufacturer: s(asset.manufacturer),
              model: s(asset.model),
              labelCode: (asset.labelCode as string | null) ?? undefined,
              attributes: next,
              warnDays: asset.warnDays ?? null,
            },
          });
          attrs = next;
        }
      }
      const started = given
        ? { id: given.id }
        : ((await x.api({
            method: "POST",
            path: `/assets/${enc(id)}/inspections`,
            body: compact({
              general: announced?.general || undefined,
              rawNote: announced?.rawNote ?? undefined,
            }),
          })) as { id: string });
      const d = (await x.api({
        method: "GET",
        path: `/inspections/${enc(started.id)}`,
      })) as unknown as Draft;
      const cps = d.checkpoints;
      const cpLabel = (cid: unknown) => {
        const n = cps.findIndex((c) => c.id === cid);
        return n >= 0 ? `${n + 1}. ${cps[n].label}` : null;
      };
      let answers: Record<string, Answer> = { ...d.answers };
      const defects: Json[] = [...d.defects];
      const resolved = new Set(d.resolvedDefects);
      const notes: string[] = [];
      /** Rückfragen – Widersprüche halten die Prüfung als Entwurf zurück */
      const ask: string[] = [];
      const conflicts: string[] = [];
      const merged: string[] = [];
      // B6: Befunde zu einer „nicht prüfbar“ gemeldeten Prüfung heben den Zustand auf
      let notInspectable =
        a.notInspectable === undefined ? d.notInspectable : !!a.notInspectable;
      let stateChange: string | null = null;
      if (
        d.notInspectable &&
        a.notInspectable === undefined &&
        (hasFindings || list(a.known).length)
      ) {
        notInspectable = false;
        stateChange =
          "„Nicht prüfbar“ aufgehoben – die Prüfung wird mit den genannten Befunden ausgefüllt.";
      }
      const explicitOk = new Set<string>();
      for (const v of list(a.answers)) {
        const cp = findCheckpoint(cps, v.checkpoint);
        if (cp) {
          answers[cp] = v.answer as Answer;
          if (v.answer === "ok") explicitOk.add(cp);
          if (v.answer !== "defect" && v.answer !== "ok")
            for (let i = defects.length - 1; i >= 0; i--)
              if (defects[i].checkpointId === cp && !defects[i].knownId)
                defects.splice(i, 1);
        } else notes.push(`Prüfpunkt „${s(v.checkpoint)}“ nicht gefunden`);
      }
      const catalog = (
        (await x
          .api({ method: "GET", path: "/catalog" })
          .catch(() => ({ defects: [] }))) as { defects?: CatalogDefect[] }
      ).defects ?? [];
      type Known = Draft["knownDefects"][number];
      /** bekannten Mangel als „weiterhin vorhanden“ übernehmen; gleichlautende neue Befunde im Entwurf zusammenführen */
      const keepKnown = (hit: Known) => {
        resolved.delete(hit.id);
        for (let i = defects.length - 1; i >= 0; i--)
          if (
            !defects[i].knownId &&
            similarity(s(defects[i].title), hit.title) >= 0.6
          ) {
            merged.push(
              `„${s(defects[i].title)}“ mit bekanntem Mangel „${hit.title}“ zusammengeführt`,
            );
            defects.splice(i, 1);
          }
        if (!defects.some((x2) => x2.knownId === hit.id))
          defects.push(
            compact({
              title: hit.title,
              note: hit.note,
              measure: hit.measure,
              severity: hit.severity,
              checkpointId: hit.checkpointId ?? undefined,
              knownId: hit.id,
              since: hit.createdAt,
            }),
          );
        if (hit.checkpointId && cps.some((c) => c.id === hit.checkpointId))
          answers[hit.checkpointId] = "defect";
      };
      // Plan v6 C7: bekannte Mängel per ID oder Titel – mehrdeutige Titel werden nachgefragt
      for (const k of list(a.known)) {
        const ref = lc(k.defect);
        const byId = d.knownDefects.find((m) => m.id === s(k.defect));
        const exact = d.knownDefects.filter((m) => lc(m.title) === ref);
        const loose = d.knownDefects.filter(
          (m) =>
            lc(m.title).includes(ref) ||
            similarity(m.title, s(k.defect)) >= 0.5,
        );
        const pool = byId ? [byId] : exact.length ? exact : loose;
        if (!pool.length) {
          notes.push(`Bekannter Mangel „${s(k.defect)}“ nicht gefunden`);
          continue;
        }
        if (pool.length > 1) {
          ask.push(
            `Bekannter Mangel „${s(k.defect)}“ ist mehrdeutig: ${pool.map((m) => `${m.title} (defectId ${m.id}, seit ${day(m.createdAt)})`).join("; ")} – bitte per defectId angeben.`,
          );
          continue;
        }
        const hit = pool[0];
        if (k.status === "fixed") {
          resolved.add(hit.id);
          for (let i = defects.length - 1; i >= 0; i--)
            if (defects[i].knownId === hit.id) defects.splice(i, 1);
          const twin = defects.find(
            (m) => !m.knownId && similarity(s(m.title), hit.title) >= 0.6,
          );
          if (twin)
            conflicts.push(
              `„${hit.title}“ ist als behoben gemeldet, im Entwurf steht aber der Befund „${s(twin.title)}“ – noch vorhanden oder behoben?`,
            );
        } else keepKnown(hit);
      }
      for (const m of list(a.defects)) {
        const title = s(m.title).trim();
        if (!title) continue;
        // C7: derselbe Mangel ist schon offen bekannt → weiterführen statt doppelt anlegen
        const twin = d.knownDefects.find(
          (k) => !resolved.has(k.id) && similarity(k.title, title) >= 0.6,
        );
        if (twin) {
          keepKnown(twin);
          merged.push(
            `„${title}“ ist als offener Mangel bekannt („${twin.title}“) – weitergeführt statt neu angelegt`,
          );
          continue;
        }
        const text = `${title} ${s(m.note)}`;
        let cp: string | null = null;
        if (s(m.checkpoint).trim()) {
          cp = findCheckpoint(cps, m.checkpoint);
          if (!cp)
            ask.push(
              `Prüfpunkt „${s(m.checkpoint)}“ für „${title}“ nicht gefunden – Nummer aus tour/get (detail: true) nennen.`,
            );
        } else {
          // Plan v6 A5: nur eindeutige Treffer zuordnen, sonst nachfragen
          const r = assignCheckpoint(text, cps, { defects: catalog, category });
          cp = r.id;
          if (r.unsure)
            ask.push(
              `Mangel „${title}“: welcher Prüfpunkt – ${r.candidates.map((c) => cpLabel(c.id)).join(" oder ")}? Mit defects[].checkpoint angeben; bis dahin ohne Prüfpunkt eingetragen.`,
            );
        }
        const severity = SEVERITIES[m.severity as Severity]
          ? (m.severity as Severity)
          : suggestSeverity(text, catalog);
        const same = defects.findIndex(
          (x2) => !x2.knownId && similarity(s(x2.title), title) >= 0.6,
        );
        const entry = compact({
          title,
          note: s(m.note),
          measure: s(m.measure) || suggestMeasure(title, catalog),
          severity,
          ...(cp ? { checkpointId: cp } : {}),
        });
        if (same >= 0) defects[same] = entry;
        else defects.push(entry);
        if (cp) answers[cp] = "defect";
      }
      // C6: ausdrücklich „i. O.“ und zugleich ein Mangel am selben Punkt
      for (const cp of explicitOk) {
        const at = defects.filter((m) => m.checkpointId === cp);
        if (at.length) {
          answers[cp] = "defect";
          conflicts.push(
            `${cpLabel(cp)} ist als „i. O.“ gemeldet, dazu aber der Mangel „${s(at[0].title)}“ – was stimmt? Bis dahin als Mangel eingetragen.`,
          );
        }
      }
      // A4: „Alles in Ordnung“ setzt nicht Zutreffendes auf „entfällt“, Unbekanntes bleibt offen
      let notApplicable: string[] = [];
      if (a.allOk) {
        const r = allOkAnswers(cps, answers, category, attrs, (k) =>
          cat?.attributes.find((f) => f.key === k)?.label,
        );
        answers = r.answers;
        notApplicable = r.na.map((i) => cpLabel(i) ?? i);
        for (const q of new Set(r.unknown.map((u) => u.question)))
          ask.push(
            `${q} Davon hängt ab: ${r.unknown
              .filter((u) => u.question === q)
              .map((u) => cpLabel(u.id))
              .join("; ")} – Antwort mit fields (z. B. {${r.unknown.find((u) => u.question === q)!.attr}: …}) und allOk erneut senden.`,
          );
      }
      // Arbeiten: Bezeichnung, Schlüssel oder andere Worte (C4)
      const maintenance = new Set(d.maintenance);
      const unknownWork: string[] = [];
      for (const m of Array.isArray(a.maintenance) ? a.maintenance : []) {
        const hit = matchMaintenance(s(m), cat?.maintenance ?? []);
        if (hit) maintenance.add(hit.key);
        else {
          unknownWork.push(s(m));
          notes.push(
            `Arbeit „${s(m)}“ gibt es bei ${cat?.label ?? "dieser Art"} nicht (möglich: ${cat?.maintenance.map((o) => o.label).join(", ") || "keine"}) – in die Bemerkung übernommen`,
          );
        }
      }
      // C6: erledigte Arbeit widerspricht einem Mangel („Melder gereinigt“ + „Melder verschmutzt“)
      const works = [
        ...(Array.isArray(a.maintenance) ? a.maintenance.map(s) : []),
        ...[...maintenance]
          .map((k) => cat?.maintenance.find((o) => o.key === k)?.label ?? "")
          .filter(Boolean),
      ];
      for (const m of defects)
        for (const w of new Set(works)) {
          const c = workContradiction(w, s(m.title));
          if (c && !conflicts.includes(c)) {
            conflicts.push(c);
            break;
          }
        }
      const noteText = [
        // aufgehobenes „nicht prüfbar“: dessen Grund gehört nicht mehr ins Protokoll
        stateChange
          ? s(d.notes)
              .split("\n")
              .filter((l) => !l.startsWith("Nicht prüfbar:"))
              .join("\n")
          : d.notes,
        s(a.notes),
        a.notInspectable && a.reason ? `Nicht prüfbar: ${s(a.reason)}` : "",
        unknownWork.length ? `Durchgeführt: ${unknownWork.join(", ")}` : "",
      ]
        .map((t) => t.trim())
        .filter((t, i, all) => t && all.indexOf(t) === i)
        .join("\n");
      const body = {
        kinds: d.kinds,
        notInspectable,
        answers,
        maintenance: [...maintenance],
        defects,
        photos: d.photos,
        notes: noteText.slice(0, 5000),
        signature: d.signature ?? null,
        signerName: d.signerName ?? "",
        resultOverride: d.resultOverride,
        resultReason: d.resultReason ?? "",
        resolvedDefects: [...resolved],
        // mit offenem Widerspruch nicht zur Unterschrift bereitlegen
        ready: !conflicts.length,
      };
      const r = (await x.api({
        method: "PUT",
        path: `/inspections/${enc(d.id)}`,
        body,
      })) as { ready: boolean; missing: string[] };
      const result = computeResult({
        notInspectable,
        answers,
        defects: defects as never,
      });
      const openKnown = d.knownDefects.filter(
        (k) =>
          !resolved.has(k.id) && !defects.some((x2) => x2.knownId === k.id),
      );
      const AN: Record<string, string> = {
        ok: "i. O.",
        defect: "Mangel",
        na: "entfällt",
      };
      const status = r.ready && !conflicts.length ? "ready" : "draft";
      // Plan v7 W: Rohdiktat als ausgewertet markieren
      let rawInfo: string | null = null;
      const pendingRaw = (d.rawNotes ?? []).filter((nt) => !nt.evaluated);
      if (mark && pendingRaw.length) {
        const m = (await x.api({
          method: "PATCH",
          path: `/inspections/${enc(d.id)}/raw-notes`,
          body: markIds.length ? { ids: markIds, evaluated: true } : { all: true, evaluated: true },
        })) as { changed: number };
        const left = markIds.length ? pendingRaw.length - m.changed : 0;
        rawInfo = `${m.changed} ${m.changed === 1 ? "Rohnotiz" : "Rohnotizen"} als ausgewertet markiert${left > 0 ? `, ${left} noch offen` : ""}`;
      } else if (pendingRaw.length)
        rawInfo = `${pendingRaw.length} ${pendingRaw.length === 1 ? "Rohnotiz" : "Rohnotizen"} noch nicht ausgewertet (list raw_notes) – nach der Auswertung evaluated: true senden`;
      return compact({
        asset: `${d.asset.code}${d.asset.location ? ` (${d.asset.location})` : ""}`,
        created: announced?.created ?? null,
        typeNote: announced?.typeNote ?? null,
        rawNotes: rawInfo,
        inspectionId: d.id,
        kinds: d.kindLabels.join(", "),
        result: RESULT[result],
        status,
        statusLabel:
          status === "ready"
            ? "bereit zur Unterschrift (in der App)"
            : conflicts.length
              ? "Entwurf – Rückfrage offen"
              : "Entwurf – noch unvollständig",
        stateChange,
        dataChanged: dataChanges,
        checkpoints: cps
          .filter(
            (c) =>
              answers[c.id] &&
              answers[c.id] !== "ok" &&
              !(answers[c.id] === "na" && notApplicable.includes(cpLabel(c.id)!)),
          )
          .map((c) => `${c.label}: ${AN[answers[c.id]]}`),
        notApplicable: notApplicable.length
          ? `${notApplicable.length} ${notApplicable.length === 1 ? "Punkt entfällt" : "Punkte entfallen"} nach den Stammdaten: ${notApplicable.join("; ")}`
          : null,
        defects: defects.map((m) =>
          compact({
            title: m.title,
            ...sevOut(m.severity),
            checkpoint: cpLabel(m.checkpointId),
            known: m.knownId ? "bekannt, weiterhin vorhanden" : null,
          }),
        ),
        fixed: d.knownDefects
          .filter((k) => resolved.has(k.id))
          .map((k) => k.title),
        merged,
        missing: r.missing,
        ask: [
          ...conflicts,
          ...ask,
          ...(openKnown.length
            ? [
                `Bekannte Mängel ohne Angabe (bleiben offen): ${openKnown.map((k) => `${k.title} (defectId ${k.id})`).join("; ")} – noch vorhanden oder behoben?`,
              ]
            : []),
        ],
        notes: notes.length ? notes : null,
        hint: status === "ready" ? SIGN_HINT : null,
      });
    },
  },
];
