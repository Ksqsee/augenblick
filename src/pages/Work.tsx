import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight, Download, FileText, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ampelTier } from '../../shared/ampel';
import { useMaintenance } from '../components/objects/useMaintenance';
import { api, type PropertyDetail, type PropertyRow, type ReportRow, useMe, useProperties } from '../api';
import { openCapture } from '../components/CaptureSheet';
import { MaintenanceTools } from '../components/objects/MaintenanceTools';
import { addDays, isValidYmd, zonedTime } from '../../shared/dates';
import { MaintenanceStart } from '../components/objects/PropertyStart';
import { PropertyReportButton } from '../components/PropertyReportButton';
import { ErrorBox, SkeletonList } from '../components/ui';
import { categoryLabel, fmtDateTime } from '../format';
import { useOnline } from '../offline';

function SearchBox({ value, change, label }: { value: string; change: (v: string) => void; label: string }) {
  return (
    <label className="work-search">
      <Search aria-hidden />
      <input type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => change(e.target.value)} />
    </label>
  );
}

export function ChooseProperty({ all, canEdit, create }: { all: PropertyRow[]; canEdit: boolean; create: () => void }) {
  const [q, setQ] = useState('');
  const hits = all.filter((p) => [p.name, p.address, p.contactName].join(' ').toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="work chooser">
      <div className="work-title">
        <h1>Objekt wählen</h1>
        {canEdit && (
          <button className="work-btn black" onClick={create}>
            <Plus />
            Neues Objekt
          </button>
        )}
      </div>
      {all.length > 5 && <SearchBox value={q} change={setQ} label="Objekt suchen" />}
      <ul className="work-list properties" aria-label="Objekte">
        {hits.map((p) => {
          return (
            <li key={p.id}>
              <Link data-property={p.id} data-tier={ampelTier(p, Date.now())} to={'/objekte/' + p.id} className="work-choice">
                <span className="building-name">
                  <strong>{p.name}</strong>
                  {p.address && <span className="work-place">{p.address.replace(/\s*\n\s*/g, ', ')}</span>}
                  {p.pendingSignatures > 0 ? <span className="work-pending">Unterschrift offen</span> : null}
                </span>
                <ChevronRight aria-hidden />
              </Link>
            </li>
          );
        })}
      </ul>
      {!hits.length && <p role="status">Kein Objekt gefunden.</p>}
    </div>
  );
}

