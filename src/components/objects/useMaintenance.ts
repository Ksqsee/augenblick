import { useSearchParams } from 'react-router-dom';
import type { PropertyDetail } from '../../api';
import { useBuilding } from './PropertyStart';
import { useOnline, useOutbox } from '../../offline';

export function useMaintenance(p: PropertyDetail) {
  const selection = useBuilding(p);
  const [params] = useSearchParams();
  const online = useOnline();
  const queued = useOutbox();
  const buildings = new Set(p.buildings.map((b) => b.id));
  const pending = queued.some((o) => o.buildingId && buildings.has(o.buildingId));
  const finished = p.assets.find((a) => a.id === params.get('fertig') && a.lastInspectionId);
  return { selection, online, queued, pending, finished, showReport: !!finished || params.has('bericht') };
}
