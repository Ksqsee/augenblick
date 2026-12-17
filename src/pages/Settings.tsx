import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMe } from '../api';
import { PageHeader, Select, useUrlTab } from '../components/ui';
import './settings/settings.css';
import { AccountTab } from './settings/Account';
import { ActivityTab } from './settings/Activity';
import { ApiTab } from './settings/Api';
import { AutomationTab } from './settings/Automation';
import { CatalogTab } from './settings/Katalog';
import { CompanyTab } from './settings/Company';
import { NotificationsTab } from './settings/Notifications';
import { TasksTab } from './settings/Tasks';
import { TemplatesTab } from './settings/Templates';

// „privacy“ (früher eigener Reiter) zeigt jetzt das Konto – alte Links bleiben gültig.
const TABS = ['profile', 'privacy', 'notifications', 'company', 'templates', 'catalog', 'tasks', 'automation', 'api', 'activity'] as const;
type Tab = (typeof TABS)[number];
const ADMIN_ONLY: Tab[] = ['company', 'templates', 'tasks', 'automation', 'api'];
type Page = Tab | 'team' | 'subunternehmer';
type Item = { key: Page; label: string; admin?: boolean; inspector?: boolean };
type Group = { title: string; items: Item[] };

const groups: Group[] = [
  { title: 'Persönlich', items: [{ key: 'profile', label: 'Mein Konto' }] },
  { title: 'Unternehmen', items: [
    { key: 'company', label: 'Firmendaten & Logo', admin: true },
    { key: 'team', label: 'Team & Berechtigungen' },
  ] },
  { title: 'Wartung', items: [
    { key: 'templates', label: 'Prüfvorlagen', admin: true },
    { key: 'catalog', label: 'Produkt- und Mängelkatalog', inspector: true },
  ] },
  { title: 'Integration', items: [
    { key: 'api', label: 'KI verbinden', admin: true },
    { key: 'activity', label: 'Erweiterte Einstellungen' },
  ] },
];

const subpages: Partial<Record<Page, Item[]>> = {
  profile: [{ key: 'profile', label: 'Profil & Sicherheit' }, { key: 'notifications', label: 'Benachrichtigungen' }],
  team: [{ key: 'team', label: 'Mitglieder' }, { key: 'subunternehmer', label: 'Subunternehmer' }],
  activity: [
    { key: 'activity', label: 'Aktivität' },
    { key: 'tasks', label: 'Aufgaben', admin: true },
    { key: 'automation', label: 'Automatik', admin: true },
  ],
};

function target(key: Page) {
  if (key === 'profile') return '/einstellungen';
  if (key === 'team' || key === 'subunternehmer') return '/einstellungen/' + key;
  return '/einstellungen?tab=' + key;
}

export function SettingsFrame({ current, children }: { current: Page; children: ReactNode }) {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const isAdmin = !!me && ['owner', 'admin'].includes(me.user.role);
  const visible = (item: Item) => (!item.admin || isAdmin) && (!item.inspector || (!!me && me.user.role !== 'viewer'));
  const sections = groups.map(g => ({ ...g, items: g.items.filter(visible) })).filter(g => g.items.length);
  const main = sections.flatMap(g => g.items).find(i => i.key === current || subpages[i.key]?.some(sub => sub.key === current));
  const links = subpages[main?.key ?? current]?.filter(visible) ?? [];
  return (
    <div className="settings-layout">
      <label className="settings-picker">
        Einstellungen
        <Select value={main?.key} onChange={event => navigate(target(event.target.value as Page))}>
          {sections.map(g => (
            <optgroup key={g.title} label={g.title}>
              {g.items.map(i => <option key={i.key} value={i.key}>{i.label}</option>)}
            </optgroup>
          ))}
        </Select>
      </label>
      <nav aria-label="Einstellungen" className="settings-rail">
        <h2>Einstellungen</h2>
        {sections.map(g => (
          <div key={g.title}>
            <p>{g.title}</p>
            {g.items.map(i => <Link key={i.key} to={target(i.key)} aria-current={i === main ? 'page' : undefined}>{i.label}</Link>)}
          </div>
        ))}
      </nav>
      <div className="settings-panel">
        {current !== 'team' && current !== 'subunternehmer' && (
          <PageHeader title={main?.label ?? 'Einstellungen'} subtitle={main?.key === 'profile' ? me?.tenant.name : undefined} />
        )}
        {links.length > 1 && (
          <nav aria-label="Unterbereiche" className="settings-sub">
            {links.map(i => <Link key={i.key} to={target(i.key)} aria-current={i.key === current ? 'page' : undefined}>{i.label}</Link>)}
          </nav>
        )}
        {children}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const { data: me } = useMe();
  const isAdmin = !!me && ['owner', 'admin'].includes(me.user.role);
  const [raw] = useUrlTab<Tab>('tab', 'profile', TABS);
  const tab: Tab = raw === 'privacy' || (!isAdmin && me && ADMIN_ONLY.includes(raw)) || (raw === 'catalog' && me?.user.role === 'viewer') ? 'profile' : raw;
  return (
    <SettingsFrame current={tab}>
      {tab === 'profile' && <AccountTab focus={raw === 'privacy' ? 'privacy' : undefined} />}
      {tab === 'notifications' && <NotificationsTab />}
      {tab === 'company' && isAdmin && <CompanyTab />}
      {tab === 'templates' && isAdmin && <TemplatesTab />}
      {tab === 'catalog' && <CatalogTab />}
      {tab === 'tasks' && isAdmin && <TasksTab />}
      {tab === 'automation' && isAdmin && <AutomationTab />}
      {tab === 'api' && isAdmin && <ApiTab />}
      {tab === 'activity' && <ActivityTab />}
    </SettingsFrame>
  );
}
