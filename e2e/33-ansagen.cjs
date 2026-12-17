// E2E 33 – Türwartung über MCP, Berechtigungen und gedruckte Checklisten.
// Manuelle Offline-Prüfung und Synchronisierung laufen in eigenen Reihen.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
if (!process.env.DEMO_PASSWORD) throw new Error('DEMO_PASSWORD fehlt');
const BASE = process.env.BASE || 'http://localhost:5173';
const OUT = path.join(__dirname, '.out', '33-ansagen') + '/';
fs.mkdirSync(OUT, { recursive: true });
const SHOTS = process.env.SHOTS ? path.join(__dirname, '..', 'docs', 'design', 'v3', 'v7') + '/' : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const fail = [];
const check = (ok, m) => {
  if (!ok) {
    fail.push(m);
    console.log('  ✗', m);
  }
};
const step = (m) => console.log('·', m);

let rpcId = 0;
async function mcp(key, name, args = {}) {
  const r = await fetch(BASE + '/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
  });
  const j = await r.json().catch(() => null);
  const res = j?.result;
  let data = null;
  if (res && !res.isError) {
    try {
      data = JSON.parse(res.content[0].text);
    } catch {
      data = null;
    }
  }
  return { isError: res?.isError, data, text: res?.content?.[0]?.text ?? j?.error?.message ?? '' };
}

