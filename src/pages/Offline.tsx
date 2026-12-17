import {PropertyReportButton} from '../components/PropertyReportButton';
import { StationPlan, TourMap } from '../components/TourMap';
import { getCategory } from '../categories';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, WifiOff, Check, CloudDownload, CloudOff, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, useRef } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { summarizeSchedules } from '../../shared/logic';
import type { RawNote } from '../../shared/announce';
import { conditionOf } from '../../shared/applies';
import { registerCategories } from '../categories';
import { api, offlineScope, type InspectionRow, type PropertyDetail, queryClient, useAssets, useMe, useProperties } from '../api';
import { AnnounceCard } from '../components/inspect/Announce';
import { CategoryGlyph } from '../components/inspect/Glyph';
import { InspectionForm, type InspectionDraft, PhotoCtx } from '../components/run';
import { Button, ButtonLink, DueBadge, Empty, ErrorBox, Field, IconButton, List, ListRow, Modal, Notice, PageHeader, Section, Select, SkeletonList, StatusText, Surface, useConfirm, useToast } from '../components/ui';
import { RunSkeleton } from './InspectionRun';
import { assetDue, fmtDateTime } from '../format';
import {
  type Bundle,
  type CaptureOp,
  enqueue,
  findAsset,
  getDraft,
  getOutbox,
  listBundles,
  localPhotoSrc,
  prepareBuilding,
  removeBuilding,
  removeCapture,
  removeFromOutbox,
  sendCapture,
  syncCaptures,
  useCaptureQueue,
  walkOrder,
  saveDraft,
  dropDraft,
  storePhoto,
  syncOutbox,
  useOfflineVersion,
  useOnline,
  useOutbox, legacyPending,
} from '../offline';

function useBundles() {
  const v = useOfflineVersion();
  const [bundles, setBundles] = useState<Bundle[] | null>(null);
  useEffect(() => {
    listBundles().then(setBundles);
  }, [v]);
  return bundles;
}

