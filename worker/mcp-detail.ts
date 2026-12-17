import {
  ApiError,
  INSP_STATUS,
  Json,
  RESULT,
  SIGN_HINT,
  TASK_STATUS,
  Tool,
  ToolError,
  assetId,
  assetLine,
  b64,
  bool,
  catLabel,
  checkpointBrief,
  compact,
  day,
  dayTime,
  defectLine,
  enc,
  inspStatus,
  list,
  obj,
  photoRef,
  planRef,
  resolveProperty,
  s,
  scheduleCheckpoints,
  sev,
  sevOut,
  str,
  taskLine,
} from "./mcp-core";

export const detailTools: Tool[] = [
  {
    name: "get",
    title: "Abrufen",
    description:
      "Ein Ding vollständig, mit Verlauf und Foto-Verweisen. `kind` + `ref`: asset (ref = Code, Etikett oder „Tür 36“ mit `property`; liefert Stammdaten mit fehlenden Feldern, Prüfpunkte in Kurzform – Volltext mit `detail: true` –, letzte Prüfungen, offene Mängel, Fotos), property (Objektname; mit Ansprechperson und Zugang), defect (defectId), task (taskId), inspection (inspectionId), walkthrough (walkthroughId). Foto- und Grundriss-Verweise (`foto:…`, `plan:…`) kann get_photo als Bild laden – z. B. um ein Typenschild zu lesen.",
    inputSchema: obj(
      {
        kind: str("Art", {
          enum: [
            "asset",
            "property",
            "defect",
            "task",
            "inspection",
            "walkthrough",
          ],
        }),
        ref: str(
          "Code (asset), Name (property) oder ID (aus list/search/briefing)",
        ),
        property: str("nur asset: Objekt (Name), wenn ref eine Nummer wie „Tür 36“ ist"),
        detail: bool("nur asset: Prüfpunkte im Volltext statt Kurzform"),
      },
      ["kind", "ref"],
    ),
    readOnly: true,
    run: async (a, x) => {
      const ref = s(a.ref).trim();
      const notFound = (what: string, hint: string) => (e: unknown) => {
        if (e instanceof ApiError && e.status === 404)
          throw new ToolError(`${what} „${ref}“ nicht gefunden. ${hint}`);
        throw e;
      };
      switch (a.kind) {
        case "asset": {
          // Plan v6 F1: Stammdaten, Prüfpunkte (Kurzform), letzte Prüfungen, offene Mängel, Foto-Verweise
          const id = await assetId(x, ref, a.property);
          const r = (await x.api({
            method: "GET",
            path: `/assets/${enc(id)}`,
          })) as Json;
          const cat = (await x.categories()).find((c) => c.key === r.category);
          const attrs = (r.attributes ?? {}) as Json;
          const files = list(r.attachments);
          const filled = (v: unknown) => v != null && v !== "";
          return compact({
            ...(await assetLine(x, r)),
            number: r.number,
            norm: cat?.norm,
            manufacturer: r.manufacturer,
            model: r.model,
            label: r.labelCode,
            data: compact(
              Object.fromEntries(
                (cat?.attributes ?? []).map((f) => [
                  f.label,
                  typeof attrs[f.key] === "boolean"
                    ? attrs[f.key]
                      ? "ja"
                      : "nein"
                    : (attrs[f.key] ?? null),
                ]),
              ),
            ),
            missingData: (cat?.attributes ?? [])
              .filter((f) => !filled(attrs[f.key]))
              .map((f) => `${f.label} (${f.key})`),
            ...checkpointBrief(
              scheduleCheckpoints(cat, r),
              s(r.category),
              attrs,
              !!a.detail,
            ),
            inspections: list(r.inspections)
              .filter((i) => !i.supersededAt)
              .slice(0, 10)
              .map((i) =>
                compact({
                  inspectionId: i.id,
                  date: day(i.inspectedAt ?? i.createdAt),
                  status: inspStatus(i),
                  statusLabel: INSP_STATUS[inspStatus(i)],
                  result: i.result ? RESULT[s(i.result)] : null,
                  inspector: i.inspector,
                }),
              ),
            openDefects: list(r.defects)
              .filter((d) => d.status === "open" && !d.hiddenAt)
              .map((d) =>
                compact({
                  defectId: d.id,
                  title: d.title,
                  ...sevOut(d.severity),
                  since: day(d.createdAt),
                  photo: photoRef(d.photoKey),
                }),
              ),
            resolvedDefects:
              list(r.defects).filter((d) => d.status === "resolved").length ||
              null,
            photos: files
              .filter((f) => /^image\//.test(s(f.contentType)))
              .slice(0, 20)
              .map((f) =>
                compact({
                  photo: photoRef(f.fileKey),
                  caption: f.caption || f.name,
                  date: day(f.createdAt),
                }),
              ),
            floorPlan: r.floorPlan
              ? compact({
                  name: (r.floorPlan as Json).name,
                  plan: planRef((r.floorPlan as Json).id),
                  marker:
                    r.markerX != null ? `x ${r.markerX}, y ${r.markerY}` : null,
                })
              : null,
          });
        }
        case "property": {
          const p = await resolveProperty(x, ref);
          const r = (await x.api({
            method: "GET",
            path: `/properties/${enc(p.id)}`,
          })) as Json;
          const assets = list(r.assets);
          const byCat: Record<string, number> = {};
          for (const e of assets) {
            const l = await catLabel(x, e.category);
            byCat[l] = (byCat[l] ?? 0) + 1;
          }
          return compact({
            name: r.name,
            address: r.address,
            contact: [r.contactName, r.contactPhone, r.contactEmail]
              .filter(Boolean)
              .join(", "),
            access: r.access,
            status: compact({
              elements: p.assets,
              overdue: p.overdue,
              dueSoon: p.soon,
              neverInspected: p.never,
              openDefects: p.openDefects,
              nextWalkthrough: day(p.nextWalkAt),
            }),
            buildings: list(r.buildings).map((b) =>
              compact({
                name: b.name,
                elements: assets.filter((e) => e.buildingId === b.id).length,
              }),
            ),
            elementsByArt: byCat,
            floorPlans: list(r.floorPlans).map((f) =>
              compact({
                name: f.name,
                building: list(r.buildings).find((b) => b.id === f.buildingId)
                  ?.name,
                level: f.level,
                markers: f.markers,
                plan: planRef(f.id),
              }),
            ),
            walkthroughs: list(r.walkthroughs)
              .slice(0, 5)
              .map((w) =>
                compact({
                  walkthroughId: w.id,
                  date: day(w.inspectedAt ?? w.createdAt),
                  status: w.status === "draft" ? "Entwurf" : null,
                  result: w.result,
                  openFindings: Number(w.openDefects) || null,
                }),
              ),
            fireOfficers: list(r.fireOfficers)
              .filter(
                (f) => !f.appointedTo || Number(f.appointedTo) > Date.now(),
              )
              .map((f) =>
                compact({
                  name: f.name,
                  company: f.company,
                  since: day(f.appointedFrom),
                }),
              ),
          });
        }
        case "defect": {
          const d = (await x
            .api({ method: "GET", path: `/defects/${enc(ref)}` })
            .catch(
              notFound(
                "Mangel",
                'defectId aus list(what: "defects") oder search nehmen.',
              ),
            )) as Json;
          return compact({
            ...defectLine(d),
            note: d.note,
            measure: d.measure,
            legalBasis: d.legalBasis,
            photo: photoRef(d.photoKey),
            resolution:
              d.status === "resolved"
                ? compact({
                    at: day(d.resolvedAt),
                    by: d.resolvedByName,
                    note: d.resolutionNote,
                    photo: photoRef(d.resolutionPhotoKey),
                  })
                : null,
            tasks: list(d.tasks).map((t) =>
              compact({
                taskId: t.id,
                title: t.title,
                status: TASK_STATUS[s(t.status)],
                due: day(t.dueAt),
                assignee: t.assigneeName,
              }),
            ),
            history: list(d.history).map(
              (h) => `${day(h.createdAt)} ${s(h.userName)}: ${s(h.summary)}`,
            ),
          });
        }
        case "task": {
          const t = (
            (await x.api({ method: "GET", path: "/tasks" })) as Json[]
          ).find((k) => k.id === ref);
          if (!t)
            throw new ToolError(
              `Aufgabe „${ref}“ nicht gefunden. taskId aus list(what: "tasks") nehmen.`,
            );
          const comments = (await x
            .api({ method: "GET", path: `/tasks/${enc(ref)}/comments` })
            .catch(() => [])) as Json[];
          return compact({
            ...taskLine(t),
            description: t.description,
            kind:
              t.kind === "inspection"
                ? "Prüfauftrag"
                : t.kind === "defect"
                  ? "Mängelbehebung"
                  : "Sonstiges",
            assigneeId: t.assigneeId,
            defect: t.defectTitle
              ? `${t.defectTitle} (${sev(t.defectSeverity)})`
              : null,
            defectId: t.defectId,
            recurrence: t.recurrence,
            partnerNote: t.externalNote,
            createdBy: t.createdByName,
            created: day(t.createdAt),
            comments: (Array.isArray(comments)
              ? comments
              : list((comments as Json).items)
            )
              .slice(-10)
              .map(
                (k) =>
                  `${dayTime(k.createdAt)} ${s(k.authorName ?? k.userName)}: ${s(k.body)}`,
              ),
          });
        }
        case "inspection": {
          const i = (await x
            .api({ method: "GET", path: `/inspections/${enc(ref)}` })
            .catch(
              notFound(
                "Prüfung",
                'inspectionId aus list(what: "inspections") oder get(kind: "asset") nehmen.',
              ),
            )) as Json;
          const asset = i.asset as Json;
          const answers = (i.answers ?? {}) as Record<string, string>;
          const AN: Record<string, string> = {
            ok: "i. O.",
            defect: "Mangel",
            na: "entfällt",
          };
          return compact({
            inspectionId: i.id,
            element: `${s(asset.code)} ${s(asset.categoryLabel)}${asset.location ? `, ${asset.location}` : ""}`,
            property: asset.propertyName,
            status: inspStatus(i),
            statusLabel: INSP_STATUS[inspStatus(i)],
            hint: inspStatus(i) === "ready" ? SIGN_HINT : null,
            kinds: (i.kindLabels as string[])?.join(", "),
            date: day(i.inspectedAt ?? i.createdAt),
            inspector: i.inspectorName,
            result: i.result ? RESULT[s(i.result)] : null,
            notInspectable: i.notInspectable ? true : null,
            checkpoints: list(i.checkpoints).map(
              (c, n) =>
                `${n + 1}. ${s(c.label)}: ${AN[answers[s(c.id)]] ?? "offen"}`,
            ),
            defects: list(i.defects).map((d) =>
              compact({
                title: d.title,
                ...sevOut(d.severity),
                measure: d.measure,
                photo: photoRef(d.photoKey),
                known: d.knownId ? true : null,
              }),
            ),
            knownOpenDefects: list(i.knownDefects).map((d) =>
              compact({
                defectId: d.id,
                title: d.title,
                ...sevOut(d.severity),
                since: day(d.createdAt),
              }),
            ),
            maintenance: (i.maintenance as string[])?.join(", "),
            notes: i.notes,
            photos: list(i.photos).map((p) =>
              compact({ photo: photoRef(p.key), caption: p.caption }),
            ),
            signed:
              i.status === "submitted" ? (i.signature ? "ja" : "nein") : null,
            nextDue: day(i.nextDueAt),
          });
        }
        case "walkthrough": {
          const w = (await x
            .api({ method: "GET", path: `/walkthroughs/${enc(ref)}` })
            .catch(
              notFound(
                "Begehung",
                'walkthroughId aus list(what: "walkthroughs") nehmen.',
              ),
            )) as Json;
          const findings = list(w.findings);
          return compact({
            walkthroughId: w.id,
            property: w.propertyName,
            building: w.buildingName,
            status: w.status === "draft" ? "Entwurf" : "abgeschlossen",
            date: day(w.inspectedAt ?? w.createdAt),
            result: w.result,
            findings: findings.map((f) =>
              compact({
                title: f.title,
                ...sevOut(f.severity),
                note: f.note,
                photo: photoRef(f.photoKey),
              }),
            ),
            notes: w.notes,
            nextDue: day(w.nextDueAt),
          });
        }
        default:
          throw new ToolError(
            "`kind` muss asset, property, defect, task, inspection oder walkthrough sein.",
          );
      }
    },
  },
  {
    name: "get_photo",
    title: "Foto ansehen",
    description:
      "Lädt ein Foto oder einen Grundriss als Bild, damit du es ansehen kannst – z. B. ein Typenschild lesen (danach update_asset) oder einen Grundriss auswerten (danach setup). `ref` ist ein Verweis aus get: „foto:…“ (Fotos von Elementen, Mängeln, Prüfungen) oder „plan:…“ (Grundriss eines Gebäudes; die Antwort nennt dann auch die gesetzten Marker). Bilder (JPEG, PNG, WebP) bis 4 MB kommen als Bildinhalt, Vektor-Grundrisse (SVG) als Quelltext; PDFs werden nicht geliefert. Nur lesend.",
    inputSchema: obj(
      {
        ref: str("Verweis aus get, z. B. „foto:abc123/XyZ…“ oder „plan:8f2k…“"),
      },
      ["ref"],
    ),
    readOnly: true,
    run: async (a, x) => {
      const ref = s(a.ref).trim();
      const MAX = 4 * 1024 * 1024;
      let key = ref.startsWith("foto:") ? ref.slice(5) : ref;
      let caption = "Foto";
      let extra: Json = {};
      if (ref.startsWith("plan:")) {
        const id = ref.slice(5);
        if (!/^[a-z0-9]{1,40}$/.test(id))
          throw new ToolError(
            'Ungültiger Grundriss-Verweis. Verweise „plan:…“ liefert get(kind: "property") oder get(kind: "asset").',
          );
        let p: Json;
        try {
          p = (await x.api({
            method: "GET",
            path: `/floor-plans/${id}`,
          })) as Json;
        } catch (e) {
          if (e instanceof ApiError && e.status === 404)
            throw new ToolError(
              "Grundriss nicht gefunden (oder außerhalb deines Zugriffsbereichs).",
            );
          throw e;
        }
        key = s(p.fileKey);
        caption = `Grundriss „${s(p.name)}“, ${s(p.buildingName)} (${s(p.propertyName)})`;
        const markers = list(p.assets).filter(
          (m) => m.floorPlanId === p.id && m.markerX != null,
        );
        extra = {
          size: `${s(p.width)} × ${s(p.height)} px`,
          markers: markers.map(
            (m) =>
              `${s(m.code)} bei x ${Number(m.markerX).toFixed(2)}, y ${Number(m.markerY).toFixed(2)}`,
          ),
        };
      }
      // Dateischlüssel: <workspace>/<zufall> – der Server liefert nur Dateien des eigenen Workspaces
      if (!/^[a-z0-9]{1,40}\/[A-Za-z0-9]{8,64}$/.test(key))
        throw new ToolError(
          "Ungültiger Foto-Verweis. Gültige Verweise („foto:…“, „plan:…“) liefert get.",
        );
      let f: { body: ArrayBuffer; type: string };
      try {
        f = await x.raw(`/files/${key}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404)
          throw new ToolError(
            "Foto nicht gefunden – der Verweis gehört nicht zu diesem Workspace oder die Datei wurde gelöscht.",
          );
        throw e;
      }
      const type = f.type.split(";")[0].trim();
      const text = [
        caption,
        ...Object.entries(extra).map(
          ([k, v]) =>
            `${k}: ${Array.isArray(v) ? v.join("; ") || "keine" : s(v)}`,
        ),
      ].join("\n");
      if (f.body.byteLength > MAX)
        throw new ToolError(
          `Bild zu groß (${(f.body.byteLength / 1048576).toFixed(1)} MB, höchstens 4 MB). In der App verkleinert neu hochladen.`,
        );
      // Vektor-Grundrisse (SVG) als Text: Räume und Beschriftungen sind darin lesbar
      if (type === "image/svg+xml")
        return {
          content: [
            {
              type: "text",
              text: `${text}\nVektorgrafik (SVG), Quelltext folgt:`,
            },
            { type: "text", text: new TextDecoder().decode(f.body) },
          ],
        };
      if (!/^image\/(jpeg|png|webp|gif)$/.test(type))
        throw new ToolError(
          `Kein Bild (${type || "unbekannter Typ"}). PDF-Grundrisse bitte als Foto oder Bild-Export hochladen.`,
        );
      return {
        content: [
          { type: "text", text },
          { type: "image", data: b64(f.body), mimeType: type },
        ],
      };
    },
  },
];
