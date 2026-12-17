import { useQuery } from '@tanstack/react-query';
import { Building2, School, Hospital, Landmark, Utensils, Warehouse, CarFront, ChevronRight, Download, FileText, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ampelTier } from '../../shared/ampel';
import { useMaintenance } from '../components/objects/useMaintenance';
import { api, type PropertyDetail, type PropertyRow, type ReportRow, useMe, useProperties } from '../api';
import { openCapture } from '../components/CaptureSheet';
import { DoorTour } from '../components/objects/PropertyStart';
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

const buildingIcons = { general: Building2, school: School, care: Hospital, assembly: Landmark, gastro: Utensils, warehouse: Warehouse, garage: CarFront };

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
          const Icon = buildingIcons[p.buildingType] ?? Building2;
          return (
            <li key={p.id}>
              <Link data-property={p.id} data-tier={ampelTier(p, Date.now())} to={'/objekte/' + p.id} className="work-choice">
                <span className="building-icon">
                  <Icon aria-hidden />
                </span>
                <span className="building-name">
                  <strong>{p.name}</strong>
                  {p.address && <span className="work-place">{p.address.replace(/\s*\n\s*/g, ', ')}</span>}
                  {p.criticalDefects > 0 ? (
                    <span className="work-alert">Kritischer Mangel</span>
                  ) : p.pendingSignatures > 0 ? (
                    <span className="work-pending">Unterschrift offen</span>
                  ) : null}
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
  const { start, finished, pending, showReport, online, queued } = useMaintenance(p);
  const hits = p.assets.filter((a) =>
    [a.code, a.number, a.location, a.floor, a.buildingName, categoryLabel(a.category)].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  );
  const report = online && !pending && (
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
      {!!p.criticalDefects && (
        <Link className="work-btn work-alert" to={base + '?tab=maengel&kritisch=1'}>
          Kritische Mängel prüfen <ChevronRight />
        </Link>
      )}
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
        {canWork &&
          p.assets.some((a) => a.category === 'fire_door') &&
          (p.buildings.length > 1 ? (
            <details className="work-tour">
              <summary>Tour mit Plan</summary>
              <DoorTour p={p} compact />
            </details>
          ) : (
            <DoorTour p={p} compact />
          ))}
      </div>
      {start.error && <p role="alert">{start.error.message}</p>}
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
                {a.lastResult === 'critical' && <span className="work-alert">Kritischer Mangel</span>}
              </Link>
              {finished?.id === a.id ? (
                <Link className="work-back" to={'/druck/protokoll/' + a.lastInspectionId}>
                  Protokoll öffnen
                </Link>
              ) : waiting ? (
                <Link to="/offline">Übertragung offen</Link>
              ) : (
                canWork &&
                (online ? (
                  <button
                    type="button"
                    className="work-btn black"
                    aria-label={'Warten · ' + title + ' ' + place}
                    disabled={start.isPending}
                    onClick={() => start.mutate(a.id)}
                  >
                    {start.isPending && start.variables === a.id ? 'Öffnen …' : 'Warten'}
                  </button>
                ) : (
                  <Link className="work-btn black" to={'/offline/pruefen/' + a.id + '?von=wartung'}>
                    Warten
                  </Link>
                ))
              )}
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
  const filter = params.get('objekt') ?? '';
  const properties = useProperties();
  const online = useOnline();
  const reports = useQuery({
    queryKey: ['reports', 'all'],
    queryFn: async () => {
      const rows: ReportRow[] = [];
      for (;;) {
        const page = await api<ReportRow[]>('/reports?offset=' + rows.length);
        rows.push(...page);
        if (page.length < 200) return rows;
        if (rows.length > 200 && page[0].id === rows[rows.length - 400].id) throw new Error('Das Archiv konnte nicht vollständig geladen werden.');
      }
    },
  });
  const groups = new Map<string, ReportRow[]>();
  for (const row of reports.data ?? []) {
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

        <select aria-label="Berichte nach Objekt" value={filter} onChange={(e) => setParams(e.target.value ? { objekt: e.target.value } : {})}>
          <option value="">Alle Objekte</option>
          {properties.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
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
          <h2>Noch keine Berichte</h2>
          <Link className="work-btn black" to={filter ? '/objekte/' + filter : '/objekte'}>
            {filter ? 'Zum Objekt' : 'Objekt wählen'}
          </Link>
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
      {filter && names.has(filter) && (
        <Link className="work-back" to={'/objekte/' + filter}>
          Zurück zu {names.get(filter)}
        </Link>
      )}
      <Link className="work-back" to="/einstellungen/berichte">
        Weitere Berichtsfunktionen <ChevronRight />
      </Link>
    </div>
  );
}
