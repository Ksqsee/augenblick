import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { PropertyDetail } from '../../api';

export function useBuilding(p: PropertyDetail) {
  const [picked, pick] = useState('');
  const ids = new Set(p.assets.map((a) => a.buildingId));
  const buildings = p.buildings;
  const current = buildings.find((b) => b.id === picked) ?? buildings.find((b) => ids.has(b.id)) ?? buildings[0];
  return { buildings, current, pick, available: !!current && ids.has(current.id) };
}

export function MaintenanceStart({ selection, element }: { selection: ReturnType<typeof useBuilding>; element?: string }) {
  const { current, buildings, pick } = selection;
  if (!current) return null;
  const query = new URLSearchParams({ tour: current.id, tage: '30', von: 'objekt', laden: '1' });
  if (element) {
    query.set('element', element);
    query.set('alle', '1');
  }
  return (
    <div className="maintenance-start">
      {buildings.length > 1 && (
        <select aria-label="Gebäude für die Wartung" value={current.id} onChange={(e) => pick(e.target.value)}>
          {buildings.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      )}
      {selection.available ? (
        <Link to={'/offline?' + query}>
          Wartung starten <ArrowRight aria-hidden />
        </Link>
      ) : (
        <span className="text-meta text-ink-3">Keine Elemente im Gebäude</span>
      )}
    </div>
  );
}
