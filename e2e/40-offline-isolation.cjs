// Only the local Vite test server exposes the offline module.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const base = process.env.BASE;
assert(!process.env.PROD && ['localhost','127.0.0.1'].includes(new URL(base).hostname));

(async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    p.setDefaultTimeout(8000);
    async function login(email) {
      const r = await p.request.post(base+'/api/auth/login', {headers:{'x-pk':'1'},data:{email,password:process.env.DEMO_PASSWORD}});
      assert.equal(r.status(),200);
      await p.goto(base+'/objekte');
      await p.getByRole('heading',{name:'Objekt wählen'}).waitFor();
      await p.evaluate(async () => {window.off = await import('/src/offline.ts');});
    }
    await login('demo@example.com');
    const me=await (await p.request.get(base+'/api/account/me')).json();
    const wrong=await p.request.get(base+'/api/properties',{headers:{'x-pk-account':me.user.id+':other'}});
    assert.equal(wrong.status(),409);
    await p.context().setOffline(true);
    await p.evaluate(async () => {
      await window.off.saveDraft('sample','main',{notes:'Entwurf A'});
      const rows=Array.from({length:20},(_,i)=>({clientId:String(i),error:'local',assetId:'test'+i}));
      await Promise.all(rows.map(row=>window.off.enqueue(row)));
      await Promise.all(rows.slice(0,10).map(row=>window.off.removeFromOutbox(row.clientId)));
    });
    const read=()=>p.evaluate(async ()=>[(await window.off.getDraft('sample'))?.notes??null,(await window.off.getOutbox()).length]);
    assert.deepEqual(await read(),['Entwurf A',10]);
    await p.goto('about:blank');
    await p.context().setOffline(false);
    await login('pruefer@example.com');
    assert.deepEqual(await read(),[null,0]);
    await p.goto('about:blank');
    await login('demo@example.com');
    assert.deepEqual(await read(),['Entwurf A',10]);
  } finally { await b.close(); }
})().catch(err=>{console.error(err); process.exitCode=1;});
