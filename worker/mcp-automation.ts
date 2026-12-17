import { SEVERITIES } from "../shared/catalog";
import { dayIn, monthRange } from "../shared/dates";
import { normalizeOffer, offerText } from "../shared/offer";
import {
  ADMIN_ONLY,
  ApiError,
  clamp,
  compact,
  enc,
  int,
  Json,
  lc,
  obj,
  properties,
  resolveProperty,
  RESULT,
  s,
  str,
  Tool,
  ToolError,
} from "./mcp-core";
import { dateArg, fmt, tzOf } from "./mcp-help";

export const automationTools: Tool[] = [
  {
    name: "autopilot",
    title: "Autopilot",
    description:
      'Den Autopiloten (Kreislauf aus Schritten wie Planen, Zuweisen, Nachhalten) ansehen und bedienen. `action: "view"`: Schritte mit Stufe (Aus, Vorschlagen, Automatisch) und letzter Ausführung, dazu das Protokoll (neueste zuerst). `action: "run"` mit `step` (Schlüssel aus view): den Schritt jetzt einmal ausführen. `action: "undo"` mit `entry` (ID aus dem Protokoll, nur wenn undoable): einen Eintrag rückgängig machen (z. B. angelegte, noch unbearbeitete Aufgaben wieder entfernen). Je Protokolleintrag `id` und `undoable`. Stufen ändern: Das können nur Admins in der App (Einstellungen → Erweiterte Einstellungen → Automatik) – über diesen Zugang nie.',
    inputSchema: obj(
      {
        action: str("view, run oder undo", { enum: ["view", "run", "undo"] }),
        step: str(
          "nur run: Schlüssel des Schritts aus view, z. B. „plan_week“",
        ),
        entry: str("nur undo: ID des Protokolleintrags"),
        limit: int("view: Anzahl Protokolleinträge (Standard 20)", 1, 100),
      },
      ["action"],
    ),
    readOnly: false,
    destructive: true,
    run: async (a, x) => {
      if (a.action === "run") {
        const steps = (await x.api({
          method: "GET",
          path: "/automation",
        })) as Json[];
        const st = steps.find(
          (v) => v.key === a.step || lc(v.title) === lc(a.step),
        );
        if (!st)
          throw new ToolError(
            `Schritt „${s(a.step)}“ unbekannt. Möglich: ${steps.map((v) => `${s(v.key)} (${s(v.title)})`).join(", ")}.`,
          );
        if (st.adminOnly)
          throw new ToolError(`„${s(st.title)}“: ${ADMIN_ONLY}`);
        try {
          const r = (await x.api({
            method: "POST",
            path: `/automation/${enc(s(st.key))}/run`,
          })) as Json;
          return { step: st.title, done: r.done };
        } catch (e) {
          if (e instanceof ApiError && e.status === 403)
            throw new ToolError(`„${s(st.title)}“ ausführen: ${ADMIN_ONLY}`);
          throw e;
        }
      }
      if (a.action === "undo") {
        if (!a.entry)
          throw new ToolError(
            'entry fehlt – autopilot(action: "view") zeigt je Eintrag `id` und `undoable`.',
          );
        let r: Json;
        try {
          r = (await x.api({
            method: "POST",
            path: `/automation/log/${enc(s(a.entry))}/undo`,
          })) as Json;
        } catch (e) {
          if (e instanceof ApiError && e.status === 403)
            throw new ToolError(
              `Diesen Eintrag rückgängig machen darf nur, wem er etwas zugewiesen hat – sonst: ${ADMIN_ONLY}`,
            );
          throw e;
        }
        return compact({
          undone: true,
          reverted: r.reverted,
          kept: Number(r.kept)
            ? `${s(r.kept)} blieb(en), weil schon jemand daran arbeitet`
            : null,
        });
      }
      const f = await fmt(x);
      const MODE: Record<string, string> = {
        off: "Aus",
        suggest: "Vorschlagen",
        auto: "Automatisch",
      };
      const [steps, log] = await Promise.all([
        x.api({ method: "GET", path: "/automation" }) as Promise<Json[]>,
        x.api({
          method: "GET",
          path: `/automation/log?limit=${clamp(a.limit, 1, 100, 20)}`,
        }) as Promise<Json[]>,
      ]);
      return {
        steps: steps.map((v) =>
          compact({
            step: v.key,
            title: v.title,
            mode: MODE[s(v.mode)] ?? v.mode,
            effective:
              v.effectiveMode && v.effectiveMode !== v.mode
                ? `${MODE[s(v.effectiveMode)] ?? v.effectiveMode} (Autopilot aus)`
                : null,
            what: v.description,
            lastRun: f.dayTime(v.lastRunAt),
            adminOnly: v.adminOnly ? true : null,
          }),
        ),
        // v6 B7: je Eintrag ID und ob er sich rückgängig machen lässt (undo mit entry: id)
        log: log.map((e) =>
          compact({
            id: e.id,
            at: f.dayTime(e.at),
            step: e.title,
            summary: e.summary,
            by: e.actorName,
            undone: e.undoneAt ? true : null,
            undoable: !!e.undoable,
          }),
        ),
        note: `Stufen ändern: ${ADMIN_ONLY} (Einstellungen → Erweiterte Einstellungen → Automatik)`,
      };
    },
  },
  {
    name: "report",
    title: "Kennzahlen und Angebotsliste",
    description:
      "what: \"offer\" mit property liefert die Angebotsliste des Objekts in Kurzform (Leistung, Menge × Einzelpreis, Türnummern, Summe netto, nicht zugeordnete Mängel) – eine Liste zum Weiterverarbeiten, kein Versand. Sonst (what: \"figures\"): Kennzahlen als fertiger Text für einen Zeitraum und optional ein Objekt: Prüfungen (Anzahl, Ergebnisse, Nachprüfungen), Prüfquote (Anteil der schon einmal geprüften Elemente, die nicht überfällig sind – nie geprüfte stehen getrennt), neue und behobene Mängel nach Schwere, mittlere Behebungsdauer (ungültige Mängel zählen nicht), offene Mängel und Aufgaben, Entwürfe und Unterschrifts-Rückstau, Begehungen. Zeitraum in der Zeitzone des Workspaces: `month` („2026-10“, ganzer Monat bis zum letzten Tag), `year` (2026) oder `from`/`to` (ISO oder „30.11.“); Standard: die letzten 30 Tage. Gut als Grundlage für einen Monatsbericht. Nur lesend.",
    inputSchema: obj({
      what: str(
        "figures (Standard) = Kennzahlen; offer = Angebotsliste eines Objekts aus den offenen Mängeln (Position, Menge, Türnummern, Preis, nicht zugeordnete Mängel) – braucht property",
        { enum: ["figures", "offer"] },
      ),
      property: str("Objektname; ohne Angabe alle im Zugriffsbereich (bei offer Pflicht)"),
      month: str("Monat „JJJJ-MM“, z. B. „2026-10“"),
      year: int("Kalenderjahr", 2000, 2100),
      from: str("ab (Datum)"),
      to: str("bis einschließlich (Datum)"),
    }),
    readOnly: true,
    run: async (a, x) => {
      // Plan v7 X: Angebotsliste in Kurzform (dieselben Daten wie Objekt → Angebot in der App)
      if (a.what === "offer") {
        if (!a.property)
          throw new ToolError(
            'Für die Angebotsliste ein Objekt angeben (property). Objekte liefert search(type: "properties").',
          );
        const p = await resolveProperty(x, a.property);
        let raw: unknown;
        try {
          raw = await x.api({ method: "GET", path: `/properties/${enc(p.id)}/offer` });
        } catch (e) {
          // Preise sind intern: ab Prüfer (Schlüssel „Lesen und schreiben“), nicht mit Leseschlüssel oder Lesezugriff
          if (e instanceof ApiError && e.status === 403)
            throw new ToolError(
              "Die Angebotsliste enthält Preise und ist erst ab der Rolle Prüfer lesbar – dieser Zugang (Schlüssel „Nur lesen“ bzw. Lesezugriff) darf sie nicht abrufen. Mit einem Schlüssel „Lesen und schreiben“ einer Person ab Prüfer geht es; Kennzahlen (what: \"figures\") gehen auch so.",
            );
          throw e;
        }
        const offer = normalizeOffer(raw);
        return offerText(offer, p.name);
      }
      const prop = a.property ? await resolveProperty(x, a.property) : null;
      const tz = await tzOf(x);
      const de = (ms: number) => {
        const [y, m, d] = dayIn(ms, tz).split("-");
        return `${d}.${m}.${y}`;
      };
      let from: number;
      let to: number;
      try {
        if (a.month) {
          // v6 E2: Monatsgrenzen in der Zeitzone des Workspaces – „bis 30.11.“, nicht „bis 01.12.“
          ({ from, to } = monthRange(s(a.month), tz));
        } else if (a.year) {
          from = monthRange(`${Number(a.year)}-01`, tz).from;
          to = monthRange(`${Number(a.year)}-12`, tz).to;
        } else {
          to =
            (await dateArg(x, a.to, "to", { allowPast: true, time: "end" })) ??
            Date.now();
          from =
            (await dateArg(x, a.from, "from", { allowPast: true, time: "start" })) ??
            to - 30 * 86_400_000;
        }
      } catch (e) {
        if (e instanceof Error && !(e instanceof ApiError)) throw new ToolError(e.message);
        throw e;
      }
      if (from > to) throw new ToolError("from liegt nach to.");
      const pq = prop ? `&propertyId=${enc(prop.id)}` : "";
      const [insp, defects, tasks, props, walks, drafts] = await Promise.all([
        x.api({
          method: "GET",
          path: `/inspections?status=submitted&from=${from}&to=${to}${pq}`,
        }) as Promise<Json[]>,
        x.api({ method: "GET", path: "/defects?status=all" }) as Promise<
          Json[]
        >,
        x.api({ method: "GET", path: "/tasks" }) as Promise<Json[]>,
        properties(x),
        x.api({ method: "GET", path: "/walkthroughs" }) as Promise<Json[]>,
        x
          .api({ method: "GET", path: `/inspections?status=draft${pq}` })
          .catch(() => []) as Promise<Json[]>,
      ]);
      const inProp = (r: Json) => !prop || r.propertyId === prop.id;
      const all = defects.filter(inProp);
      // v6 B8: ungültige Mängel (Duplikat/Fehleintrag) zählen weder als neu noch in Quote und Dauer
      const ds = all.filter((d) => d.status !== "invalid");
      const inPeriod = (v: unknown) => Number(v) >= from && Number(v) <= to;
      const newD = ds.filter((d) => inPeriod(d.createdAt));
      const invalidD = all.filter((d) => d.status === "invalid" && inPeriod(d.invalidAt));
      const fixed = ds.filter((d) => d.status === "resolved" && inPeriod(d.resolvedAt));
      const durations = fixed
        .map((d) => (Number(d.resolvedAt) - Number(d.createdAt)) / 86_400_000)
        .filter((v) => v >= 0);
      const openNow = ds.filter((d) => d.status === "open");
      const ps = props.filter((p) => !prop || p.id === prop.id);
      const el = ps.reduce((n, p) => n + Number(p.assets), 0);
      const overdue = ps.reduce((n, p) => n + Number(p.overdue), 0);
      const never = ps.reduce((n, p) => n + Number(p.never), 0);
      const byResult: Record<string, number> = {};
      for (const i of insp)
        byResult[RESULT[s(i.result)] ?? s(i.result)] =
          (byResult[RESULT[s(i.result)] ?? s(i.result)] ?? 0) + 1;
      const bySev = (rows: Json[]) =>
        (["critical", "high", "medium", "low"] as const)
          .map(
            (k) =>
              [
                SEVERITIES[k],
                rows.filter((d) => d.severity === k).length,
              ] as const,
          )
          .filter(([, n]) => n)
          .map(([l, n]) => `${n} ${l.toLowerCase()}`)
          .join(", ") || "0";
      const ts = tasks
        .filter(inProp)
        .filter((t) => t.status === "open" || t.status === "in_progress");
      const lateTasks = ts.filter(
        (t) => typeof t.dueAt === "number" && Number(t.dueAt) < Date.now(),
      );
      const wk = walks
        .filter(inProp)
        .filter((w) => w.status === "submitted" && inPeriod(w.inspectedAt));
      const pct = (n: number, of: number) =>
        of ? `${Math.round((n / of) * 100)} %` : "–";
      // v6 E3: Quote nur über schon einmal geprüfte Elemente; nie geprüfte getrennt
      const checked = el - never;
      const ready = drafts.filter((d) => d.readyAt);
      const oldestReady = ready.reduce<number | null>(
        (m, d) => (m == null || Number(d.readyAt) < m ? Number(d.readyAt) : m),
        null,
      );
      return [
        `Kennzahlen ${prop ? `„${prop.name}“` : "alle Objekte"} · ${de(from)} bis ${de(to)}`,
        "",
        "Prüfungen",
        `- durchgeführt: ${insp.length}${
          insp.length
            ? ` (${Object.entries(byResult)
                .map(([k, v]) => `${v} ${k}`)
                .join(", ")})`
            : ""
        }`,
        `- davon Nachprüfungen: ${insp.filter((i) => i.purpose === "follow_up").length}`,
        `- Prüfquote heute: ${pct(checked - overdue, checked)} der ${checked} schon geprüften Elemente fristgerecht (${overdue} überfällig)`,
        `- nie geprüft: ${never} von ${el} Elementen (nicht in der Quote)`,
        `- in Arbeit: ${drafts.length - ready.length} Entwürfe; Unterschrifts-Rückstau: ${ready.length}${oldestReady ? ` (älteste bereit seit ${de(oldestReady)})` : ""}`,
        "",
        "Mängel",
        `- neu: ${newD.length} (${bySev(newD)}); davon aus Begehungen: ${newD.filter((d) => d.walkthroughId).length}`,
        `- behoben: ${fixed.length}${durations.length ? `, im Mittel nach ${(durations.reduce((m, v) => m + v, 0) / durations.length).toFixed(1).replace(".", ",")} Tagen` : ""}`,
        ...(invalidD.length
          ? [`- als ungültig markiert: ${invalidD.length} (Duplikat/Fehleintrag, zählen nicht mit)`]
          : []),
        `- offen heute: ${openNow.length} (${bySev(openNow)}); ohne Aufgabe: ${openNow.filter((d) => d.withoutTask).length}`,
        "",
        "Aufgaben",
        `- offen: ${ts.length}, davon überfällig: ${lateTasks.length}`,
        "",
        "Begehungen",
        `- durchgeführt: ${wk.length}${wk.length ? ` (${wk.map((w) => `${de(Number(w.inspectedAt))} ${s(w.propertyName)}`).join("; ")})` : ""}`,
      ].join("\n");
    },
  },
];
