// E2E 24-unterschreiben-offline (docs/plan/v4.md 8.4/8.5): Seite „Unterschreiben“ – bereitliegende Prüfungen
// (per API wie von Claude), aufklappen, zurückstellen, erstes Mal mit Zeichenfläche (merken), abgelehnte Prüfung
// mit Grund und Link, danach ein Tipp mit gemerkter Unterschrift, Leerzustand, Hinweis auf „Prüfungen“.
// Offline (Playwright setOffline nach dem Laden eines Gebäudes): Befund von Hand eingeben → Prüfpunkt lokal
// zugeordnet, Rundgang springt nach dem Abschluss zum nächsten Element, „Erfassen“ legt in die Warteschlange,
// wieder online → übertragen (per API geprüft), Duplikat (409) bleibt auf der Offline-Seite zur Entscheidung.
// Handy 390 px ohne horizontalen Überlauf. Nur lokal.
const { chromium } = require('playwright');
if (!process.env.DEMO_PASSWORD) throw new Error('DEMO_PASSWORD fehlt');
const fs = require('fs');
const path = require('path');
const BASE = process.env.BASE || 'http://localhost:5173';
const OUT = path.join(__dirname, '.out', '24-unterschreiben-offline') + '/';
fs.mkdirSync(OUT, { recursive: true });
// Bilder für docs/design/v3/unterschreiben (SHOTS=1)
const SHOTS = process.env.SHOTS ? path.join(__dirname, '..', 'docs', 'design', 'v3', 'unterschreiben') + '/' : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const fail = [];
const check = (ok, m) => {
  if (!ok) {
    fail.push(m);
    console.log('  ✗', m);
  }
};
const step = (m) => console.log('·', m);

