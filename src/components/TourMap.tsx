import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { Minus, Plus, Printer } from 'lucide-react';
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
              {schedule?.checkpoints.map((c, j) =>
                checkpointApplies(conditionOf(c, a.category), a.attributes) === 'no' ? null : (
                  <span key={c.id}>
                    [　] {j + 1}. {c.label}　
                  </span>
                ),
              )}
              <p>Notiz ______________________________________________　[　] Rest geprüft und i. O.</p>
            </div>
          );
        })}
      </section>
    </article>,
    document.body,
  );
}

export function TourMap({ bundle, walk, days }: { bundle: Bundle; walk: Station[]; days: number }) {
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
  return (
    <Surface>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">
            Station {a.station ?? walk.indexOf(a) + 1} · {walk.length} offen
          </h2>
          <Button
            size="sm"
            variant="secondary"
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
        {printIssue && <p role="alert">Planbild konnte nicht gedruckt werden. Bitte Tour aktualisieren.</p>}
        {plan ? (
          <>
            <div className="flex items-center gap-2">
              <span className="mr-auto text-meta">{plan.name}</span>
              <Button size="sm" variant="secondary" aria-label="Verkleinern" disabled={zoom === 1} onClick={() => setZoom(zoom - 1)}>
                <Minus />
              </Button>
              <Button size="sm" variant="secondary" aria-label="Vergrößern" disabled={zoom >= 5} onClick={() => setZoom(zoom + 1)}>
                <Plus />
              </Button>
            </div>
            <Diagram plan={plan} walk={walk} selected={a} pick={(x) => pick(x.id)} zoom={zoom} />
          </>
        ) : (
          <p className="text-meta text-ink-3">Für diese Station ist keine Planposition verfügbar. Über die Liste weitergehen.</p>
        )}
        <p className="text-h3 font-semibold">
          {a.code} · {locationText(a)}
        </p>
        <ButtonLink
          to={'/offline/pruefen/' + a.id + '?rundgang=' + bundle.building.id + '&tage=' + days + (params.get('tueren') === '1' ? '&tueren=1' : '')}
        >
          Manuell prüfen
        </ButtonLink>
        <p className="text-meta text-ink-3">Die Kreise zeigen die Reihenfolge. Zum Diktieren in Claude oder GPT den Elementcode nennen.</p>
        <div className="max-h-72 overflow-y-auto">
          {walk.map((e, i) => (
            <button
              type="button"
              key={e.id}
              aria-pressed={e.id === a.id}
              className="block min-h-11 w-full rounded-md px-3 py-2 text-left text-body aria-pressed:bg-ink aria-pressed:text-white"
              onClick={() => pick(e.id)}
            >
              {e.station ?? i + 1}. {e.code} · {locationText(e)}
            </button>
          ))}
        </div>
      </div>
      {printing && <Card bundle={bundle} walk={walk} />}
    </Surface>
  );
}
