import { ArrowRight, Mic, PenLine, Route, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { PropertyDetail } from '../../api';
import { useOnline } from '../../offline';
import { ButtonLink, Section, Select } from '../ui';

export function DoorTour({ p, primary = false, compact = false }: { p: PropertyDetail; primary?: boolean; compact?: boolean }) {
  const [picked, setPicked] = useState('');
  const ids = new Set(p.assets.filter((a) => a.category === 'fire_door').map((a) => a.buildingId));
  const buildings = p.buildings.filter((b) => ids.has(b.id));
  const building = buildings.find((b) => b.id === picked) ?? buildings[0];
  if (!building) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {buildings.length > 1 && (
        <Select aria-label="Gebäude für die Tour" value={building.id} onChange={(e) => setPicked(e.target.value)}>
          {buildings.map((b) => (
            <option key={b.id} value={b.id}>
              Gebäude · {b.name}
            </option>
          ))}
        </Select>
      )}
      <ButtonLink
        className="w-full"
        variant={primary ? 'primary' : 'secondary'}
        icon={<Route />}
        to={'/offline?tour=' + building.id + '&tueren=1&tage=30&von=objekt'}
      >
        Türwartung mit Plan
      </ButtonLink>
      {!compact && <p className="text-meta text-ink-2">Überfällige Türen und die nächsten 30 Tage. Mit Laufkarte und Offline-Checkliste.</p>}
    </div>
  );
}

export function PropertyStart({ p }: { p: PropertyDetail }) {
  const online = useOnline();
  const pending = p.pendingSignatures ?? 0;
  const critical = p.criticalDefects ?? 0;
  const hasDoors = p.assets.some((a) => a.category === 'fire_door');
  const attention = online && (critical > 0 || pending > 0);
  const base = '/objekte/' + p.id;
  return (
    <Section title={attention ? 'Offene Schritte' : 'Prüfung starten'} aria-label="Nächster Schritt">
      {attention && (
        <div className="mb-4 grid divide-y divide-line rounded-lg border border-line">
          {critical > 0 && (
            <Link
              to={base + '?tab=maengel'}
              className="flex min-h-12 items-center justify-between gap-2 px-3 text-body font-medium text-shu hover:bg-hover"
            >
              {critical === 1 ? '1 kritischen Mangel prüfen' : critical + ' kritische Mängel prüfen'} <ArrowRight className="size-4" />
            </Link>
          )}
          {pending > 0 && (
            <Link to={'/unterschreiben?objekt=' + p.id} className="flex min-h-12 items-center gap-2 px-3 text-body font-medium hover:bg-hover">
              <PenLine className="size-4" />
              {pending === 1 ? '1 Prüfung unterschreiben' : pending + ' Prüfungen unterschreiben'} <ArrowRight className="ml-auto size-4" />
            </Link>
          )}
        </div>
      )}
      <div className={'grid gap-4 ' + (online && hasDoors ? 'sm:grid-cols-2' : '')}>
        {online && (
          <div className="grid content-start gap-2">
            <ButtonLink variant={attention ? 'secondary' : 'primary'} to={base + '?tab=begehung&start=1'} icon={<Mic />}>
              Begehung starten
            </ButtonLink>
            <p className="text-meta text-ink-2">Türnummer und Mängel ansagen oder eintippen.</p>
          </div>
        )}
        {hasDoors && <DoorTour p={p} primary={!online} />}
        {!online && !hasDoors && (
          <ButtonLink icon={<WifiOff />} to={'/offline?objekt=' + p.id}>
            Gespeicherte Gebäude öffnen
          </ButtonLink>
        )}
      </div>
    </Section>
  );
}
