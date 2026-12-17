// Nur lokale Demodaten. Objekt auswählen, manuell warten, unterschreiben, Bericht ablegen und wiederfinden.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const out = __dirname + '/.out/37-wartung/';
fs.mkdirSync(out, { recursive: true });
const base = process.env.BASE || 'http://localhost:5173';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
(async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 390, height: 844 }, locale: 'de-DE' });
    p.setDefaultTimeout(7500);
    p.on('pageerror', (e) => console.log(e.message));
    const shot = async (n) => {
      await p.waitForTimeout(500);
      await p.screenshot({ path: out + n + '.png' });
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Überlauf ' + n);
    };
    const role = (r, name) => p.getByRole(r, { name, exact: true });
    await p.goto(base + '/login');
    await shot('login');
    await p.getByLabel('E-Mail').fill('demo@example.com');
    await p.getByLabel('Passwort').fill(process.env.DEMO_PASSWORD);
    await role('button', 'Anmelden').click();
    await role('heading', 'Objekt wählen').waitFor();
    await shot('start');
    await p.setViewportSize({ width: 1360, height: 900 });
    await shot('auswahl');
    assert(await role('link', 'Berichte').evaluate((e) => e.clientHeight < 60));
    await role('button', 'Neues Objekt').click();
    await p.getByRole('dialog').waitFor();
    await shot('neu');
    await p.setViewportSize({ width: 360, height: 780 });
    await shot('neu-mobil');
    await role('button', 'Abbrechen').click();
    await p.setViewportSize({ width: 390, height: 844 });
    const prop = p.locator('[data-property]').first();
    const id = (await prop.getAttribute('href')).split('/').pop();
    await prop.click();
    const wait = p.getByRole('button', { name: /^Warten ·/ }).first();
    await wait.waitFor();
    await shot('objekt');
    await p.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await shot('zoom');
    await p.evaluate(() => (document.documentElement.style.fontSize = ''));
    await p.setViewportSize({ width: 1280, height: 900 });
    await shot('desktop');
    await p.setViewportSize({ width: 390, height: 844 });
    await wait.click();
    await p.getByRole('switch').first().waitFor();
    await shot('pruefen');
    await p.getByRole('switch').first().click();
    await shot('mangel');
    await p.getByRole('switch').first().click();
    await p.setViewportSize({ width: 1280, height: 900 });
    await shot('wartung');
    await p.setViewportSize({ width: 390, height: 844 });
    await p.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await shot('pruefen-zoom');
    await p.evaluate(() => (document.documentElement.style.fontSize = ''));
    for (const chip of await role('button', 'Weiterhin vorhanden').all()) await chip.click();
    const accept = p.getByRole('button', { name: /^(Alle|Rest) i\. O\./ });
    await accept.click();
    for (const button of await p.locator('[data-question]').getByRole('button', { name: 'Nein' }).all()) await button.click();
    const pad = p.getByLabel('Unterschrift zeichnen');
    await pad.scrollIntoViewIfNeeded();
    await p.waitForTimeout(600);
    const box = await pad.boundingBox();
    await p.mouse.move(box.x + 25, box.y + 55);
    await p.mouse.down();
    for (let i = 1; i <= 10; i++) await p.mouse.move(box.x + 25 + i * 20, box.y + (i % 2 ? 40 : 85), { steps: 3 });
    await p.mouse.up();
    await role('button', 'Abschließen').click();
    await p.waitForURL((u) => u.pathname === '/objekte/' + id && u.searchParams.has('fertig'));
    await shot('fertig');
    assert.equal(await role('button', 'Rückgängig').count(), 0);
    assert(
      await role('button', 'Bericht erstellen').evaluate((e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= innerHeight),
    );
    const download = p.waitForEvent('download');
    await role('button', 'Bericht erstellen').click();
    assert.match((await download).suggestedFilename(), /Objektbericht.*pdf/);
    await (await download).saveAs(out + 'Objektbericht.pdf');
    await p.waitForURL((u) => u.pathname === '/berichte' && u.searchParams.get('objekt') === id);
    await p.locator('a[download]').first().waitFor();
    await shot('berichte');
    await p.setViewportSize({ width: 1280, height: 900 });
    await role('link', 'Objekte').click();
    await role('link', 'Berichte').click();
    const saved = p.locator('a[download]').first();
    await shot('archiv');
    const file = await p.request.get(base + (await saved.getAttribute('href')));
    assert.equal((await file.body()).subarray(0, 4).toString(), '%PDF');
    assert.equal((await (await p.request.get(base + '/api/reports?offset=200')).json()).length, 0);
  } catch (e) {
    const p = b.contexts()[0].pages()[0];
    await p.screenshot({ path: out + 'error.png' });
    throw e;
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
