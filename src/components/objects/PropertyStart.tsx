import { Route } from 'lucide-react';
import { useState } from 'react';
import type { PropertyDetail } from '../../api';
import { ButtonLink, Select } from '../ui';

export function DoorTour({
  p,
  primary = false,
  compact = false,
  buildingId,
}: {
  p: PropertyDetail;
  buildingId?: string;
  primary?: boolean;
  compact?: boolean;
}) {
  const [picked, setPicked] = useState('');
  const ids = new Set(p.assets.filter((a) => a.category === 'fire_door').map((a) => a.buildingId));
  const buildings = p.buildings.filter((b) => ids.has(b.id) && (!buildingId || buildingId === b.id));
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
        {p.floorPlans.some((f) => f.buildingId === building.id) ? 'Türwartung mit Plan' : 'Türwartung starten'}
      </ButtonLink>
      {!compact && <p className="text-meta text-ink-2">Überfällige Türen und die nächsten 30 Tage. Mit Laufkarte und Offline-Checkliste.</p>}
    </div>
  );
}
