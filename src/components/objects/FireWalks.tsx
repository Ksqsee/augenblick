import { useState } from 'react';
import { Footprints, Plus } from 'lucide-react';
import type { PropertyDetail } from '../../api';
import { defectsLabel, fmtDate, fmtDateTime } from '../../format';
import { StartWalkthrough } from '../../pages/Walkthroughs';
import { Button, List, ListRow, ResultBadge, Section, StatusText } from '../ui';

export function FireWalks({ p, canInspect }: { p: PropertyDetail; canInspect: boolean }) {
  const [starting, setStarting] = useState(false);
  const last = p.walkthroughs.find((x) => x.status === 'submitted');
  return (
    <Section
      id="brandschutzbegehungen"
      aria-label="Brandschutzbegehungen"
      title="Brandschutz"
      count={p.walkthroughs.length || undefined}
      flush
      action={
        canInspect && (
          <Button size="sm" variant="ghost" icon={p.walkthroughs.length ? <Plus /> : <Footprints />} onClick={() => setStarting(true)} aria-label="Brandschutzbegehung starten">
            {p.walkthroughs.length ? 'Neu' : 'Starten'}
          </Button>
        )
      }
    >
      {starting && <StartWalkthrough propertyId={p.id} onClose={() => setStarting(false)} />}
      <p className="-mt-1 mb-2 px-(--row-px) text-meta text-ink-3">
        Das ganze Objekt nach DGUV: Fluchtwege, Beschilderung, Brandlasten.
        {last && (
          <>
            {' '}
            Zuletzt {fmtDate(last.inspectedAt)}
            {last.nextDueAt ? (
              <>
                , nächste <span className={last.nextDueAt < Date.now() ? 'text-shu' : undefined}>{fmtDate(last.nextDueAt)}</span>
              </>
            ) : null}
            .
          </>
        )}
      </p>
      {p.walkthroughs.length > 0 && (
        <List plain aria-label="Begehungen">
          {p.walkthroughs.map((x) => (
            <ListRow
              key={x.id}
              to={x.status === 'draft' ? `/begehung/${x.id}` : `/druck/begehung/${x.id}`}
              title={fmtDateTime(x.inspectedAt ?? x.createdAt)}
              subtitle={[x.inspector, x.buildingName, x.openDefects > 0 ? `${defectsLabel(x.openDefects)} offen` : null].filter(Boolean).join(' · ')}
              trailing={x.status === 'draft' ? <StatusText tone="info">Entwurf</StatusText> : x.result && <ResultBadge result={x.result} />}
              chevron
            />
          ))}
        </List>
      )}
    </Section>
  );
}
