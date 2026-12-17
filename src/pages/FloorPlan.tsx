// Grundriss: Plan mit Markern je Element, Platzieren per Tippen, Liste der noch nicht platzierten Elemente.
// Design v3: eine Surface mit dem Plan und der Legende, „Nicht platziert“ als Liste auf dem Grund.
// Belege: docs/design/objekte-elemente.md
import clsx from 'clsx';
import { Crosshair, Minus, MoveDiagonal, Plus, Trash2, Upload, X } from 'lucide-react';
import { uniqueLabels, type LabelPoint } from '../plan-labels';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, type Asset, downscale, fileUrl, uploadBlob, useAction, useFloorPlan, useMe } from '../api';
import { AssetDrawer } from '../components/AssetDrawer';
import { CategoryIcon } from '../components/CategoryIcon';
import { AsideSection } from '../components/objects/Aside';
import {
  Button,
  ErrorBox,
  Field,
  Input,
  ListRow,
  Menu,
  Modal,
  PageHeader,
  PageSkeleton,
  Select,
  StatusDot,
  Surface,
  toneDot,
  useConfirm,
  useToast,
} from '../components/ui';
import { assetDue, DUE_META, type Tone } from '../format';

/** PDF-Seite oder Bild in ein PNG/JPEG für den Grundriss umwandeln. */
async function toPlanImage(file: File, number: number, rotation: number) {
  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    const pdfjs = await import('pdfjs-dist');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
    try {
      const page = await doc.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ rotation: (page.rotate + rotation) % 360, scale: Math.min(4, 3200 / Math.max(base.width, base.height)) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Umwandlung fehlgeschlagen'))), 'image/png'));
      const labels: LabelPoint[] = [];
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        labels.push({ code: item.str, x: x! / viewport.width, y: y! / viewport.height });
      }
      return { blob, width: canvas.width, height: canvas.height, pages: doc.numPages, labels: uniqueLabels(labels) };
    } finally {
      await doc.destroy();
    }
  }
  const blob = await downscale(file, 3000);
  const bmp = await createImageBitmap(blob);
  const { width, height } = bmp;
  bmp.close();
  return { blob, width, height, pages: 0, labels: [] as LabelPoint[] };
}

