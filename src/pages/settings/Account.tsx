// Einstellungen → Mein Konto: Profil, Passwort, Geräte, Anmeldeverlauf, Daten und Rechtstexte, Konto löschen.
import { useQuery } from '@tanstack/react-query';
import { Download, ExternalLink, Laptop, LogOut, Smartphone, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { deviceLabel } from '../../../shared/device';
import { LEGAL_DOCS } from '../../../shared/legal';
import { api, clearMeCache, queryClient, useAction, useMe } from '../../api';
import { RowDivider, SettingRow, SettingsSection } from '../../components/admin';
import { Button, ErrorBox, Field, Input, Modal, Skeleton, StatusText, Surface, useConfirm, useToast } from '../../components/ui';
import { fmtDateTime } from '../../format';
import { forgetSignature, rememberedSignature } from '../../components/inspect/Signature';
import { CredentialList } from '../../components/Credentials';

export function AccountTab({ focus }: { focus?: 'privacy' }) {
  useEffect(() => {
    if (focus === 'privacy') setTimeout(() => document.getElementById('datenschutz')?.scrollIntoView({ block: 'start' }), 50);
    else if (window.location.hash === '#nachweise') setTimeout(() => document.getElementById('nachweise')?.scrollIntoView({ block: 'start' }), 50);
  }, [focus]);
  return (
    <Surface>
      <ProfileSection />
      <CredentialsSection />
      <PasswordSection />
      <SessionsSection />
      <DeviceSignatureSection />
      <LoginHistorySection />
      <DataSection />
      {import.meta.env.DEV && <WorkspaceSection />}
      <DeleteSection />
    </Surface>
  );
}

/** Eigene Befähigungsnachweise (Plan v7 X): stehen je Elementart auf dem Prüfprotokoll. */
function CredentialsSection() {
  const { data: me } = useMe();
  if (!me) return null;
  const canEdit = me.user.role !== 'viewer';
  return (
    <SettingsSection
      id="nachweise"
      title="Befähigungsnachweise"
      description="Sachkunde, Hersteller-Zertifikate und weitere Nachweise. Das Prüfprotokoll druckt je Elementart den passenden gültigen Nachweis; fehlt er, siehst du beim Abschließen einen Hinweis."
    >
      <CredentialList userId={me.user.id} editable={canEdit} />
    </SettingsSection>
  );
}

function ProfileSection() {
  const { data: me } = useMe();
  const toast = useToast();
  const [name, setName] = useState(me?.user.name ?? '');
  const save = useAction(
    () => api('/account/profile', { method: 'PATCH', body: { name } }),
    () => {
      queryClient.invalidateQueries({ queryKey: ['me'] });
      toast('Profil gespeichert');
    },
  );
  return (
    <SettingsSection
      title="Profil"
      description="Dein Name steht auf Protokollen und in Aufgaben."
      footer={
        <Button form="profile-form" loading={save.isPending} disabled={name.trim() === (me?.user.name ?? '')}>
          Speichern
        </Button>
      }
    >
      <form id="profile-form" className="flex flex-col gap-4" onSubmit={submit(() => save.mutate(undefined))}>
        {save.error && <ErrorBox error={save.error} />}
        <Field label="Name">{(id) => <Input id={id} required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="E-Mail" hint="Die Anmelde-Adresse kann nur der Support ändern.">
          {(id) => <Input id={id} value={me?.user.email ?? ''} readOnly disabled />}
        </Field>
      </form>
    </SettingsSection>
  );
}

function PasswordSection() {
  const toast = useToast();
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const save = useAction(
    () => api('/account/profile', { method: 'PATCH', body: pw }),
    () => {
      setPw({ currentPassword: '', newPassword: '' });
      toast('Passwort geändert');
    },
  );
  return (
    <SettingsSection
      title="Passwort"
      description="Nach dem Ändern werden alle anderen Geräte abgemeldet."
      footer={
        <Button form="password-form" loading={save.isPending} disabled={!pw.currentPassword || pw.newPassword.length < 10}>
          Passwort ändern
        </Button>
      }
    >
      <form id="password-form" className="flex flex-col gap-4" onSubmit={submit(() => save.mutate(undefined))}>
        {save.error && <ErrorBox error={save.error} />}
        <Field label="Aktuelles Passwort">
          {(id) => <Input id={id} type="password" autoComplete="current-password" required value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />}
        </Field>
        <Field label="Neues Passwort" hint="Mindestens 10 Zeichen">
          {(id) => <Input id={id} type="password" autoComplete="new-password" minLength={10} required value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />}
        </Field>
      </form>
    </SettingsSection>
  );
}

const submit = (fn: () => void) => (e: React.FormEvent) => {
  e.preventDefault();
  fn();
};

/** Gemerkte Unterschrift auf diesem Gerät (nur localStorage) anzeigen und vergessen. */
function DeviceSignatureSection() {
  const { data: me } = useMe();
  const toast = useToast();
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => setSaved(rememberedSignature(me?.user.id)), [me?.user.id]);
  return (
    <SettingsSection
      title="Unterschrift auf diesem Gerät"
      description="Liegt nur in diesem Browser, nicht auf dem Server. Sie wird erst als Teil einer abgeschlossenen Prüfung übertragen."
    >
      {saved ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <img src={saved} alt="Gemerkte Unterschrift" className="h-14 w-40 rounded border border-line bg-surface object-contain" />
          <p className="min-w-0 flex-1 text-meta text-ink-3">Im Prüfablauf kannst du damit mit einem Tipp abschließen.</p>
          <Button
            variant="secondary"
            icon={<Trash2 />}
            onClick={() => {
              if (me) forgetSignature(me.user.id);
              setSaved(null);
              toast('Unterschrift vergessen');
            }}
          >
            Vergessen
          </Button>
        </div>
      ) : (
        <p className="text-meta text-ink-3">Keine Unterschrift gemerkt. Beim Unterschreiben einer Prüfung kannst du „Unterschrift auf diesem Gerät merken“ wählen.</p>
      )}
    </SettingsSection>
  );
}

