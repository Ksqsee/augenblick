import { useNavigate, useSearchParams } from 'react-router-dom';
import { summarizeSchedules } from '../../../shared/logic';
import { api, type PropertyDetail, useAction } from '../../api';
import { useOnline, useOutbox } from '../../offline';

export function useMaintenance(p: PropertyDetail) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const online = useOnline();
  const queued = useOutbox();
  const buildings = new Set(p.buildings.map((b) => b.id));
  const pending = queued.some((o) => o.buildingId && buildings.has(o.buildingId));
  const start = useAction(
    async (id: string) => {
      const a = p.assets.find((a) => a.id === id)!;
      const schedule = summarizeSchedules(a.schedules ?? {}).nextKey ?? 'main';
      return api<{ id: string }>('/assets/' + id + '/inspections', { method: 'POST', body: { schedule } });
    },
    (r) => navigate('/pruefung/' + r.id + '?von=wartung'),
  );
  const finished = p.assets.find((a) => a.id === params.get('fertig') && a.lastInspectionId);
  return { start, online, queued, pending, finished, showReport: !!finished || params.has('bericht') };
}
