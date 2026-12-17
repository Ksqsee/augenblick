import { ArrowRight, CircleAlert, CircleCheck, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { PropertyDetail } from '../../api';
import { assetDue, categoryLabel } from '../../format';
import { PropertyReportButton } from '../PropertyReportButton';
import { dueInfo } from './status';
import type { useMaintenance } from './useMaintenance';

const groups = [
  ['overdue', 'Überfällig'],
  ['never', 'Ungeprüft'],
  ['soon', 'Bald fällig'],
  ['muted', 'Nicht prüfbar'],
  ['ok', 'Aktuell'],
] as const;

export function MaintenanceQueue({ p, work, canInspect }: { p: PropertyDetail; work: ReturnType<typeof useMaintenance>; canInspect: boolean }) {
  const { start, online, queued, finished, pending, showReport } = work;
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(5);
  const base = '/objekte/' + p.id;
  const waiting = new Set(queued.map((o) => o.assetId));
  const items = p.assets.map((a) => {
    const state = a.lastResult === 'not_inspectable' ? 'muted' : assetDue(a.nextDueAt);
    return { a, state, rank: groups.findIndex(([key]) => key === state) };
  });
  const hits = items
    .filter(
      ({ a, state }) =>
        (filter === 'all' || state === filter) &&
        [a.code, a.number, a.location, a.floor, a.buildingName, categoryLabel(a.category)].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((x, y) => x.rank - y.rank || (x.a.nextDueAt ?? 0) - (y.a.nextDueAt ?? 0));
  const critical = p.criticalDefects ?? 0;
  const signatures = p.pendingSignatures ?? 0;
  const showStart = online && canInspect && p.assets.length > 0;
  return (
    <>
      {critical > 0 && (
        <Link className="desk-notice danger" to={base + '?tab=maengel&kritisch=1'}>
          <CircleAlert />
          <strong>{critical === 1 ? '1 kritischer Mangel' : critical + ' kritische Mängel'}</strong>
          <span>
            Prüfen <ArrowRight />
          </span>
        </Link>
      )}
      {canInspect && online && signatures > 0 && (
        <Link className="desk-notice" to={'/unterschreiben?objekt=' + p.id}>
          {signatures === 1 ? '1 Prüfung unterschreiben' : signatures + ' Prüfungen unterschreiben'}
          <ArrowRight />
        </Link>
      )}
      {pending && (
        <Link className="desk-notice" to="/offline">
          Übertragung prüfen <ArrowRight />
        </Link>
      )}
      {showReport && (
        <div className="desk-notice done">
          {finished && (
            <Link to={'/druck/protokoll/' + finished.lastInspectionId}>
              <CircleCheck />
              {finished.code} · Protokoll öffnen
            </Link>
          )}
          {online && !pending && (
            <PropertyReportButton variant="primary" label="Bericht erstellen" propertyId={p.id} onArchived={() => navigate('/berichte?objekt=' + p.id)} />
          )}
        </div>
      )}
      {p.assets.length > 0 && (
        <section className="desk-queue" aria-label="Prüfstatus">
          <div className="desk-heading">
            <h2>Wartung</h2>
            {showStart && (
              <Link to={base + '?tab=begehung&start=1'}>
                Begehung starten <ArrowRight />
              </Link>
            )}
          </div>
          {(p.assets.length > 5 || filter !== 'all' || query) && (
            <div className="desk-filter">
              <label>
                <Search />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setLimit(5);
                  }}
                  placeholder="Code, Raum oder Element"
                  aria-label="Element suchen"
                />
              </label>
              <select
                aria-label="Nach Prüfstatus filtern"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setLimit(5);
                }}
              >
                <option value="all">Alle Elemente</option>
                {groups.map(([key, label]) => {
                  const n = items.filter((x) => x.state === key).length;
                  return (
                    (n > 0 || filter === key) && (
                      <option key={key} value={key}>
                        {label} ({n})
                      </option>
                    )
                  );
                })}
              </select>
            </div>
          )}
          {start.error && <p role="alert">{start.error.message}</p>}
          <ul aria-label="Wartungsliste">
            {hits.slice(0, limit).map(({ a, state }) => (
              <li key={a.id}>
                <Link to={'/elemente/' + a.id}>
                  <strong>{a.code}</strong> <span>{categoryLabel(a.category)}</span>
                  <small>{[p.buildings.length > 1 && a.buildingName, a.floor, a.location].filter(Boolean).join(' · ')}</small>
                </Link>
                <span data-state={state}>{dueInfo(a).label}</span>
                {waiting.has(a.id) ? (
                  <Link to="/offline">Übertragung</Link>
                ) : (
                  canInspect &&
                  (online ? (
                    <button type="button" disabled={start.isPending} aria-label={'Warten · ' + a.code} onClick={() => start.mutate(a.id)}>
                      {start.isPending && start.variables === a.id ? 'Öffnen …' : 'Warten'}
                    </button>
                  ) : (
                    <Link className="desk-offline" to={'/offline/pruefen/' + a.id + '?von=wartung'}>
                      Warten
                    </Link>
                  ))
                )}
              </li>
            ))}
          </ul>
          {!hits.length && <p role="status">Kein passendes Element.</p>}
          {hits.length > limit && (
            <button className="desk-more" onClick={() => setLimit(hits.length)}>
              Alle {hits.length} anzeigen
            </button>
          )}
        </section>
      )}
    </>
  );
}