const isMobile = (ua: string) => /Mobile|iPhone|Android/.test(ua);

function SessionsSection() {
  const toast = useToast();
  const q = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<{ id: string; createdAt: number | null; lastSeenAt: number | null; userAgent: string; current: boolean }[]>('/account/sessions'),
  });
  const end = useAction(
    (id: string) => api(`/account/sessions/${id}`, { method: 'DELETE' }),
    (_, id) => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
      toast(id === 'others' ? 'Andere Geräte abgemeldet' : 'Gerät abgemeldet');
    },
  );
  const sessions = [...(q.data ?? [])].sort((a, b) => Number(b.current) - Number(a.current));
  return (
    <SettingsSection
      title="Angemeldete Geräte"
      description="Hier bist du gerade angemeldet. Unbekanntes Gerät? Abmelden und Passwort ändern."
      footer={
        sessions.length > 1 && (
          <Button variant="secondary" icon={<LogOut />} loading={end.isPending && end.variables === 'others'} onClick={() => end.mutate('others')}>
            Alle anderen abmelden
          </Button>
        )
      }
    >
      {end.error && <ErrorBox error={end.error} />}
      {q.isLoading ? (
        <Skeleton className="h-12 w-full" />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <ul className="-my-1 divide-y divide-line">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-3 first:pt-1 last:pb-1">
              <span className="shrink-0 text-ink-3 [&_svg]:size-4">{isMobile(s.userAgent) ? <Smartphone /> : <Laptop />}</span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2 text-body">
                  {deviceLabel(s.userAgent)}
                  {s.current && <span className="text-meta text-ink-3">dieses Gerät</span>}
                </span>
                <span className="mt-0.5 block text-meta text-ink-3">Zuletzt aktiv {fmtDateTime(s.lastSeenAt)}<span className="max-sm:hidden"> · angemeldet {fmtDateTime(s.createdAt)}</span></span>
              </span>
              {!s.current && (
                <Button size="sm" variant="ghost" onClick={() => end.mutate(s.id)}>
                  Abmelden
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function LoginHistorySection() {
  const q = useQuery({ queryKey: ['logins'], queryFn: () => api<{ at: number; success: boolean; userAgent: string; country: string }[]>('/account/logins') });
  const [all, setAll] = useState(false);
  const failed = q.data?.filter((l) => !l.success).length ?? 0;
  const rows = all ? (q.data ?? []) : (q.data ?? []).slice(0, 6);
  return (
    <SettingsSection
      title="Anmeldeverlauf"
      description={failed ? `Letzte 90 Tage – davon ${failed} fehlgeschlagene Versuche.` : 'Anmeldungen der letzten 90 Tage.'}
      footer={
        (q.data?.length ?? 0) > 6 && (
          <Button variant="ghost" onClick={() => setAll(!all)}>
            {all ? 'Weniger anzeigen' : `Alle ${q.data!.length} anzeigen`}
          </Button>
        )
      }
    >
      {q.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <p className="text-body text-ink-3">Noch keine Anmeldungen aufgezeichnet.</p>
      ) : (
        <ul className="-my-1 divide-y divide-line">
          {rows.map((l, i) => (
            <li key={i} className="flex items-center gap-3 py-2.5 text-body first:pt-1 last:pb-1">
              <span className="min-w-0 flex-1 truncate">
                {deviceLabel(l.userAgent)}
                {l.country && <span className="text-ink-3"> · {l.country}</span>}
              </span>
              {!l.success && (
                <StatusText tone="bad" className="shrink-0">
                  Fehlgeschlagen
                </StatusText>
              )}
              <span className="shrink-0 text-meta text-ink-3 tabular-nums">{fmtDateTime(l.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function DataSection() {
  const history = useQuery({ queryKey: ['legal-history'], queryFn: () => api<{ doc: string; version: string; acceptedAt: number }[]>('/account/legal/history') });
  return (
    <SettingsSection
      title={
        <span id="datenschutz" className="scroll-mt-6">
          Datenschutz
        </span>
      }
      description="Auskunft und Datenübertragbarkeit nach Art. 15 und 20 DSGVO, Rechtstexte und Bestätigungen."
    >
      <SettingRow title="Meine Daten" description="Alles, was zu deiner Person gespeichert ist, als JSON-Datei.">
        <a href="/api/account/export" download className="contents">
          <Button type="button" variant="secondary" icon={<Download />}>
            Herunterladen
          </Button>
        </a>
      </SettingRow>
      <RowDivider />
      <ul className="-my-1 divide-y divide-line">
        {LEGAL_DOCS.map((d) => {
          const ack = history.data?.find((h) => h.doc === d.key && h.version === d.version);
          return (
            <li key={d.key} className="flex items-center gap-3 py-2.5 first:pt-1 last:pb-1">
              <a href={`/rechtliches/${d.key}`} target="_blank" rel="noreferrer" className="group min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-body group-hover:underline">
                  {d.title}
                  <ExternalLink className="size-3.5 text-ink-4" />
                </span>
                <span className="block text-meta text-ink-3">Version {d.version}</span>
              </a>
              {ack ? (
                <span className="shrink-0 text-meta text-ink-3">bestätigt {fmtDateTime(ack.acceptedAt)}</span>
              ) : (
                <StatusText tone="warn" className="shrink-0">
                  offen
                </StatusText>
              )}
            </li>
          );
        })}
      </ul>
      {history.data && history.data.length > LEGAL_DOCS.length && (
        <details className="text-meta">
          <summary className="cursor-pointer text-ink-2 hover:text-ink">Frühere Bestätigungen ({history.data.length})</summary>
          <ul className="mt-2 space-y-1 text-ink-3">
            {history.data.map((h, i) => (
              <li key={i}>
                {fmtDateTime(h.acceptedAt)} · {LEGAL_DOCS.find((d) => d.key === h.doc)?.title ?? h.doc} · Version {h.version}
              </li>
            ))}
          </ul>
        </details>
      )}
    </SettingsSection>
  );
}

function WorkspaceSection() {
  const [name, setName] = useState('');
  const navigate = useNavigate();
  const create = useAction(
    () => api('/account/workspaces', { body: { name } }),
    () => {
      queryClient.clear();
      navigate('/objekte');
    },
  );
  return (
    <SettingsSection
      title="Weiterer Workspace"
      description="Für eine zweite Firma mit eigenen Objekten und eigenem Team. Gewechselt wird unten in der Seitenleiste."
      footer={
        <Button form="workspace-form" variant="secondary" loading={create.isPending} disabled={name.trim().length < 2}>
          Workspace anlegen
        </Button>
      }
    >
      <form id="workspace-form" className="flex flex-col gap-4" onSubmit={submit(() => create.mutate(undefined))}>
        {create.error && <ErrorBox error={create.error} />}
        <Field label="Name des Unternehmens">{(id) => <Input id={id} required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      </form>
    </SettingsSection>
  );
}

function DeleteSection() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [confirm, confirmEl] = useConfirm();
  const del = useAction(
    () => api('/account/delete', { body: { password: pw } }),
    () => {
      clearMeCache();
      queryClient.clear();
      navigate('/login');
    },
  );
  return (
    <SettingsSection title="Gefahrenbereich" description="Endgültig und ohne Wiederherstellung.">
      <SettingRow
        title="Konto löschen"
        description="Deine personenbezogenen Daten werden gelöscht. Prüfprotokolle bleiben als Nachweis für den Betreiber erhalten und zeigen dann „Gelöschte Person“."
      >
        <Button
          variant="secondary"
          icon={<Trash2 />}
          onClick={async () => {
            if (await confirm({ title: 'Konto wirklich löschen?', text: 'Du wirst abgemeldet und kannst dich nicht mehr anmelden.', confirmLabel: 'Weiter', danger: true })) setOpen(true);
          }}
        >
          Konto löschen
        </Button>
      </SettingRow>
      {confirmEl}
      {open && (
        <Modal
          title="Konto endgültig löschen"
          description="Zur Sicherheit brauchen wir dein Passwort."
          size="sm"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Abbrechen
              </Button>
              <Button variant="danger" loading={del.isPending} disabled={!pw} onClick={() => del.mutate(undefined)}>
                Endgültig löschen
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            {del.error && <ErrorBox error={del.error} />}
            <Field label="Passwort zur Bestätigung">{(id) => <Input id={id} type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />}</Field>
          </div>
        </Modal>
      )}
    </SettingsSection>
  );
}