let cookie = '';
async function api(p, { method, body } = {}) {
  const r = await fetch(BASE + '/api' + p, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'),
    headers: { 'x-pk': '1', cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const sc = r.headers.get('set-cookie');
  if (sc && sc.startsWith('pk_session')) cookie = sc.split(';')[0];
  const text = await r.text();
  try {
    return { status: r.status, json: JSON.parse(text) };
  } catch {
    return { status: r.status, json: null, text };
  }
}

/** Entwurf für ein Element anlegen und vollständig (alles i. O., optional ein Mangel am ersten Punkt) bereitlegen. */
async function readyDraft(assetId, { defect, ready = true } = {}) {
  const { id } = (await api(`/assets/${assetId}/inspections`, { body: {} })).json;
  const d = (await api(`/inspections/${id}`)).json;
  const answers = Object.fromEntries(d.checkpoints.map((c) => [c.id, 'ok']));
  const defects = [];
  if (defect) {
    answers[d.checkpoints[0].id] = 'defect';
    defects.push({ checkpointId: d.checkpoints[0].id, title: defect, note: '', measure: 'Schließer einstellen', severity: 'medium' });
  }
  const r = await api(`/inspections/${id}`, { method: 'PUT', body: { kinds: d.kinds?.length ? d.kinds : ['periodic'], answers, defects, notes: 'E2E bereitgelegt', ready } });
  check(r.json?.ready === ready, `Entwurf bereit (${JSON.stringify(r.json).slice(0, 160)})`);
  return { id, code: d.asset.code, kinds: d.kinds?.length ? d.kinds : ['periodic'], answers, defects };
}

const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

(async () => {
  if (process.env.PROD) throw new Error('24-unterschreiben-offline nicht gegen Produktion ausführen');
  check((await api('/auth/login', { body: { email: 'demo@example.com', password: process.env.DEMO_PASSWORD } })).status === 200, 'Login');
  const me = (await api('/account/me')).json;
  const userId = me.user.id;
  const rounds = (await api('/smart/rounds?days=14')).json.filter((r) => r.assets.length >= 3);
  check(rounds.length >= 2, `zwei Rundgänge mit mindestens 3 Elementen (${rounds.length})`);
  const [r1, r2] = rounds;

  step('Bereitlegen per API (wie Claude über inspect)');
  const A = await readyDraft(r1.assets[0].id, { defect: 'E2E Schließer zieht nicht zu' });
  const B = await readyDraft(r1.assets[1].id);
  const C = await readyDraft(r1.assets[2].id);
  check((await api('/inspections?status=ready')).json.length === 3, 'drei bereit');

  const browser = await chromium.launch();
  const host = new URL(BASE).hostname;
  const newCtx = async (viewport, extra = {}) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'de-DE', ...extra });
    await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), domain: host, path: '/' }]);
    return ctx;
  };
  const errors = [];
  const watch = (p) => {
    p.on('pageerror', (e) => errors.push(e.message));
  };
  const mctx = await newCtx({ width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  const m = await mctx.newPage();
  watch(m);
  // at: Ausschnitt (Bildschirm) um dieses Element statt ganzer Seite – bei festen Leisten und langen Formularen
  const shot = async (p, name, at) => {
    if (at) await at.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    // Toasts (3,5 s) nicht mit ins Bild
    await p.waitForFunction(() => !document.querySelector('[aria-live=polite] > .bg-ink'), null, { timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(250);
    const opts = { fullPage: !at };
    await p.screenshot({ path: OUT + name + '.png', ...opts });
    if (SHOTS) await p.screenshot({ path: SHOTS + name + '.png', ...opts });
  };

  // Plan v8: „Prüfen“ entfällt – die Objektliste zeigt „n zu unterschreiben“, der Hinweis steht über den Prüfungslisten
  step('Prüfungen: Hinweis → Unterschreiben (390 px)');
  await m.goto(BASE + '/objekte?verwaltung=1');
  await m.getByRole('list', { name: 'Objekte' }).locator(`[data-property="${r1.propertyId}"] [data-ampel="signatures"]`).getByText('3 zu unterschreiben').waitFor();
  await m.goto(BASE + '/pruefungen');
  await m.getByText('3 Prüfungen warten auf deine Unterschrift').waitFor();
  await m.getByRole('link', { name: 'Unterschreiben' }).click();
  await m.waitForURL(/\/unterschreiben$/);
  const list = m.getByRole('list', { name: 'Bereit zur Unterschrift' });
  await list.locator(`[data-ready="${A.id}"]`).waitFor();
  check((await list.locator('[data-ready]').count()) === 3, 'drei Zeilen');
  const rowA = list.locator(`[data-ready="${A.id}"]`);
  await rowA.getByText('1 Mangel').waitFor();
  check(await rowA.getByText('Mit Mängeln').isVisible(), 'Ergebnis als Wort');
  check(await list.locator(`[data-ready="${B.id}"]`).getByText('Ohne Mängel').isVisible(), 'ohne Mängel');
  check(await m.getByRole('button', { name: 'Alle 3 unterschreiben' }).isVisible(), 'ein Knopf für alle');
  check((await overflow(m)) <= 0, 'kein Überlauf (Liste)');
  await shot(m, 'm-liste');

  step('Aufklappen: Mängel, Bearbeiten, Zurückstellen');
  await rowA.getByRole('button', { expanded: false }).click();
  await rowA.getByText('E2E Schließer zieht nicht zu').waitFor();
  check(await rowA.getByText('Schließer einstellen').isVisible(), 'Maßnahme sichtbar');
  check((await rowA.getByRole('link', { name: 'Bearbeiten' }).getAttribute('href')) === `/pruefung/${A.id}?von=unterschreiben`, 'Bearbeiten öffnet die Prüfung');
  check((await overflow(m)) <= 0, 'kein Überlauf (aufgeklappt)');
  await shot(m, 'm-aufgeklappt');
  await rowA.getByRole('link', { name: 'Bearbeiten' }).click();
  await m.waitForURL(/\/pruefung\//);
  await m.getByRole('link', { name: 'Zurück' }).click();
  await m.waitForURL(/\/unterschreiben$/);
  const rowC = list.locator(`[data-ready="${C.id}"]`);
  await rowC.getByRole('button', { expanded: false }).click();
  await rowC.getByRole('button', { name: 'Zurückstellen' }).click();
  await rowC.waitFor({ state: 'detached' });
  check((await api(`/inspections/${C.id}`)).json.readyAt === null, 'zurückgestellt (API)');

  step('Erstes Mal: Zeichenfläche, merken; unvollständige Prüfung → Fehlerzeile');
  // B nachträglich unvollständig (z. B. in einer anderen Sitzung geändert)
  const r = await api(`/inspections/${B.id}`, { method: 'PUT', body: { kinds: B.kinds, answers: {}, notes: '' } });
  check(r.json?.ready === false, 'B nicht mehr bereit');
  await m.getByRole('button', { name: 'Alle 2 unterschreiben' }).click();
  const dlg = m.getByRole('dialog');
  await dlg.locator('canvas').waitFor();
  await m.waitForTimeout(400); // Sheet gleitet noch herein
  check(await dlg.getByRole('button', { name: 'Alle 2 unterschreiben' }).isDisabled(), 'erst nach dem Zeichnen');
  const box = await dlg.locator('canvas').boundingBox();
  await m.mouse.move(box.x + 30, box.y + 80);
  await m.mouse.down();
  await m.mouse.move(box.x + 200, box.y + 50, { steps: 8 });
  await m.mouse.move(box.x + 260, box.y + 90, { steps: 4 });
  await m.mouse.up();
  check(!await dlg.getByRole('checkbox').isChecked(), 'Merken ist freiwillig');
  await dlg.getByRole('checkbox').check();
  await shot(m, 'm-zeichnen');
  await dlg.getByRole('button', { name: 'Alle 2 unterschreiben' }).click();
  await m.getByText('1 Prüfung unterschrieben').waitFor();
  const failed = m.getByRole('list', { name: 'Nicht unterschrieben' });
  await failed.getByText(B.code).waitFor();
  check(/nicht gefunden|bereit/i.test(await failed.innerText()), `Grund genannt (${(await failed.innerText()).replace(/\n/g, ' ')})`);
  check((await failed.getByRole('link', { name: 'Öffnen' }).getAttribute('href')) === `/pruefung/${B.id}?von=unterschreiben`, 'Link zur Prüfung');
  check(await m.getByText(/^Mit Mängeln\. Protokolle/).isVisible(), 'mit Mängeln genannt');
  check((await overflow(m)) <= 0, 'kein Überlauf (Bestätigung)');
  await shot(m, 'm-bestaetigung');
  const pA = (await api(`/inspections/${A.id}`)).json;
  check(pA.status === 'submitted' && pA.result === 'defects' && /^data:image\/png;base64,/.test(pA.signature ?? '') && pA.signerName === me.user.name, `A abgeschlossen (${pA.status} ${pA.result} ${pA.signerName})`);
  check((await api(`/inspections/${B.id}`)).json.status === 'draft', 'B bleibt Entwurf');
  const remembered = await m.evaluate((id) => localStorage.getItem(`pk:signature:${id}`), userId);
  check(/^data:image\/png;base64,/.test(remembered ?? ''), 'Unterschrift auf dem Gerät gemerkt');

  step('Gemerkte Unterschrift: ein Tipp (1360 px)');
  await api(`/inspections/${B.id}`, { method: 'PUT', body: { kinds: B.kinds, answers: B.answers, notes: '', ready: true } });
  await api(`/inspections/${C.id}`, { method: 'PUT', body: { kinds: C.kinds, answers: C.answers, notes: 'E2E bereitgelegt', ready: true } });
  const dctx = await newCtx({ width: 1360, height: 900 });
  await dctx.addInitScript(([id, sig]) => localStorage.setItem(`pk:signature:${id}`, sig), [userId, remembered]);
  const d = await dctx.newPage();
  watch(d);
  await d.goto(BASE + '/unterschreiben');
  await d.getByRole('img', { name: 'Gemerkte Unterschrift' }).waitFor();
  await shot(d, 'd-liste');
  await d.locator(`[data-ready="${C.id}"]`).getByRole('button', { expanded: false }).click();
  await d.getByText('Alle Prüfpunkte in Ordnung.').waitFor();
  await shot(d, 'd-aufgeklappt');
  await d.getByRole('button', { name: 'Alle 2 unterschreiben' }).click();
  await d.getByText('2 Prüfungen unterschrieben').waitFor();
  check(!(await d.getByRole('dialog').count()), 'ohne Zeichenfläche');
  await shot(d, 'd-bestaetigung');
  for (const x of [B, C]) {
    const i = (await api(`/inspections/${x.id}`)).json;
    check(i.status === 'submitted' && i.signature === remembered, `${x.code} mit gemerkter Unterschrift abgeschlossen`);
  }
  await m.goto(BASE + '/unterschreiben');
  await m.getByText('Keine Prüfung wartet auf deine Unterschrift.').waitFor();
  await shot(m, 'm-leer');
  await m.goto(BASE + '/pruefungen');
  await m.getByRole('heading', { name: 'Prüfungen', exact: true }).waitFor();
  await m.waitForTimeout(500);
  check(!(await m.getByText(/warten? auf deine Unterschrift/).count()), 'kein Hinweis ohne bereite Prüfungen');
  await m.goto(BASE + '/objekte?verwaltung=1');
  await m.getByRole('list', { name: 'Objekte' }).locator('[data-property]').first().waitFor();
  check(!(await m.locator('[data-ampel="signatures"]').count()), 'Objektliste: keine wartenden Unterschriften mehr');

  step('Offline: Gebäude laden, Rundgang, Befund von Hand eingeben');
  const prop = (await api(`/properties/${r2.propertyId}`)).json;
  const walk = r2.assets; // Server-Reihenfolge: Etage, Standort, Code
  // Duplikat vorbereiten: offener Mangel am zweiten Element, den „Erfassen“ gleich noch einmal meldet
  const image = await m.evaluate(()=>{
    const canvas = document.createElement('canvas');
    canvas.width=800; canvas.height=500;
    const g=canvas.getContext('2d');
    g.fillStyle='#f0f3f5'; g.fillRect(0,0,800,500);
    g.strokeStyle='#253746'; g.lineWidth=7;
    g.strokeRect(40,40,720,420);
    g.beginPath();
    for(const [x,y,w,h] of [[40,225,120,0],[215,225,265,0],[535,225,225,0],[350,40,0,185],[40,335,120,0],[215,335,265,0],[535,335,225,0],[350,335,0,125]]){
      g.moveTo(x,y);g.lineTo(x+w,y+h);
    }
    g.stroke();
    g.fillStyle='#455666'; g.font='24px sans-serif';g.textAlign='center';
    g.fillText('Treppenhaus',195,128);g.fillText('Speisesaal',555,128);
    g.fillText('Flur',400,288);g.fillText('Wäscherei',195,407);g.fillText('Stationszimmer',555,407);
    return canvas.toDataURL();
  });
  const file = await fetch(BASE+'/api/files', {method:'POST',headers:{cookie,'x-pk':'1','content-type':'image/png'},body:Buffer.from(image.split(',')[1],'base64')});
  const fileKey = (await file.json()).key;
  const planFile = await fetch(BASE+'/api/files/'+fileKey,{headers:{cookie}});
  check(planFile.ok && planFile.headers.get('cache-control')?.includes('no-store'),'Grundriss wird nicht im HTTP-Cache gespeichert');
  const planId = (await api('/buildings/'+r2.buildingId+'/floor-plans',{body:{name:'Testflur',level:0,width:800,height:500,fileKey}})).json.id;
  const doors = walk.filter(a=>a.category==='fire_door');
  const positions = [[.1,.55],[.234,.45],[.635,.45],[.635,.67],[.234,.67]];
  for (const [i,a] of [walk[0],...doors].entries()) {
    check((await api('/assets/'+a.id+'/marker',{method:'PUT',body:{floorPlanId:planId,x:positions[i][0],y:positions[i][1]}})).status===200,'Marker setzen');
  }
  const planned = (await api('/smart/rounds?days=14')).json.find(r => r.buildingId === r2.buildingId);
  const plannedDoors = planned.assets.filter(a => a.category === 'fire_door');
  check(plannedDoors[1].id === doors[3].id, 'Plan führt zuerst zur näheren Tür gegenüber');
  const dupAsset = walk[1];
  check((await api('/defects', { body: { assetId: dupAsset.id, title: 'Dichtung fehlt oben', severity: 'medium', force: true } })).status === 200, 'offener Mangel für Duplikat');
  await m.goto(BASE + '/offline');
  await m.getByRole('combobox').first().selectOption({ label: prop.name });
  await m.waitForTimeout(600);
  await m.getByRole('combobox').nth(1).selectOption({ label: r2.buildingName });
  await m.getByRole('button', { name: 'Laden', exact: true }).click();
  await m.getByText(/Elemente gespeichert/).waitFor();
  // Elementliste einmal laden wie im Alltag nicht garantiert – „Erfassen“ muss ohne sie auskommen
  await mctx.setOffline(true);
  await m.waitForTimeout(300);
  await m.getByText('Kein Netz').first().waitFor();
  await m.getByRole('link', { name: 'Wartung starten' }).click();
  await m.getByRole('img',{name:'Testflur'}).waitFor();
  await m.getByRole('button',{name:'Station 2 · '+walk[1].code,exact:true}).click();
  check((await m.getByRole('link',{name:/^Prüfen · /}).getAttribute('href')).includes(walk[1].id),'Marker öffnet die richtige Station');
  check(await overflow(m)<=0,'Plan ohne horizontalen Überlauf');
  await m.getByLabel('Umfang der Wartung').selectOption('tueren');
  check((await m.getByRole('link',{name:/^Prüfen · /}).getAttribute('href')).includes('tueren=1'), 'Türfilter bleibt beim Einstieg erhalten');
  await shot(m,'m-offline-plan');
  await m.setViewportSize({width:1360,height:900});
  await shot(m,'desktop-plan');
  check(await overflow(m)<=0,'Plan am Desktop ohne Überlauf');
  await m.setViewportSize({width:390,height:844});
  await m.evaluate(()=>{window.print=()=>{
    const card=document.querySelector('.tour-paper');
    window.card=card.textContent;
    window.printCopy=card.cloneNode(true);
    window.printCopy.querySelectorAll('img').forEach(img=>{const c=document.createElement('canvas');c.width=800;c.height=500;c.getContext('2d').drawImage(card.querySelector('img'),0,0);img.src=c.toDataURL()});
  }});
  await m.getByRole('button',{name:'Laufkarte / PDF'}).click();
  await m.waitForFunction(()=>window.card);
  const text = await m.evaluate(()=>window.card);
  check(doors.every(a=>text.includes(a.code)) && !text.includes(walk[0].code), 'Laufkarte enthält nur Türen');
  await m.evaluate(()=>document.body.appendChild(window.printCopy));
  await m.pdf({path:OUT+'laufkarte.pdf',format:'A4',margin:{top:'14mm',bottom:'14mm',left:'14mm',right:'14mm'}});
  await m.evaluate(()=>window.printCopy.remove());
  await m.getByRole('link',{name:/^Prüfen · /}).click();
  await m.getByText('Bekannte Mängel prüfen',{exact:true}).first().waitFor();
  check(!await m.getByRole('button',{name:'Alle i. O.'}).count(),'Bekannte Mängel vor Sammelbestätigung klären');
  await m.getByRole('link',{name:'Zurück'}).click();
  await m.getByRole('button',{name:'Station wählen'}).click();
  await m.getByRole('button',{name:new RegExp('^2 .*'+plannedDoors[1].code)}).waitFor();
  // Für die Schalter eine Tür ohne offene Bestandsmängel auswählen.
  const cleanStation = plannedDoors.findIndex(a => a.id === doors[1].id) + 1;
  await m.getByRole('button',{name:new RegExp('^'+cleanStation+' .*'+doors[1].code)}).click();
  await m.getByRole('link',{name:'Prüfen · '+doors[1].code}).click();
  await m.getByRole('button',{name:'Alle i. O.'}).waitFor();
  const firstSwitch = m.getByRole('region',{name:'Mängelschalter'}).getByRole('switch').first();
  await firstSwitch.click();
  await shot(m,'m-offline-schalter',firstSwitch);
  check(await m.getByRole('button',{name:'Rest i. O.'}).isVisible(),'Mangel bleibt bei Restbestätigung erhalten');
  await firstSwitch.click();
  await m.getByRole('link',{name:'Zurück'}).click();
  await m.getByLabel('Umfang der Wartung').waitFor();
  check((await m.getByLabel('Umfang der Wartung').inputValue())==='tueren','Zurück zur gefilterten Tour');
  await m.getByRole('link',{name:'Offline-Modus',exact:true}).first().click();
  await m.getByRole('link', { name: 'Wartung starten' }).click();
  await m.getByRole('link',{name:/^Prüfen · /}).click();
  await m.waitForURL(/\/offline\/pruefen\/.+\?rundgang=/);
  const firstId = m.url().split('/offline/pruefen/')[1].split('?')[0];
  check(firstId === walk[0].id, `Rundgang beginnt mit dem ersten Element in Laufreihenfolge (${firstId} / ${walk[0].id})`);
  const banner = m.getByLabel('Offline-Rundgang');
  await banner.waitFor();
  check(/1 von \d+/.test(await banner.innerText()), `Position im Rundgang (${await banner.innerText()})`);

  const toggle = m.getByRole('region', { name: 'Mängelschalter' }).getByRole('switch').first();
  await toggle.click();
  check(await toggle.getAttribute('aria-checked') === 'true', 'Mangel aktiv');
  await toggle.click();
  check((await toggle.innerText()).includes('Offen'), 'Ausschalten lässt den Punkt offen');
  await m.getByRole('button', { name: 'Befund tippen' }).click();
  const voice = m.getByRole('region', { name: 'Befund eingeben' });
  check(await voice.getByRole('button', { name: 'Befund einsprechen' }).count() === 0, 'Kein Mikrofon');
  const cpLabel = await toggle.locator('span').first().innerText();
  await voice.getByRole('textbox',{name:'Befund'}).fill(`${cpLabel} – defekt, mittel`);
  await shot(m, 'm-offline-befund', voice);
  await voice.getByRole('button', { name: 'Übernehmen' }).click();
  await voice.getByText(/1 Mangel eingetragen.*Auf dem Gerät ausgewertet/).waitFor();
  check(await toggle.getAttribute('aria-checked') === 'true','Getippter Mangel einem Prüfpunkt zugeordnet');
  check((await overflow(m)) <= 0, 'kein Überlauf (Offline-Prüfung)');
  await shot(m, 'm-offline-befund-zugeordnet', voice);
  await m.getByRole('button', { name: 'Rest i. O.' }).click();
  await m.getByRole('button', { name: 'Speichern und weiter' }).click();
  await m.waitForURL((u) => !u.pathname.endsWith(firstId) && u.pathname.startsWith('/offline/pruefen/'));
  const secondId = m.url().split('/offline/pruefen/')[1].split('?')[0];
  check(secondId === walk[1].id, `automatisch weiter zum nächsten Element (${secondId} / ${walk[1].id})`);
  await m.getByLabel('Offline-Rundgang').getByText(/2 von \d+/).waitFor();
  check(!(await m.locator('[data-cp] [role=radiogroup] [aria-checked="true"]').count()), 'neues Formular ohne Antworten');

  step('Offline: Erfassen → Warteschlange');
  await m.getByRole('link', { name: 'Zurück' }).click();
  await m.getByRole('link',{name:'Offline-Modus',exact:true}).first().click();
  await m.waitForURL(/\/offline$/);
  await m.getByText('1 Prüfung noch nicht übertragen').waitFor();
  await m.setViewportSize({width:1360,height:900});
  await m.getByRole('complementary').getByRole('button', { name: 'Erfassen' }).click();
  await m.setViewportSize({width:390,height:844});
  const sheet = m.getByRole('dialog');
  await sheet.getByText('Befund von Hand eingeben', { exact: false }).waitFor();
  await sheet.getByLabel('Erfasster Text').fill(`Tür ${dupAsset.code} Dichtung fehlt oben. Hausmeister wegen E2E Offline Keller informieren.`);
  await shot(m, 'm-offline-erfassen', sheet);
  await sheet.getByRole('button', { name: 'Auswerten' }).click();
  await sheet.getByText('2 Einträge erkannt').waitFor();
  await sheet.getByRole('button', { name: 'Auf dem Gerät speichern' }).click();
  await sheet.getByText('Offline gespeichert – wird übertragen, sobald Netz da ist').waitFor();
  check((await overflow(m)) <= 0, 'kein Überlauf (Erfassen offline)');
  await shot(m, 'm-offline-erfasst', sheet);
  await sheet.getByRole('button', { name: 'Ansehen' }).click();
  const queue = m.getByRole('list', { name: 'Erfasst, noch nicht übertragen' });
  await queue.waitFor();
  check((await queue.getByRole('listitem').count()) === 2, 'zwei Einträge in der Warteschlange');
  check((await overflow(m)) <= 0, 'kein Überlauf (Offline-Seite)');
  await shot(m, 'm-offline-warteschlange', queue);

  step('Wieder online: übertragen, Duplikat bleibt zur Entscheidung');
  await mctx.setOffline(false);
  await m.evaluate(() => window.dispatchEvent(new Event('online')));
  await m.getByText('Alles übertragen').waitFor({ timeout: 15000 });
  await queue.getByText(/Ähnlicher Mangel ist bereits offen/).waitFor({ timeout: 15000 });
  // die Aufgabe wird nach dem Mangel gesendet – auf den Endzustand warten statt sofort zu zählen
  await m.waitForFunction(() => document.querySelectorAll('[aria-label="Erfasst, noch nicht übertragen"] li').length === 1, null, { timeout: 15000 }).catch(() => {});
  check((await queue.getByRole('listitem').count()) === 1, 'nur das Duplikat bleibt');
  const tasks = (await api('/tasks')).json;
  check(tasks.some((t) => /E2E Offline Keller/.test(t.title)), 'Aufgabe übertragen (API)');
  const insp = (await api(`/inspections?status=ready&q=${encodeURIComponent(walk[0].code)}`)).json;
  check(insp.some((i) => i.assetId === walk[0].id), 'Offline-Prüfung mit Mangel übertragen (API)');
  const pending = insp.find(i=>i.assetId === walk[0].id);
  check(pending && (await api('/inspections/'+pending.id)).json.defects.length>0, 'Mangel im übertragenen Entwurf erhalten');
  await shot(m, 'm-offline-duplikat', queue);
  await queue.getByRole('button', { name: 'Trotzdem anlegen' }).click();
  await queue.waitFor({ state: 'detached' });
  const defects = (await api('/defects?status=open')).json.filter((x) => x.assetId === dupAsset.id && /Dichtung fehlt oben/.test(x.title));
  check(defects.length === 2, `Duplikat nach Entscheidung angelegt (${defects.length})`);

  check(!errors.length, `keine Seitenfehler (${errors.join(' | ')})`);
  await browser.close();
  console.log(fail.length ? `FAILED ${fail.length}: ${fail.join('; ')}` : 'ALL CHECKS OK');
  if (fail.length) process.exitCode = 1;
})().catch((e) => {
  console.log('FAIL', e.stack);
  process.exit(1);
});