export function FloorPlanUpload({ buildings, initialBuilding, onClose }: { initialBuilding?: string; buildings: { id: string; name: string }[]; onClose: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [buildingId, setBuildingId] = useState(initialBuilding ?? buildings[0]?.id ?? '');
  const [name, setName] = useState('');
  const [level, setLevel] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [preview, setPreview] = useState<(Awaited<ReturnType<typeof toPlanImage>> & { url: string }) | null>(null);
  const [issue, setIssue] = useState('');
  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    let url = '';
    setPreview(null);
    setIssue('');
    toPlanImage(file, page, rotation)
      .then((image) => {
        if (cancelled) return;
        url = URL.createObjectURL(image.blob);
        setPreview({ ...image, url });
      })
      .catch(() => {
        if (!cancelled) setIssue('Vorschau nicht möglich. Bitte eine lesbare PDF- oder Bilddatei auswählen.');
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, page, rotation]);
  const save = useAction(
    async () => {
      if (!preview) throw new Error('Bitte Vorschau abwarten');
      const img = preview;
      if (img.blob.size > 10 * 1024 * 1024) throw new Error('Datei ist nach der Umwandlung größer als 10 MB');
      const fileKey = await uploadBlob(img.blob);
      return api<{ id: string }>(`/buildings/${buildingId}/floor-plans`, { body: { name, level, fileKey, width: img.width, height: img.height } });
    },
    (r) => {
      toast('Grundriss hochgeladen');
      navigate(`/grundrisse/${r.id}`, { state: { labels: preview?.labels.slice(0, 3000) } });
    },
  );
  return (
    <Modal
      title="Grundriss hochladen"
      description="Danach markierst du auf dem Plan, wo die Elemente sind."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Abbrechen
          </Button>
          <Button disabled={!preview} form="plan-form" loading={save.isPending}>
            Hochladen
          </Button>
        </>
      }
    >
      <form
        id="plan-form"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        {save.error && <ErrorBox error={save.error} />}
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-line-strong px-4 py-8 text-center transition-colors hover:bg-hover">
          <Upload className="size-6 text-ink-3" />
          <span className="text-body font-medium">{file ? file.name : 'Bild oder PDF auswählen'}</span>
          <span className="text-caption text-ink-3">PNG, JPG, WebP oder mehrseitiges PDF</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setPreview(null);
              setPage(1);
              setRotation(0);
              setFile(f);
              if (f && !name) setName(f.name.replace(/\.[^.]+$/, ''));
            }}
          />
        </label>
        {issue && (
          <p role="alert" className="text-meta text-shu">
            {issue}
          </p>
        )}
        {file && !preview && !issue && <p role="status">Vorschau wird erstellt …</p>}
        {preview && (
          <div className="flex flex-col gap-2">
            {!!preview.pages && (
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  aria-label="PDF-Seite"
                  value={page}
                  disabled={save.isPending}
                  onChange={(e) => {
                    setPreview(null);
                    setPage(Number(e.target.value));
                  }}
                >
                  {Array.from({ length: preview.pages }, (_, i) => (
                    <option key={i} value={i + 1}>
                      Seite {i + 1} von {preview.pages}
                    </option>
                  ))}
                </Select>
                <Button
                  type="button"
                  disabled={save.isPending}
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setPreview(null);
                    setRotation((rotation + 90) % 360);
                  }}
                >
                  90° drehen
                </Button>
              </div>
            )}
            <img alt="Vorschau des Grundrisses" src={preview.url} className="max-h-60 w-full rounded-md bg-white object-contain" />
          </div>
        )}
        {buildings.length > 1 && (
          <Field label="Gebäude">
            {(id) => (
              <Select id={id} value={buildingId} onChange={(e) => setBuildingId(e.target.value)}>
                {buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
          <Field label="Bezeichnung">
            {(id) => <Input id={id} required value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Erdgeschoss" />}
          </Field>
          <Field label="Etage" hint="−1 = UG, 0 = EG, 1 = 1. OG">
            {(id) => <Input id={id} type="number" inputMode="numeric" value={level} onChange={(e) => setLevel(Number(e.target.value))} />}
          </Field>
        </div>
      </form>
    </Modal>
  );
}

const markerTone = (a: Asset): Tone => (a.openDefects > 0 ? 'brand' : a.lastResult === 'not_inspectable' ? 'muted' : DUE_META[assetDue(a.nextDueAt)].tone);

const LEGEND: [Tone, string][] = [
  ['bad', 'Überfällig'],
  ['warn', 'Bald fällig'],
  ['brand', 'Offene Mängel'],
  ['info', 'Nie geprüft'],
  ['ok', 'Aktuell'],
];

function floorName(level: number) {
  return level === 0 ? 'EG' : level > 0 ? level + '. OG' : -level + '. UG';
}

export function FloorPlanPage() {
  const [editing, setEditing] = useState(false);
  const { id = '' } = useParams();
  const { data: plan, isLoading, error, refetch } = useFloorPlan(id);
  const { data: me } = useMe();
  const navigate = useNavigate();
  const toast = useToast();
  const [confirm, confirmEl] = useConfirm();
  const [zoom, setZoom] = useState(1);
  const [placing, setPlacing] = useState<Asset | null>(null);
  const [selected, setSelected] = useState<Asset | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const labels: LabelPoint[] = useLocation().state?.labels ?? [];
  const canEdit = me?.user.role !== 'viewer';
  const isAdmin = !!me && ['owner', 'admin'].includes(me.user.role);

  const update = useAction(
    (body: { name: string; level: number }) => api('/floor-plans/' + id, { method: 'PATCH', body }),
    () => {
      setEditing(false);
      toast('Grundriss aktualisiert');
    },
  );
  const place = useAction(
    (v: { assetId: string; x: number | null; y: number | null }) =>
      api(`/assets/${v.assetId}/marker`, { method: 'PUT', body: { floorPlanId: v.x == null ? null : id, x: v.x, y: v.y } }),
    (_, v) => toast(v.x == null ? 'Vom Plan entfernt' : 'Position gespeichert'),
  );
  const del = useAction(
    () => api(`/floor-plans/${id}`, { method: 'DELETE' }),
    () => {
      toast('Grundriss gelöscht');
      navigate(`/objekte/${plan?.propertyId}?tab=grundrisse`);
    },
  );

  if (isLoading) return <PageSkeleton />;
  if (error || !plan) return <ErrorBox error={error ?? new Error('Grundriss nicht gefunden')} onRetry={() => refetch()} />;
  const onPlan = plan.assets.filter((a) => a.floorPlanId === plan.id && a.markerX != null);
  const unplaced = plan.assets.filter((a) => !a.floorPlanId);

  const suggestions = labels.flatMap((point) => {
    const matches = unplaced.filter((a) => a.code.toUpperCase() === point.code);
    return matches.length === 1 ? [{ ...point, assetId: matches[0]!.id }] : [];
  });
  const onCanvasClick = (e: React.MouseEvent) => {
    if (!placing || !wrapRef.current) return;
    const r = wrapRef.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    place.mutate({ assetId: placing.id, x, y });
    setPlacing(null);
  };

  return (
    <>
      {confirmEl}
      {editing && (
        <Modal title="Etage ändern" onClose={() => setEditing(false)}>
          <form className="grid gap-4" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            update.mutate({ name: String(data.get('name')).trim(), level: Number(data.get('level')) });
          }}>
            <Field label="Bezeichnung">
              {field => <Input id={field} name="name" required maxLength={120} defaultValue={plan.name} />}
            </Field>
            <Field label="Etage" hint="−1 = UG, 0 = EG, 1 = 1. OG">
              {field => <Input id={field} name="level" type="number" min={-10} max={200} required defaultValue={plan.level} />}
            </Field>
            {update.error && <ErrorBox error={update.error} />}
            <Button type="submit" loading={update.isPending}>Speichern</Button>
          </form>
        </Modal>
      )}
      <PageHeader
        breadcrumbs={[
          { label: plan.propertyName, to: `/objekte/${plan.propertyId}` },
          { label: 'Grundrisse', to: `/objekte/${plan.propertyId}?tab=grundrisse` },
        ]}
        title={plan.name}
        subtitle={`${plan.buildingName} · ${floorName(plan.level)} · ${onPlan.length} ${onPlan.length === 1 ? 'Element' : 'Elemente'} platziert${unplaced.length ? ` · ${unplaced.length} offen` : ''}`}
        actions={
          isAdmin && (
            <Menu
              label="Weitere Aktionen zum Grundriss"
              items={[
                {
                  label: 'Etage ändern',
                  onClick: () => { update.reset(); setEditing(true); },
                },
                {
                  label: 'Grundriss löschen',
                  icon: <Trash2 />,
                  danger: true,
                  onClick: async () => {
                    if (
                      await confirm({
                        title: `Grundriss „${plan.name}“ löschen?`,
                        text: 'Die Marker darauf werden entfernt, die Elemente bleiben.',
                        confirmLabel: 'Löschen',
                        danger: true,
                      })
                    )
                      del.mutate(undefined);
                  },
                },
              ]}
            />
          )
        }
      />
      {canEdit && suggestions.length > 0 && (
        <p className="mb-3 text-meta">Gestrichelte Marker sind PDF-Textpositionen. Antippen und Position bestätigen oder das Element von Hand setzen.</p>
      )}
      {plan.siblings.length > 1 && (
        <nav aria-label="Ebenen" className="no-scrollbar -mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          {plan.siblings.map((s) => (
            <Link
              key={s.id}
              to={`/grundrisse/${s.id}`}
              aria-current={s.id === plan.id ? 'page' : undefined}
              className={clsx(
                'inline-flex h-9 shrink-0 items-center rounded-md border px-3 text-meta font-medium whitespace-nowrap transition-colors sm:h-8',
                s.id === plan.id ? 'border-line-strong bg-selected text-ink' : 'border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink',
              )}
            >
              {floorName(s.level)} · {s.name}
            </Link>
          ))}
        </nav>
      )}
      {selected && (
        <AssetDrawer asset={selected} onClose={() => setSelected(null)}>
          {canEdit && (
            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<MoveDiagonal />}
                onClick={() => {
                  setPlacing(selected);
                  setSelected(null);
                }}
              >
                Verschieben
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={<X />}
                onClick={() => {
                  place.mutate({ assetId: selected.id, x: null, y: null });
                  setSelected(null);
                }}
              >
                Vom Plan entfernen
              </Button>
            </div>
          )}
        </AssetDrawer>
      )}

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-10">
        <Surface className="min-w-0 overflow-hidden">
          <div className="relative">
            {placing && (
              <div className="animate-in absolute inset-x-3 top-3 z-20 flex items-center gap-2 rounded-lg bg-ink py-1.5 pr-1.5 pl-3 text-body text-white shadow-pop sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2">
                <Crosshair className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  Tippe auf die Position von <b>{placing.code}</b>
                </span>
                <button
                  type="button"
                  onClick={() => setPlacing(null)}
                  className="grid size-8 place-items-center rounded-md hover:bg-white/10"
                  aria-label="Platzieren abbrechen"
                >
                  <X className="size-4" />
                </button>
              </div>
            )}
            <div className="absolute right-3 bottom-3 z-20 flex flex-col overflow-hidden rounded-lg bg-surface shadow-pop">
              <button
                type="button"
                className="grid size-12 place-items-center hover:bg-hover"
                aria-label="Vergrößern"
                onClick={() => setZoom((z) => Math.min(4, z * 1.4))}
              >
                <Plus className="size-4" />
              </button>
              <button
                type="button"
                className="grid size-12 place-items-center border-t border-line hover:bg-hover disabled:text-ink-4"
                aria-label="Verkleinern"
                disabled={zoom <= 1}
                onClick={() => setZoom((z) => Math.max(1, z / 1.4))}
              >
                <Minus className="size-4" />
              </button>
            </div>
            <div className="max-h-[75dvh] overflow-auto bg-sunken">
              <div
                ref={wrapRef}
                onClick={onCanvasClick}
                className={clsx('relative', placing && 'cursor-crosshair')}
                style={{ width: `${zoom * 100}%`, aspectRatio: `${plan.width} / ${plan.height}` }}
              >
                <img src={fileUrl(plan.fileKey)} alt={plan.name} className="absolute inset-0 size-full select-none" draggable={false} />
                {canEdit &&
                  !placing &&
                  suggestions.map((p) => (
                    <button
                      type="button"
                      key={p.assetId}
                      className="absolute -translate-x-1/2 -translate-y-1/2 rounded-md border-2 border-dashed border-ink bg-white px-2 py-1 text-meta text-ink"
                      style={{ left: p.x * 100 + '%', top: p.y * 100 + '%' }}
                      disabled={place.isPending}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: p.code + ' hier platzieren?',
                            text: 'Die Position stammt aus dem PDF-Text. Prüfe, ob sie am richtigen Element liegt.',
                            confirmLabel: 'Position übernehmen',
                          })
                        )
                          place.mutate({ assetId: p.assetId, x: p.x, y: p.y });
                      }}
                    >
                      {p.code} ?
                    </button>
                  ))}
                {onPlan.map((a) => {
                  const tone = markerTone(a);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      title={`${a.code} · ${a.location}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!placing) setSelected(a);
                      }}
                      className={clsx('group absolute -translate-x-1/2 -translate-y-1/2 p-1.5', placing && 'pointer-events-none opacity-50')}
                      style={{ left: `${a.markerX! * 100}%`, top: `${a.markerY! * 100}%` }}
                    >
                      <span className={clsx('grid size-8 place-items-center rounded-full border-2 border-white shadow-pop', toneDot[tone])}>
                        <span className="size-1.5 rounded-full bg-white" />
                      </span>
                      <span className="pointer-events-none absolute top-full left-1/2 -mt-0.5 -translate-x-1/2 rounded-md bg-ink px-1.5 py-0.5 font-mono text-[12px] whitespace-nowrap text-white opacity-0 transition-opacity group-hover:opacity-100 sm:opacity-80">
                        {a.code}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <ul className="flex flex-wrap gap-x-5 gap-y-1.5 border-t border-line px-(--row-px) py-3 text-meta text-ink-2" aria-label="Legende">
            {LEGEND.map(([t, l]) => (
              <li key={t} className="flex items-center gap-1.5">
                <StatusDot tone={t} /> {l}
              </li>
            ))}
          </ul>
        </Surface>

        {canEdit && (
          <aside className="min-w-0" aria-label="Nicht platziert">
            <AsideSection title={`Nicht platziert${unplaced.length ? ` ${unplaced.length}` : ''}`}>
              {unplaced.length === 0 ? (
                <p className="border-t border-line py-3 text-body text-ink-2">Alles platziert. Alle Elemente dieses Gebäudes sind auf einem Plan.</p>
              ) : (
                <>
                  <p className="mb-2 text-meta text-ink-3">Element wählen, dann auf den Plan tippen.</p>
                  <ul className="pk-list scroll-thin max-h-[60dvh] overflow-y-auto border-y border-line [--row-px:0px]">
                    {unplaced.map((a) => (
                      <ListRow
                        key={a.id}
                        onClick={() => setPlacing(placing?.id === a.id ? null : a)}
                        selected={placing?.id === a.id}
                        leading={<CategoryIcon category={a.category} size="sm" />}
                        title={<span className="font-medium">{a.code}</span>}
                        subtitle={[a.location, a.floor].filter(Boolean).join(' · ') || 'Ohne Standort'}
                        trailing={<Crosshair className={clsx('size-4', placing?.id === a.id ? 'text-ink' : 'text-ink-4')} />}
                      />
                    ))}
                  </ul>
                </>
              )}
            </AsideSection>
          </aside>
        )}
      </div>
    </>
  );
}

/** Kleine Planansicht mit einem hervorgehobenen Element (Elementseite). */
export function MiniPlan({ plan, x, y }: { plan: { id: string; name: string; width: number; height: number; fileKey: string }; x: number; y: number }) {
  return (
    <Link to={`/grundrisse/${plan.id}`} className="group block">
      <div className="relative overflow-hidden rounded-md bg-sunken" style={{ aspectRatio: `${plan.width} / ${plan.height}` }}>
        <img src={fileUrl(plan.fileKey)} alt={plan.name} className="absolute inset-0 size-full mix-blend-multiply" />
        <span
          className="absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-ink shadow-pop"
          style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
        />
      </div>
      <p className="mt-1.5 text-meta text-ink-2 group-hover:text-ink group-hover:underline group-hover:decoration-line-strong group-hover:underline-offset-4">
        {plan.name}
      </p>
    </Link>
  );
}
