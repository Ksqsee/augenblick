import { getCategory } from '../categories';
import clsx from 'clsx';
import { Camera, Check, CheckCheck, ChevronRight, Loader2, Mic, Pencil, Plus, Trash2, X } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { type Category, type Checkpoint, type CustomKind, INSPECTION_KINDS, SEVERITIES, type Severity } from '../../shared/catalog';
import { type Answer, computeResult, finalResult, isComplete, type ResultOverride } from '../../shared/logic';
import { type DefectDraft, fileUrl, uploadPhoto, useMe } from '../api';
import { defectsLabel, fmtDate, RESULT_META } from '../format';
import { decideKnown, groupKnownDefects, type KnownDecision, knownDecision, type KnownDefect } from '../../shared/carry';
import { Button, DictateInput, Notice, Section, StatusText, Surface, Switch, Textarea, toneDot, SEVERITY_TONE, useConfirm, useToast } from './ui';
import { CategoryGlyph } from './inspect/Glyph';
import { type CaptureItem, suggestMeasure, suggestSeverity } from '../../shared/smart';
import { clientVocabulary, expandTerms, matchCatalogDefect } from '../../shared/vocab';
import { CheckpointRow, reveal, revealNextOpen } from './inspect/Checkpoint';
import { RadioChips, ToggleChip } from './inspect/Choice';
import { ReadyList, RunFrame, type RunStep, type SaveState } from './inspect/RunFrame';
import { rememberedSignature, SignatureSection } from './inspect/Signature';
import { parseFinding, VoicePanel } from './inspect/VoicePanel';
import { countGroup, groupCheckpoints, groupSummary } from './inspect/groups';
import { allOkAnswers, checkpointApplies, conditionOf } from '../../shared/applies';
import { type RawNote, rawNote } from '../../shared/announce';
import { RawNotesSection } from './inspect/RawNotes';
import { CredentialHint } from './Credentials';

export { AnswerSegment as AnswerButtons } from './inspect/Checkpoint';
export { RunFrame, SaveIndicator, ReadyList, type RunStep, type SaveState } from './inspect/RunFrame';
export { SignatureSection } from './inspect/Signature';

// ---------- Fotos: online → R2, offline → IndexedDB ----------
export interface PhotoStore {
  upload: (file: File) => Promise<string>;
  src: (key: string) => string;
}
const onlinePhotos: PhotoStore = { upload: uploadPhoto, src: fileUrl };
export const PhotoCtx = createContext<PhotoStore>(onlinePhotos);

/** Zu einer Stelle der Seite springen (Element-ID). */
export const jumpTo = (id: string) => reveal(document.getElementById(id), 'start');

export interface DefectLike {
  title: string;
  note: string;
  measure?: string;
  severity: Severity;
  photoKey?: string;
}

/** Vorschläge aus dem Text: passende Maßnahme und Schweregrad mit einem Tipp übernehmen. */
function SmartHints<T extends DefectLike>({ defect, onChange }: { defect: T; onChange: (d: T) => void }) {
  const text = `${defect.title} ${defect.note}`.trim();
  if (text.length < 4) return null;
  // Typischer Mangel aus dem Katalog des Workspaces (Einstellungen → Katalog): Schwere und Maßnahme mit einem Tipp
  const known = matchCatalogDefect(expandTerms(text, clientVocabulary().terms), clientVocabulary().defects);
  const knownHint = known && (known.severity !== defect.severity || (known.measure && known.measure !== defect.measure?.trim())) ? known : null;
  const measure = !defect.measure?.trim() && !knownHint ? suggestMeasure(text) : '';
  const sev = suggestSeverity(text);
  const sevHint = !knownHint && sev !== defect.severity && (sev === 'critical' || sev === 'high') ? sev : null;
  if (!measure && !sevHint && !knownHint) return null;
  // grau mit Unterstreichung – ein Tipp übernimmt den Vorschlag
  const chip = 'min-h-8 py-1 text-left text-meta text-ink-2 underline decoration-ink-4 underline-offset-4 transition-colors hover:text-ink hover:decoration-ink';
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5" aria-label="Vorschläge">
      {knownHint && (
        <button
          type="button"
          onClick={() => onChange({ ...defect, severity: knownHint.severity, measure: knownHint.measure || defect.measure })}
          className={chip}
          title={`Typischer Mangel aus dem Katalog: ${knownHint.title}`}
        >
          Wie „{knownHint.title}“: {SEVERITIES[knownHint.severity]}
          {knownHint.measure ? `, ${knownHint.measure}` : ''}
        </button>
      )}
      {measure && (
        <button type="button" onClick={() => onChange({ ...defect, measure })} className={chip}>
          Maßnahme: {measure}
        </button>
      )}
      {sevHint && (
        <button type="button" onClick={() => onChange({ ...defect, severity: sevHint })} className={chip}>
          Als „{SEVERITIES[sevHint]}“ einstufen
        </button>
      )}
    </div>
  );
}

const SEVERITY_OPTIONS = (Object.entries(SEVERITIES) as [Severity, string][]).map(([k, v]) => ({
  value: k,
  label: v,
  leading: <span className={clsx('size-1.5 rounded-full', k === 'low' ? 'bg-ink-4' : toneDot[SEVERITY_TONE[k]])} />,
}));

