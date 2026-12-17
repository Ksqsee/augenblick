// Lokale Demodaten. Menüzeilen müssen auch bei Textzoom vollständig lesbar bleiben.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const out = __dirname + '/.out/38-navigation/';
require('fs').mkdirSync(out, { recursive: true });
const base = process.env.BASE;
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ locale: 'de-DE' });
    page.setDefaultTimeout(7500);
    const role = (r, name) => page.getByRole(r, { name, exact: true });
    async function shot(n) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: out + n + '.png' });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Überlauf ' + n);
    }
    await page.goto(base + '/login');
    await page.getByLabel('E-Mail').fill('demo@example.com');
    await page.getByLabel('Passwort').fill(process.env.DEMO_PASSWORD);
    await role('button', 'Anmelden').click();
    await role('heading', 'Objekt wählen').waitFor();
    const url = await page.locator('[data-property]').first().getAttribute('href');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(base + '/elemente');
      await role('link', 'Excel/CSV importieren').waitFor();
      await role('combobox', 'Nach Status filtern').selectOption('never');
      assert.equal(new URL(page.url()).searchParams.get('status'), 'never');
      await shot('elemente-' + width);
      assert.equal(await role('combobox', 'Nach Status filtern').inputValue(), 'never');
      assert.equal(await page.getByText(/QR-Etiketten/).count(), 0);
      await page.goto(base + url + '?tab=uebersicht');
      await role('link', 'Wartung starten').waitFor();
      assert.equal(await page.getByText(/kritischer Mangel|kritische Mängel prüfen/i).count(), 0);
      await shot('objekt-' + width);
      await page.evaluate(() => (document.documentElement.style.fontSize = '150%'));
      await role('button', 'Weitere Aktionen zum Objekt').click();
      await role('menuitem', 'Gebäude hinzufügen').waitFor();
      await shot('menu-' + width);
      const rows = await page.getByRole('menuitem').evaluateAll((nodes) =>
        nodes.map((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          return { left, right, top, bottom, overflow: el.scrollHeight > el.clientHeight + 1 };
        }),
      );
      assert(rows.length > 1);
      rows.forEach((r, i) => {
        assert(!r.overflow && r.left >= 0 && r.right <= width && (!i || r.top >= rows[i - 1].bottom), JSON.stringify(rows));
      });
      await page.keyboard.press('Escape');
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