export function OfflinePage() {
  const online = useOnline();
  const legacy = useQuery({queryKey:['legacy-pending'],queryFn:legacyPending, staleTime:Infinity, networkMode:'always'});
  const bundles = useBundles();
  const outbox = useOutbox();
  const captures = useCaptureQueue();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, confirmEl] = useConfirm();
  const [params,setParams] = useSearchParams();
  const roundFinished = params.get('rundgang') === 'fertig';
  // Plan v8: Türen eines Objekts ohne Netz nacheinander ansagen (aus dem Reiter Begehung, Rückweg nach „Bereit“)
  const objekt = /^[A-Za-z0-9_-]{1,40}$/.test(params.get('objekt') ?? '') ? params.get('objekt') : null;

  const refresh = async (id: string) => {
    setBusy(id);
    try {
      await prepareBuilding(id);
      if(!params.has('laden')) toast('Gebäude aktualisiert');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Fehler', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const tour = params.get('tour');
  const requested = useRef('');
  const guided = tour && /^[A-Za-z0-9_-]{1,40}$/.test(tour) ? tour : '';
  const bundle = bundles?.find(b => b.building.id === guided);
  // Ein Direktlink aus MCP soll bei bestehender Verbindung ohne Umweg zur ersten Tür führen.
  useEffect(() => {
    if (!guided) { requested.current = ''; return; }
    if (online && bundles && (!bundle || params.has('laden')) && !busy && requested.current !== guided) {
      requested.current = guided;
      void refresh(guided);
    }
  }, [guided, online, bundles, bundle, busy, params]);

  if (guided) {
    const fromObject = params.get('von') === 'objekt' && bundle;
    const days = tourDays(params);
    const done = roundDone(guided);
    const doorsOnly = params.get('tueren')==='1';
    const route = bundle ? tourWalk(bundle,params) : [];
    const queued = outbox.filter(x=>x.buildingId===guided);
    const walk = route.map((a,i)=>({...a,station:i+1})).filter(a=>!done.includes(a.id)&&!queued.some(x=>x.assetId===a.id));
    const completed = route.length - walk.length;
    const loading = !bundles || busy === guided || ((!bundle || params.has('laden')) && online && requested.current !== guided);
    const all=params.has('alle');
    const changeScope = (value:string) => {
      const next = new URLSearchParams(params);
      for(const key of ['element','einzeln','alle','tueren','laden']) next.delete(key);
      if(value!=='due') next.set(value,'1');
      setParams(next,{replace:true});
    };
    return <div className="tour-shell mx-auto px-4 pb-32 sm:px-6">
      <header className="flex min-h-15 items-center gap-3 border-b border-line">
        <Link aria-label={fromObject ? "Zurück zum Objekt" : "Offline-Modus"} to={fromObject ? "/objekte/"+bundle.building.propertyId : "/offline"} className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-sunken"><ArrowLeft className="size-5"/></Link>
        <div className="min-w-0 flex-1">
          <p className="truncate text-caption text-ink-3">{bundle?.building.propertyName ?? 'Prüfkompass'}</p>
          <h1 className="truncate font-semibold">{bundle?.building.name ?? 'Tour vorbereiten'}</h1>
        </div>
        <span className="flex items-center gap-1 text-meta text-ink-2">{online ? <Check className="size-4"/> : <WifiOff className="size-4"/>}{online ? 'Online' : 'Offline'}</span>
      </header>
      {!bundle || loading ? <div className="mt-10 flex flex-col gap-4" role="status">
        <h2 className="text-h2 font-semibold">{loading ? 'Tour wird vorbereitet …' : online ? 'Tour konnte nicht geladen werden' : 'Tour noch nicht auf diesem Gerät'}</h2>
        <p>{loading ? 'Grundrisse und Checklisten werden auf diesem Gerät gespeichert.' : online ? 'Prüfe deine Verbindung und versuche es erneut.' : 'Sobald du wieder Netz hast, lädt die Tour automatisch.'}</p>
        {!loading && online && <Button onClick={()=>refresh(guided)}>Erneut laden</Button>}
        {!loading && <ButtonLink variant="secondary" to="/offline">Gespeicherte Gebäude</ButtonLink>}
      </div> : <>
        <div className="tour-options flex min-h-14 items-center justify-between gap-2">
          <select aria-label="Umfang der Wartung" className="min-w-0 max-w-[60%] min-h-11 text-body font-medium" value={all?'alle':doorsOnly?'tueren':'due'} onChange={e=>changeScope(e.target.value)}>
            <option value="due">Fällig bis {new Date(Date.now()+days*86400000).toLocaleDateString('de-DE',{day:'2-digit',month:'2-digit'})}</option>
            <option value="tueren">Nur fällige Türen</option>
            <option value="alle">Alle Elemente</option>
          </select>
          <details className="relative">
            <summary className="flex min-h-11 cursor-pointer items-center gap-1 text-meta text-ink-2">Tourdetails <span aria-hidden>⌄</span></summary>
            <div className="absolute right-0 z-10 grid w-64 gap-3 rounded-xl border border-line bg-surface p-4 text-meta shadow-lg">
              <p>Stand {fmtDateTime(bundle.preparedAt)}</p>
              <p>Für Claude oder GPT den Elementcode nennen. Ohne Netz von Hand prüfen.</p>
              {online && <Button variant="secondary" loading={loading} onClick={()=>refresh(guided)}>Tour aktualisieren</Button>}
            </div>
          </details>
        </div>
        {walk.length ? <TourMap key={guided+doorsOnly+all} bundle={bundle} walk={walk} days={days} completed={completed}/> :
          <section className="mx-auto mt-10 grid max-w-lg gap-4">
            <h2 className="text-h2 font-semibold">{completed ? params.has('einzeln') ? 'Station abgeschlossen' : 'Alle Stationen bearbeitet' : doorsOnly ? 'Keine offenen Türen' : 'Keine offenen Stationen'}</h2>
            {queued.length ? <p>{queued.length} noch in der Warteschlange. {queued.some(x=>x.error) ? 'Bitte die Übertragung prüfen.' : 'Bei Verbindung werden die Prüfungen übertragen.'}</p> :
              <p>{completed ? 'Die Wartung ist auf diesem Gerät gespeichert.' : 'Im gewählten Zeitraum ist hier nichts mehr zu prüfen.'}</p>}
            {!completed && !all && <Button onClick={()=>changeScope('alle')}>Alle Elemente anzeigen</Button>}
            {(!online || queued.length>0) && <ButtonLink to="/offline">Übertragungen prüfen</ButtonLink>}
            {online && completed>0 && !queued.length && <ReportStep building={bundle.building} done={route.filter(a=>done.includes(a.id)).map(a=>a.id)} batch={route.length>1}/>}
            {!online && route.length>1 && completed>0 && <p>Zum gemeinsamen Unterschreiben wieder verbinden.</p>}
            {online && !completed && !!bundle.readyIds?.length && <ButtonLink to={'/unterschreiben?objekt='+bundle.building.propertyId}>Prüfungen unterschreiben</ButtonLink>}
            {online && <ButtonLink variant="ghost" to={'/objekte/'+bundle.building.propertyId}>Zum Objekt</ButtonLink>}
          </section>}
      </>}
    </div>;
  }
  const n = outbox.length;
  return (
    <>
      <PageHeader
        title="Offline-Modus"
        subtitle="Gebäude vorab laden und im Keller oder in der Tiefgarage ohne Netz prüfen"
        meta={<StatusText tone={online ? 'ok' : 'warn'}>{online ? 'Verbunden' : 'Kein Netz'}</StatusText>}
      />

      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-w-0 flex-col gap-6">
          {legacy.data && <Notice tone="warn" title="Ältere Offline-Daten auf diesem Gerät">
            Nicht zugeordnete Entwürfe oder Übertragungen bleiben lokal gesichert. Bitte vor dem Löschen der Browserdaten die Administration kontaktieren.
          </Notice>}
          {roundFinished && (
            <Notice tone="ok" icon={<Check />} title="Rundgang fertig">
              Alle fälligen Elemente des Gebäudes sind geprüft{online ? '' : ' und warten auf dem Gerät auf die Übertragung'}.
            </Notice>
          )}
          {!online && (
            <Notice tone="warn" icon={<CloudOff />} title="Kein Netz">
              Du kannst alle Gebäude unten prüfen. Die Ergebnisse werden übertragen, sobald du wieder verbunden bist.
            </Notice>
          )}
          {objekt && bundles && <PropertyAnnounce propertyId={objekt} bundles={bundles} online={online} autoFocus={params.get('ansage') === 'weiter'} />}
          <Surface>
          {online && <FailuresSection />}
          {online && <PrepareCard />}
          <Section title="Auf diesem Gerät" count={bundles?.length || undefined} flush>
            {bundles === null ? (
              <SkeletonList rows={4} />
            ) : bundles.length === 0 ? (
              <p className="px-(--row-px) pb-4 text-body text-ink-2">
                Noch keine Gebäude geladen. Lade die Gebäude, in denen du ohne Netz prüfen willst, vorher bei bestehender Verbindung herunter.
              </p>
            ) : (
              <div className="flex flex-col">
                {bundles.map((b) => (
                  <div key={b.building.id} className="border-t border-line first:border-t-0">
                    <div className="flex items-center gap-3 px-(--row-px) pt-3 pb-1">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body text-ink">
                            {b.building.propertyName} · {b.building.name}
                          </span>
                          <span className="block text-meta text-ink-3">
                            {b.assets.length} Elemente · Stand {fmtDateTime(b.preparedAt)}
                          </span>
                        </span>
                        <span className="-mr-2 flex shrink-0 gap-0.5">
                          {online && (
                            <IconButton
                              label="Aktualisieren"
                              icon={busy === b.building.id ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                              size="sm"
                              onClick={() => refresh(b.building.id)}
                            />
                          )}
                          <IconButton label="Vom Gerät entfernen" icon={<Trash2 />} size="sm" onClick={() => removeBuilding(b.building.id)} />
                        </span>
                    </div>
                    {(() => {
                      const gone = roundDone(b.building.id);
                      const available = walkOrder(b, Date.now(), Infinity).filter(a=>!outbox.some(o=>o.assetId===a.id)&&!gone.includes(a.id));
                      return available.length ? (
                        <div className="px-(--row-px) pt-1 pb-2">
                          <ButtonLink to={'/offline?tour='+b.building.id+'&tage=30'} size="sm">Wartung starten</ButtonLink>
                        </div>
                      ) : null;
                    })()}
                    <List plain aria-label={b.building.name}>
                    {b.assets.map((a) => {
                      const queued = outbox.some((o) => o.assetId === a.id);
                      return (
                        <ListRow
                          key={a.id}
                          to={queued ? undefined : '/offline?tour='+b.building.id+'&tage=30&alle=1&element='+a.id}
                          leading={<CategoryGlyph category={a.category} />}
                          title={
                            <>
                              {a.code} <span className="text-ink-3">· {getCategory(a.category).label}</span>
                            </>
                          }
                          subtitle={[a.location, a.floor].filter(Boolean).join(' · ') || '–'}
                          trailing={
                            queued ? (
                              <StatusText tone="info">Wartet</StatusText>
                            ) : a.lastResult === 'not_inspectable' ? (
                              <StatusText tone="muted">Nicht prüfbar</StatusText>
                            ) : (
                              <DueBadge state={assetDue(a.nextDueAt)} />
                            )
                          }
                          chevron
                        />
                      );
                    })}
                    </List>
                  </div>
                ))}
              </div>
            )}
          </Section>
          </Surface>
        </div>

        <aside className="min-w-0">
          <div className="mb-1 flex h-7 items-center justify-between">
            <h2 className="text-meta font-medium text-ink-3">
              Warteschlange {n + captures.length > 0 && <span className="font-normal tabular-nums">{n + captures.length}</span>}
            </h2>
          </div>
          <div className="border-t border-line">
            <div className="flex min-h-12 items-center gap-3 py-2.5">
              <p className="min-w-0 flex-1 text-body text-ink">{n ? `${n} ${n === 1 ? 'Prüfung' : 'Prüfungen'} noch nicht übertragen` : 'Alles übertragen'}</p>
              {n > 0 && online && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="-mr-2"
                  onClick={async () => {
                    const r = await syncOutbox();
                    toast(
                      r.stored
                        ? `${r.stored} ${r.stored === 1 ? 'Prüfung' : 'Prüfungen'} abgelehnt – siehe „Übertragungen prüfen“`
                        : r.sent
                          ? `${r.sent} Prüfungen übertragen`
                          : r.failed
                            ? 'Übertragung fehlgeschlagen'
                            : 'Nichts zu übertragen',
                      r.failed ? 'bad' : 'ok',
                    );
                  }}
                >
                  Senden
                </Button>
              )}
            </div>
            {n > 0 && (
              <ul className="divide-y divide-line border-t border-line">
                {outbox.map((o) => (
                  <li key={o.clientId} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-body text-ink">{o.code}</p>
                      <p className="text-meta text-ink-3">geprüft {fmtDateTime(o.inspectedAt)}</p>
                      {o.error && <p className="text-meta text-shu">{o.error}</p>}
                    </div>
                    {o.error && (
                      <IconButton
                        label="Verwerfen"
                        icon={<Trash2 />}
                        size="sm"
                        onClick={async () => {
                          if (await confirm({ title: 'Offline-Prüfung verwerfen?', text: 'Sie wurde nicht übertragen und geht verloren.', confirmLabel: 'Verwerfen', danger: true }))
                            removeFromOutbox(o.clientId);
                        }}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <CaptureQueue items={captures} online={online} />
          {confirmEl}
        </aside>
      </div>
    </>
  );
}

/**
 * „Tür ansagen“ für ein Objekt ohne Netz (Plan v8): dieselbe Ansage wie im Reiter Begehung, mit den auf dem Gerät
 * geladenen Gebäuden des Objekts. Online zurück ins Objekt; ist noch nichts geladen, lädt ein Knopf alle Gebäude.
 */
function PropertyAnnounce({ propertyId, bundles, online, autoFocus }: { propertyId: string; bundles: Bundle[]; online: boolean; autoFocus: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const mine = bundles.filter((b) => b.building.propertyId === propertyId);
  const name = mine[0]?.building.propertyName;
  const back = (
    <ButtonLink to={`/objekte/${propertyId}?tab=uebersicht`} size="sm" variant="ghost" className="-mr-2">
      Zum Objekt
    </ButtonLink>
  );
  if (!mine.length)
    return (
      <Notice tone={online ? 'info' : 'warn'} icon={<CloudOff />} title="Dieses Objekt ist nicht auf dem Gerät">
        <span className="flex flex-col items-start gap-3">
          {online ? 'Lade seine Gebäude jetzt, dann kannst du die Türen ohne Netz von Hand erfassen.' : 'Ohne Netz lässt es sich nicht mehr laden – unten stehen die Gebäude, die auf dem Gerät sind.'}
          {online && (
            <Button
              size="sm"
              variant="secondary"
              icon={<CloudDownload />}
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const p = await api<PropertyDetail>(`/properties/${propertyId}`);
                  for (const b of p.buildings) await prepareBuilding(b.id);
                  toast(`${p.name}: ${p.assets.length} Elemente offline verfügbar`);
                } catch (e) {
                  toast(e instanceof Error ? e.message : 'Laden fehlgeschlagen', 'bad');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Gebäude laden
            </Button>
          )}
        </span>
      </Notice>
    );
  return (
    <Surface as="section" aria-label={`Ohne Netz prüfen · ${name}`}>
      <div className="flex min-h-11 items-center gap-3 px-(--row-px) pt-4">
        <p className="min-w-0 flex-1 truncate text-body text-ink">{name}</p>
        {online && back}
      </div>
      <AnnounceCard propertyId={propertyId} title="Tür eingeben" autoFocus={autoFocus} />
    </Surface>
  );
}

// ---------- Erfasstes ohne Netz (Mängel, Aufgaben, Elemente) ----------
const CAPTURE_KIND = { defect: 'Mangel', task: 'Aufgabe', asset: 'Element' } as const;

/** Warteschlange aus „Erfassen“: wartet, abgelehnt oder als ähnlicher Mangel gemeldet (409) – nichts geht verloren. */
function CaptureQueue({ items, online }: { items: CaptureOp[]; online: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, confirmEl] = useConfirm();
  if (!items.length) return null;
  const waiting = items.filter((i) => !i.error && !i.duplicate).length;
  return (
    <div className="mt-6">
      {confirmEl}
      <div className="mb-1 flex h-7 items-center justify-between">
        <h2 className="text-meta font-medium text-ink-3">
          Erfasst <span className="font-normal tabular-nums">{items.length}</span>
        </h2>
        {waiting > 0 && online && (
          <Button
            size="sm"
            variant="ghost"
            className="-mr-2"
            onClick={async () => {
              const r = await syncCaptures();
              toast(r.sent ? `${r.sent} übertragen` : r.duplicates ? 'Ähnliche Mängel gefunden' : 'Nichts übertragen', r.failed ? 'bad' : 'ok');
            }}
          >
            Senden
          </Button>
        )}
      </div>
      <ul className="divide-y divide-line border-y border-line" aria-label="Erfasst, noch nicht übertragen">
        {items.map((o) => (
          <li key={o.clientId} className="flex flex-col gap-2 py-2.5" data-capture={o.clientId}>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-body break-words text-ink">{o.title}</p>
                <p className="text-meta text-ink-3">
                  {CAPTURE_KIND[o.kind]} · erfasst {fmtDateTime(o.createdAt)}
                </p>
                {o.duplicate ? (
                  <p className="text-meta text-warn">{o.duplicate}</p>
                ) : o.error ? (
                  <p className="text-meta text-shu">{o.error}</p>
                ) : (
                  <p className="text-meta text-ink-3">{online ? 'Wird übertragen …' : 'Wartet auf Netz'}</p>
                )}
              </div>
              {(o.error || o.duplicate) && (
                <IconButton
                  label="Verwerfen"
                  icon={<Trash2 />}
                  size="sm"
                  disabled={busy === o.clientId}
                  onClick={async () => {
                    if (await confirm({ title: 'Eintrag verwerfen?', text: 'Er wurde nicht übertragen und geht verloren.', confirmLabel: 'Verwerfen', danger: true })) removeCapture(o.clientId);
                  }}
                />
              )}
            </div>
            {o.duplicate && online && (
              <Button
                size="sm"
                variant="secondary"
                className="self-start"
                loading={busy === o.clientId}
                onClick={async () => {
                  setBusy(o.clientId);
                  const r = await sendCapture(o, true);
                  setBusy(null);
                  toast(r === 'sent' ? 'Mangel angelegt' : 'Fehlgeschlagen', r === 'sent' ? 'ok' : 'bad');
                }}
              >
                Trotzdem anlegen
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- Vom Server abgelehnte Übertragungen ----------
export interface OfflineFailure {
  id: string;
  userId: string;
  userName: string;
  assetId: string | null;
  assetCode: string;
  category: string | null;
  buildingName: string | null;
  propertyName: string | null;
  assetAvailable: boolean;
  status: number;
  reason: string;
  attempts: number;
  retryable: boolean;
  inspectedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * „Übertragungen prüfen“: Prüfungen, die der Server abgelehnt hat (z. B. Element gelöscht, ungültige Angaben).
 * Admins sehen alle des Workspaces, Prüfer ihre eigenen. Erneut versuchen läuft auf dem Server mit den gespeicherten Daten.
 */
function FailuresSection() {
  const { data: me } = useMe();
  const canAct = !!me && me.user.role !== 'viewer';
  const isAdmin = !!me && ['owner', 'admin'].includes(me.user.role);
  const q = useQuery({ queryKey: ['offline-failures'], queryFn: () => api<OfflineFailure[]>('/offline/failures'), enabled: canAct });
  const [params] = useSearchParams();
  const toast = useToast();
  const [confirm, confirmEl] = useConfirm();
  const [pick, setPick] = useState<OfflineFailure | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const focus = params.get('tab') === 'uebertragungen';
  useEffect(() => {
    if (focus && q.data) document.getElementById('uebertragungen')?.scrollIntoView({ block: 'start' });
  }, [focus, q.data]);
  if (!canAct || !q.data || (!q.data.length && !isAdmin && !focus)) return null;
  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ['offline-failures'] });
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };
  const retry = async (f: OfflineFailure, assetId?: string) => {
    setBusy(f.id);
    try {
      const r = await api<{ duplicate?: boolean }>(`/offline/failures/${f.id}/retry`, { body: assetId ? { assetId } : {} });
      toast(r.duplicate ? 'War bereits übertragen' : 'Prüfung übernommen');
      setPick(null);
      await queryClient.invalidateQueries();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Fehlgeschlagen', 'bad');
      done();
    } finally {
      setBusy(null);
    }
  };
  const remove = async (f: OfflineFailure) => {
    if (
      !(await confirm({
        title: `Übertragung ${f.assetCode || ''} löschen?`.replace('  ', ' '),
        text: 'Die offline erfasste Prüfung wird endgültig verworfen und nicht übernommen.',
        confirmLabel: 'Löschen',
        danger: true,
      }))
    )
      return;
    setBusy(f.id);
    try {
      await api(`/offline/failures/${f.id}`, { method: 'DELETE' });
      toast('Übertragung gelöscht');
      done();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Fehlgeschlagen', 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section
      id="uebertragungen"
      title="Übertragungen prüfen"
      count={q.data.length || undefined}
      action={<span className="text-meta text-ink-3 max-sm:hidden">{isAdmin ? 'Vom Server abgelehnt – alle Geräte' : 'Vom Server abgelehnt'}</span>}
      flush
      className="scroll-mt-20"
    >
      {confirmEl}
      {pick && <PickAssetModal failure={pick} busy={busy === pick.id} onClose={() => setPick(null)} onPick={(id) => retry(pick, id)} />}
      {q.data.length === 0 ? (
        <p className="px-(--row-px) pb-4 text-body text-ink-2">Keine abgelehnten Übertragungen. Prüfungen, die der Server nicht übernehmen kann, erscheinen hier zum erneuten Versuch.</p>
      ) : (
          <ul className="pk-list" aria-label="Abgelehnte Übertragungen">
            {q.data.map((f) => (
              <li key={f.id} data-failure={f.id} className="flex flex-col gap-2.5 px-(--row-px) py-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-body break-words text-ink">
                      {f.assetCode || 'Element unbekannt'}
                      {f.category && <span className="text-ink-3"> · {getCategory(f.category).label}</span>}
                    </p>
                    <p className="text-meta break-words text-shu">{f.reason}</p>
                    <p className="text-meta text-ink-3">
                      {[
                        f.userName,
                        f.inspectedAt ? `geprüft ${fmtDateTime(f.inspectedAt)}` : null,
                        f.buildingName,
                        f.attempts > 1 ? `${f.attempts} Versuche` : null,
                        !f.assetAvailable ? 'Element nicht mehr verfügbar' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2 sm:justify-end">
                  {f.retryable &&
                    (f.assetAvailable ? (
                      <Button size="sm" variant="secondary" icon={<RefreshCw />} loading={busy === f.id} disabled={!!busy} onClick={() => retry(f)}>
                        Erneut versuchen
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" icon={<RefreshCw />} disabled={!!busy} onClick={() => setPick(f)}>
                        Anderes Element …
                      </Button>
                    ))}
                  <IconButton label="Löschen" icon={<Trash2 />} size="sm" disabled={!!busy} onClick={() => remove(f)} />
                </div>
              </li>
            ))}
          </ul>
      )}
    </Section>
  );
}

/** Element derselben Art wählen, wenn das ursprüngliche gelöscht wurde oder nicht mehr erreichbar ist. */
function PickAssetModal({ failure, busy, onClose, onPick }: { failure: OfflineFailure; busy: boolean; onClose: () => void; onPick: (assetId: string) => void }) {
  const assets = useAssets(failure.category ? { category: failure.category } : {});
  const [assetId, setAssetId] = useState('');
  return (
    <Modal
      title="Anderes Element wählen"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Abbrechen
          </Button>
          <Button disabled={!assetId} loading={busy} onClick={() => onPick(assetId)}>
            Übertragen
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-body text-ink-2">
          {failure.assetCode ? `${failure.assetCode} ist nicht mehr verfügbar.` : 'Das ursprüngliche Element ist nicht mehr verfügbar.'} Die Prüfung kann einem Element
          {failure.category ? ` derselben Art (${getCategory(failure.category).label})` : ''} zugeordnet werden.
        </p>
        <Field label="Element">
          {(id) => (
            <Select id={id} value={assetId} onChange={(e) => setAssetId(e.target.value)}>
              <option value="">Element wählen …</option>
              {assets.data?.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {[a.location, a.buildingName].filter(Boolean).join(' · ')}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </Modal>
  );
}

function PrepareCard() {
  const props = useProperties();
  const [propertyId, setPropertyId] = useState('');
  const detail = useQuery({ queryKey: ['property', propertyId], queryFn: () => api<PropertyDetail>(`/properties/${propertyId}`), enabled: !!propertyId });
  const [buildingId, setBuildingId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();
  return (
    <Section title="Gebäude laden">
      <div className="flex flex-col gap-4">
        {!!error && <ErrorBox error={error} />}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label="Objekt">
            {(id) => (
              <Select
                id={id}
                value={propertyId}
                onChange={(e) => {
                  setPropertyId(e.target.value);
                  setBuildingId('');
                }}
              >
                <option value="">Objekt wählen …</option>
                {props.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Gebäude">
            {(id) => (
              <Select id={id} value={buildingId} disabled={!detail.data} onChange={(e) => setBuildingId(e.target.value)}>
                <option value="">Gebäude wählen …</option>
                {detail.data?.buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            disabled={!buildingId}
            loading={busy}
            icon={<CloudDownload />}
            className="justify-self-start"
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const b = await prepareBuilding(buildingId);
                toast(`${b.assets.length} Elemente gespeichert`);
                setBuildingId('');
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}
          >
            Laden
          </Button>
        </div>
        <p className="text-meta text-ink-3">Lädt Elemente und Prüfvorlagen des Gebäudes auf dieses Gerät.</p>
      </div>
    </Section>
  );
}

// Im Rundgang erledigte Elemente (auch schon übertragene, deren Termin im geladenen Gebäude noch alt ist)
const roundKey = (buildingId: string) => `pk:offline-round:${offlineScope()}:${buildingId}`;
function roundDone(buildingId: string | null): string[] {
  if (!buildingId) return [];
  try {
    const v = JSON.parse(sessionStorage.getItem(roundKey(buildingId)) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function markRoundDone(buildingId: string, assetId: string) {
  try {
    sessionStorage.setItem(roundKey(buildingId), JSON.stringify([...new Set([...roundDone(buildingId), assetId])]));
  } catch {
    /* ohne Speicher */
  }
}

function ReportStep({building,done,batch}:{building:Bundle['building'];done:string[];batch:boolean}) {
  const navigate=useNavigate();
  const ready=useQuery({queryKey:['tour-ready',building.id,done],queryFn:()=>api<InspectionRow[]>('/inspections?status=ready'),staleTime:0,enabled:batch});
  const failures=useQuery({queryKey:['offline-failures'],queryFn:()=>api<OfflineFailure[]>('/offline/failures'), staleTime:0});
  if(failures.isFetching || ready.isFetching) return <p role="status">Übertragung wird geprüft …</p>;
  if(!failures.data || failures.error || failures.data.some(f=>f.assetId ? done.includes(f.assetId) : f.buildingName===building.name && f.propertyName===building.propertyName))
    return <ButtonLink to="/offline">Übertragungen prüfen</ButtonLink>;
  if(batch) {
    const rows=ready.data?.filter(r=>r.propertyId===building.propertyId && done.includes(r.assetId)) ?? [];
    if(ready.error || !done.length || rows.length!==done.length || new Set(rows.map(r=>r.assetId)).size!==done.length)
      return <p role="status">Nicht alle Stationen warten auf Unterschrift. Bitte den Stand im Objekt prüfen.</p>;
    return <Button onClick={()=>navigate('/unterschreiben?objekt='+building.propertyId,{state:{tourIds:rows.map(r=>r.id)}})}>Prüfungen unterschreiben</Button>;
  }
  return <PropertyReportButton variant="primary" label="Bericht erstellen" propertyId={building.propertyId} onArchived={()=>navigate('/berichte?objekt='+building.propertyId)}/>;
}

function tourWalk(bundle: Bundle, params: URLSearchParams) {
  const single=params.get('einzeln');
  return walkOrder(bundle, Date.now(), params.has('alle') ? Infinity : tourDays(params)).filter(a=>
    (!single || a.id===single) && (params.get('tueren')!=='1'||a.category==='fire_door'));

}

function tourDays(params: URLSearchParams) {
  const n = Number(params.get('tage'));
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 14;
}

export function OfflineRun() {
  const { assetId = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { data: me } = useMe();
  useOfflineVersion(); // für lokale Fotos neu rendern
  const [params] = useSearchParams();
  const round = params.get('rundgang');
  // „Tür ansagen“ ohne Netz (Plan v7 W): Befund aus der Ansage, Typ unbekannt → allgemeine Checkliste, Typ als Rohnotiz
  const announced = params.get('ansage') === '1';
  const navState = (useLocation().state ?? null) as { finding?: string; general?: boolean; rawNote?: RawNote } | null;
  const [state, setState] = useState<{ found: Awaited<ReturnType<typeof findAsset>>; draft: InspectionDraft | undefined; schedule: string; done: string[] } | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const found = await findAsset(assetId);
      if (found?.bundle.categories) registerCategories(found.bundle.categories);
      const schedule = params.get('pruefart') ?? (found ? (summarizeSchedules(found.asset.schedules ?? {}).nextKey ?? 'main') : 'main');
      const done = [...(await getOutbox()).map((o) => o.assetId), ...roundDone(params.get('rundgang'))];
      const draft = await getDraft(assetId, schedule);
      if (alive) setState({ found, draft, schedule, done });
    })();
    return () => {
      alive = false;
    };
  }, [assetId, params]);

  if (!state || (state.found && state.found.asset.id !== assetId)) return <RunSkeleton />;
  if (!state.found) return <NotOnDevice title="Nicht auf dem Gerät" text="Dieses Element wurde nicht für die Offline-Prüfung geladen." />;
  const { asset, bundle } = state.found;
  const cat = bundle.categories?.find((t) => t.key === asset.category);
  const sched = cat?.schedulesEffective.find((s) => s.key === state.schedule) ?? cat?.schedulesEffective[0];
  if (!cat || !sched) return <NotOnDevice title="Offline-Daten veraltet" text="Lade das Gebäude bei bestehender Verbindung neu." />;
  const general = announced && !!navState?.general;
  const plain = general ? sched.checkpoints.filter((p) => !conditionOf(p, asset.category)) : [];
  const checkpoints = plain.length ? plain : sched.checkpoints;
  // ohne Netz angesagte Tür: wird vor der Prüfung auf dem Server angelegt
  const newAsset =
    asset.id.startsWith('local:') && asset.number != null
      ? {
          localId: asset.id,
          propertyId: bundle.building.propertyId,
          buildingId: bundle.building.id,
          body: { category: asset.category, number: asset.number, location: asset.location, manufacturer: asset.manufacturer, model: asset.model, attributes: asset.attributes },
        }
      : undefined;
  // Offline-Rundgang: fällige Elemente des Gebäudes in Laufreihenfolge, lokal Erledigtes (Warteschlange) fällt heraus
  const walk = round === bundle.building.id ? tourWalk(bundle, params) : null;
  const nextIn = (done: string[]) => {
    if (!walk) return null;
    const at = walk.findIndex((a) => a.id === asset.id);
    return [...walk.slice(at + 1), ...walk.slice(0, Math.max(at, 0))].find((a) => a.id !== asset.id && !done.includes(a.id)) ?? null;
  };
  const next = nextIn(state.done);
  const go = (to: string) => navigate(to, { replace: true });
  // angesagte Tür: zurück zur Ansage dieses Objekts – mit Netz im Reiter Begehung, ohne Netz die Ansage auf dem Gerät
  const announceBack = (next: boolean) => {
    const pid = encodeURIComponent(bundle.building.propertyId);
    const more = next ? '&ansage=weiter' : '';
    return navigator.onLine ? `/objekte/${pid}?tab=uebersicht${more}` : `/offline?objekt=${pid}${more}`;
  };
  // Nur bei Einstieg über den Plan dorthin zurückkehren, auch nach Stationswechsel.
  const scope = (params.has('alle') ? '&alle=1' : '') + (params.has('einzeln') ? '&einzeln='+encodeURIComponent(asset.id) : '');
  const tourSuffix = params.has('tage') ? scope + '&tage=' + tourDays(params) + (params.get('tueren') === '1' ? '&tueren=1' : '') + (params.get('von') === 'objekt' ? '&von=objekt' : '') : '';
  const roundUrl = (id: string) => `/offline/pruefen/${id}?rundgang=${bundle.building.id}${tourSuffix}`;
  const position = walk ? walk.findIndex(a => a.id === asset.id) + 1 : 0;
  const tourBack = '/offline?tour='+bundle.building.id+tourSuffix;
  const simple = params.get('von') === 'wartung';
  const home = '/objekte/'+bundle.building.propertyId;
  const guided = !!(walk && tourSuffix);
  const batch = guided && (walk?.length ?? 0)>1;
  if (guided && (!position || state.done.includes(asset.id))) return <NotOnDevice title="Station nicht mehr offen" text="Wähle die nächste offene Station in der Tour." />;
  return (
    <PhotoCtx.Provider value={{ upload: storePhoto, src: (k) => (k.startsWith('local:') ? localPhotoSrc(k) : `/api/files/${k}`) }}>
      <InspectionForm
        key={asset.id}
        offline
        guided={guided || simple}
        initialVoice={announced && !state.draft ? navState?.finding : undefined}
        announce={
          announced || batch
            ? {
                label: batch ? (next ? 'Speichern und weiter' : 'Wartung abschließen') : undefined,
                onReady: async (d) => {
                  await enqueue({
                    clientId: crypto.randomUUID(),
                    assetId: asset.id,
                    code: asset.code,
                    buildingId: bundle.building.id,
                    schedule: sched.key,
                    checkpoints,
                    draft: d,
                    inspectedAt: Date.now(),
                    draftOnly: true,
                    ready: true,
                    ...(newAsset ? { newAsset } : {}),
                  });
                  if (navigator.onLine) void syncOutbox();
                  toast(navigator.onLine ? `${asset.code} gespeichert – wird übertragen` : `${asset.code} auf dem Gerät gespeichert`);
                  if (batch) {
                    markRoundDone(bundle.building.id, asset.id);
                    go(next ? roundUrl(next.id) : tourBack);
                  } else go(announceBack(true));
                },
              }
            : undefined
        }
        submitLabel={walk ? (next ? 'Abschließen, weiter' : 'Abschließen, fertig') : undefined}
        banner={
          walk ? (
            <>
            <StationPlan bundle={bundle} asset={asset} walk={walk}/>
            <div className="flex min-h-10 items-center gap-3" aria-label="Offline-Rundgang">
              <p className="min-w-0 flex-1 truncate text-meta text-ink-2">
                Station <span className="tabular-nums">{Math.min(position, walk.length)} von {walk.length}</span>
                {next && <span className="text-ink-3"> · weiter zu {next.code}</span>}
              </p>
              {next && (
                <Button size="sm" variant="ghost" className="-mr-2" onClick={() => go(roundUrl(next.id))}>
                  Überspringen
                </Button>
              )}
            </div>
            </>
          ) : undefined
        }
        subject={{ ...asset, buildingName: bundle.building.name, propertyName: bundle.building.propertyName }}
        scheduleLabel={sched.label}
        checkpoints={checkpoints}
        inspectorName={me?.user.name ?? ''}
        back={simple ? home : announced ? announceBack(false) : guided ? tourBack + '&element=' + asset.id : '/offline'}
        knownDefects={bundle.openDefects?.filter((x) => x.assetId === asset.id)}
        initial={
          (state.draft && { ...state.draft, kinds: state.draft.kinds ?? [(state.draft as { kind?: string }).kind ?? 'periodic'] }) ?? {
            kinds: [asset.lastInspectedAt ? 'periodic' : 'initial'],
            notInspectable: false,
            answers: {},
            maintenance: [],
            defects: [],
            photos: [],
            notes: '',
            signature: null,
            signerName: '',
            resultOverride: null,
            resultReason: '',
            rawNotes: announced && navState?.rawNote ? [navState.rawNote] : [],
          }
        }
        persist={(d) => saveDraft(asset.id, sched.key, d)}
        submit={async (d) => {
          await enqueue({
            clientId: crypto.randomUUID(),
            assetId: asset.id,
            code: asset.code,
            buildingId: bundle.building.id,
            schedule: sched.key,
            checkpoints,
            draft: d,
            inspectedAt: Date.now(),
            ...(newAsset ? { newAsset } : {}),
          });
          if (navigator.onLine) void syncOutbox();
          if (walk) {
            // automatisch zum nächsten fälligen Element
            markRoundDone(bundle.building.id, asset.id);
            const after = nextIn([...state.done, asset.id]);
            toast(after ? `Gespeichert – weiter mit ${after.code}` : 'Rundgang fertig');
            go(after ? roundUrl(after.id) : guided ? tourBack : '/offline?rundgang=fertig');
            return;
          }
          toast(navigator.onLine ? 'Gespeichert – wird übertragen' : 'Offline gespeichert');
          go(simple ? home : '/offline');
        }}
        discard={async () => {
          await dropDraft(asset.id, sched.key);
          navigate(simple ? home : announced ? announceBack(true) : guided ? tourBack : '/offline', { replace: true });
        }}
      />
    </PhotoCtx.Provider>
  );
}

function NotOnDevice({ title, text }: { title: string; text: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas p-4">
      <Surface bleed={false} className="w-full max-w-sm">
        <Empty title={title} text={text} action={<ButtonLink to="/offline">Zum Offline-Modus</ButtonLink>} />
      </Surface>
    </div>
  );
}
