import { Link, useSearchParams } from 'react-router-dom';
import { AnnounceCard } from '../inspect/Announce';
import { useOnline } from '../../offline';

export function MaintenanceTools({ id, entry }: { id: string; entry: boolean }) {
  const [params, setParams] = useSearchParams();
  const open = params.has('ansage');
  const online = useOnline();
  return (
    <div className="maintenance-tools">
      <div className="flex flex-wrap gap-x-6 text-meta font-medium">
        {entry && (
          <button type="button" aria-expanded={open} onClick={() => {
            const next = new URLSearchParams(params);
            if (open) next.delete('ansage');
            else next.set('ansage', 'weiter');
            setParams(next, { replace: true });
          }}>Türnummer eingeben</button>
        )}
        {online && <Link to={'/berichte?objekt=' + id + '&tagansicht=1'}>Tagesübersicht</Link>}
      </div>
      {entry && open && <AnnounceCard propertyId={id} autoFocus />}
    </div>
  );
}
