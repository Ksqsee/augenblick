// E2E 01-onboarding: Registrierung, erstes Objekt (ein Feld auf der leeren Objektliste, Gebäude still mit), Element per Satz und per
// Formular, Objekt nachträglich bearbeiten, Prüfung mit Mangel, Protokoll, mobile Ansicht
// Start über `npm run e2e` (lokale D1 mit Demodaten, Dev-Server auf BASE). Passwort aus DEMO_PASSWORD.
const { chromium } = require('playwright');
if (!process.env.DEMO_PASSWORD) throw new Error('DEMO_PASSWORD fehlt');
const BASE = process.env.BASE || 'http://localhost:5173';
const OUT = require('path').join(__dirname, '.out', '01-onboarding') + '/';
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1360, height: 860 }, locale: 'de-DE' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push('pageerror ' + e.message));
  p.on('console', m => m.type() === 'error' && errors.push('console ' + m.text()));
  const shot = n => p.screenshot({ path: OUT + n + '.png', fullPage: true });
  const email = `test${Date.now()}@example.com`;

  await p.goto(BASE + '/registrieren');
  await p.getByLabel('Unternehmen').fill('Muster Brandschutz GmbH');
  await p.getByLabel('Dein Name').fill('Erika Prüfer');
  await p.getByLabel('E-Mail').fill(email);
  await p.getByLabel('Passwort').fill('sicheres-passwort-1');
  await shot('01-register');
  await p.getByRole('button', { name: 'Kostenlos starten' }).click();
  await p.getByText('Wie heißt dein erstes Objekt?').waitFor();
  await shot('02-dashboard-empty');

  // Objekt: ein Feld auf der leeren Objektliste; danach „Elemente hinzufügen“ im Modus Elemente mit dem Objekt als Ort
  await p.getByLabel('Name des Objekts').fill('Grundschule Am Park');
  await p.getByRole('button', { name: 'Anlegen', exact: true }).click();
  await p.getByRole('button', { name: 'Elemente hinzufügen' }).click();
  const sheet = p.getByRole('dialog');
  await sheet.getByRole('tab', { name: 'Elemente', selected: true }).waitFor();
  await sheet.getByLabel('Erfasster Text').fill('Feuerschutztür Treppenhaus Nord von Hörmann T30');
  await sheet.getByRole('button', { name: '1 Element anlegen' }).click();
  await sheet.getByText('1 Element angelegt').waitFor();
  await sheet.getByRole('button', { name: 'Ansehen' }).click();
  await p.waitForURL(/\/objekte\//);
  // Adresse und Ansprechperson später unter Bearbeiten
  await p.getByRole('button', { name: 'Weitere Aktionen zum Objekt' }).click();
  await p.getByRole('menuitem', { name: 'Objekt bearbeiten' }).click();
  await p.getByLabel('Adresse').fill('Parkweg 3\n22041 Hamburg');
  await p.getByLabel('Ansprechperson').fill('Hausmeister Meier');
  await p.getByRole('button', { name: 'Speichern', exact: true }).click();
  // Plan v8 Z: Stammdaten stehen in der Übersicht, Elemente im eigenen Reiter
  await p.getByRole('tab', { name: /^Übersicht/ }).click();
  await p.getByText('Hausmeister Meier').waitFor();
  await p.getByRole('tab', { name: /^Elemente/ }).click();

  // Weitere Elemente per Formular (ein Gebäude: kein Gebäudefeld)
  const addAsset = async (cat, loc, extra) => {
    await p.getByRole('button', { name: 'Element', exact: true }).click();
    await p.getByRole('button', { name: new RegExp(cat) }).click();
    await p.getByLabel('Standort').fill(loc);
    if (extra) await extra();
    await p.getByRole('button', { name: 'Speichern', exact: true }).click();
    await p.waitForTimeout(600);
  };
  await addAsset('Feuerlöscher', 'Flur EG');
  await addAsset('Rauchwarnmelder', 'Klassenraum 1.04');
  await shot('03-property');

  // Prüfung
  // Plan v8 Z: Elemente als Tabelle – die ganze Zeile öffnet die Seitenleiste
  await p.getByRole('row', { name: /Treppenhaus Nord/ }).getByRole('button').first().click();
  await shot('04-drawer');
  await p.getByRole('button', { name: 'Prüfen' }).click();
  await p.waitForURL(/\/pruefung\//);
  // Prüfpunkte nach Gruppen eingeklappt: Gruppe öffnen, Mangel setzen, Rest mit einem Tipp
  // Tür (Plan v7): Prüfpunkte nach Bauteil – Gruppe „Dichtungen“, Punkt „Dichtungen (Rauch- und Brandschutz) …“
  await p.getByRole('button', { name: /^Dichtungen/ }).click();
  await p.locator('[data-cp="p16"]').getByRole('radio', { name: 'Mangel' }).click();
  await p.getByRole('button', { name: 'Alles andere in Ordnung' }).click();
  // Stammdaten der neuen Tür unbekannt: Rückfragen (Plan v6 A4, v7 Ausstattung) beantworten
  await p.getByRole('group', { name: 'Hat die Tür eine Feststellanlage?' }).getByRole('button', { name: 'Nein' }).click();
  await p.getByRole('group', { name: 'Ist die Tür ein- oder zweiflügelig?' }).getByRole('button', { name: '1-flügelig' }).click();
  for (const q of ['Hat die Tür ein Kartenschloss bzw. einen elektronischen Beschlag?', 'Hat die Tür eine Absenkdichtung?', 'Hat die Tür einen Türspion?'])
    await p.getByRole('group', { name: q }).getByRole('button', { name: 'Nein' }).click();
  await p.getByRole('radio', { name: 'Hoch' }).click();
  await p.getByPlaceholder('Beschreibung (optional)').fill('Dichtung oben 20 cm abgerissen');
  await p.getByRole('button', { name: /Weitere Angaben/ }).click();
  await p.getByRole('button', { name: 'Bänder geschmiert' }).click();
  await p.locator('canvas').scrollIntoViewIfNeeded(); await p.mouse.wheel(0, 200); await p.waitForTimeout(300); const c = await p.locator('canvas').boundingBox();
  await p.mouse.move(c.x + 30, c.y + 90); await p.mouse.down();
  await p.mouse.move(c.x + 120, c.y + 60, { steps: 8 }); await p.mouse.move(c.x + 220, c.y + 100, { steps: 8 }); await p.mouse.up();
  await p.waitForTimeout(1200);
  await shot('05-inspection');
  await p.getByRole('button', { name: 'Abschließen', exact: true }).click();
  await p.waitForURL(/\/druck\/protokoll\//);
  await p.getByText('Festgestellte Mängel').waitFor();
  await shot('06-protocol');

  // Plan v8: statt „Heute“ Kalender (Überfälliges, Fälliges) und Objektliste mit Ampel
  await p.goto(BASE + '/kalender');
  await p.getByRole('grid', { name: 'Monat' }).waitFor();
  await p.getByRole('navigation', { name: 'Liegenschaften' }).getByText('Grundschule Am Park').waitFor();
  await shot('07-dashboard');
  await p.goto(BASE + '/maengel');
  await p.getByText('Dichtungen (Rauch-').first().waitFor();
  // schwerer Mangel (Hoch) → Aufgabe wurde automatisch angelegt
  await p.getByText('mit Aufgabe', { exact: true }).first().waitFor();
  await shot('08-defects');
  await p.goto(BASE + '/elemente'); await p.waitForTimeout(800); await shot('09-assets');
  await p.goto(BASE + '/pruefungen?tab=never'); await p.waitForTimeout(800); await shot('10-inspections');
  await p.goto(BASE + '/aufgaben'); await p.waitForTimeout(800); await shot('11-tasks');
  await p.goto(BASE + '/berichte'); await p.waitForTimeout(500); await shot('12-reports');
  await p.goto(BASE + '/druck/etiketten'); await p.waitForTimeout(1200); await shot('13-labels');
  await p.goto(BASE + '/druck/compliance'); await p.waitForTimeout(800); await shot('14-compliance');
  await p.goto(BASE + '/team'); await p.getByRole('button', { name: 'Einladen' }).click();
  await p.getByLabel('E-Mail').fill('kollege@example.com');
  await p.getByRole('button', { name: 'Einladung erstellen' }).click();
  await p.getByText('nur hier sichtbar und einmal verwendbar').waitFor();
  await shot('15-invite');
  await p.goto(BASE + '/einstellungen'); await p.getByRole('link', { name: 'Prüfvorlagen' }).click(); await p.getByText('Tür', { exact: true }).first().click(); await p.waitForTimeout(300); await shot('16-templates');

  // Mobile
  const m = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
  const mp = await m.newPage();
  await mp.goto(BASE + '/'); await mp.getByRole('list', { name: 'Objekte' }).getByText('Grundschule Am Park').waitFor(); await mp.screenshot({ path: OUT + 'm1-dashboard.png', fullPage: true });
  await mp.goto(BASE + '/elemente'); await mp.waitForTimeout(800);
  await mp.getByText('Flur EG').first().click(); await mp.getByRole('button', { name: 'Prüfen' }).click(); await mp.waitForURL(/\/pruefung\//);
  await mp.locator('[data-group] > button').first().click();
  await mp.getByRole('radio', { name: 'In Ordnung' }).nth(0).click(); await mp.getByRole('radio', { name: 'In Ordnung' }).nth(1).click();
  await mp.waitForTimeout(500); await mp.screenshot({ path: OUT + 'm2-inspection.png' });
  await mp.goto(BASE + '/scan'); await mp.waitForURL(BASE + '/objekte');

  console.log(errors.length ? 'ERRORS\n' + errors.join('\n') : 'OK no errors');
  if (errors.length) process.exitCode = 1;
  await b.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