(async () => {
  if (process.env.PROD) throw new Error('33-ansagen nicht gegen Produktion ausführen');
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE', acceptDownloads: true });
  const p = await ctx.newPage();
  global.__page = p;
  const errors = [];
  p.on('pageerror', (e) => errors.push('pageerror ' + e.message));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource|status of 40[134]|status of 409|status of 503|net::ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(m.text()) && errors.push('console ' + m.text()));
  const api = async (pth, opts = {}) => {
    const r = await p.request.fetch(BASE + '/api' + pth, { method: opts.method ?? (opts.data !== undefined ? 'POST' : 'GET'), data: opts.data, headers: { 'x-pk': '1' } });
    return { status: r.status(), json: await r.json().catch(() => null) };
  };
  const overflow = async () => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const noOverflow = async (what) => {
    const over = await overflow();
    check(over <= 0, `kein Überlauf ${what} (${over}px)`);
  };
  const shot = async (name, at) => {
    if (at) await at.evaluate((e) => e.scrollIntoView({ block: 'center' })).catch(() => {});
    await p.waitForFunction(() => !document.querySelector('[aria-live=polite] > .bg-ink'), null, { timeout: 6000 }).catch(() => {});
    await p.waitForTimeout(250);
    const opts = { fullPage: !at };
    await p.screenshot({ path: OUT + name + '.png', ...opts });
    if (SHOTS) await p.screenshot({ path: SHOTS + name + '.png', ...opts });
  };

  step('Workspace „Hotel Seeblick (Test)“, zwei Türtypen im Katalog, Schlüssel für Claude');
  await p.goto(BASE + '/login');
  const stamp = Date.now();
  let r = await api('/auth/register', { data: { company: 'Seeblick Wartung GmbH', name: 'Kerim Seehafer', email: `kerim${stamp}@example.com`, password: 'sicheres-passwort-1' } });
  check(r.status === 200, `registriert (${r.status})`);
  const prop = (await api('/properties', { data: { name: 'Hotel Seeblick (Test)', address: 'Am Hafen 1', withBuilding: true } })).json;
  const building = (await api(`/properties/${prop.id}`)).json.buildings[0];
  const cats = (await api('/categories')).json;
  const doorCat = cats.find((c) => c.key === 'fire_door');
  const main = doorCat.schedulesEffective.find((s) => s.key === 'main');
  const conds = main.checkpoints.filter((c) => c.appliesIf).map((c) => c.appliesIf);
  check(conds.length > 0, `Tür-Prüfpunkte mit Bedingung (${conds.length})`);
  const otherValue = (cond) => {
    if (typeof cond.equals === 'boolean') return !cond.equals;
    const f = doorCat.attributes.find((a) => a.key === cond.attr);
    return (f?.options ?? []).find((o) => o !== cond.equals) ?? `kein ${cond.equals}`;
  };
  const defaultsA = {};
  const defaultsB = {};
  for (const c of conds) {
    if (defaultsA[c.attr] === undefined) defaultsA[c.attr] = otherValue(c);
    defaultsB[c.attr] = c.equals;
  }
  const pA = (await api('/catalog/products', { data: { manufacturer: 'Westag + Getalit', model: 'SK32', category: 'fire_door', defaults: defaultsA, approval: '' } })).json;
  const pB = (await api('/catalog/products', { data: { manufacturer: 'Novoferm', model: 'Premio T30-RS', category: 'fire_door', defaults: defaultsB, approval: 'Z-6.20-2205' } })).json;
  const pC = (await api('/catalog/products', { data: { manufacturer: 'Novoferm', model: 'Premio T90-RS', category: 'fire_door', defaults: defaultsB, approval: 'Z-6.20-2221' } })).json;
  check(pA?.id && pB?.id && pC?.id, 'drei Katalog-Typen angelegt');
  const key = (await api('/account/api-keys', { data: { name: 'Claude', scope: 'write', expiresInDays: 1 } })).json.key;
  // Feuerlöscher mit Nummer 400 (für den Widerspruch „Tür 400“)
  await api('/assets', { data: { buildingId: building.id, category: 'extinguisher', number: 400, location: 'Flur' } });
  const allCps = main.checkpoints.length;
  const assetByNumber = async (n) => (await api(`/properties/${prop.id}`)).json.assets.find((a) => a.number === n);


  step('Tür über MCP mit Katalogdaten und Mangel erfassen');
  let m = await mcp(key, 'inspect', { number: 354, type: 'SK32', property: 'Hotel Seeblick',
    defects: [{ title: 'Dichtung oben beschädigt', severity: 'medium', measure: 'Dichtung ersetzen', checkpoint: 'Dichtung' }], allOk: true });
  const insp354 = m.data?.inspectionId;
  check(!m.isError && insp354 && m.data.status === 'ready', 'Prüfung mit Mangel zur Unterschrift bereit');
  check((await assetByNumber(354))?.model === 'SK32', 'Modell übernommen');
  const tour = await mcp(key, 'tour', { action: 'status', building: building.id, doorsOnly: true });
  check(tour.data?.signUrl?.endsWith('/unterschreiben?objekt=' + prop.id), 'Abschluss führt zur Unterschrift im richtigen Objekt');
  check(tour.data?.offerUrl?.endsWith('/objekte/' + prop.id + '?tab=maengel&ansicht=angebot'), 'Angebotsliste im richtigen Objekt');
  const mixed = await mcp(key, 'tour', { action: 'status', building: building.id });
  check(mixed.data?.remaining?.length === 1 && !mixed.data.signUrl, 'Feuerlöscher noch offen, keine vorzeitige Unterschrift');
  step('MCP: Tür ansagen (number + type), unbekannter und mehrdeutiger Typ');
  m = await mcp(key, 'inspect', { number: 370, type: 'Novo Premio T30 RS', property: 'Hotel Seeblick', allOk: true });
  check(!m.isError && /angelegt/.test(m.data?.created ?? '') && m.data?.status === 'ready', `Tür 370 per MCP angelegt und bereit (${m.text.slice(0, 300)})`);
  const a370 = await assetByNumber(370);
  check(a370?.model === 'Premio T30-RS' && a370?.attributes?.approval === 'Z-6.20-2205', 'Stammdaten und Zulassung aus dem Katalog');
  m = await mcp(key, 'inspect', { number: 371, type: 'Hörmann Unbekannt 9', property: 'Hotel Seeblick', allOk: true });
  check(!m.isError && /Typ unbekannt/.test(m.data?.created ?? '') && /nicht im Katalog/.test(m.data?.typeNote ?? ''), `unbekannter Typ über MCP (${m.text.slice(0, 300)})`);
  m = await mcp(key, 'list', { what: 'raw_notes' });
  const e371 = m.data?.inspections?.find((i) => /Nr\. 371/.test(i.element));
  check(e371?.rawNotes?.[0]?.source === 'Claude' && /Hörmann Unbekannt 9/.test(e371.rawNotes[0].text), 'Typ als Rohnotiz mit Quelle Claude');

  const pending = e371.inspectionId;
  m = await mcp(key, 'briefing');
  check(!m.isError && m.data?.dictation?.inspections >= 1, 'Rohnotiz im Briefing');
  m = await mcp(key, 'inspect', { inspection: pending, evaluated: true });
  check(!m.isError && /1 Rohnotiz als ausgewertet markiert/.test(m.data?.rawNotes ?? ''), 'Rohnotiz ausgewertet');
  m = await mcp(key, 'list', { what: 'raw_notes' });
  check(!m.isError && !m.data.inspections.some(i => i.inspectionId === pending), 'keine erneute Auswertung');
  m = await mcp(key, 'inspect', { number: 372, type: 'Novoferm', property: 'Hotel Seeblick', allOk: true });
  check(m.isError && /mehrdeutig/.test(m.text) && !(await assetByNumber(372)), `mehrdeutiger Typ → Rückfrage, nichts angelegt (${m.text.slice(0, 160)})`);
  m = await mcp(key, 'inspect', { number: 400, type: 'SK32', property: 'Hotel Seeblick' });
  check(m.isError && /Feuerlöscher/.test(m.text), 'MCP: Nummer 400 ist ein Feuerlöscher');
  m = await mcp(key, 'inspect', { number: 354, type: 'SK32', property: 'Hotel Seeblick', allOk: true });
  check(!m.isError && !m.data?.created && m.data?.inspectionId === insp354, 'vorhandene Tür 354 gefunden, derselbe Entwurf');

  step('Archivieren über MCP: nur mit Admin-Verbindung');
  const ninaMail = `nina${stamp}@example.com`;
  const inv = await api('/account/members/invite', { data: { email: ninaMail, role: 'admin' } });
  const other = await b.newContext();
  const op = (pth, data, method) => other.request.fetch(BASE + '/api' + pth, { method: method ?? (data !== undefined ? 'POST' : 'GET'), data, headers: { 'x-pk': '1' } });
  check((await op(`/auth/invite/${inv.json.token}`, { name: 'Nina Albers', password: 'sicheres-passwort-2' })).status() === 200, 'Admin Nina angenommen');
  const ninaKey = (await (await op('/account/api-keys', { name: 'Claude Nina', scope: 'write', expiresInDays: 1 })).json()).key;
  const nina = (await api('/account/members')).json.members.find((x) => x.email === ninaMail);
  await api(`/account/members/${nina.id}`, { method: 'PATCH', data: { role: 'inspector' } });
  const a371 = await assetByNumber(371);
  m = await mcp(ninaKey, 'update_asset', { asset: a371.code, archive: true });
  check(m.isError && /Admin-Verbindung/.test(m.text), `herabgestufte Person: Archivieren abgelehnt (${m.text.slice(0, 160)})`);
  m = await mcp(key, 'update_asset', { asset: a371.code, archive: true, model: 'X' });
  check(m.isError && /archive allein/.test(m.text), 'archive nur allein');
  m = await mcp(key, 'update_asset', { asset: a371.code, archive: true, reason: 'Tür ausgebaut' });
  check(!m.isError && m.data?.archived === true, `Inhaber-Verbindung archiviert (${m.text.slice(0, 160)})`);
  const trash = (await api('/trash/assets')).json;
  check(trash.some((t) => t.id === a371.id), 'im Papierkorb');
  check((await api(`/assets/${a371.id}/restore`, { data: {} })).status === 200 && (await assetByNumber(371)), 'in der App wiederhergestellt');
  await other.close();

  step('Checkliste je Typ: nur zutreffende Punkte, zwei Typen verglichen, PDF eine Seite');
  await p.goto(BASE + `/druck/checkliste?produkt=${pA.id}`);
  await p.getByRole('heading', { name: 'Checkliste Westag + Getalit SK32' }).waitFor();
  const rowsA = await p.locator('[data-checkpoint]').count();
  check(rowsA === allCps - new Set(main.checkpoints.filter((c) => c.appliesIf).map((c) => c.id)).size, `Typ A: ${rowsA} Punkte (ohne die nicht zutreffenden)`);
  check(await p.getByLabel('Entfällt nach den Stammdaten').isVisible(), 'nicht Zutreffendes ist benannt');
  await noOverflow('(Checkliste 390 px)');
  await shot('m-checkliste');
  const dl = p.waitForEvent('download');
  await p.getByRole('button', { name: 'PDF' }).click();
  const file = OUT + 'checkliste.pdf';
  await (await dl).saveAs(file);
  const info = execFileSync('pdfinfo', [file]).toString();
  check(/Pages:\s+1\b/.test(info), `PDF hat genau eine Seite (${(info.match(/Pages:\s+\d+/) || [''])[0]})`);
  const pdfText = execFileSync('pdftotext', [file, '-']).toString();
  check(/Westag \+ Getalit SK32/.test(pdfText) && /Türen mit Abweichung/.test(pdfText), 'PDF mit Typ und Spalte für Türnummern');
  await p.goto(BASE + `/druck/checkliste?produkt=${pB.id}`);
  await p.getByRole('heading', { name: 'Checkliste Novoferm Premio T30-RS' }).waitFor();
  const rowsB = await p.locator('[data-checkpoint]').count();
  check(rowsB === allCps && rowsB > rowsA, `Typ B: alle ${rowsB} Punkte (mehr als Typ A: ${rowsA})`);
  check((await p.getByLabel('Kopf der Checkliste').innerText()).includes('Z-6.20-2205'), 'Zulassung im Kopf');
  // aus dem Element (Tür 371, Typ unbekannt → Bedingungen offen: „falls vorhanden“)
  await p.goto(BASE + `/elemente/${(await assetByNumber(371)).id}`);
  await p.getByRole('button', { name: 'Weitere Aktionen zum Element' }).click();
  await p.getByRole('menuitem', { name: 'Checkliste drucken' }).click();
  await p.waitForURL(/\/druck\/checkliste\?element=/);
  await p.getByText('falls vorhanden', { exact: false }).first().waitFor();
  await noOverflow('(Checkliste aus dem Element)');
  // Einstellungen → Katalog → Produkt: Link
  await p.goto(BASE + '/einstellungen?tab=catalog');
  await p.getByRole('radio', { name: 'Produkte' }).or(p.getByRole('tab', { name: 'Produkte' })).or(p.getByRole('button', { name: 'Produkte' })).first().click();
  await p.getByRole('button', { name: 'Westag + Getalit SK32' }).or(p.getByLabel('Westag + Getalit SK32')).first().click();
  await p.getByRole('link', { name: 'Checkliste zum Ausdrucken' }).click();
  await p.getByRole('heading', { name: 'Checkliste Westag + Getalit SK32' }).waitFor();

  check(!errors.length, `keine Seitenfehler (${errors.join(' | ')})`);
  await b.close();
  console.log(fail.length ? `FAILED ${fail.length}: ${fail.join('; ')}` : 'ALL CHECKS OK');
  if (fail.length) process.exitCode = 1;
})().catch(async (e) => {
  await global.__page?.screenshot({ path: OUT + 'fehler.png', fullPage: true }).catch(() => {});
  console.log('FAIL', e.stack);
  process.exit(1);
});
