const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = process.env.BASE;
assert(!process.env.PROD && ['localhost', '127.0.0.1'].includes(new URL(base).hostname));

(async () => {
  const b = await chromium.launch();
  try {
    const ctx = await b.newContext();
    const res = await ctx.request.post(base + '/api/auth/login', {
      headers: { 'x-pk': '1' }, data: { email: 'demo@example.com', password: process.env.DEMO_PASSWORD },
    });
    assert.equal(res.status(), 200);
    let sends = 0;
    await ctx.route('**/api/inspections/offline', async route => {
      sends++;
      await new Promise(resolve => setTimeout(resolve, 300));
      await route.fulfill({ json: { ok: true } });
    });
    const pages = await Promise.all([ctx.newPage(), ctx.newPage()]);
    await Promise.all(pages.map(async page => {
      await page.goto(base + '/objekte');
      await page.getByRole('heading', { name: 'Objekt wählen' }).waitFor();
      await page.evaluate(async () => { window.off = await import('/src/offline.ts'); });
    }));
    // A user-triggered retry runs even for a previously failed entry.
    await pages[0].evaluate(() => window.off.enqueue({
      assetId: 'fixture', clientId: 'two-tabs', draft: { defects: [] }, error: 'retry',
    }));
    const results = await Promise.all(pages.map(p => p.evaluate(() => window.off.syncOutbox())));
    assert.equal(results[0].sent + results[1].sent, 1);
    assert.equal(sends, 1);
    for (const p of pages) assert.deepEqual(await p.evaluate(() => window.off.getOutbox()), []);
  } finally { await b.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
