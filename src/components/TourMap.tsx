import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { ArrowRight, ChevronDown, Minus, Plus, Printer, MapPin, ListOrdered } from 'lucide-react';
import { summarizeSchedules } from '../../shared/logic';
import { checkpointApplies, conditionOf } from '../../shared/applies';
import type { Asset } from '../api';
import { type Bundle, type TourPlan } from '../offline';
import { Button, ButtonLink, Surface } from './ui';
import './tour.css';

type Station = Asset & { station?: number };
const placed = (a: Asset, plan: TourPlan) => a.floorPlanId === plan.id && a.markerX != null && a.markerY != null;
const locationText = (a: Asset) => [a.floor, a.location].filter(Boolean).join(' · ');

function Diagram({
  plan,
  walk,
  selected,
  pick,
  zoom = 1,
}: {
  plan: TourPlan;
  walk: Station[];
  selected?: Asset;
  pick?: (a: Asset) => void;
  zoom?: number;
}) {
  const [url, setUrl] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!plan.image) return;
    const src = URL.createObjectURL(plan.image);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [plan.image]);
  useEffect(() => {
    const box = viewport.current;
    if (!box || !selected || !placed(selected, plan)) return;
    box.scrollTo(box.scrollWidth * selected.markerX! - box.clientWidth / 2, box.scrollHeight * selected.markerY! - box.clientHeight / 2);
  }, [selected, zoom, url, plan]);
  return (
    <div ref={viewport} className="tour-view">
      <div className="tour-plan" style={{ width: zoom * 100 + '%', aspectRatio: plan.width + '/' + plan.height }}>
        {url && <img className="absolute inset-0 size-full" alt={plan.name} src={url} />}
        {walk.map((a, i) => {
          if (!placed(a, plan)) return null;
          const number = a.station ?? i + 1;
          const style = { left: a.markerX! * 100 + '%', top: a.markerY! * 100 + '%' };
          return pick ? (
            <button
              type="button"
              className="tour-pin"
              key={a.id}
              aria-pressed={a.id === selected?.id}
              aria-label={'Station ' + number + ' · ' + a.code}
              style={style}
              onClick={() => pick(a)}
            >
              {number}
            </button>
          ) : (
            <span className="tour-pin" key={a.id} style={style} data-current={selected?.id === a.id}>
              {number}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function StationPlan({ bundle, walk, asset }: { bundle: Bundle; walk: Station[]; asset: Asset }) {
  const [expanded, setExpanded] = useState(false);
  const plan = bundle.plans?.find((p) => p.image && placed(asset, p));
  if (!plan) return null;
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer text-meta font-medium">
        Grundriss · {plan.name} · Station {walk.indexOf(asset) + 1}
      </summary>
      {expanded && <Diagram plan={plan} walk={walk} selected={asset} zoom={2} />}
    </details>
  );
}

function Card({ bundle, walk }: { bundle: Bundle; walk: Station[] }) {
  const heading = (
    <h1>
      {bundle.building.propertyName} · {bundle.building.name}
    </h1>
  );
  return createPortal(
    <article className="tour-paper">
      {bundle.plans
        ?.filter((p) => p.image && walk.some((a) => placed(a, p)))
        .map((p) => (
          <section key={p.id}>
            {heading}
            <h2>{p.name} · Stationen in Laufreihenfolge</h2>
            <div style={{ width: Math.min(166, (185 * p.width) / p.height) + 'mm', margin: '8mm auto' }}>
              <Diagram plan={p} walk={walk} />
            </div>
            {walk.map((a, i) =>
              placed(a, p) ? (
                <div key={a.id} className="tour-line">
                  {a.station ?? i + 1} · {a.code} · {locationText(a)}
                </div>
              ) : null,
            )}
          </section>
        ))}
      <section>
        {heading}
        <p>Laufkarte vom {new Date(bundle.preparedAt).toLocaleDateString('de-DE')} · Prüfer ___________________</p>
        <p>Beim Diktieren Elementcode und Punktnummer nennen. Abweichungen ankreuzen. Leere Felder bleiben offen.</p>
        {walk.map((a, i) => {
          const cat = bundle.categories.find((c) => c.key === a.category);
          const key = summarizeSchedules(a.schedules ?? {}).nextKey ?? 'main';
          const schedule = cat?.schedulesEffective.find((s) => s.key === key) ?? cat?.schedulesEffective[0];
          return (
            <div className="tour-item" key={a.id}>
              <h2>
                {a.station ?? i + 1} · {a.code} · {locationText(a)} · {schedule?.label}
              </h2>
              {bundle.openDefects
                ?.filter((d) => d.assetId === a.id)
                .map((d) => (
                  <p key={d.id}>Offener Mangel · {d.title}</p>
                ))}
              <div className="tour-checks">
                {schedule?.checkpoints.map((c, j) =>
                  checkpointApplies(conditionOf(c, a.category), a.attributes) === 'no' ? null : (
                    <span key={c.id}>
                      {j + 1}. {c.label}
                    </span>
                  ),
                )}
              </div>
              <p>Notiz ______________________________________________　[　] Rest geprüft und i. O.</p>
            </div>
          );
        })}
      </section>
    </article>,
    document.body,
  );
}

export function TourMap({ bundle, walk, days, completed }: { bundle: Bundle; walk: Station[]; days: number; completed: number }) {
  const [params] = useSearchParams();
  const [id, pick] = useState(params.get('element') ?? '');
  const [zoom, setZoom] = useState(1);
  const a = walk.find((x) => x.id === id) ?? walk[0];
  const plan = bundle.plans?.find((p) => p.image && placed(a, p));
  const [printing, setPrinting] = useState(false);
  const [printIssue, setPrintIssue] = useState(false);
  useEffect(() => {
    if (!printing) return;
    const t = setTimeout(async () => {
      try {
        await Promise.all([...document.querySelectorAll<HTMLImageElement>('.tour-paper img')].map((img) => img.decode()));
        window.print();
      } catch {
        setPrintIssue(true);
      } finally {
        setPrinting(false);
      }
    }, 100);
    return () => clearTimeout(t);
  }, [printing]);
  const index = walk.indexOf(a);
  const next = walk.length > 1 ? walk[(index + 1) % walk.length] : null;
  const total = completed + walk.length;
  const number = a.station ?? index + 1;
  const [single,setSingle]=useState(false);
  const destination =
    '/offline/pruefen/' +
    a.id +
    '?rundgang=' +
    bundle.building.id +
    '&tage=' +
    days +
    (params.get('tueren') === '1' ? '&tueren=1' : '') +
    (params.has('alle') ? '&alle=1' : '') +
    (single ? '&einzeln='+a.id : '') +
    (params.get('von') === 'objekt' ? '&von=objekt' : '');
  const [listOpen, setListOpen] = useState(false);
  return (
    <>
      <Surface bleed={false}>
        <div className="tour-stage" data-plan={plan ? 'yes' : 'no'}>
          <div className="flex items-center justify-between text-meta text-ink-2">
            <span className="font-medium">
              Station {number} von {total}
            </span>
            <span>{walk.length} offen</span>
          </div>
          <div className="flex h-1.5 gap-1" aria-hidden>
            {total <= 50 ? (
              Array.from({ length: total }, (_, i) => (
                <span
                  key={i}
                  style={{ background: i + 1 === number ? '#1260cd' : walk.some((x) => x.station === i + 1) ? 'var(--color-line)' : '#263930' }}
                  className="flex-1 rounded-full"
                />
              ))
            ) : (
              <progress className="w-full" value={completed} max={total} />
            )}
          </div>
          <div aria-live="polite">
            <h2 className="text-[26px] leading-tight font-semibold tracking-tight break-words">{a.location || a.code}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-meta text-ink-2">
              {a.location && <strong className="text-ink">{a.code}</strong>}
              {[a.floor, plan?.name].filter(Boolean).join(' · ')}
            </div>
          </div>
          {plan ? (
            <div className="tour-diagram relative overflow-hidden rounded-xl border border-line">
              <Diagram plan={plan} walk={walk} selected={a} pick={(x) => pick(x.id)} zoom={zoom} />
              <div className="flex items-center justify-between gap-1 border-t border-line px-2 py-1">
                <span className="flex items-center gap-1 text-meta text-ink-2">
                  <MapPin className="size-4 text-info" />
                  Station {number}
                </span>
                <div className="flex gap-1">
                  <Button size="md" variant="ghost" aria-label="Verkleinern" disabled={zoom === 1} onClick={() => setZoom(zoom - 1)}>
                    <Minus />
                  </Button>
                  <Button size="md" variant="ghost" aria-label="Vergrößern" disabled={zoom >= 5} onClick={() => setZoom(zoom + 1)}>
                    <Plus />
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <p className="rounded-lg bg-sunken p-3 text-meta text-ink-2">
              {a.floorPlanId
                ? 'Planbild nicht verfügbar. Bei Verbindung die Tour aktualisieren.'
                : 'Keine Markierung im Plan. Orientiere dich am Elementcode.'}
            </p>
          )}
          {a.openDefects > 0 && (
            <p className="text-meta text-shu">
              {a.openDefects === 1 ? '1 bekannter Mangel' : a.openDefects + ' bekannte Mängel'} · bei der Prüfung abgleichen
            </p>
          )}
          <div className="tour-actions flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="flex min-h-11 items-center gap-2 text-meta font-medium"
              aria-expanded={listOpen}
              onClick={() => setListOpen((v) => !v)}
            >
              <ListOrdered className="size-4" />
              Station wählen
              <ChevronDown className="size-4" />
            </button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Printer />}
              disabled={printing}
              onClick={() => {
                setPrintIssue(false);
                setPrinting(true);
              }}
            >
              Laufkarte / PDF
            </Button>
          </div>
          {printIssue && <p role="alert">Druck fehlgeschlagen. Tour aktualisieren und erneut versuchen.</p>}
          {walk.length>1 && <label className="flex items-center gap-2 min-h-11 text-meta">
            <input type="checkbox" className="size-5 accent-ink" checked={single} onChange={e=>setSingle(e.target.checked)} />
            Nur diese Station prüfen
          </label>}
          {listOpen && (
            <div className="tour-list border-t border-line">
              {walk.map((e) => (
                <button
                  type="button"
                  key={e.id}
                  aria-pressed={e.id === a.id}
                  className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-body aria-pressed:bg-sunken"
                  onClick={() => {
                    pick(e.id);
                    setListOpen(false);
                    window.scrollTo(0, 0);
                  }}
                >
                  <span className="text-meta text-ink-3">{e.station}</span>
                  <span>
                    {e.code} · {locationText(e)}
                  </span>
                </button>
              ))}
            </div>
          )}
          <footer className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
            <div className="mx-auto grid max-w-3xl gap-2 px-4 py-3 sm:px-6">
              <ButtonLink size="lg" to={destination} className="w-full" aria-label={'Prüfen · ' + a.code}>
                {a.code} prüfen <ArrowRight />
              </ButtonLink>
              <p className="truncate text-center text-meta text-ink-2">
                {single ? 'Danach zum Bericht' : next ? 'Danach · ' + [next.code, next.location].filter(Boolean).join(' · ') : 'Letzte offene Station'}
              </p>
            </div>
          </footer>
        </div>
      </Surface>
      {printing && <Card bundle={bundle} walk={walk} />}
    </>
  );
}
