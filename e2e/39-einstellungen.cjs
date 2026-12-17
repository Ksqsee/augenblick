// Navigation, Rollen und Katalog bei Textzoom auf lokaler Testinstanz.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const out = __dirname + '/.out/39-einstellungen/';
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
    await page.setViewportSize({width:1440,height:940});
    await page.goto(base+'/einstellungen');
    const main=role('navigation','Einstellungen');
    const sub=role('navigation','Unterbereiche');
    await main.waitFor();
    assert.equal(await main.getByRole('link').count(),7);
    for(const [parent, children] of [
      ['Mein Konto',['Benachrichtigungen']],
      ['Team & Berechtigungen',['Subunternehmer']],
      ['Erweiterte Einstellungen',['Aufgaben','Automatik']],
    ]){
      await main.getByText(parent,{exact:true}).click();
      for(const child of children){
        await sub.getByText(child,{exact:true}).click();
        await sub.locator('[aria-current]').filter({hasText:child}).waitFor();
        assert.equal(await main.locator('[aria-current]').innerText(),parent);
      }
    }
    await main.getByText('KI verbinden').click();
    assert.equal(await page.getByLabel('MCP-Adresse').inputValue(),base+'/api/mcp');
    await main.getByText('Produkt- und Mängelkatalog').click();
    await role('list','Mängel').getByRole('listitem').first().waitFor();
    for(const [width,zoom] of [[1440,100],[1220,125],[390,100],[390,150]]){
      await page.setViewportSize({width,height:960});
      await page.evaluate(z=>document.documentElement.style.fontSize=z+'%',zoom);
      await shot('katalog-'+width+'-'+zoom);
      const items=page.locator('.catalog-kinds button, .catalog-actions button, .settings-panel h1');
      assert.equal(await items.count(),7);
      assert(await items.evaluateAll(els=>els.every(el=>el.clientWidth+1>=el.scrollWidth && el.clientHeight+1>=el.scrollHeight && el.getBoundingClientRect().right<=innerWidth)));
    }
    await role('searchbox','Mängel durchsuchen').fill('zzzzxyz');
    await page.getByText('Nichts gefunden').first().waitFor();
    await role('tab','Produkte').click();
    assert.equal(await role('searchbox','Produkte durchsuchen').inputValue(),'');
    await page.route('**/api/account/me',async route=>{
      const response=await route.fetch();
      const me=await response.json();
      me.user.role='viewer';
      await route.fulfill({response,json:me});
    });
    await page.goto(base+'/einstellungen?tab=catalog');
    await role('heading','Mein Konto').waitFor();
    assert.equal(await page.locator('.settings-picker option').count(),3);
    assert.equal(await page.locator('.catalog-panel').count(),0);
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
