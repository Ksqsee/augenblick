import { type CatalogProduct, describeByType, foldText } from "../shared/vocab";
import {
  ApiError,
  arr,
  bool,
  canCreateStructure,
  CategoryInfo,
  checkedFields,
  clamp,
  compact,
  enc,
  errorText,
  int,
  Json,
  lc,
  list,
  NEW_STRUCTURE_HINT,
  NEW_STRUCTURE_NOTE,
  obj,
  properties,
  resolveCategory,
  s,
  str,
  Tool,
  ToolError,
} from "./mcp-core";

export const setupTools: Tool[] = [
  {
    name: "setup",
    title: "Struktur anlegen",
    description:
      "Legt Objekt, Gebäude und Elemente in einem Rutsch an – z. B. nach dem Auswerten eines Grundrisses (get_photo mit „plan:…“), einer Türliste oder eines Prüfprotokolls. Immer zuerst mit `preview: true` aufrufen: zeigt je Gebäude Anzahl je Art und Etage, was neu entsteht und wahrscheinlich schon vorhandene Elemente (gleiche Art, Etage und Standort), ohne etwas zu schreiben. Nach Bestätigung dasselbe mit `preview: false`. Elemente in Laufreihenfolge angeben (Etage, dann Weg) – der Rundgang (tour) hält genau diese Reihenfolge, Etagen von unten nach oben. Je Element optional Hersteller, Typ, Stammdaten (`fields`, Schlüssel aus search(type: \"categories\"), geprüft wie in update_asset), feste Nummer (`number`, z. B. die Ident-Nr. aus dem Protokoll) und ein Katalog-Produkt (`product`: „Hersteller Typ“, füllt leere Stammdaten aus dessen Vorgaben). `count` für gleiche Elemente am selben Standort; `x`/`y` (0–1, relativ zur Bildbreite/-höhe) setzen einen Marker auf dem Grundriss `plan` (Name oder Ebene) des Gebäudes. Objekt mit `access` (Zugang: Schlüssel, Zeiten, Hinweise). Vorhandene Objekte/Gebäude (gleicher Name) werden genutzt, fehlende neu angelegt – das darf nur ein Schreib-Schlüssel (bzw. die Verbindung) einer Person, die Admin oder Inhaber ist; die Vorschau zeigt „wird neu angelegt“ oder sagt, dass das Recht fehlt. Ändern, Löschen und Archivieren von Objekten/Gebäuden gehen über diesen Zugang nie. Elemente brauchen das Recht „darf anlegen“. Weitere Arten (Sprinkler, BMA, RWA …) legt ein Admin in der App als eigene Elementart an (Einstellungen → Prüfvorlagen).",
    inputSchema: obj(
      {
        preview: bool("true = nur Vorschau (zuerst!), false = anlegen"),
        property: obj(
          {
            name: str("Objektname"),
            address: str("Adresse (nur bei neuem Objekt)"),
            access: str(
              "Zugang: Schlüssel, Zeiten, Hinweise (bei neuem Objekt; bei vorhandenem nur mit Admin-Recht)",
            ),
          },
          ["name"],
          "Objekt (vorhanden oder neu)",
        ),
        buildings: arr(
          obj(
            {
              name: str("Gebäudename, z. B. „Haupthaus“"),
              plan: str(
                "Grundriss dieses Gebäudes für Marker: Name oder Ebene (z. B. „EG“ oder „0“)",
              ),
              elements: arr(
                obj(
                  {
                    category: str(
                      "Elementart (Schlüssel oder Bezeichnung, z. B. „Feuerlöscher“)",
                    ),
                    floor: str("Etage, z. B. „EG“"),
                    location: str("Standort, z. B. „Flur vor Raum 0.12“"),
                    count: int(
                      "Anzahl gleicher Elemente hier (Standard 1)",
                      1,
                      50,
                    ),
                    number: int(
                      "feste laufende Nummer im Objekt (bei count > 1 fortlaufend ab hier)",
                      1,
                      99999,
                    ),
                    manufacturer: str("Hersteller"),
                    model: str("Typ/Modell"),
                    product: str(
                      "Katalog-Produkt „Hersteller Typ“ – übernimmt dessen Vorgaben in leere Stammdaten",
                    ),
                    fields: {
                      type: "object",
                      description:
                        'Stammdaten der Elementart als {schlüssel: wert}, z. B. {requirement: "T30-RS", leaves: "2-flügelig", holdOpen: true}',
                      additionalProperties: {
                        type: ["string", "number", "boolean", "null"],
                      },
                    },
                    x: {
                      type: "number",
                      minimum: 0,
                      maximum: 1,
                      description:
                        "Marker-Position horizontal (0 = links, 1 = rechts); nur mit count 1",
                    },
                    y: {
                      type: "number",
                      minimum: 0,
                      maximum: 1,
                      description:
                        "Marker-Position vertikal (0 = oben, 1 = unten); nur mit count 1",
                    },
                  },
                  ["category"],
                ),
                "Elemente in Laufreihenfolge",
                300,
              ),
            },
            ["name"],
          ),
          "Gebäude mit ihren Elementen",
          20,
        ),
      },
      ["preview", "property", "buildings"],
    ),
    readOnly: false,
    run: async (a, x) => {
      const preview = a.preview !== false;
      const pIn = (a.property ?? {}) as Json;
      const pName = s(pIn.name).trim();
      if (!pName) throw new ToolError("property.name fehlt.");
      const access = s(pIn.access).trim();
      const bIn = list(a.buildings);
      if (!bIn.length)
        throw new ToolError(
          "buildings fehlt – mindestens ein Gebäude angeben.",
        );
      const total = bIn.reduce(
        (n, b) =>
          n +
          list(b.elements).reduce((m, e) => m + clamp(e.count, 1, 50, 1), 0),
        0,
      );
      if (total > 300)
        throw new ToolError(
          `${total} Elemente sind zu viele für einen Aufruf (höchstens 300) – bitte je Gebäude oder Etage aufteilen.`,
        );
      const existing = (await properties(x)).find(
        (p) => lc(p.name) === lc(pName),
      );
      const detail = existing
        ? ((await x.api({
            method: "GET",
            path: `/properties/${enc(existing.id)}`,
          })) as Json)
        : null;
      const problems: string[] = [];
      const duplicates: string[] = [];
      // Katalog-Produkte nur laden, wenn eines genannt ist
      let products: CatalogProduct[] | null = null;
      const productOf = async (q: string, category: string) => {
        products ??= (
          (await x
            .api({ method: "GET", path: "/catalog" })
            .catch(() => ({ products: [] }))) as { products?: CatalogProduct[] }
        ).products ?? [];
        const f = foldText(q);
        const pool = products.filter(
          (p) => !p.category || p.category === category,
        );
        return (
          pool.find((p) => foldText(`${p.manufacturer} ${p.model}`) === f) ??
          pool.find((p) => foldText(p.model) === f) ??
          (() => {
            const hits = pool.filter((p) =>
              foldText(`${p.manufacturer} ${p.model}`).includes(f),
            );
            return hits.length === 1 ? hits[0] : null;
          })()
        );
      };
      // vorhandene Elemente (für wahrscheinliche Doppelte) und vergebene Nummern im Objekt
      const have = list(detail?.assets);
      const taken = new Map(
        have
          .filter((e) => e.number != null)
          .map((e) => [Number(e.number), s(e.code)]),
      );
      const wanted = new Map<number, string>();
      // Arten, Stammdaten und Grundrisse vorab auflösen (auch für die Vorschau)
      const plan: {
        name: string;
        id: string | null;
        planId: string | null;
        elements: {
          cat: CategoryInfo;
          floor: string;
          location: string;
          count: number;
          number?: number;
          manufacturer: string;
          model: string;
          attributes: Json;
          x?: number;
          y?: number;
        }[];
      }[] = [];
      for (const b of bIn) {
        const name = s(b.name).trim();
        const found = list(detail?.buildings).find(
          (y) => lc(y.name) === lc(name),
        );
        let planId: string | null = null;
        if (b.plan) {
          const plans = list(detail?.floorPlans).filter(
            (f) => f.buildingId === found?.id,
          );
          const hit =
            plans.find(
              (f) => lc(f.name) === lc(b.plan) || s(f.level) === s(b.plan),
            ) ?? plans.find((f) => lc(f.name).includes(lc(b.plan)));
          if (hit) planId = s(hit.id);
          else
            problems.push(
              `${name}: Grundriss „${s(b.plan)}“ nicht gefunden${found ? "" : " (Gebäude ist neu – Grundriss zuerst in der App hochladen)"} – Marker werden ausgelassen`,
            );
        }
        const elements = [];
        for (const e of list(b.elements)) {
          try {
            const cat = await resolveCategory(x, e.category);
            const count = clamp(e.count, 1, 50, 1);
            const where = [s(e.floor), s(e.location)].filter(Boolean).join(", ");
            const what = `${cat.label}${where ? ` (${where})` : ""}`;
            const hasXY = typeof e.x === "number" && typeof e.y === "number";
            if (hasXY && count > 1)
              problems.push(
                `${name}: Marker nur bei count 1 (${cat.label}, ${s(e.location)})`,
              );
            // Plan v6 F2: Stammdaten geprüft wie in update_asset, Produkt füllt Leeres
            const v = checkedFields(cat, (e.fields ?? {}) as Json);
            if (v.unknown.length)
              problems.push(
                `${name}, ${what}: Felder ${v.unknown.join(", ")} gibt es bei ${cat.label} nicht (möglich: ${cat.attributes.map((f) => f.key).join(", ")}) – ausgelassen`,
              );
            if (v.errors.length)
              throw new ToolError(
                `${what}: ${v.errors.map((er) => er.message).join(" ")}`,
              );
            let attributes: Json = { ...v.values };
            let manufacturer = s(e.manufacturer).trim();
            let model = s(e.model).trim();
            if (s(e.product).trim()) {
              const prod = await productOf(s(e.product), cat.key);
              if (!prod)
                problems.push(
                  `${name}, ${what}: Produkt „${s(e.product)}“ nicht im Katalog (catalog search) – ohne Vorgaben angelegt`,
                );
              else {
                // Plan v7: ein bekannter Typ beschreibt das Element vollständig
                attributes = describeByType(
                  attributes,
                  prod,
                  cat.attributes,
                  cat.key,
                );
                manufacturer ||= prod.manufacturer;
                model ||= prod.model;
              }
            }
            const number =
              e.number != null ? clamp(e.number, 1, 99999, 1) : undefined;
            if (number != null)
              for (let i = 0; i < count; i++) {
                const n = number + i;
                if (taken.has(n))
                  throw new ToolError(
                    `${what}: Nummer ${n} hat in diesem Objekt schon ${taken.get(n)}`,
                  );
                if (wanted.has(n))
                  throw new ToolError(
                    `${what}: Nummer ${n} ist in diesem Aufruf doppelt (auch ${wanted.get(n)})`,
                  );
                wanted.set(n, what);
              }
            // Plan v6 D2: gleiche Art, Etage und Standort gibt es im Gebäude schon
            if (found) {
              const same = have.filter(
                (h) =>
                  h.buildingId === found.id &&
                  h.category === cat.key &&
                  foldText(s(h.floor)) === foldText(s(e.floor)) &&
                  foldText(s(h.location)) === foldText(s(e.location)),
              );
              if (same.length)
                duplicates.push(
                  `${name}: ${count} × ${what} – vorhanden: ${same
                    .slice(0, 5)
                    .map((h) => s(h.code))
                    .join(
                      ", ",
                    )}. Wahrscheinlich doppelt – nur anlegen, wenn wirklich zusätzlich.`,
                );
            }
            elements.push({
              cat,
              floor: s(e.floor),
              location: s(e.location),
              count,
              ...(number != null ? { number } : {}),
              manufacturer,
              model,
              attributes,
              ...(hasXY && count === 1 && planId
                ? { x: Number(e.x), y: Number(e.y) }
                : {}),
            });
          } catch (err) {
            problems.push(`${name}: ${errorText(err)}`);
          }
        }
        plan.push({ name, id: found ? s(found.id) : null, planId, elements });
      }
      const newTotal = plan.reduce(
        (n, b) => n + b.elements.reduce((m, e) => m + e.count, 0),
        0,
      );
      if (preview) {
        // nur die Vorschau fragt das Recht vorab ab; beim Anlegen entscheidet die API (403 → Hinweis unten)
        const structureOk =
          !existing || plan.some((b) => !b.id)
            ? await canCreateStructure(x)
            : true;
        const isNew = structureOk ? "wird neu angelegt" : "neu – fehlt";
        if (!structureOk) {
          if (!existing)
            problems.push(`Objekt „${pName}“ ist neu – ${NEW_STRUCTURE_NOTE}`);
          for (const b of plan)
            if (!b.id)
              problems.push(
                `Gebäude „${b.name}“ ist neu – ${NEW_STRUCTURE_NOTE}`,
              );
        }
        return compact({
          preview: true,
          property: `${pName} (${existing ? "vorhanden" : isNew})`,
          access: access || null,
          buildings: plan.map((b) => {
            const byArt: Record<string, number> = {};
            const byFloor: Record<string, number> = {};
            for (const e of b.elements) {
              byArt[e.cat.label] = (byArt[e.cat.label] ?? 0) + e.count;
              byFloor[e.floor || "ohne Etage"] =
                (byFloor[e.floor || "ohne Etage"] ?? 0) + e.count;
            }
            return compact({
              building: `${b.name} (${b.id ? "vorhanden" : isNew})`,
              elements: b.elements.reduce((n, e) => n + e.count, 0),
              byArt,
              byFloor,
              withData:
                b.elements
                  .filter(
                    (e) =>
                      Object.keys(e.attributes).length ||
                      e.manufacturer ||
                      e.number != null,
                  )
                  .reduce((n, e) => n + e.count, 0) || null,
              markers: b.elements.filter((e) => e.x != null).length || null,
            });
          }),
          total: newTotal,
          possibleDuplicates: duplicates,
          problems,
          next: duplicates.length
            ? "Zur Bestätigung zeigen und die wahrscheinlich doppelten Elemente nachfragen (weglassen oder bewusst zusätzlich); dann mit preview: false anlegen."
            : "Zur Bestätigung zeigen; dann mit preview: false anlegen.",
        });
      }
      let propertyId = existing?.id ?? null;
      if (!propertyId) {
        try {
          propertyId = (
            (await x.api({
              method: "POST",
              path: "/properties",
              body: { name: pName, address: s(pIn.address), access },
            })) as { id: string }
          ).id;
        } catch (e) {
          if (e instanceof ApiError && e.status === 403)
            throw new ToolError(NEW_STRUCTURE_HINT(`Objekt „${pName}“`));
          throw e;
        }
      } else if (access && detail && s(detail.access) !== access) {
        // Zugang am vorhandenen Objekt: nur mit Admin-Recht (sonst Hinweis, Elemente trotzdem anlegen)
        try {
          await x.api({
            method: "PATCH",
            path: `/properties/${enc(propertyId)}`,
            body: {
              name: detail.name,
              address: s(detail.address),
              description: s(detail.description),
              contactName: s(detail.contactName),
              contactPhone: s(detail.contactPhone),
              contactEmail: s(detail.contactEmail),
              buildingType: detail.buildingType ?? "general",
              pdfPattern: detail.pdfPattern ?? null,
              access,
            },
          });
        } catch (e) {
          problems.push(
            e instanceof ApiError && e.status === 403
              ? "Zugang nicht gespeichert: Objekte ändern nur Admins (in der App: Objekt → Bearbeiten)."
              : `Zugang nicht gespeichert: ${errorText(e)}`,
          );
        }
      }
      const created: Json[] = [];
      const failed: string[] = [];
      for (const b of plan) {
        let bid = b.id;
        if (!bid) {
          try {
            bid = (
              (await x.api({
                method: "POST",
                path: `/properties/${enc(propertyId)}/buildings`,
                body: { name: b.name },
              })) as { id: string }
            ).id;
          } catch (e) {
            failed.push(
              e instanceof ApiError && e.status === 403
                ? NEW_STRUCTURE_HINT(`Gebäude „${b.name}“`)
                : `Gebäude ${b.name}: ${errorText(e)}`,
            );
            continue;
          }
        }
        const codes: string[] = [];
        let markers = 0;
        for (const e of b.elements) {
          for (let i = 0; i < e.count; i++) {
            try {
              // nacheinander anlegen: die Reihenfolge ist die Laufreihenfolge (sort_index)
              const r = (await x.api({
                method: "POST",
                path: "/assets",
                body: {
                  buildingId: bid,
                  category: e.cat.key,
                  floor: e.floor,
                  location: e.location,
                  manufacturer: e.manufacturer,
                  model: e.model,
                  attributes: e.attributes,
                  ...(e.number != null ? { number: e.number + i } : {}),
                },
              })) as { id: string; code: string };
              codes.push(r.code);
              if (e.x != null && b.planId) {
                await x.api({
                  method: "PUT",
                  path: `/assets/${enc(r.id)}/marker`,
                  body: { floorPlanId: b.planId, x: e.x, y: e.y },
                });
                markers++;
              }
            } catch (err) {
              failed.push(
                `${b.name}, ${e.cat.label} ${e.location}: ${errorText(err)}`,
              );
              // Ohne Recht zum Anlegen scheitert jedes weitere Element genauso
              if (err instanceof ApiError && err.status === 403) break;
            }
          }
        }
        created.push(
          compact({
            building: b.name,
            elements: codes.length,
            codes: codes.slice(0, 60).join(", "),
            more: codes.length > 60 ? codes.length - 60 : null,
            markers: markers || null,
          }),
        );
      }
      const n = created.reduce((m, c) => m + Number(c.elements ?? 0), 0);
      if (!n && failed.length)
        throw new ToolError(
          `Nichts angelegt. ${failed.slice(0, 5).join(" | ")}`,
        );
      return compact({
        property: pName,
        created,
        failed,
        problems,
        possibleDuplicates: duplicates,
        next: n
          ? 'Rundgang starten mit tour(action: "start", building: …).'
          : null,
      });
    },
  },
];