export function Maintain({ p }: { p: PropertyDetail }) {
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  const { data: me } = useMe();

  const canWork = me?.user.role !== 'viewer';
  const base = '/objekte/' + p.id;
  const { selection, finished, pending, showReport, online, queued } = useMaintenance(p);
  const hits = p.assets
    .filter((a) => !canWork || a.buildingId === selection.current?.id)
    .filter((a) =>
      [a.code, a.number, a.location, a.floor, a.buildingName, categoryLabel(a.category)].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
    );
  const report = online && !pending && !p.pendingSignatures && (
    <PropertyReportButton
      propertyId={p.id}
      label="Bericht erstellen"
      variant={showReport ? 'primary' : 'secondary'}
      onArchived={() => navigate('/berichte?objekt=' + p.id)}
    />
  );
  return (
    <div className="work maintenance">
      <div className="work-title">
        <h1>{p.name}</h1>
        {!showReport && !!p.assets.length && report}
      </div>
      {online && canWork && !!p.pendingSignatures && (
        <Link className="work-btn black" to={'/unterschreiben?objekt=' + p.id}>
          Prüfungen unterschreiben <ChevronRight />
        </Link>
      )}
      {pending && (
        <Link className="work-btn" to="/offline">
          Übertragung prüfen
        </Link>
      )}
      {showReport && (
        <div className="work-stack">
          {finished && <p role="status">{finished.code} · Prüfung abgeschlossen</p>}
          {report}
        </div>
      )}
      <div className="work-tools">
        {p.assets.length > 6 && <SearchBox value={q} change={setQ} label="Element suchen" />}
        {canWork && p.assets.length > 0 && <MaintenanceStart selection={selection} element={q.trim() && hits.length === 1 ? hits[0].id : undefined} />}
      </div>
      <MaintenanceTools id={p.id} entry={canWork && !!p.buildings.length} />
      <ul aria-label="Elemente" className="work-list elements">
        {hits.map((a) => {
          const title = categoryLabel(a.category) + (a.number != null ? ' ' + a.number : ' · ' + a.code);
          const place = [p.buildings.length > 1 && a.buildingName, a.floor, a.location].filter(Boolean).join(' · ');
          const waiting = queued.some((o) => o.assetId === a.id);
          return (
            <li className="work-element" key={a.id}>
              <Link className="work-name" to={'/elemente/' + a.id}>
                <strong>{title}</strong>
                <span className="work-place">{[place, a.number != null && a.code].filter(Boolean).join(' · ')}</span>
              </Link>
              {finished?.id === a.id ? (
                <Link className="work-back" to={'/druck/protokoll/' + a.lastInspectionId}>
                  Protokoll öffnen
                </Link>
              ) : waiting ? (
                <Link to="/offline">Übertragung offen</Link>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!hits.length && <p role="status">{q ? 'Kein Element gefunden.' : 'Noch keine Elemente.'}</p>}
      {canWork && me?.user.canCreate !== false && (
        <button className={p.assets.length ? 'work-btn' : 'work-btn black'} onClick={() => openCapture({ mode: 'assets', propertyId: p.id })}>
          <Plus />
          Elemente hinzufügen
        </button>
      )}
      <Link className="work-back" to={base + '?tab=uebersicht'}>
        Objektdetails und Pläne <ChevronRight />
      </Link>
    </div>
  );
}

export function ReportLibrary() {
  const [params, setParams] = useSearchParams();
  const { data: me } = useMe();
  const date = params.get('datum') ?? '';
  const change = (key: 'datum' | 'objekt', value: string) => {
    const next = new URLSearchParams();
    if (date) next.set('datum', date);
    if (filter) next.set('objekt', filter);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const filter = params.get('objekt') ?? '';
  const properties = useProperties();
  const online = useOnline();
  const zone = me?.tenant.timeZone || 'Europe/Berlin';
  const reports = useInfiniteQuery({
    queryKey: ['reports', 'archive', filter, date, zone],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ offset: String(pageParam) });
      if (filter) query.set('propertyId', filter);
      if (date) {
        const [y, m, d] = date.split('-').map(Number);
        if (!isValidYmd(y, m, d)) return Promise.resolve([]);
        const day = { y, m, d };
        query.set('from', String(zonedTime(day, 0, 0, 0, zone)));
        query.set('until', String(zonedTime(addDays(day, 1), 0, 0, 0, zone)));
      }
      return api<ReportRow[]>('/reports?' + query);
    },
    getNextPageParam: (page, _, offset) => page.length === 200 ? offset + page.length : undefined,
  });
  const groups = new Map<string, ReportRow[]>();
  for (const row of reports.data?.pages.flat() ?? []) {
    const id = row.propertyId ?? '';
    if (filter && id !== filter) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(row);
  }
  const names = new Map(properties.data?.map((p) => [p.id, p.name]));
  return (
    <div className="work library">
      <div className="work-title">
        <h1>Berichte</h1>

      </div>
      <div className="archive-filters">
        <label>Objekt
          <select aria-label="Berichte nach Objekt" value={filter} onChange={e => change('objekt', e.target.value)}>
            <option value="">Alle Objekte</option>
            {properties.data?.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>Erstellt am
          <input type="date" value={date} onChange={e => change('datum', e.target.value)} />
        </label>
        {(date || filter) && <button onClick={() => setParams({}, { replace:true })}>Filter zurücksetzen</button>}
      </div>
      {!online && <p role="status">Zum Herunterladen brauchst du eine Verbindung.</p>}
      {reports.error || properties.error ? (
        <ErrorBox
          error={reports.error ?? properties.error!}
          onRetry={() => {
            void reports.refetch();
            void properties.refetch();
          }}
        />
      ) : reports.isLoading || properties.isLoading ? (
        <SkeletonList rows={3} />
      ) : !groups.size ? (
        <div className="empty-archive">
          <h2>{date || filter ? 'Keine passenden Berichte' : 'Noch keine Berichte'}</h2>
        </div>
      ) : (
        [...groups].map(([id, rows]) => (
          <section key={id} className="report-group">
            {!filter && <h2>{id ? names.has(id) ? <Link to={'/objekte/' + id}>{names.get(id)}</Link> : 'Ehemaliges Objekt' : 'Objektübergreifend'}</h2>}
            <ul className="work-list">
              {rows.map((r) => (
                <li key={r.id}>
                  <a
                    className="work-choice"
                    aria-label={`Herunterladen · ${r.title} · ${fmtDateTime(r.createdAt)}`}
                    href={'/api/reports/' + r.id + '/file'}
                    download={r.fileName}
                  >
                    <FileText aria-hidden />
                    <span>
                      <strong>{r.kind === 'property' && names.has(id) ? 'Objektbericht' : r.title}</strong>
                      <span className="work-place">
                        {fmtDateTime(r.createdAt)} · {r.contentType === 'application/zip' ? 'ZIP' : 'PDF'}
                      </span>
                    </span>
                    <span className="download">
                      <Download aria-hidden />
                      <span>Herunterladen</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {reports.hasNextPage && (
        <button className="work-back" disabled={reports.isFetchingNextPage} onClick={() => void reports.fetchNextPage()}>
          Weitere Berichte laden
        </button>
      )}
      {filter && names.has(filter) && (
        <Link className="work-back" to={'/objekte/' + filter}>
          Zurück zu {names.get(filter)}
        </Link>
      )}
    </div>
  );
}
