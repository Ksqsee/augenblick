import clsx from 'clsx';
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { Checkpoint } from '../../../shared/catalog';
import { type CaptureItem, parseCapture } from '../../../shared/smart';
import { api, ApiError } from '../../api';
import { Button, Section, Textarea } from '../ui';

/** Auswerten: online über /ai/parse, ohne Netz (oder bei Netzfehler) dieselben Regeln lokal. */
export async function parseFinding(
  text: string,
  checkpoints: { id: string; label: string }[],
  local: boolean,
): Promise<{ items: CaptureItem[]; local: boolean }> {
  if (!local) {
    try {
      const r = await api<{ items: CaptureItem[] }>('/ai/parse', { body: { text, checkpoints, categories: [] } });
      return { items: r.items, local: false };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // kein Netz: weiter unten lokal
    }
  }
  return { items: parseCapture(text, { checkpoints, categories: [] }), local: true };
}

export function FindingPanel({
  checkpoints,
  onApply,
  text: outerText,
  onText,
  autoFocus,
  hint = 'den Rest weiter prüfen',
}: {
  checkpoints: Pick<Checkpoint, 'id' | 'label'>[];
  /** ausgewertete Einträge und der Text, wie er gesprochen bzw. getippt wurde (Rohdiktat) */
  onApply: (items: CaptureItem[], text: string) => void;
  /** Text von außen führen (der Prüfablauf übernimmt ihn mit „Alles andere in Ordnung“ gleich mit) */
  text?: string;
  onText?: (t: string) => void;
  /** Textfeld beim Öffnen fokussieren (Handy: Tastatur mit Diktat erscheint) */
  autoFocus?: boolean;
  /** Nach dem Übernehmen: was als Nächstes zu tun ist */
  hint?: string;
}) {
  const [ownText, setOwnText] = useState('');
  const text = outerText ?? ownText;
  const setText = onText ?? setOwnText;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const apply = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await parseFinding(
        text,
        checkpoints.map((c) => ({ id: c.id, label: c.label })),
        !navigator.onLine,
      );
      onApply(r.items, text);
      const n = r.items.filter((i) => i.kind === 'defect').length;
      const where = r.local ? ' Auf dem Gerät ausgewertet.' : '';
      setMsg({
        ok: true,
        text: (n ? `${n} ${n === 1 ? 'Mangel' : 'Mängel'} eingetragen – ${hint}.` : 'Keine Mängel erkannt – der Text steht in den Bemerkungen.') + where,
      });
      setText('');
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Auswerten fehlgeschlagen' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section aria-label="Befund eingeben">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <Textarea
            autoFocus={autoFocus}
            aria-label="Befund"
            placeholder={'z. B. „Schließer zieht nicht ganz zu, mittel“'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={clsx(text ? 'min-h-20!' : 'min-h-11! resize-none')}
            rows={text ? 3 : 1}
          />
          {text && (
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setText('')}>
                Verwerfen
              </Button>
              <Button size="sm" loading={busy} disabled={!text.trim()} onClick={apply}>
                Übernehmen
              </Button>
            </div>
          )}
        </div>
        {msg && (
          <p className={clsx('flex items-start gap-1.5 text-meta', msg.ok ? 'text-ink-2' : 'text-shu')} role="status">
            {msg.ok && <Check className="mt-0.5 size-3.5 shrink-0" strokeWidth={2.5} />}
            {msg.text}
          </p>
        )}
      </div>
    </Section>
  );
}