/** Mangel bearbeiten: Schwere, Beschreibung (Diktat), Foto, Maßnahme, Vorschläge. */
export function DefectEditor<T extends DefectLike>({
  defect,
  onChange,
  onRemove,
  editableTitle,
  className,
}: {
  defect: T;
  onChange: (d: T) => void;
  onRemove?: () => void;
  editableTitle?: boolean;
  className?: string;
}) {
  const photos = useContext(PhotoCtx);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <div className={clsx('flex flex-col gap-3', className)}>
      {editableTitle && (
        <div className="flex gap-2">
          <DictateInput placeholder="Was wurde festgestellt?" aria-label="Bezeichnung" value={defect.title} onChange={(e) => onChange({ ...defect, title: e.target.value })} />
          {onRemove && (
            <Button variant="ghost" aria-label="Entfernen" onClick={onRemove} className="px-3">
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
      )}
      <RadioChips label="Schweregrad" value={defect.severity} onChange={(severity) => onChange({ ...defect, severity })} options={SEVERITY_OPTIONS} fill />
      <div className="flex gap-2">
        <DictateInput placeholder="Beschreibung (optional)" aria-label="Beschreibung" value={defect.note} onChange={(e) => onChange({ ...defect, note: e.target.value })} />
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setUploading(true);
            setErr('');
            try {
              onChange({ ...defect, photoKey: await photos.upload(f) });
            } catch (x) {
              setErr(x instanceof Error ? x.message : 'Hochladen fehlgeschlagen');
            } finally {
              setUploading(false);
              e.target.value = '';
            }
          }}
        />
        <Button variant="secondary" aria-label="Foto aufnehmen" loading={uploading} onClick={() => fileRef.current?.click()} className="w-11 shrink-0 px-0 sm:w-9">
          {!uploading && <Camera className="size-4" />}
        </Button>
      </div>
      <DictateInput placeholder="Maßnahme, z. B. Schließer tauschen" aria-label="Maßnahme" value={defect.measure ?? ''} onChange={(e) => onChange({ ...defect, measure: e.target.value })} />
      <SmartHints defect={defect} onChange={onChange} />
      {err && <p className="text-caption text-shu">{err}</p>}
      {defect.photoKey && (
        <div className="relative w-fit">
          <img src={photos.src(defect.photoKey)} alt="Foto zum Mangel" className="h-24 rounded-md border border-line object-cover" />
          <button
            type="button"
            onClick={() => onChange({ ...defect, photoKey: undefined })}
            className="absolute -top-2 -right-2 grid size-7 place-items-center rounded-full bg-ink text-white"
            aria-label="Foto entfernen"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Rahmen um den Mangel unter einem Prüfpunkt: keine Fläche, nur eine Haarlinie in Tinte links. */
export function DefectPanel({ children }: { children: ReactNode }) {
  return <div className="animate-pop border-l border-ink py-1 pl-4">{children}</div>;
}

/** Mit Verzögerung speichern, sobald sich der Wert ändert (erster Render zählt nicht). */
export function useAutosave<T>(value: T, persist: (v: T) => Promise<unknown>, delay = 700): SaveState {
  const [state, setState] = useState<SaveState>('saved');
  const first = useRef(true);
  const persistRef = useRef(persist);
  persistRef.current = persist;
  // Speichervorgänge nacheinander, damit ein langsamer älterer nicht einen neueren überschreibt
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setState('saving');
    const t = setTimeout(() => {
      queue.current = queue.current
        .then(() => persistRef.current(value))
        .then(() => setState('saved'), () => setState('error'));
    }, delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return state;
}

/** Knopf „Entwurf verwerfen“ mit Rückfrage. */
export function DiscardButton({ onDiscard }: { onDiscard: () => Promise<void> | void }) {
  const [confirm, confirmEl] = useConfirm();
  return (
    <>
      {confirmEl}
      <button
        type="button"
        onClick={async () => {
          if (await confirm({ title: 'Entwurf verwerfen?', text: 'Alle Eingaben zu diesem Entwurf gehen verloren.', confirmLabel: 'Verwerfen', danger: true })) await onDiscard();
        }}
        className="inline-flex h-10 items-center gap-1.5 self-center rounded-md px-3 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink"
      >
        <Trash2 className="size-4" /> Entwurf verwerfen
      </button>
    </>
  );
}

// ---------- Komplettes Prüfformular für ein Element ----------
export interface InspectionDraft {
  /** Arten der Prüfung (mindestens eine) */
  kinds: string[];
  notInspectable: boolean;
  answers: Record<string, Answer>;
  maintenance: string[];
  defects: DefectDraft[];
  photos: { key: string; caption: string }[];
  notes: string;
  signature: string | null;
  signerName: string;
  resultOverride?: ResultOverride | null;
  resultReason?: string;
  /** bekannte Mängel, die als behoben gemeldet wurden (IDs) */
  resolvedDefects?: string[];
  /**
   * Rohdiktat (Plan v7 W). Offline Teil des Entwurfs (geht mit der Warteschlange an den Server); online nur Anzeige –
   * gespeichert wird dort sofort über POST /inspections/:id/raw-notes (`onRawNote`).
   */
  rawNotes?: RawNote[];
}

/** „Tür ansagen“: statt der Unterschrift „Bereit · nächste Tür“ – unterschrieben wird gesammelt unter „Unterschreiben“. */
export interface AnnounceMode {
  onReady: (d: InspectionDraft) => Promise<void>;
  label?: string;
}

export interface InspectionSubject {
  code: string;
  category: Category;
  location: string;
  buildingName: string;
  propertyName: string;
  /** Stammdaten – für Prüfpunkte mit Bedingung (Feststellanlage, zweiflügelig) */
  attributes?: Record<string, unknown>;
}

export function InspectionForm({
  subject,
  scheduleLabel,
  checkpoints,
  inspectorName,
  initial,
  back,
  persist,
  submit,
  discard,
  offline,
  guided = false,
  banner,
  knownDefects = [],
  submitLabel,
  onAttribute,
  onRawNote,
  onRawEvaluated,
  announce,
  initialVoice,
}: {
  /** online: Rohnotiz sofort speichern */
  onRawNote?: (n: RawNote) => Promise<unknown>;
  /** online: alle Rohnotizen von Hand als ausgewertet markieren */
  onRawEvaluated?: () => Promise<unknown>;
  /** aus „Tür ansagen“ geöffnet */
  announce?: AnnounceMode;
  /** Befund, der schon in der Ansage stand („Tür 354 Typ SK32, Türstopper fehlt“) */
  initialVoice?: string;
  /** Stammdatum aus einer Rückfrage dauerhaft am Element speichern (online); offline nur für diese Prüfung */
  onAttribute?: (attr: string, value: string | boolean) => Promise<void>;
  /** eigene Beschriftung des Abschlussknopfs (z. B. im Offline-Rundgang) */
  submitLabel?: string;
  subject: InspectionSubject;
  scheduleLabel?: string;
  /** Hinweis oben, z. B. bei Berichtigung oder Nachprüfung */
  banner?: ReactNode;
  checkpoints: Checkpoint[];
  inspectorName: string;
  initial: InspectionDraft;
  back: string;
  persist: (d: InspectionDraft) => Promise<unknown>;
  submit: (d: InspectionDraft) => Promise<void>;
  discard: () => Promise<void>;
  offline?: boolean;
  guided?: boolean;
  /** offene Mängel des Elements aus früheren Prüfungen */
  knownDefects?: KnownDefect[];
}) {
  const def = getCategory(subject.category);
  const [d, setD] = useState<InspectionDraft>(initial);
  const saveState = useAutosave(d, persist, guided && offline ? 0 : undefined);
  useEffect(()=>{ if(guided) window.scrollTo(0,0); },[guided,subject.code]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { data: me } = useMe();
  const toast = useToast();
  const listRef = useRef<HTMLDivElement>(null);
  const update = useCallback((patch: Partial<InspectionDraft>) => setD((s) => ({ ...s, ...patch })), []);
  const ids = checkpoints.map((c) => c.id);
  const answered = ids.filter((i) => d.answers[i]).length;
  const open = ids.length - answered;
  const complete = isComplete(ids, d.answers, d.notInspectable);
  const computed = computeResult({ notInspectable: d.notInspectable, answers: d.answers, defects: d.defects });
  const result = finalResult(computed, d.resultOverride, d.defects.length);
  const needsReason = !d.notInspectable && !!d.resultOverride && d.resultOverride !== computed && (d.resultReason ?? '').trim().length < 3;
  const firstOpen = checkpoints.find((c) => !d.answers[c.id]);
  const untitled = d.defects.some((x) => !x.title.trim());

  const known = groupKnownDefects(knownDefects, ids);
  const decide = (k: KnownDefect, decision: KnownDecision) => setD((s) => decideKnown(s, k, decision, ids));

  // ---------- Gruppen (v5): eingeklappt, außer mit Mangel oder offenen Punkten ----------
  const groups = useMemo(() => groupCheckpoints(checkpoints), [checkpoints]);
  const groupOf = useMemo(() => new Map(groups.flatMap((g) => g.items.map((i) => [i.cp.id, g.key] as const))), [groups]);
  // von Hand auf- oder zugeklappt (sonst gilt die Regel)
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const groupRows = groups.map((g) => {
    const gids = g.items.map((i) => i.cp.id);
    const c = countGroup(gids, d.answers);
    const knownOpen = gids.some((i) => (known.byCheckpoint.get(i) ?? []).some((k) => knownDecision(d, k.id) !== 'resolved'));
    const auto = c.defect > 0 || knownOpen || (answered > 0 && c.open > 0);
    return { g, c, expanded: manual[g.key] ?? auto };
  });
  const keepOpen = (cpId: string) => {
    const k = groupOf.get(cpId);
    if (k) setManual((m) => (k in m ? m : { ...m, [k]: true }));
  };

  // ---------- Abweichung einsprechen / Weitere Angaben ----------
  // aus der Ansage: das Feld ist gleich offen – man sagt nur noch, was nicht stimmt
  const [quick, setQuick] = useState(guided);
  const [voiceOpen, setVoiceOpen] = useState(() => !!announce || !!initialVoice);
  const [voiceText, setVoiceText] = useState(initialVoice ?? '');
  const [allBusy, setAllBusy] = useState(false);
  // Stammdaten mit Antworten aus den Rückfragen dieser Prüfung
  const [attrs, setAttrs] = useState<Record<string, unknown>>(() => ({ ...(subject.attributes ?? {}) }));
  // nach „Alles in Ordnung“: Punkte, die offen blieben, weil ein Stammdatum fehlt (Plan v6, A4)
  const [askAttrs, setAskAttrs] = useState(false);
  const questions = useMemo(() => {
    const seen = new Map<string, { attr: string; question: string; ids: string[] }>();
    for (const q of allOkAnswers(checkpoints, d.answers, subject.category, attrs, (k) => def.attributes.find((f) => f.key === k)?.label).unknown) {
      const e = seen.get(q.attr) ?? { attr: q.attr, question: q.question, ids: [] };
      e.ids.push(q.id);
      seen.set(q.attr, e);
    }
    return [...seen.values()];
  }, [checkpoints, d.answers, subject.category, attrs, def.attributes]);
  /** Rückfrage beantwortet: Stammdatum merken, betroffene offene Punkte auf i. O. bzw. „entfällt“ */
  const answerAttr = (attr: string, value: string | boolean) => {
    const nextAttrs = { ...attrs, [attr]: value };
    setAttrs(nextAttrs);
    setD((s) => {
      const answers = { ...s.answers };
      for (const c of checkpoints) {
        const cond = conditionOf(c, subject.category);
        if (answers[c.id] || cond?.attr !== attr) continue;
        answers[c.id] = checkpointApplies(cond, nextAttrs) === 'no' ? 'na' : 'ok';
      }
      return { ...s, answers };
    });
    onAttribute?.(attr, value).catch((e) => toast(e instanceof Error ? e.message : 'Stammdatum nicht gespeichert', 'bad'));
    if (questions.length <= 1) window.setTimeout(() => jumpTo('unterschrift'), 60);
  };
  const attrOptions = (attr: string): { label: string; value: string | boolean }[] => {
    const f = def.attributes.find((x) => x.key === attr);
    if (f?.options?.length) return f.options.map((o) => ({ label: o, value: o }));
    return [
      { label: 'Ja', value: true },
      { label: 'Nein', value: false },
    ];
  };
  const [moreOpen, setMoreOpen] = useState(() => initial.maintenance.length > 0 || !!initial.notes.trim());
  const showMore = moreOpen || !d.kinds?.length || d.notInspectable;

  const setAnswer = (cp: Checkpoint, a: Answer) => {
    keepOpen(cp.id);
    const here = known.byCheckpoint.get(cp.id) ?? [];
    // Antwort ≠ i. O. nimmt „Behoben“ bei bekannten Mängeln dieses Punktes zurück
    const resolvedDefects = a === 'ok' ? d.resolvedDefects : d.resolvedDefects?.filter((x) => !here.some((k) => k.id === x));
    if (a === 'defect' && here.length && !d.defects.some((x) => x.checkpointId === cp.id)) {
      // Mangel an einem Punkt mit bekanntem Mangel: den bekannten weiterführen statt einen neuen anzulegen
      setD((s) => decideKnown({ ...s, resolvedDefects }, here[0]!, 'present', ids));
      return;
    }
    const answers = { ...d.answers, [cp.id]: a };
    let defects = d.defects;
    if (a === 'defect' && !defects.some((x) => x.checkpointId === cp.id)) defects = [...defects, { checkpointId: cp.id, title: cp.label, note: '', severity: 'medium' }];
    if (a !== 'defect') defects = defects.filter((x) => x.checkpointId !== cp.id);
    update({ answers, defects, resolvedDefects });
    // bei i. O./n. z. weiter zum nächsten offenen Punkt; bei Mangel bleibt der Blick hier
    if (a !== 'defect') revealNextOpen(listRef.current, cp.id);
  };

  /**
   * Rohdiktat (Plan v7 W): der Text bleibt zusätzlich roh an der Prüfung, mit der groben Einordnung des Regel-Parsers.
   * Kritische Wörter („sofort“, „Brandgefahr“ …) oder ein als kritisch erkannter Mangel warnen sofort.
   */
  const rawFrom = (text: string, items: CaptureItem[]): RawNote => {
    const found = items.filter((i) => i.kind === 'defect');
    const summary = found.length
      ? `${found.length === 1 ? '1 Mangel' : `${found.length} Mängel`}: ${found.map((i) => i.title).join('; ')}`
      : 'kein Mangel erkannt – in den Bemerkungen';
    const n = rawNote(text, offline ? 'offline' : 'app', 'finding', { summary: summary.slice(0, 300) });
    if (found.some((i) => i.severity === 'critical')) n.critical = true;
    if (!offline && onRawNote) onRawNote(n).catch((e) => toast(e instanceof Error ? e.message : 'Diktat nicht gespeichert', 'bad'));
    if (n.critical) toast(`Kritischer Befund: „${n.text.slice(0, 80)}“ – sofort sichern und melden`, 'bad', { duration: 8000 });
    return n;
  };
  const withRaw = (s: InspectionDraft, n: RawNote): InspectionDraft => ({ ...s, rawNotes: [...(s.rawNotes ?? []), n] });

  /** Eingesprochene Befunde in den Entwurf: Mängel zum passenden Punkt, Übriges in die Bemerkungen. */
  const applyCapture = (s: InspectionDraft, items: CaptureItem[]): InspectionDraft => {
    const answers = { ...s.answers };
    let defects = [...s.defects];
    const notes: string[] = [];
    for (const it of items) {
      if (it.kind === 'asset') continue; // Sammelanlagen gibt es nur unter „Erfassen“
      if (it.kind !== 'defect') {
        notes.push(it.title + (it.note ? ` – ${it.note}` : ''));
        continue;
      }
      const cp = checkpoints.find((c) => c.id === it.checkpointId);
      const nd = { checkpointId: cp?.id, title: it.title, note: it.note, measure: it.measure, severity: it.severity };
      if (cp) {
        answers[cp.id] = 'defect';
        defects = [...defects.filter((x) => x.checkpointId !== cp.id), nd];
      } else defects = [...defects, nd];
    }
    return { ...s, answers, defects, notes: notes.length ? [s.notes.trim(), ...notes].filter(Boolean).join('\n') : s.notes };
  };

  /**
   * „Alles in Ordnung“ / „Alles andere in Ordnung“: ohne Rückfrage alle offenen Punkte auf i. O. (ein noch nicht
   * übernommener Befund wird vorher eingetragen), gemerkte Unterschrift einsetzen, fünf Sekunden „Rückgängig“,
   * weiter zur Unterschrift. Danach reicht „Abschließen“.
   */
  const allOk = async () => {
    if (allBusy) return;
    let base = d;
    let found = 0;
    if (voiceText.trim()) {
      setAllBusy(true);
      try {
        const r = await parseFinding(voiceText, checkpoints.map((c) => ({ id: c.id, label: c.label })), !navigator.onLine);
        base = withRaw(applyCapture(base, r.items), rawFrom(voiceText, r.items));
        found = r.items.filter((i) => i.kind === 'defect').length;
        setVoiceText('');
      } catch (e) {
        toast(e instanceof Error ? e.message : 'Auswerten fehlgeschlagen', 'bad');
        return;
      } finally {
        setAllBusy(false);
      }
    }
    // nicht Zutreffendes (keine Feststellanlage, einflügelig) „entfällt“; fehlt das Stammdatum, bleibt der Punkt offen
    const r = allOkAnswers(checkpoints, base.answers, subject.category, attrs);
    const n = r.ok.length;
    const next: InspectionDraft = {
      ...base,
      answers: r.answers,
      // aus der Ansage: unterschrieben wird gesammelt unter „Unterschreiben“
      signature: announce ? base.signature : (base.signature ?? rememberedSignature(me?.user.id)),
    };
    setD(next);
    setManual({});
    setVoiceOpen(false);
    setAskAttrs(r.unknown.length > 0);
    const what = n === ids.length ? 'Alle Punkte in Ordnung' : `${n} ${n === 1 ? 'Punkt' : 'Punkte'} in Ordnung`;
    const extra = [r.na.length ? `${r.na.length} entfällt` : '', r.unknown.length ? `${r.unknown.length} offen – bitte Rückfrage beantworten` : ''].filter(Boolean).join(', ');
    toast(`${found ? `${found === 1 ? '1 Mangel' : `${found} Mängel`} eingetragen, ${what.replace(/^Alle/, 'alle')}` : what}${extra ? ` (${extra})` : ''}`, 'ok', {
      action: { label: 'Rückgängig', onClick: () => setD(base) },
      duration: 5000,
    });
    if (guided && r.unknown.length) window.setTimeout(() => reveal(document.querySelector('[data-question]')), 60);
    if (!r.unknown.length && !announce) window.setTimeout(() => jumpTo('unterschrift'), 60);
  };

  const onSubmit = () => (announce ? ready(d) : finish(d));
  /** Ansage: vollständig → bereit zur Unterschrift, weiter zur nächsten Tür */
  const ready = async (draft: InspectionDraft) => {
    setError('');
    setSubmitting(true);
    try {
      await announce!.onReady(draft);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
    } finally {
      setSubmitting(false);
    }
  };
  const finish = async (draft: InspectionDraft) => {
    setError('');
    setSubmitting(true);
    try {
      await submit(draft);
    } catch (e) {
      // gemerkte Unterschrift bleibt im Entwurf, damit ein erneuter Versuch reicht
      if (draft !== d) setD(draft);
      setError(e instanceof Error ? e.message : 'Abschließen fehlgeschlagen');
    } finally {
      setSubmitting(false);
    }
  };

  const showFirstOpen = () => {
    if (!firstOpen) return;
    if (guided) setQuick(false);
    const k = groupOf.get(firstOpen.id);
    if (k) setManual((m) => ({ ...m, [k]: true }));
    window.setTimeout(() => reveal(listRef.current?.querySelector(`[data-cp="${firstOpen.id}"]`)), 30);
  };

  const pendingKnown = guided && !d.notInspectable && knownDefects.find(k => knownDecision(d, k.id) === 'open');
  const steps: RunStep[] = [
    ...(pendingKnown ? [{
      key: 'known', label: 'Bekannte Mängel geprüft', todo: 'Bekannte Mängel prüfen', done: false,
      go: () => reveal(document.querySelector('[data-known="' + CSS.escape(pendingKnown.id) + '"]')),
    }] : []),
    {
      key: 'kind',
      label: 'Art der Prüfung',
      todo: 'Art der Prüfung wählen',
      done: !!d.kinds?.length,
      go: () => {
        setMoreOpen(true);
        window.setTimeout(() => jumpTo('ablauf'), 30);
      },
    },
    ...(!d.notInspectable
      ? [
          {
            key: 'points',
            label: 'Alle Prüfpunkte beantwortet',
            todo: `Noch ${open} ${open === 1 ? 'Prüfpunkt' : 'Prüfpunkte'} offen`,
            value: `${answered}/${ids.length}`,
            done: complete,
            go: guided && askAttrs && questions.length ? () => reveal(document.querySelector('[data-question]')) : showFirstOpen,
          },
          { key: 'titles', label: 'Mängel benannt', todo: 'Mangel ohne Bezeichnung', done: !untitled, go: () => jumpTo('weitere-maengel') },
          { key: 'reason', label: 'Gesamtbewertung', todo: 'Begründung zur Gesamtbewertung fehlt', done: !needsReason, go: () => jumpTo('gesamtbewertung') },
        ]
      : []),
    ...(announce ? [] : [{ key: 'sign', label: 'Unterschrieben', todo: 'Unterschrift fehlt', done: !!d.signature, go: () => jumpTo('unterschrift') }]),
  ];

  const okLabel = answered > 0 || voiceText.trim() ? 'Alles andere in Ordnung' : 'Alles in Ordnung';
  const defectCount = d.defects.length;

  return (
    <RunFrame
      back={back}
      icon={<CategoryGlyph category={subject.category} />}
      title={
        <>
          {subject.code} <span className="text-ink-3">· {def.label}</span>
        </>
      }
      subtitle={[scheduleLabel, subject.location, subject.buildingName].filter(Boolean).join(' · ')}
      save={offline && saveState === 'saved' ? 'local' : saveState}
      done={d.notInspectable ? ids.length : answered}
      total={ids.length}
      result={result}
      extraResult={defectCount ? defectsLabel(defectCount) : undefined}
      guided={guided}
      pointAction={guided && !(askAttrs && questions.length) ? {
        label: open === ids.length ? 'Alle i. O.' : 'Rest i. O.',
        run: allOk, busy: allBusy,
      } : undefined}
      steps={steps}
      error={error}
      submitting={submitting}
      onSubmit={onSubmit}
      submitLabel={announce ? (announce.label ?? 'Bereit · nächste Tür') : (submitLabel ?? (offline ? 'Abschließen (offline)' : 'Abschließen'))}
    >
      {((offline && !guided) || banner) && (
        <div className="flex flex-col gap-3">
          {offline && !guided && (
            <Notice tone="info" title="Offline-Prüfung">
              Wird auf diesem Gerät gespeichert und übertragen, sobald du wieder Netz hast.
            </Notice>
          )}
          {banner}
        </div>
      )}

      <Surface>
        {guided && !d.notInspectable && knownDefects.length > 0 && (
          <Section title="Bekannte Mängel prüfen">
            <div className="flex flex-col gap-5">
              {knownDefects.map(k => <KnownDefectCard key={k.id} k={k} decision={knownDecision(d, k.id)} onDecide={x => decide(k, x)} />)}
            </div>
          </Section>
        )}
        {!d.notInspectable && ids.length > 0 && (
          <Section aria-label="Ergebnis">
            <div className="grid gap-3 sm:grid-cols-2">
              {guided ? (
                <div className="flex items-center justify-between gap-2 sm:col-span-2">
                  <strong className="text-body">{quick ? 'Mängel antippen' : 'Prüfpunkte einzeln bewerten'}</strong>
                  <Button variant="secondary" size="sm" onClick={() => setQuick(v => !v)}>{quick ? 'Details & Fotos' : 'Zu den Schaltern'}</Button>
                </div>
              ) : open > 0 ? (
                <BigChoice primary icon={<CheckCheck />} label={okLabel} sub={voiceText.trim() ? 'Befund übernehmen, Rest i. O.' : open === ids.length ? `alle ${ids.length} Prüfpunkte` : `${open} offene ${open === 1 ? 'Punkt' : 'Punkte'}`} busy={allBusy} onClick={allOk} />
              ) : (
                <div className="flex min-h-16 items-center gap-3 rounded-md border border-line px-4" role="status">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-ink text-white" aria-hidden>
                    <Check className="size-3" strokeWidth={3} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-body text-ink">Alle {ids.length} Punkte beantwortet</span>
                    <span className="block text-meta text-ink-3">{defectCount ? defectsLabel(defectCount) : 'ohne Mangel'}</span>
                  </span>
                </div>
              )}
              {askAttrs &&
                questions.map((q) => (
                  <div key={q.attr} className="flex flex-col gap-2 rounded-md border border-line px-4 py-3 sm:col-span-2" role="group" aria-label={q.question} data-question={q.attr}>
                    <p className="text-body text-ink">{q.question}</p>
                    <p className="text-meta text-ink-3">{q.ids.length === 1 ? 'Ein Prüfpunkt hängt davon ab und bleibt bis dahin offen.' : `${q.ids.length} Prüfpunkte hängen davon ab und bleiben bis dahin offen.`}</p>
                    <div className="flex flex-wrap gap-2">
                      {attrOptions(q.attr).map((o) => (
                        <Button key={String(o.value)} variant="secondary" onClick={() => answerAttr(q.attr, o.value)}>
                          {o.label}
                        </Button>
                      ))}
                    </div>
                  </div>
                ))}
              {!guided && <BigChoice
                icon={offline ? <Pencil /> : <Mic />}
                label={offline ? 'Mängel schalten' : 'Abweichung einsprechen'}
                sub={offline ? 'Nur Abweichungen antippen' : 'Mangel nennen – landet beim passenden Punkt'}
                expanded={offline ? quick : voiceOpen}
                onClick={() => offline ? setQuick((v) => !v) : setVoiceOpen((v) => !v)}
              />}
            </div>
          </Section>
        )}

        {(offline || guided) && quick && !d.notInspectable && (
          <Section aria-label="Mängelschalter">
            <p className="mb-2 text-meta text-ink-3">Erst alles prüfen. Dann die übrigen Punkte bestätigen.</p>
            {checkpoints.map((cp, i) => {
              const cond = conditionOf(cp, subject.category);
              const active = d.answers[cp.id] === 'defect';
              if (!active && (d.answers[cp.id] === 'na' || (cond && checkpointApplies(cond, attrs) === 'no'))) return null;
              return (
                <button type="button" key={cp.id} role="switch" data-answer={d.answers[cp.id]} aria-checked={active}
                  className="flex min-h-12 w-full items-center justify-between gap-3 border-b border-line py-2 text-left text-body"
                  onClick={async () => {
                    if (!active) return setAnswer(cp, 'defect');
                    const entries = d.defects.filter(x => x.checkpointId === cp.id);
                    if (entries.some(x => x.note || x.photoKey || x.title !== cp.label || x.measure || x.severity !== 'medium') &&
                      !window.confirm('Mangel mit Details entfernen und Prüfpunkt wieder öffnen?')) return;
                    const answers = { ...d.answers };
                    delete answers[cp.id];
                    update({ answers, defects: d.defects.filter(x => x.checkpointId !== cp.id) });
                  }}>
                  <span>{!guided && (i + 1)+'. '}{cp.label}
                    {known.byCheckpoint.get(cp.id)?.map(k => <span key={k.id} className="block text-meta text-shu">Bekannt · {k.title}</span>)}
                  </span>
                  <span className="ml-auto text-meta">{active ? 'Mangel' : d.answers[cp.id] === 'ok' ? 'i. O.' : 'Offen'}</span>
                  <span aria-hidden className={clsx('flex h-6 w-11 shrink-0 rounded-full p-1', active ? 'justify-end bg-shu' : 'bg-ink-3')}>
                    <span className="size-4 rounded-full bg-white" />
                  </span>
                </button>
              );
            })}
            <Button variant="ghost" size="sm" onClick={() => setVoiceOpen(v => !v)}>{offline ? 'Befund tippen' : 'Befund eingeben'}</Button>
          </Section>
        )}

        {!d.notInspectable && (voiceOpen || !!voiceText.trim()) && (
          <VoicePanel
            manual={offline}
            checkpoints={checkpoints}
            text={voiceText}
            onText={setVoiceText}
            autoFocus
            hint={open ? 'den Rest mit „Alles andere in Ordnung“ bestätigen' : announce ? 'weiter zur nächsten Tür' : 'weiter zur Unterschrift'}
            onApply={(items: CaptureItem[], text: string) => {
              const nd = withRaw(applyCapture(d, items), rawFrom(text, items));
              for (const id of ids) if (nd.answers[id] === 'defect' && d.answers[id] !== 'defect') keepOpen(id);
              setD(nd);
            }}
          />
        )}

        <RawNotesSection
          notes={d.rawNotes ?? []}
          onEvaluated={
            !offline && onRawEvaluated
              ? async () => {
                  await onRawEvaluated();
                  setD((s) => ({ ...s, rawNotes: (s.rawNotes ?? []).map((n) => ({ ...n, evaluated: true })) }));
                }
              : undefined
          }
        />

        {!d.notInspectable && !(guided && quick) && (
          <Section
            title="Prüfpunkte"
            flush
            action={
              <span className="text-meta text-ink-3 tabular-nums">
                {answered} von {ids.length}
              </span>
            }
          >
            <div ref={listRef}>
              {groupRows.map(({ g, c, expanded }) => (
                <div key={g.key} data-group={g.key} className="border-t border-line first:border-t-0">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setManual((m) => ({ ...m, [g.key]: !expanded }))}
                    className="flex min-h-13 w-full items-center gap-3 px-(--row-px) py-2 text-left transition-colors hover:bg-hover sm:min-h-12"
                  >
                    <ChevronRight aria-hidden className={clsx('size-4 shrink-0 text-ink-3 transition-transform duration-150', expanded && 'rotate-90')} />
                    <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                      <span className="truncate text-body text-ink">{g.label}</span>
                      <span className={clsx('shrink-0 text-meta tabular-nums', c.defect ? 'text-ink' : 'text-ink-3')}>{groupSummary(c)}</span>
                    </span>
                  </button>
                  {expanded && (
                    <div className="animate-pop divide-y divide-line border-t border-line">
                      {g.items.map(({ cp, n }) => {
                        const defect = d.defects.find((x) => x.checkpointId === cp.id && !x.knownId);
                        const here = known.byCheckpoint.get(cp.id) ?? [];
                        return (
                          <CheckpointRow
                            key={cp.id}
                            id={cp.id}
                            n={n}
                            label={cp.label}
                            hint={cp.hint}
                            answer={d.answers[cp.id]}
                            current={firstOpen?.id === cp.id && answered > 0}
                            onAnswer={(v) => setAnswer(cp, v)}
                          >
                            {(here.length > 0 || defect) && (
                              <div className="flex flex-col gap-3">
                                {!guided && here.map((k) => (
                                  <KnownDefectCard key={k.id} k={k} decision={knownDecision(d, k.id)} onDecide={(x) => decide(k, x)} />
                                ))}
                                {defect && (
                                  <DefectPanel>
                                    <DefectEditor defect={defect} onChange={(nd) => update({ defects: d.defects.map((x) => (x === defect ? nd : x)) })} />
                                  </DefectPanel>
                                )}
                              </div>
                            )}
                          </CheckpointRow>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}

        {!guided && !d.notInspectable && known.loose.length > 0 && (
          <Section id="bekannte-maengel" title="Bekannte Mängel" action={<span className="text-meta text-ink-3">ohne passenden Prüfpunkt</span>} className="scroll-mt-24">
            <div className="flex flex-col gap-5">
              {known.loose.map((k) => (
                <KnownDefectCard key={k.id} k={k} decision={knownDecision(d, k.id)} onDecide={(x) => decide(k, x)} />
              ))}
            </div>
          </Section>
        )}

        {!d.notInspectable && (
          <Section id="weitere-maengel" title="Weitere Mängel" action={<span className="text-meta text-ink-3">ohne Prüfpunkt</span>} className="scroll-mt-24">
            <div className="flex flex-col gap-4">
              {d.defects
                .filter((x) => !x.checkpointId && !x.knownId)
                .map((x, i) => (
                  <DefectPanel key={i}>
                    <DefectEditor
                      defect={x}
                      editableTitle
                      onChange={(nd) => update({ defects: d.defects.map((y) => (y === x ? nd : y)) })}
                      onRemove={() => update({ defects: d.defects.filter((y) => y !== x) })}
                    />
                  </DefectPanel>
                ))}
              <AddButton onClick={() => update({ defects: [...d.defects, { title: '', note: '', severity: 'medium' }] })}>Mangel ohne Prüfpunkt erfassen</AddButton>
            </div>
          </Section>
        )}

        <PhotoSection photos={d.photos ?? []} onChange={(photos) => update({ photos })} />

        <MoreDetails
          open={showMore}
          locked={!d.kinds?.length || d.notInspectable}
          onToggle={() => setMoreOpen(!showMore)}
          draft={d}
          maintenance={def.maintenance}
          update={update}
        />

        {!d.notInspectable && (
          <OverallResult
            computed={computed}
            override={d.resultOverride ?? null}
            reason={d.resultReason ?? ''}
            defectCount={defectCount}
            onChange={(resultOverride, resultReason) => update({ resultOverride, resultReason })}
          />
        )}

        {!guided && <ReadyList steps={steps} />}
        <CredentialHint categories={[subject.category]} manufacturer={(subject as { manufacturer?: string | null }).manufacturer} />

        {announce ? (
          <Section aria-label="Unterschrift">
            <p className="text-meta text-ink-3">Unterschrieben wird gesammelt: Objekt → Begehung → Unterschreiben, alle angesagten Türen mit einem Tipp.</p>
          </Section>
        ) : (
          <SignatureSection
            name={d.signerName}
            fallbackName={inspectorName}
            signature={d.signature}
            onName={(signerName) => update({ signerName })}
            onSignature={(signature) => update({ signature })}
            onQuickFinish={steps.every((x) => x.done || x.key === 'sign') ? (signature) => void finish({ ...d, signature }) : undefined}
          />
        )}
      </Surface>

      <DiscardButton onDiscard={discard} />
    </RunFrame>
  );
}

/** Große Wahlfläche oben im Prüfablauf (64 px): Hauptweg in Tinte, Abweichung weiß mit Haarlinie. */
function BigChoice({
  primary,
  icon,
  label,
  sub,
  busy,
  expanded,
  onClick,
}: {
  primary?: boolean;
  icon: ReactNode;
  label: string;
  sub: string;
  busy?: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      disabled={busy}
      onClick={onClick}
      className={clsx(
        'flex min-h-16 w-full items-center gap-3 rounded-md px-4 py-2.5 text-left transition-[background-color,border-color,opacity] duration-150 select-none active:opacity-85 disabled:opacity-60 [&_svg]:size-5 [&_svg]:shrink-0',
        primary ? 'bg-ink text-white hover:bg-brand-strong' : 'border border-line-strong bg-surface text-ink hover:bg-hover',
        expanded && 'bg-selected hover:bg-selected',
      )}
    >
      {busy ? <Loader2 className="animate-spin" /> : icon}
      <span className="min-w-0">
        <span className="block text-title font-semibold">{label}</span>
        <span className={clsx('block truncate text-meta', primary ? 'text-white/70' : 'text-ink-3')}>{sub}</span>
      </span>
    </button>
  );
}

/** Selten Gebrauchtes, eingeklappt: Art der Prüfung, nicht prüfbar, durchgeführte Arbeiten, Bemerkung. */
function MoreDetails({
  open,
  locked,
  onToggle,
  draft: d,
  maintenance,
  update,
}: {
  open: boolean;
  /** bleibt offen, solange dort etwas fehlt bzw. „nicht prüfbar“ gilt */
  locked: boolean;
  onToggle: () => void;
  draft: InspectionDraft;
  maintenance: { key: string; label: string }[];
  update: (p: Partial<InspectionDraft>) => void;
}) {
  const kinds = useKindLabels(d.kinds ?? []);
  const summary = [
    kinds.join(', ') || 'Art der Prüfung fehlt',
    d.notInspectable && 'nicht prüfbar',
    d.maintenance.length > 0 && (d.maintenance.length === 1 ? '1 Arbeit' : `${d.maintenance.length} Arbeiten`),
    d.notes.trim() && 'Bemerkung',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Section aria-label="Weitere Angaben" className="scroll-mt-24">
      <button
        type="button"
        aria-expanded={open}
        disabled={locked && open}
        onClick={onToggle}
        className="-mx-2 -my-1 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-1 text-left transition-colors enabled:hover:bg-hover"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-body text-ink">Weitere Angaben</span>
          <span className="block truncate text-meta text-ink-3">{summary}</span>
        </span>
        {!(locked && open) && <ChevronRight aria-hidden className={clsx('size-4 shrink-0 text-ink-3 transition-transform duration-150', open && 'rotate-90')} />}
      </button>
      {open && (
        <div className="animate-pop flex flex-col gap-6 pt-5">
          <div id="ablauf" className="flex scroll-mt-24 flex-col gap-4">
            <KindPicker value={d.kinds ?? []} onChange={(kinds) => update({ kinds })} />
            <Switch checked={d.notInspectable} onChange={(notInspectable) => update({ notInspectable })} label="Nicht prüfbar" description="Zum Beispiel kein Zugang – Prüfpunkte entfallen." />
          </div>
          {maintenance.length > 0 && (
            <div>
              <p className="mb-2 flex items-baseline justify-between text-meta text-ink-3">
                Durchgeführte Arbeiten <span>{d.maintenance.length ? `${d.maintenance.length} gewählt` : 'optional'}</span>
              </p>
              <div className="flex flex-wrap gap-2">
                {maintenance.map((m) => {
                  const on = d.maintenance.includes(m.key);
                  return (
                    <ToggleChip key={m.key} active={on} onClick={() => update({ maintenance: on ? d.maintenance.filter((k) => k !== m.key) : [...d.maintenance, m.key] })}>
                      {m.label}
                    </ToggleChip>
                  );
                })}
              </div>
            </div>
          )}
          <div>
            <p className="mb-2 text-meta text-ink-3">Bemerkungen</p>
            <Textarea aria-label="Bemerkungen" value={d.notes} onChange={(e) => update({ notes: e.target.value })} placeholder="Hinweise zur Prüfung, Absprachen vor Ort …" />
          </div>
        </div>
      )}
    </Section>
  );
}

/** Bezeichnungen der gewählten Prüfungsarten (eingebaut und eigene des Workspaces). */
function useKindLabels(value: string[]): string[] {
  const { data: me } = useMe();
  const custom: CustomKind[] = me?.tenant.inspectionKinds ?? [];
  const all: Record<string, string> = { ...INSPECTION_KINDS, ...Object.fromEntries(custom.map((k) => [k.key, k.label])) };
  return value.map((k) => all[k] ?? k);
}

/** Offener Mangel aus einer früheren Prüfung: weiterhin vorhanden oder behoben? */
function KnownDefectCard({ k, decision, onDecide }: { k: KnownDefect; decision: KnownDecision; onDecide: (d: KnownDecision) => void }) {
  return (
    <div className="flex flex-col gap-2.5" data-known={k.id}>
      <div>
        <p className="text-body text-ink">
          <span className="text-ink-3">Bekannter Mangel vom {fmtDate(k.createdAt)}:</span> {k.title}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-meta text-ink-3">
          <StatusText tone={SEVERITY_TONE[k.severity]}>{SEVERITIES[k.severity]}</StatusText>
          {k.note && <span className="min-w-0">· {k.note}</span>}
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label={`Bekannter Mangel: ${k.title}`}>
        <ToggleChip active={decision === 'present'} onClick={() => onDecide(decision === 'present' ? 'open' : 'present')}>
          Weiterhin vorhanden
        </ToggleChip>
        <ToggleChip active={decision === 'resolved'} onClick={() => onDecide(decision === 'resolved' ? 'open' : 'resolved')}>
          Behoben
        </ToggleChip>
      </div>
      {decision !== 'open' && (
        <p className="text-meta text-ink-3">
          {decision === 'present' ? 'Bleibt als offener Mangel bestehen – es wird kein neuer angelegt.' : 'Wird mit dem Abschluss als behoben vermerkt.'}
        </p>
      )}
    </div>
  );
}

/** Hinzufügen als ruhiger Textknopf mit Plus (linksbündig). */
export function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-ml-2 inline-flex h-11 items-center gap-2 self-start rounded-md px-2 text-body text-ink-2 transition-colors hover:bg-hover hover:text-ink sm:h-9"
    >
      <Plus className="size-4" /> {children}
    </button>
  );
}

/** Mehrfachauswahl der Prüfungsarten (eingebaut und eigene des Workspaces). */
function KindPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const { data: me } = useMe();
  const custom: CustomKind[] = me?.tenant.inspectionKinds ?? [];
  const options: [string, string][] = [...Object.entries(INSPECTION_KINDS), ...custom.map((k) => [k.key, k.label] as [string, string])];
  // auch nicht mehr vorhandene Arten anzeigen, damit sie abgewählt werden können
  for (const k of value) if (!options.some(([o]) => o === k)) options.push([k, k]);
  const [edit, setEdit] = useState(false);
  const chosen = options.filter(([k]) => value.includes(k)).map(([, l]) => l);
  if (!edit && chosen.length)
    return (
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-meta text-ink-3">Art der Prüfung</p>
          <p className="truncate text-body text-ink">{chosen.join(', ')}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setEdit(true)} className="-mr-2">
          Ändern
        </Button>
      </div>
    );
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-meta text-ink-3">Art der Prüfung</p>
        {chosen.length > 0 && (
          <Button size="xs" variant="ghost" onClick={() => setEdit(false)}>
            Fertig
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Art der Prüfung">
        {options.map(([k, label]) => {
          const on = value.includes(k);
          return (
            <ToggleChip key={k} active={on} onClick={() => onChange(on ? value.filter((x) => x !== k) : [...value, k])}>
              {label}
            </ToggleChip>
          );
        })}
      </div>
    </div>
  );
}

/** Gesamtbewertung: automatisch aus den Befunden oder vom Prüfer festgelegt (mit Begründung). */
function OverallResult({
  computed,
  override,
  reason,
  defectCount,
  onChange,
}: {
  computed: keyof typeof RESULT_META;
  override: ResultOverride | null;
  reason: string;
  defectCount: number;
  onChange: (o: ResultOverride | null, reason: string) => void;
}) {
  const differs = !!override && override !== computed;
  return (
    <Section id="gesamtbewertung" title="Gesamtbewertung" className="scroll-mt-24">
      <p className="mb-3 text-meta text-ink-3">Ergibt sich aus den Befunden. Als Sachkundige/r kannst du sie abweichend festlegen.</p>
      <RadioChips<ResultOverride | null>
        label="Gesamtbewertung"
        value={override}
        onChange={(k) => onChange(k, k ? reason : '')}
        options={[
          { value: null, label: `Automatisch (${RESULT_META[computed].label})` },
          { value: 'ok', label: 'Ohne Mängel', disabled: defectCount > 0, title: defectCount > 0 ? 'Nicht möglich, solange Mängel erfasst sind' : undefined },
          { value: 'defects', label: 'Mit Mängeln' },
          { value: 'critical', label: 'Kritisch' },
        ]}
      />
      {differs && (
        <Textarea
          className="mt-3"
          aria-label="Begründung der Gesamtbewertung"
          placeholder="Begründung (erscheint im Protokoll), z. B. „Mehrere Mängel zusammen beeinträchtigen die Schutzfunktion“"
          value={reason}
          onChange={(e) => onChange(override, e.target.value)}
        />
      )}
    </Section>
  );
}

/** Allgemeine Fotos zur Prüfung mit Beschriftung. */
export function PhotoSection({ photos, onChange }: { photos: { key: string; caption: string }[]; onChange: (p: { key: string; caption: string }[]) => void }) {
  const store = useContext(PhotoCtx);
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <Section title="Fotos" count={photos.length || undefined} action={photos.length ? undefined : <span className="text-meta text-ink-3">optional</span>}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {photos.map((p, i) => (
          <div key={p.key} className="overflow-hidden rounded-md border border-line bg-surface">
            <div className="relative aspect-[4/3] bg-sunken">
              <img src={store.src(p.key)} alt={p.caption || `Foto ${i + 1}`} className="absolute inset-0 size-full object-cover" />
              <button
                type="button"
                aria-label="Foto entfernen"
                onClick={() => onChange(photos.filter((x) => x !== p))}
                className="absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-full bg-ink/80 text-white"
              >
                <X className="size-4" />
              </button>
            </div>
            <input
              value={p.caption}
              aria-label={`Beschriftung Foto ${i + 1}`}
              onChange={(e) => onChange(photos.map((x) => (x === p ? { ...x, caption: e.target.value } : x)))}
              placeholder="Beschriftung"
              className="h-10 w-full border-t border-line px-2.5 text-meta outline-none placeholder:text-ink-4"
            />
          </div>
        ))}
        <button
          type="button"
          onClick={() => ref.current?.click()}
          disabled={busy}
          className="flex aspect-[4/3] flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong text-meta text-ink-2 transition-colors hover:bg-hover hover:text-ink"
        >
          {busy ? <Loader2 className="size-5 animate-spin" /> : <Camera className="size-5" />}
          Foto hinzufügen
        </button>
      </div>
      {err && <p className="mt-2 text-caption text-shu">{err}</p>}
      <input
        ref={ref}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (!files.length) return;
          setBusy(true);
          setErr('');
          try {
            const added = [];
            for (const f of files) added.push({ key: await store.upload(f), caption: '' });
            onChange([...photos, ...added]);
          } catch (x) {
            setErr(x instanceof Error ? x.message : 'Hochladen fehlgeschlagen');
          } finally {
            setBusy(false);
          }
        }}
      />
    </Section>
  );
}
