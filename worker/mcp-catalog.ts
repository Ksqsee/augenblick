import { expandCatalogDefects, splitFindings } from "../shared/duplicates";
import { type CatalogDefect, expandTerms, matchCatalogDefects, suggestProducts } from "../shared/vocab";
import {
  ADMIN_ONLY,
  ApiError,
  arr,
  bool,
  compact,
  Json,
  lc,
  list,
  obj,
  resolveCategory,
  s,
  sev,
  SEVERITY,
  sevOut,
  str,
  Tool,
  ToolError,
} from "./mcp-core";

export const catalogTools: Tool[] = [
  {
    name: "catalog",
    title: "Katalog",
    description:
      'Fachwissen des Workspaces: Produkte (Hersteller, Typ, Art, Aliasse = so, wie der Typ in Listen und Ansagen heißt, Anforderung der Tür keine/RS/T30/T30-RS/T90/T90-RS, Vorgabewerte der Stammdaten wie {closer: true, dropSeal: true}, Zulassung und gültig bis), typische Mängel (Titel, Synonyme, Schwere, Maßnahme, Art, zugeordnete Leistungen `serviceKeys` mit Menge `quantity`), Leistungen (Kürzel `key`, Bezeichnung, Einheit, Preis netto, Art maintenance|repair|labor, Bedingung auf Stammdaten wie {requirement: ["T30-RS"], leaves: "1-flügelig"}) und Begriffe (Abkürzung → Bedeutung, z. B. OTS → Obentürschließer). Aus Mängeln und Leistungen rechnet die App die Angebotsliste eines Objekts. `action: "search"` mit `list` (products|defects|services|terms, ohne = alle) und optional `query`/`category`. `action: "suggest"` mit `text` (z. B. ein Befund „OTS zieht nicht zu“ – mehrere Befunde in einem Satz werden einzeln unter `findings` zugeordnet): passende Katalog-Mängel mit Schwere und Maßnahme und ausgeschriebene Begriffe; mit `manufacturer`/`model` passende Produkte. `action: "upsert"` mit `list` und `items` (höchstens 200): legt neu an oder ändert vorhandene Einträge mit gleichem Schlüssel (Hersteller+Typ, Art+Titel, Kürzel, Begriff); nur genannte Felder ändern sich – so baust du den Katalog aus Datenblättern, Prüfprotokollen oder Preislisten auf (Leistungen vor den Mängeln anlegen, die auf sie verweisen). Immer zuerst mit `preview: true` (Standard) aufrufen und die Vorschau zeigen, nach Bestätigung mit `preview: false`. Unbekannte Felder und unbekannte Stammdaten in `defaults` werden je Eintrag als Fehler gemeldet. Anlegen/Ändern darf nur ein Schreib-Schlüssel einer Admin- oder Inhaber-Person; Löschen: Das können nur Admins in der App (Einstellungen → Produkt- und Mängelkatalog). Beispiel: {action: "upsert", list: "defects", preview: true, items: [{title: "Haftmagnet brummt", severity: "low", measure: "Netzteil prüfen", category: "Feststellanlage"}]}.',
    inputSchema: obj(
      {
        action: str("search, suggest oder upsert", {
          enum: ["search", "suggest", "upsert"],
        }),
        list: str("Katalogliste", { enum: ["products", "defects", "services", "terms"] }),
        query: str("search: Suchbegriff"),
        category: str(
          "Elementart (Schlüssel oder Bezeichnung) zum Eingrenzen, z. B. „Feststellanlage“",
        ),
        text: str("suggest: Befund oder Diktat, z. B. „OTS schließt nicht“"),
        manufacturer: str("suggest: Hersteller für Produktvorschläge"),
        model: str("suggest: Typ/Modell für Produktvorschläge"),
        preview: bool(
          "upsert: true = nur Vorschau (Standard, zuerst!), false = speichern",
        ),
        items: arr(
          obj({
            manufacturer: str("products: Hersteller"),
            model: str("products: Typ/Modell"),
            defaults: {
              type: "object",
              description:
                'products: Vorgabewerte der Stammdaten als {feld: wert}; Felder der Art aus search(type: "categories")',
              additionalProperties: {
                type: ["string", "number", "boolean", "null"],
              },
            },
            approval: str(
              "products: Zulassung/Prüfzeugnis, z. B. „Z-6.20-1234“",
            ),
            approvalValidUntil: str("products: Zulassung gültig bis (JJJJ-MM-TT)"),
            requirement: str(
              "products: Anforderung der Tür: keine, RS, T30, T30-RS, T90 oder T90-RS",
            ),
            aliases: arr(
              { type: "string" },
              "products: so, wie der Typ in Listen und Ansagen genannt wird, z. B. „SK32“, „T30 RS“",
              30,
            ),
            note: str("products/defects/services: Notiz"),
            title: str("defects: Bezeichnung des Mangels; services: Bezeichnung der Leistung"),
            serviceKeys: arr(
              { type: "string" },
              "defects: Kürzel der Leistungen für die Angebotsliste (die zur Tür passende Bedingung entscheidet)",
              12,
            ),
            quantity: {
              type: "number",
              description: "defects: Menge je Mangel (Standard 1), z. B. 5 für 5 lfm",
            },
            key: str("services: Kürzel, eindeutig, z. B. „IS-SCHWELLE“ oder „4.003“"),
            unit: str("services: Einheit, z. B. Stk, lfm, h"),
            price: { type: "number", description: "services: Preis netto in Euro" },
            kind: str("services: Art der Leistung", {
              enum: ["maintenance", "repair", "labor"],
            }),
            condition: {
              type: "object",
              description:
                'services: Bedingung auf Stammdaten der Art, z. B. {requirement: ["T30-RS", "T90-RS"], leaves: "1-flügelig", closer: true}',
              additionalProperties: {
                type: ["string", "number", "boolean", "array"],
              },
            },
            synonyms: arr(
              { type: "string" },
              "defects: andere Formulierungen, wie man sie vor Ort sagt",
              20,
            ),
            severity: SEVERITY,
            measure: str("defects: übliche Maßnahme"),
            term: str("terms: Abkürzung/Begriff, z. B. „OTS“"),
            meaning: str("terms: Bedeutung, z. B. „Obentürschließer“"),
            category: str(
              "products/defects/services: Elementart (Schlüssel oder Bezeichnung) oder leer = alle",
            ),
          }),
          "upsert: Einträge der Liste `list`",
          200,
        ),
      },
      ["action"],
    ),
    readOnly: false,
    run: async (a, x) => {
      const action = s(a.action);
      const kind = s(a.list);
      const cat = lc(a.category) ? await resolveCategory(x, a.category) : null;
      const cats = await x.categories();
      const label = (k: unknown) =>
        k ? (cats.find((c) => c.key === k)?.label ?? s(k)) : null;
      if (action === "search") {
        const kinds = kind ? [kind] : ["products", "defects", "services", "terms"];
        const out: Json = {};
        for (const k of kinds) {
          const qs = new URLSearchParams();
          if (lc(a.query)) qs.set("q", s(a.query));
          if (cat) qs.set("category", cat.key);
          const rows = (await x.api({
            method: "GET",
            path: `/catalog/${k}?${qs}`,
          })) as Json[];
          out[k] = rows.slice(0, 100).map((r) =>
            k === "products"
              ? compact({
                  manufacturer: r.manufacturer,
                  model: r.model,
                  art: label(r.category),
                  requirement: r.requirement || null,
                  aliases: (r.aliases as string[])?.length
                    ? (r.aliases as string[]).join("; ")
                    : null,
                  defaults:
                    r.defaults && Object.keys(r.defaults as Json).length
                      ? r.defaults
                      : null,
                  approval: r.approval,
                  approvalValidUntil: r.approvalValidUntil ?? null,
                  note: r.note || null,
                })
              : k === "defects"
                ? compact({
                    title: r.title,
                    ...sevOut(r.severity),
                    measure: r.measure,
                    art: label(r.category),
                    synonyms: (r.synonyms as string[])?.length
                      ? (r.synonyms as string[]).join("; ")
                      : null,
                    serviceKeys: (r.serviceKeys as string[])?.length
                      ? r.serviceKeys
                      : null,
                    quantity:
                      (r.serviceKeys as string[])?.length && r.quantity !== 1
                        ? r.quantity
                        : null,
                  })
                : k === "services"
                  ? compact({
                      key: r.key,
                      title: r.title,
                      price: r.price,
                      unit: r.unit,
                      kind: r.kind,
                      art: label(r.category),
                      condition:
                        r.condition && Object.keys(r.condition as Json).length
                          ? r.condition
                          : null,
                      note: r.note || null,
                    })
                  : { term: r.term, meaning: r.meaning },
          );
          if (rows.length > 100) out[`more_${k}`] = rows.length - 100;
        }
        return out;
      }
      if (action === "suggest") {
        const c = (await x.api({ method: "GET", path: "/catalog" })) as {
          products: Parameters<typeof suggestProducts>[1];
          defects: CatalogDefect[];
          terms: { term: string; meaning: string }[];
        };
        const text = s(a.text);
        if (!text && !lc(a.manufacturer) && !lc(a.model))
          throw new ToolError(
            "suggest braucht `text` oder `manufacturer`/`model`.",
          );
        // v6 C3: mehrere Befunde in einem Satz einzeln zuordnen; Katalog-Einträge auch mit ausgeschriebenen Begriffen
        const pool = expandCatalogDefects(c.defects, c.terms);
        const parts = text ? splitFindings(text) : [];
        const expanded = expandTerms(text, c.terms);
        const perPart = parts.map((p) => {
          const e = expandTerms(p, c.terms);
          return {
            text: p,
            expanded: e,
            hits: matchCatalogDefects(e, pool, { category: cat?.key, limit: 3 }),
          };
        });
        const defects = parts.length === 1 ? perPart[0].hits : [];
        const products =
          lc(a.manufacturer) || lc(a.model)
            ? suggestProducts(
                { manufacturer: s(a.manufacturer), model: s(a.model) },
                c.products,
                cat?.key,
              )
            : [];
        const line = (m: (typeof defects)[number]) =>
          compact({
            title: m.defect.title,
            severity: m.defect.severity,
            severityLabel: sev(m.defect.severity),
            measure: m.defect.measure,
            art: label(m.defect.category),
            match: `${Math.round(m.score * 100)} %`,
          });
        return compact({
          understood: expanded !== text ? expanded : null,
          defects: defects.map(line),
          findings:
            parts.length > 1
              ? perPart.map((p) =>
                  compact({
                    text: p.text,
                    understood: p.expanded !== p.text ? p.expanded : null,
                    defects: p.hits.map(line),
                    hint: p.hits.length ? null : "kein passender Katalog-Mangel",
                  }),
                )
              : null,
          products: products.map((p) =>
            compact({
              manufacturer: p.manufacturer,
              model: p.model,
              requirement: p.requirement || null,
              aliases: p.aliases?.length ? p.aliases.join("; ") : null,
              defaults: Object.keys(p.defaults).length ? p.defaults : null,
              approval: p.approval,
            }),
          ),
          hint:
            text && !perPart.some((p) => p.hits.length)
              ? "Kein passender Katalog-Mangel – mit upsert ergänzen, wenn er öfter vorkommt."
              : null,
        });
      }
      if (action === "upsert") {
        if (!["products", "defects", "services", "terms"].includes(kind))
          throw new ToolError(
            "`list` fehlt: products, defects, services oder terms.",
          );
        const items = list(a.items);
        if (!items.length) throw new ToolError("`items` ist leer.");
        if (items.length > 200)
          throw new ToolError(
            "Höchstens 200 Einträge je Aufruf – bitte aufteilen.",
          );
        // Art als Bezeichnung („Feststellanlage“) → Schlüssel
        const prepared: Json[] = [];
        for (const it of items) {
          const e: Json = { ...it };
          if (kind === "terms") delete e.category;
          else if (lc(e.category))
            e.category = (await resolveCategory(x, e.category)).key;
          else if (cat) e.category = cat.key;
          prepared.push(e);
        }
        try {
          const r = (await x.api({
            method: "POST",
            path: "/catalog/batch",
            body: { kind, items: prepared, dryRun: a.preview !== false },
          })) as Json;
          return compact({
            preview: r.dryRun
              ? "nur Vorschau – nach Bestätigung mit preview: false speichern"
              : null,
            saved: r.dryRun ? null : true,
            create: (r.create as string[])?.length ? r.create : null,
            update: (r.update as Json[])?.length
              ? (r.update as Json[]).map(
                  (u) => `${s(u.entry)} (${(u.changes as string[]).join(", ")})`,
                )
              : null,
            unchanged: r.unchanged || null,
            errors: (r.errors as Json[])?.length
              ? (r.errors as Json[]).map(
                  (e) => `${Number(e.index) + 1}. ${s(e.error)}`,
                )
              : null,
            warnings: (r.warnings as Json[])?.length
              ? (r.warnings as Json[]).map(
                  (w) => `${Number(w.index) + 1}. ${s(w.warning)}`,
                )
              : null,
          });
        } catch (e) {
          if (e instanceof ApiError && e.status === 403)
            throw new ToolError(
              `Katalog ändern: ${ADMIN_ONLY} (Einstellungen → Produkt- und Mängelkatalog) – oder über einen Schreib-Schlüssel einer Admin- bzw. Inhaber-Person. Lesen und suggest gehen weiterhin.`,
            );
          throw e;
        }
      }
      throw new ToolError("`action` muss search, suggest oder upsert sein.");
    },
  },
];
