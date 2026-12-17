// Local integration test. Never run resets or change permissions on a deployed account.
const assert = require('node:assert/strict');
const { request } = require('playwright');
const { execFileSync } = require('node:child_process');
const base = process.env.BASE;
assert(!process.env.PROD && ['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const context = () => request.newContext({ baseURL: base + '/api/', extraHTTPHeaders: { 'x-pk': '1' } });

(async () => {
  const owner = await context();
  const member = await context();
  try {
    const password = process.env.DEMO_PASSWORD;
    const email = 'scope-test@example.com';
    assert.equal((await owner.post('auth/login', { data: { email: 'demo@example.com', password } })).status(), 200);
    const invite = await (await owner.post('account/members/invite', { data: { email, role: 'inspector' } })).json();
    assert.ok(invite.token);
    const pending = (await (await owner.get('account/members')).json()).invites.find(i => i.email === email);
    assert.ok(pending && !('token' in pending));
    const accept = () => member.post('auth/invite/' + invite.token, { data: { name: 'Scope Test', password } });
    assert.equal((await accept()).status(), 200);
    assert.ok(!(await accept()).ok());
    const me = async () => (await member.get('account/me')).json();
    const before = await me();
    const id = before.user.id;
    const buildings = await (await owner.get('buildings')).json();
    const scope = async building => {
      const result = await owner.put('account/members/' + id + '/access', {
        data: { scope: { buildingIds: [building.id], propertyIds: [] }, canCreate: false },
      });
      assert.equal(result.status(), 200);
    };
    await scope(buildings[0]);
    const first = await me();
    assert.notEqual(before.accessRevision, first.accessRevision);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const { key } = await (await member.post('files', { data: png, headers: { 'content-type': 'image/png' } })).json();
    assert.ok(key);
    const read = async () => (await member.get('files/' + key)).status();
    assert.equal(await read(), 200);
    assert.ok((await owner.post('buildings/' + buildings[0].id + '/floor-plans', {
      data: { name: 'Test', fileKey: key, width: 100, height: 100 },
    })).ok());
    assert.equal(await read(), 200);
    const report = await member.post('reports?kind=property&title=Test&fileName=test.pdf&propertyId=' + buildings[0].propertyId,
      { headers: { 'content-type': 'application/pdf' }, data: Buffer.from('%PDF-1.4') });
    const file = 'reports/' + (await report.json()).id + '/file';
    assert.equal((await member.get(file)).status(), 200);
    await scope(buildings.find(b => b.id !== buildings[0].id && b.propertyId === buildings[0].propertyId) ?? buildings[1]);
    assert.equal((await member.get(file)).status(), 404);
    assert.notEqual((await me()).accessRevision, first.accessRevision);
    assert.equal(await read(), 404);
    assert.equal((await member.get('properties', { headers: { 'x-pk-access': first.accessRevision } })).status(), 409);
    const reset = await (await owner.post('account/members/' + id + '/reset-link')).json();
    assert.ok(reset.token);
    const sql = 'SELECT (SELECT COUNT(*) FROM sessions WHERE length(id) != 64) + (SELECT COUNT(*) FROM invites WHERE length(token) != 64) + (SELECT COUNT(*) FROM password_resets WHERE length(token) != 64) AS unhashed';
    const rows = JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--json', '--command', sql], { encoding: 'utf8' }));
    assert.equal(rows[0].results[0].unhashed, 0);
    const change = () => owner.post('auth/reset/' + reset.token, { data: { password: password + 'new' } });
    assert.equal((await change()).status(), 200);
    assert.ok(!(await change()).ok());
    assert.equal((await member.get('account/me')).status(), 401);
    assert.equal((await member.post('auth/login', { data: { email, password: password + 'new' } })).status(), 200);
  } finally {
    await Promise.all([owner.dispose(), member.dispose()]);
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
