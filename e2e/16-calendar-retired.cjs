const { chromium } = require('playwright');
if (!process.env.DEMO_PASSWORD) throw new Error('DEMO_PASSWORD fehlt');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:5173';
const OUT = require('path').join(__dirname, '.out', '16-calendar-retired') + '/';
fs.mkdirSync(OUT, { recursive: true });
const step = (m) => console.log('·', m);
const fail = [];
const check = (ok, m) => {
  if (!ok) {
    fail.push(m);
    console.log('  ✗', m);
  }
};

(async () => {
  if (process.env.PROD) throw new Error('16-calendar-retired nicht gegen Produktion ausführen');
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 900 }, locale: 'de-DE' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const api = async (path, opts = {}) => {
    const r = await p.request.fetch(BASE + '/api' + path, { method: opts.method ?? (opts.data !== undefined ? 'POST' : 'GET'), data: opts.data, headers: { 'x-pk': '1' } });
    let json = null;
    try {
      json = JSON.parse(await r.text());
    } catch {
      /* kein JSON */
    }
    return { status: r.status(), json };
  };
  await p.goto(BASE + '/login');
  await p.getByLabel('E-Mail').fill('demo@example.com');
  await p.getByLabel('Passwort').fill(process.env.DEMO_PASSWORD);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await p.waitForURL((u) => u.pathname.startsWith('/objekte'));

  step('Kundenfreigabe entfernt');
  const prop = (await api('/properties')).json[0];
  const path = `/properties/${prop.id}/shares`;
  check((await api(path)).status === 404, 'keine Linkliste');
  check((await api(path, { data: {} })).status === 404, 'keine neuen Links');
  check((await api('/shares/retired', { method: 'DELETE' })).status === 404, 'keine Linkverwaltung');
  check([401,404].includes((await fetch(BASE + '/api/public/property/retired')).status), 'kein öffentlicher Zugriff');
  const key = (await api('/account/api-keys', { data: { name: 'Kalender', scope: 'write', expiresInDays: 1 } })).json.key;

  step('Kalender-Abo');
  await p.goto(BASE + '/einstellungen?tab=notifications');
  await p.getByRole('button', { name: 'Kalender-Abo einrichten' }).click();
  const cal = await p.getByLabel('Kalender-Adresse').inputValue();
  check(/\/api\/public\/calendar\/[A-Za-z0-9_-]{30,}\.ics$/.test(cal), `Kalender-Adresse (${cal})`);
  const res = await fetch(cal);
  const ics = await res.text();
  check(res.status === 200 && /text\/calendar/.test(res.headers.get('content-type')), 'ICS ausgeliefert');
  check(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.trimEnd().endsWith('END:VCALENDAR'), 'ICS-Rahmen');
  check(/SUMMARY:Überfällig: \d+ Prüfung/.test(ics) && /DTSTART;VALUE=DATE:\d{8}/.test(ics), 'Ereignisse für fällige Prüfungen');
  check(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'Zeilen gefaltet (≤ 75 Oktette)');
  check(!/\r\n[^ A-Z]/.test(ics.replace(/\r\n /g, '')), 'nur CRLF-Zeilenenden');
  await p.getByRole('button', { name: 'Abo beenden' }).click();
  await p.getByText('Noch kein Abo').waitFor();
  check((await fetch(cal)).status === 404, 'beendetes Abo → 404');
  const keyCal = await fetch(BASE + '/api/account/calendar-feed', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' });
  check(keyCal.status === 403, `Abo nicht per API-Schlüssel (${keyCal.status})`);

  check(!errors.length, `keine Seitenfehler (${errors.join(' | ')})`);
  await b.close();
  console.log(fail.length ? `FAILED ${fail.length}: ${fail.join('; ')}` : 'ALL CHECKS OK');
  if (fail.length) process.exitCode = 1;
})().catch((e) => {
  console.log('FAIL', e.stack);
  process.exit(1);
});
