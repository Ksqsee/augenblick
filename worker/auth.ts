import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { isCustomKindKey, ROLES } from '../shared/catalog';
import { deviceLabel } from '../shared/device';
import { DOC_LANGUAGES, type DocLanguage, isValidTimeZone } from '../shared/i18n';
import { LEGAL_DOCS } from '../shared/legal';
import { seedCatalogStatements } from './catalog';
import { notifyTenant } from './notify';
import { assertNotThrottled, clearFailures, clientIp, recordFailure } from './throttle';
import {
  type AppEnv,
  type Ctx,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  hashPassword,
  id,
  logActivity,
  now,
  parseJson,
  requireSession,
  sha256Hex, accessRevision,
  API_KEY_PREFIX,
  requireRole,
  token,
  verifyPassword,
} from './lib';

const password = z.string().min(10, 'Passwort braucht mindestens 10 Zeichen').max(200);

async function startSession(c: Ctx, userId: string, tenantId: string) {
  const sid = token();
  await c.env.DB.prepare('INSERT INTO sessions (id, user_id, tenant_id, expires_at, created_at, last_seen_at, user_agent) VALUES (?,?,?,?,?,?,?)')
    .bind(await sha256Hex(sid), userId, tenantId, now() + SESSION_TTL_MS, now(), now(), (c.req.header('user-agent') ?? '').slice(0, 300))
    .run();
  setCookie(c, SESSION_COOKIE, sid, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export const auth = new Hono<AppEnv>();

/** Einladungslinks gelten 14 Tage. */
const INVITE_TTL_MS = 14 * 86_400_000;

// Vergleichshash für nicht vorhandene Konten (gleiche Rechenzeit wie ein echter Login)
const DUMMY_HASH = 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

async function invalidToken(c: Ctx, message: string): Promise<never> {
  await recordFailure(c, 'token-ip', clientIp(c));
  throw new HTTPException(404, { message });
}

function requireLocalSetup(c: Ctx) {
  if (!import.meta.env.DEV || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(c.req.url).hostname)) {
    throw new HTTPException(403, { message: 'Zugang nur mit Einladung.' });
  }
}

// Only local Vite fixtures bootstrap tenants. Production uses /invite/:token.
auth.post('/register', async (c) => {
  requireLocalSetup(c);
  const body = z
    .object({ company: z.string().trim().min(2).max(120), name: z.string().trim().min(2).max(120), email: z.string().trim().email(), password })
    .parse(await c.req.json());
  await assertNotThrottled(c, 'register-ip', clientIp(c));
  await recordFailure(c, 'register-ip', clientIp(c)); // zählt jede Registrierung
  const exists = await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(body.email).first();
  if (exists) throw new HTTPException(409, { message: 'Diese E-Mail ist bereits registriert' });
  const t = now();
  const tenantId = id();
  const userId = id();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?,?,?)').bind(tenantId, body.company, t),
    c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?)').bind(
      userId,
      body.email,
      body.name,
      await hashPassword(body.password),
      t,
    ),
    c.env.DB.prepare('INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?,?,?,?)').bind(tenantId, userId, 'owner', t),
    // Grundausstattung des Katalogs (Begriffe, typische Mängel)
    ...seedCatalogStatements(c.env.DB, tenantId, t),
    // Die Registrierung gilt als Zustimmung zu den aktuellen Rechtstexten (Hinweis im Formular)
    ...LEGAL_DOCS.map((d) =>
      c.env.DB.prepare('INSERT INTO legal_acks (id, user_id, doc, version, accepted_at, user_agent) VALUES (?,?,?,?,?,?)').bind(
        id(),
        userId,
        d.key,
        d.version,
        t,
        (c.req.header('user-agent') ?? '').slice(0, 200),
      ),
    ),
  ]);
  await startSession(c, userId, tenantId);
  return c.json({ ok: true });
});

auth.post('/login', async (c) => {
  const body = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) }).parse(await c.req.json());
  const ip = clientIp(c);
  await assertNotThrottled(c, 'login-ip', ip);
  await assertNotThrottled(c, 'login-user', body.email);
  const user = await c.env.DB.prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .bind(body.email)
    .first<{ id: string; password_hash: string }>();
  // Auch ohne Konto einen Hash prüfen, damit die Antwortzeit nicht verrät, ob die E-Mail existiert
  const ok = await verifyPassword(body.password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    if (user) await logLogin(c, user.id, false);
    await Promise.all([recordFailure(c, 'login-ip', ip), recordFailure(c, 'login-user', body.email)]);
    throw new HTTPException(401, { message: 'E-Mail oder Passwort falsch' });
  }
  await clearFailures(c, 'login-user', body.email);
  const m = await c.env.DB.prepare('SELECT tenant_id FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1')
    .bind(user.id)
    .first<{ tenant_id: string }>();
  if (!m) throw new HTTPException(403, { message: 'Kein Workspace zugeordnet' });
  await startSession(c, user.id, m.tenant_id);
  await checkDevice(c, user.id, m.tenant_id);
  await logLogin(c, user.id, true);
  return c.json({ ok: true });
});

/** Anmeldeverlauf: Gerät (User-Agent) und Land, keine IP-Adresse. */
async function logLogin(c: Ctx, userId: string, success: boolean) {
  const country = (c.req.raw as Request & { cf?: { country?: string } }).cf?.country ?? '';
  await c.env.DB.prepare('INSERT INTO login_events (id, user_id, at, success, user_agent, country) VALUES (?,?,?,?,?,?)')
    .bind(id(), userId, now(), success ? 1 : 0, (c.req.header('user-agent') ?? '').slice(0, 300), country)
    .run();
}

const DEVICE_COOKIE = 'pk_device';

/** Merkt sich Geräte per Cookie; meldet sich jemand von einem unbekannten Gerät an, gibt es einen Hinweis. */
async function checkDevice(c: Ctx, userId: string, tenantId: string) {
  let did = getCookie(c, DEVICE_COOKIE) ?? '';
  const row = await c.env.DB.prepare('SELECT known_devices FROM users WHERE id = ?').bind(userId).first<{ known_devices: string }>();
  const known = parseJson<string[]>(row?.known_devices, []);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(did)) did = token();
  setCookie(c, DEVICE_COOKIE, did, { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: 400 * 86_400 });
  if (known.includes(did)) return;
  await c.env.DB.prepare('UPDATE users SET known_devices = ? WHERE id = ?').bind(JSON.stringify([did, ...known].slice(0, 20)), userId).run();
  if (!known.length) return; // allererste Anmeldung – kein Hinweis
  const ua = c.req.header('user-agent') ?? '';
  const tz = (await c.env.DB.prepare('SELECT timezone FROM tenants WHERE id = ?').bind(tenantId).first<string>('timezone')) ?? 'Europe/Berlin';
  const when = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: isValidTimeZone(tz) ? tz : 'Europe/Berlin' }).format(now());
  const country = (c.req.raw as Request & { cf?: { country?: string } }).cf?.country;
  await notifyTenant(
    c.env,
    tenantId,
    {
      userIds: [userId],
      type: 'account_security',
      title: 'Anmeldung von einem neuen Gerät',
      body: `${deviceLabel(ua)}${country ? ` · ${country}` : ''} · ${when}. Warst du das nicht? Unter Einstellungen → Mein Konto die Sitzung beenden und das Passwort ändern lassen.`,
      link: '/einstellungen?tab=profile',
    },
    c.executionCtx,
  );
}

auth.post('/logout', async (c) => {
  const sid = getCookie(c, SESSION_COOKIE);
  if (sid) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(sid)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

/** Passwort über einen vom Admin erzeugten Link neu setzen. */
auth.get('/reset/:token', async (c) => {
  await assertNotThrottled(c, 'token-ip', clientIp(c));
  const r = await c.env.DB.prepare(
    'SELECT u.email, u.name FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE pr.token = ? AND pr.used_at IS NULL AND pr.expires_at > ?',
  )
    .bind(await sha256Hex(c.req.param('token')), now())
    .first();
  if (!r) await invalidToken(c, 'Link ungültig oder abgelaufen');
  return c.json(r);
});

auth.post('/reset/:token', async (c) => {
  const { password: pw } = z.object({ password }).parse(await c.req.json());
  await assertNotThrottled(c, 'token-ip', clientIp(c));
  const r = await c.env.DB.prepare('SELECT user_id FROM password_resets WHERE token = ? AND used_at IS NULL AND expires_at > ?')
    .bind(await sha256Hex(c.req.param('token')), now())
    .first<{ user_id: string }>();
  if (!r) return invalidToken(c, 'Link ungültig oder abgelaufen');
  const passwordHash = await hashPassword(pw);
  // The random receipt ties every follow-up statement to this single successful claim.
  const receipt = await sha256Hex(token());
  const claimed = 'EXISTS (SELECT 1 FROM password_resets WHERE token = ? AND user_id = ?)';
  const [changed] = await c.env.DB.batch([
    c.env.DB.prepare('UPDATE password_resets SET used_at = ?, token = ? WHERE token = ? AND used_at IS NULL AND expires_at > ?')
      .bind(now(), receipt, await sha256Hex(c.req.param('token')), now()),
    c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND ' + claimed).bind(passwordHash, r.user_id, receipt, r.user_id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND ' + claimed).bind(r.user_id, receipt, r.user_id),
    c.env.DB.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL AND ' + claimed).bind(r.user_id, receipt, r.user_id),
  ]);
  if (!changed.meta.changes) return invalidToken(c, 'Link ungültig oder abgelaufen');
  return c.json({ ok: true });
});

auth.get('/legal', (c) => c.json(LEGAL_DOCS));

auth.get('/invite/:token', async (c) => {
  await assertNotThrottled(c, 'token-ip', clientIp(c));
  const inv = await c.env.DB.prepare(
    `SELECT i.email, i.role, t.name AS company FROM invites i JOIN tenants t ON t.id = i.tenant_id
      WHERE i.token = ? AND i.accepted_at IS NULL AND i.created_at > ?`,
  )
    .bind(await sha256Hex(c.req.param('token')), now() - INVITE_TTL_MS)
    .first();
  if (!inv) return invalidToken(c, 'Einladung ungültig, abgelaufen oder bereits verwendet');
  const known = await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(inv.email).first();
  return c.json({ ...inv, existingUser: !!known });
});

auth.post('/invite/:token', async (c) => {
  await assertNotThrottled(c, 'token-ip', clientIp(c));
  const inv = await c.env.DB.prepare('SELECT id, tenant_id, email, role FROM invites WHERE token = ? AND accepted_at IS NULL AND created_at > ?')
    .bind(await sha256Hex(c.req.param('token')), now() - INVITE_TTL_MS)
    .first<{ id: string; tenant_id: string; email: string; role: string }>();
  if (!inv) return invalidToken(c, 'Einladung ungültig, abgelaufen oder bereits verwendet');
  const body = z.object({ name: z.string().trim().min(2).max(120).optional(), password }).parse(await c.req.json());
  const t = now();
  let user = await c.env.DB.prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .bind(inv.email)
    .first<{ id: string; password_hash: string }>();
  const isNew = !user;
  if (user) {
    await assertNotThrottled(c, 'password-user', inv.email);
    if (!(await verifyPassword(body.password, user.password_hash))) {
      await recordFailure(c, 'password-user', inv.email);
      throw new HTTPException(401, { message: 'Passwort falsch' });
    }
  } else {
    if (!body.name) throw new HTTPException(400, { message: 'Name fehlt' });
    user = { id: id(), password_hash: await hashPassword(body.password) };
  }
  const receipt = await sha256Hex(token());
  const claimed = 'EXISTS (SELECT 1 FROM invites WHERE id = ? AND token = ?)';
  const [accepted] = await c.env.DB.batch([
    c.env.DB.prepare('UPDATE invites SET accepted_at = ?, token = ? WHERE id = ? AND accepted_at IS NULL AND created_at > ?')
      .bind(t, receipt, inv.id, now() - INVITE_TTL_MS),
    ...(isNew ? [c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, created_at) SELECT ?,?,?,?,? WHERE ' + claimed)
      .bind(user.id, inv.email, body.name!, user.password_hash, t, inv.id, receipt)] : []),
    c.env.DB.prepare('INSERT OR IGNORE INTO memberships (tenant_id, user_id, role, created_at) SELECT ?,?,?,? WHERE ' + claimed)
      .bind(inv.tenant_id, user.id, inv.role, t, inv.id, receipt),
  ]);
  if (!accepted.meta.changes) return invalidToken(c, 'Einladung ungültig oder bereits verwendet');
  const who = await c.env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(user.id).first<string>('name');
  await notifyTenant(c.env, inv.tenant_id, { roles: ['owner', 'admin'], type: 'member_joined', title: `${who} ist dem Team beigetreten`, link: '/einstellungen/team' }, c.executionCtx);
  await startSession(c, user.id, inv.tenant_id);
  return c.json({ ok: true });
});

// --- angemeldet ---
export const account = new Hono<AppEnv>();
account.use('*', requireSession);
// „Zuletzt aktiv“ höchstens alle 5 Minuten aktualisieren
account.use('*', async (c, next) => {
  await next();
  const u = c.get('user');
  if (u) c.executionCtx.waitUntil(c.env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ? AND COALESCE(last_seen_at, 0) < ?').bind(now(), u.sessionId, now() - 300_000).run());
});

account.get('/me', async (c) => {
  const u = c.get('user');
  const tenant = await c.env.DB.prepare(
    `SELECT id, name, logo_key AS logoKey, address, phone, email, website, pdf_pattern AS pdfPattern, archive_after_months AS archiveAfterMonths,
            language, timezone AS timeZone, reminder_days AS reminderDays, inspection_kinds AS inspectionKinds, auto_tasks AS autoTasks,
            adapt_intervals_mode AS adaptIntervalsMode
       FROM tenants WHERE id = ?`,
  )
    .bind(u.tenantId)
    .first<Record<string, unknown>>();
  if (tenant) {
    tenant.inspectionKinds = parseJson(tenant.inspectionKinds as string, []);
    tenant.autoTasks = !!tenant.autoTasks;
  }
  const acks = (await c.env.DB.prepare('SELECT doc, version FROM legal_acks WHERE user_id = ?').bind(u.userId).all<{ doc: string; version: string }>()).results;
  const pendingLegal = LEGAL_DOCS.filter((d) => !acks.some((a) => a.doc === d.key && a.version === d.version)).map((d) => d.key);
  const workspaces = await c.env.DB.prepare(
    'SELECT t.id, t.name, m.role FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? ORDER BY t.name',
  )
    .bind(u.userId)
    .all();
  return c.json({
    user: { id: u.userId, name: u.name, email: u.email, role: u.role, scoped: !!u.scope, canCreate: u.canCreate !== false },
    tenant,
    accessRevision: await accessRevision(u),
    workspaces: workspaces.results,
    pendingLegal,
  });
});

account.post('/switch', async (c) => {
  const { tenantId } = z.object({ tenantId: z.string() }).parse(await c.req.json());
  const u = c.get('user');
  const m = await c.env.DB.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND tenant_id = ?').bind(u.userId, tenantId).first();
  if (!m) throw new HTTPException(403, { message: 'Kein Zugriff' });
  await c.env.DB.prepare('UPDATE sessions SET tenant_id = ? WHERE id = ?').bind(tenantId, u.sessionId).run();
  return c.json({ ok: true });
});

account.patch('/profile', async (c) => {
  const body = z
    .object({ name: z.string().trim().min(2).max(120).optional(), currentPassword: z.string().optional(), newPassword: password.optional() })
    .parse(await c.req.json());
  const u = c.get('user');
  if (body.name) await c.env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(body.name, u.userId).run();
  if (body.newPassword) {
    const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.userId).first<{ password_hash: string }>();
    await assertNotThrottled(c, 'password-user', u.userId);
    if (!row || !(await verifyPassword(body.currentPassword ?? '', row.password_hash))) {
      await recordFailure(c, 'password-user', u.userId);
      throw new HTTPException(401, { message: 'Aktuelles Passwort falsch' });
    }
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(body.newPassword), u.userId),
      c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(u.userId, u.sessionId),
    ]);
  }
  return c.json({ ok: true });
});

account.patch('/company', async (c) => {
  requireRole(c, 'admin');
  const b = z
    .object({
      name: z.string().trim().min(2).max(120),
      address: z.string().trim().max(400).default(''),
      phone: z.string().trim().max(60).default(''),
      email: z.union([z.literal(''), z.string().trim().email()]).default(''),
      website: z.string().trim().max(200).default(''),
      logoKey: z.string().max(200).nullable().optional(),
      pdfPattern: z.string().trim().min(3).max(120).optional(),
      archiveAfterMonths: z.number().int().min(6).max(240).nullable().optional(),
      language: z.enum(Object.keys(DOC_LANGUAGES) as [DocLanguage]).optional(),
      timeZone: z.string().max(60).refine(isValidTimeZone, 'Unbekannte Zeitzone').optional(),
      reminderDays: z.number().int().min(1).max(365).nullable().optional(),
      autoTasks: z.boolean().optional(),
      adaptIntervalsMode: z.enum(['off', 'suggest', 'auto']).optional(),
      inspectionKinds: z
        .array(z.object({ key: z.string().max(40).optional(), label: z.string().trim().min(2).max(60) }))
        .max(30)
        .optional(),
    })
    .parse(await c.req.json());
  const t = c.get('user').tenantId;
  // Eigene Prüfungsarten: bestehende Schlüssel bleiben (Historie), neue bekommen einen Schlüssel „k_…“
  const kinds = b.inspectionKinds?.map((k) => ({ key: k.key && isCustomKindKey(k.key) ? k.key : `k_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, label: k.label }));
  if (b.logoKey && !b.logoKey.startsWith(`${t}/`)) throw new HTTPException(400, { message: 'Ungültige Datei' });
  await c.env.DB.prepare(
    `UPDATE tenants SET name = ?, address = ?, phone = ?, email = ?, website = ?,
            logo_key = CASE WHEN ? THEN ? ELSE logo_key END,
            pdf_pattern = COALESCE(?, pdf_pattern),
            archive_after_months = CASE WHEN ? THEN ? ELSE archive_after_months END,
            language = COALESCE(?, language), timezone = COALESCE(?, timezone),
            reminder_days = CASE WHEN ? THEN ? ELSE reminder_days END,
            inspection_kinds = COALESCE(?, inspection_kinds),
            auto_tasks = COALESCE(?, auto_tasks),
            adapt_intervals_mode = COALESCE(?, adapt_intervals_mode)
      WHERE id = ?`,
  )
    .bind(b.name, b.address, b.phone, b.email, b.website, b.logoKey !== undefined ? 1 : 0, b.logoKey ?? null, b.pdfPattern ?? null,
      b.archiveAfterMonths !== undefined ? 1 : 0, b.archiveAfterMonths ?? null, b.language ?? null, b.timeZone ?? null,
      b.reminderDays !== undefined ? 1 : 0, b.reminderDays ?? null, kinds ? JSON.stringify(kinds) : null, b.autoTasks === undefined ? null : b.autoTasks ? 1 : 0,
      b.adaptIntervalsMode ?? null, t)
    .run();
  // Schalter „Aufgaben für schwere Mängel“ = Stufe der Autopilot-Regel assign_defect_tasks (aus → vorschlagen)
  if (b.autoTasks !== undefined) {
    await c.env.DB.prepare(
      `UPDATE automation_settings SET mode = CASE WHEN ?1 THEN 'auto' WHEN mode = 'auto' THEN 'suggest' ELSE mode END, updated_at = ?2, updated_by = ?3
        WHERE tenant_id = ?4 AND key = 'assign_defect_tasks'`,
    )
      .bind(b.autoTasks ? 1 : 0, now(), c.get('user').userId, t)
      .run();
  }
  await logActivity(c, 'update', 'tenant', null, 'Firmenprofil geändert');
  return c.json({ ok: true });
});

/** Weiteren Workspace anlegen (eigene Firma/Mandant). */
account.post('/workspaces', async (c) => {
  requireLocalSetup(c);
  const { name } = z.object({ name: z.string().trim().min(2).max(120) }).parse(await c.req.json());
  const u = c.get('user');
  const tenantId = id();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?,?,?)').bind(tenantId, name, now()),
    c.env.DB.prepare('INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?,?,?,?)').bind(tenantId, u.userId, 'owner', now()),
    c.env.DB.prepare('UPDATE sessions SET tenant_id = ? WHERE id = ?').bind(tenantId, u.sessionId),
    ...seedCatalogStatements(c.env.DB, tenantId),
  ]);
  return c.json({ id: tenantId });
});

// ---------- Sitzungen ----------
account.get('/sessions', async (c) => {
  const u = c.get('user');
  const rows = await c.env.DB.prepare(
    `SELECT id, created_at AS createdAt, last_seen_at AS lastSeenAt, user_agent AS userAgent, expires_at AS expiresAt
       FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_seen_at, created_at) DESC`,
  )
    .bind(u.userId, now())
    .all<{ id: string }>();
  // Sitzungs-IDs sind Geheimnisse: nur gekürzt ausliefern
  return c.json(rows.results.map((r) => ({ ...r, id: r.id.slice(0, 12), current: r.id === u.sessionId })));
});

account.delete('/sessions/:prefix', async (c) => {
  const u = c.get('user');
  const p = c.req.param('prefix');
  if (p === 'others') {
    await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(u.userId, u.sessionId).run();
  } else {
    if (p.length !== 12) throw new HTTPException(400, { message: 'Ungültige Sitzung' });
    await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(id, 1, 12) = ?').bind(u.userId, p).run();
  }
  return c.json({ ok: true });
});

// ---------- Rechtstexte ----------
account.post('/legal/accept', async (c) => {
  const { docs } = z.object({ docs: z.array(z.string()).min(1) }).parse(await c.req.json());
  const u = c.get('user');
  const ua = (c.req.header('user-agent') ?? '').slice(0, 300);
  const stmts = LEGAL_DOCS.filter((d) => docs.includes(d.key)).map((d) =>
    c.env.DB.prepare('INSERT INTO legal_acks (id, user_id, doc, version, accepted_at, user_agent) VALUES (?,?,?,?,?,?)').bind(id(), u.userId, d.key, d.version, now(), ua),
  );
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

account.get('/legal/history', async (c) => {
  const rows = await c.env.DB.prepare('SELECT doc, version, accepted_at AS acceptedAt, user_agent AS userAgent FROM legal_acks WHERE user_id = ? ORDER BY accepted_at DESC')
    .bind(c.get('user').userId)
    .all();
  return c.json(rows.results);
});

// ---------- DSGVO ----------
account.get('/export', async (c) => {
  const u = c.get('user');
  const q = (sql: string, ...args: unknown[]) => c.env.DB.prepare(sql).bind(...args).all().then((r) => r.results);
  const data = {
    exportedAt: new Date().toISOString(),
    user: await c.env.DB.prepare('SELECT id, email, name, created_at FROM users WHERE id = ?').bind(u.userId).first(),
    memberships: await q('SELECT m.tenant_id, t.name AS tenant, m.role, m.created_at FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ?', u.userId),
    sessions: await q('SELECT created_at, last_seen_at, user_agent, expires_at FROM sessions WHERE user_id = ?', u.userId),
    logins: await q('SELECT at, success, user_agent, country FROM login_events WHERE user_id = ?', u.userId),
    legalAcknowledgments: await q('SELECT doc, version, accepted_at, user_agent FROM legal_acks WHERE user_id = ?', u.userId),
    activity: await q('SELECT tenant_id, action, entity, summary, created_at FROM activity WHERE user_id = ? ORDER BY created_at', u.userId),
    inspections: await q('SELECT id, tenant_id, asset_id, status, result, inspected_at FROM inspections WHERE inspector_id = ?', u.userId),
    taskComments: await q('SELECT task_id, body, created_at FROM task_comments WHERE user_id = ?', u.userId),
    notifications: await q('SELECT type, title, body, created_at, read_at FROM notifications WHERE user_id = ?', u.userId),
  };
  return new Response(JSON.stringify(data, null, 2), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="meine-daten.json"' },
  });
});

/** Eigenes Konto löschen: personenbezogene Daten werden entfernt, Prüfnachweise bleiben (anonymisiert). */
account.post('/delete', async (c) => {
  const { password: pw } = z.object({ password: z.string().min(1) }).parse(await c.req.json());
  const u = c.get('user');
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(u.userId).first<{ password_hash: string }>();
  await assertNotThrottled(c, 'password-user', u.userId);
  if (!row || !(await verifyPassword(pw, row.password_hash))) {
    await recordFailure(c, 'password-user', u.userId);
    throw new HTTPException(401, { message: 'Passwort falsch' });
  }
  const soleOwner = await c.env.DB.prepare(
    `SELECT t.name FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ?1 AND m.role = 'owner'
       AND NOT EXISTS (SELECT 1 FROM memberships o WHERE o.tenant_id = m.tenant_id AND o.role = 'owner' AND o.user_id != ?1)
       AND EXISTS (SELECT 1 FROM memberships o WHERE o.tenant_id = m.tenant_id AND o.user_id != ?1)`,
  )
    .bind(u.userId)
    .first<{ name: string }>();
  if (soleOwner) throw new HTTPException(409, { message: `Du bist alleinige/r Inhaber/in von „${soleOwner.name}“. Übertrage zuerst die Inhaberschaft.` });
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM notifications WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM login_events WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM memberships WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM member_credentials WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('DELETE FROM task_watchers WHERE user_id = ?').bind(u.userId),
    c.env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE created_by = ? AND revoked_at IS NULL').bind(now(), u.userId),
    c.env.DB.prepare('UPDATE tasks SET assignee_id = NULL WHERE assignee_id = ?').bind(u.userId),
    c.env.DB.prepare("UPDATE task_comments SET author_name = 'Gelöschte Person', user_id = NULL WHERE user_id = ?").bind(u.userId),
    c.env.DB.prepare("UPDATE users SET name = 'Gelöschte Person', email = ?, password_hash = '', known_devices = '[]' WHERE id = ?").bind(`geloescht-${u.userId}@invalid`, u.userId),
    c.env.DB.prepare("UPDATE legal_acks SET user_agent = '' WHERE user_id = ?").bind(u.userId),
  ]);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

account.get('/members', async (c) => {
  const u = c.get('user');
  const members = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.email, m.role, m.created_at AS joinedAt, m.scope, m.can_create AS canCreate,
            m.fire_officer AS fireOfficer, m.fire_officer_qualification AS fireOfficerQualification
       FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = ? ORDER BY u.name`,
  )
    .bind(u.tenantId)
    .all<Record<string, unknown>>();
  const admin = RANKED(u.role);
  for (const m of members.results) {
    // Zugriffsbereiche anderer Mitglieder sehen nur Admins
    m.scope = admin || m.id === u.userId ? parseJson(m.scope as string, null) : null;
    m.canCreate = !!m.canCreate;
    m.fireOfficer = !!m.fireOfficer;
  }
  const invites = await c.env.DB.prepare(
    'SELECT id, email, role, created_at AS createdAt FROM invites WHERE tenant_id = ? AND accepted_at IS NULL ORDER BY created_at DESC',
  )
    .bind(u.tenantId)
    .all();
  return c.json({ members: members.results, invites: RANKED(u.role) ? invites.results : [] });
});
const RANKED = (r: string) => r === 'owner' || r === 'admin';

const roleEnum = z.enum(Object.keys(ROLES).filter((r) => r !== 'owner') as ['admin', 'inspector', 'viewer']);

account.post('/members/invite', async (c) => {
  requireRole(c, 'admin');
  const body = z.object({ email: z.string().trim().email(), role: roleEnum }).parse(await c.req.json());
  const u = c.get('user');
  const already = await c.env.DB.prepare(
    'SELECT 1 FROM memberships m JOIN users us ON us.id = m.user_id WHERE m.tenant_id = ? AND us.email = ?',
  )
    .bind(u.tenantId, body.email)
    .first();
  if (already) throw new HTTPException(409, { message: 'Person ist bereits Mitglied' });
  const tok = token();
  await c.env.DB.prepare('INSERT INTO invites (id, tenant_id, email, role, token, created_by, created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id(), u.tenantId, body.email, body.role, await sha256Hex(tok), u.userId, now())
    .run();
  await logActivity(c, 'invite', 'member', null, `${body.email} eingeladen (${ROLES[body.role]})`);
  return c.json({ token: tok });
});

account.delete('/members/invite/:id', async (c) => {
  requireRole(c, 'admin');
  await c.env.DB.prepare('DELETE FROM invites WHERE id = ? AND tenant_id = ?').bind(c.req.param('id'), c.get('user').tenantId).run();
  return c.json({ ok: true });
});

account.patch('/members/:userId', async (c) => {
  requireRole(c, 'admin');
  const { role } = z.object({ role: roleEnum }).parse(await c.req.json());
  const u = c.get('user');
  const target = c.req.param('userId');
  const cur = await c.env.DB.prepare('SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?')
    .bind(u.tenantId, target)
    .first<{ role: string }>();
  if (!cur) throw new HTTPException(404, { message: 'Mitglied nicht gefunden' });
  if (cur.role === 'owner') throw new HTTPException(400, { message: 'Die Inhaber-Rolle kann nicht geändert werden' });
  await c.env.DB.prepare('UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?').bind(role, u.tenantId, target).run();
  return c.json({ ok: true });
});

/**
 * Zugriffsbereich und Anlegerecht eines Prüfers/Lesezugriffs festlegen.
 * `scope: null` = gesamter Workspace; sonst nur die genannten Objekte (mit allen Gebäuden) und einzelne Gebäude.
 */
account.put('/members/:userId/access', async (c) => {
  requireRole(c, 'admin');
  const u = c.get('user');
  const ids = z.array(z.string().regex(/^[a-z0-9]{1,40}$/)).max(500);
  const b = z
    .object({ scope: z.object({ propertyIds: ids.default([]), buildingIds: ids.default([]) }).nullable(), canCreate: z.boolean() })
    .parse(await c.req.json());
  const target = c.req.param('userId');
  const cur = await c.env.DB.prepare('SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?').bind(u.tenantId, target).first<{ role: string }>();
  if (!cur) throw new HTTPException(404, { message: 'Mitglied nicht gefunden' });
  if (cur.role === 'owner' || cur.role === 'admin') throw new HTTPException(400, { message: 'Admins und Inhaber haben immer Zugriff auf den gesamten Workspace' });
  let scope: { propertyIds: string[]; buildingIds: string[] } | null = null;
  if (b.scope) {
    if (!b.scope.propertyIds.length && !b.scope.buildingIds.length) throw new HTTPException(400, { message: 'Bitte mindestens ein Objekt oder Gebäude auswählen' });
    // nur IDs aus diesem Workspace übernehmen
    const [props, builds] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT id FROM properties WHERE tenant_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))').bind(u.tenantId, JSON.stringify(b.scope.propertyIds)),
      c.env.DB.prepare('SELECT id FROM buildings WHERE tenant_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))').bind(u.tenantId, JSON.stringify(b.scope.buildingIds)),
    ]);
    scope = { propertyIds: (props.results as { id: string }[]).map((r) => r.id), buildingIds: (builds.results as { id: string }[]).map((r) => r.id) };
    if (scope.propertyIds.length !== b.scope.propertyIds.length || scope.buildingIds.length !== b.scope.buildingIds.length) {
      throw new HTTPException(400, { message: 'Unbekanntes Objekt oder Gebäude' });
    }
  }
  await c.env.DB.prepare('UPDATE memberships SET scope = ?, can_create = ? WHERE tenant_id = ? AND user_id = ?')
    .bind(scope ? JSON.stringify(scope) : null, b.canCreate ? 1 : 0, u.tenantId, target)
    .run();
  const what = scope ? `${scope.propertyIds.length} Objekte, ${scope.buildingIds.length} Gebäude` : 'gesamter Workspace';
  await logActivity(c, 'update', 'member', target, `Zugriff geändert: ${what}${b.canCreate ? '' : ', ohne Anlegerecht'}`);
  return c.json({ ok: true });
});

const GENESIS = '0'.repeat(64);
const flagHash = (prev: string, r: { user_id: string; flag: string; value: number; note: string; changed_by: string; changed_at: number }) =>
  sha256Hex([prev, r.user_id, r.flag, r.value, r.note, r.changed_by, r.changed_at].join('|'));

/** Status „Brandschutzbeauftragte/r“ eines Mitglieds setzen; jede Änderung wird verkettet protokolliert. */
account.put('/members/:userId/fire-officer', async (c) => {
  requireRole(c, 'admin');
  const u = c.get('user');
  const b = z.object({ value: z.boolean(), qualification: z.string().trim().max(300).default('') }).parse(await c.req.json());
  const target = c.req.param('userId');
  const cur = await c.env.DB.prepare('SELECT fire_officer, fire_officer_qualification FROM memberships WHERE tenant_id = ? AND user_id = ?')
    .bind(u.tenantId, target)
    .first<{ fire_officer: number; fire_officer_qualification: string }>();
  if (!cur) throw new HTTPException(404, { message: 'Mitglied nicht gefunden' });
  if (!!cur.fire_officer === b.value && cur.fire_officer_qualification === b.qualification) return c.json({ ok: true, changed: false });
  const LAST = 'SELECT hash FROM member_flag_history WHERE tenant_id = ?1 AND user_id = ?2 ORDER BY changed_at DESC, rowid DESC LIMIT 1';
  const last = await c.env.DB.prepare(LAST).bind(u.tenantId, target).first<string>('hash');
  const prev = last ?? GENESIS;
  const lastRow = await c.env.DB.prepare('SELECT MAX(changed_at) AS t FROM member_flag_history WHERE tenant_id = ? AND user_id = ?').bind(u.tenantId, target).first<number | null>('t');
  // Zeitstempel streng steigend, damit die Reihenfolge der Kette eindeutig bleibt
  const row = { user_id: target, flag: 'fire_officer', value: b.value ? 1 : 0, note: b.qualification, changed_by: u.userId, changed_at: Math.max(now(), (lastRow ?? 0) + 1) };
  // Nur schreiben, wenn seit dem Lesen kein anderer Eintrag dazugekommen ist (sonst zwei Einträge mit gleichem Vorgänger)
  const unchanged = `COALESCE((${LAST}), '${GENESIS}') = ?3`;
  const res = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE memberships SET fire_officer = ?4, fire_officer_qualification = ?5 WHERE tenant_id = ?1 AND user_id = ?2 AND ${unchanged}`).bind(
      u.tenantId,
      target,
      prev,
      row.value,
      b.qualification,
    ),
    c.env.DB.prepare(
      `INSERT INTO member_flag_history (id, tenant_id, user_id, flag, value, note, changed_by, changed_at, prev_hash, hash)
       SELECT ?4, ?1, ?2, ?5, ?6, ?7, ?8, ?9, ?3, ?10 WHERE ${unchanged}`,
    ).bind(u.tenantId, target, prev, id(), row.flag, row.value, row.note, row.changed_by, row.changed_at, await flagHash(prev, row)),
  ]);
  if (!res[1].meta.changes) throw new HTTPException(409, { message: 'Gleichzeitig geändert – bitte erneut versuchen' });
  await logActivity(c, 'update', 'member', target, b.value ? 'Als Brandschutzbeauftragte/r hinterlegt' : 'Status Brandschutzbeauftragte/r entfernt');
  return c.json({ ok: true, changed: true });
});

/** Verlauf des Status mit Prüfung der Hash-Kette (erkennt nachträglich veränderte oder gelöschte Einträge). */
account.get('/members/:userId/fire-officer-history', async (c) => {
  requireRole(c, 'admin');
  const u = c.get('user');
  const rows = (
    await c.env.DB.prepare(
      `SELECT h.user_id, h.flag, h.value, h.note, h.changed_by, h.changed_at, h.prev_hash, h.hash, us.name AS changedByName
         FROM member_flag_history h LEFT JOIN users us ON us.id = h.changed_by
        WHERE h.tenant_id = ? AND h.user_id = ? ORDER BY h.changed_at, h.rowid`,
    )
      .bind(u.tenantId, c.req.param('userId'))
      .all<{ user_id: string; flag: string; value: number; note: string; changed_by: string; changed_at: number; prev_hash: string; hash: string; changedByName: string | null }>()
  ).results;
  const cur = await c.env.DB.prepare('SELECT fire_officer, fire_officer_qualification FROM memberships WHERE tenant_id = ? AND user_id = ?')
    .bind(u.tenantId, c.req.param('userId'))
    .first<{ fire_officer: number; fire_officer_qualification: string }>();
  if (!cur) throw new HTTPException(404, { message: 'Mitglied nicht gefunden' });
  let prev = GENESIS;
  let chainValid = true;
  for (const r of rows) {
    if (r.prev_hash !== prev || r.hash !== (await flagHash(prev, r))) chainValid = false;
    prev = r.hash;
  }
  // Aktueller Status muss dem letzten Eintrag entsprechen (erkennt Änderungen am Status ohne Verlaufseintrag)
  const lastEntry = rows.at(-1);
  const currentMatches = lastEntry ? !!lastEntry.value === !!cur.fire_officer && lastEntry.note === cur.fire_officer_qualification : !cur.fire_officer;
  return c.json({
    chainValid,
    currentMatches,
    entries: rows.map((r) => ({ value: !!r.value, qualification: r.note, changedAt: r.changed_at, changedBy: r.changedByName ?? 'unbekannt' })),
  });
});

/** Admin erzeugt einmaligen Link zum Neusetzen des Passworts (24 h gültig). */
account.post('/members/:userId/reset-link', async (c) => {
  requireRole(c, 'admin');
  const u = c.get('user');
  const target = await c.env.DB.prepare('SELECT m.role FROM memberships m WHERE m.tenant_id = ? AND m.user_id = ?')
    .bind(u.tenantId, c.req.param('userId'))
    .first<{ role: string }>();
  if (!target) throw new HTTPException(404, { message: 'Mitglied nicht gefunden' });
  if (c.req.param('userId') === u.userId) throw new HTTPException(400, { message: 'Das eigene Passwort unter Profil ändern' });
  // Nur für Personen mit niedrigerer Rolle: Admins für Prüfer/Lesezugriff, Inhaber zusätzlich für Admins
  const rank: Record<string, number> = { viewer: 0, inspector: 1, admin: 2, owner: 3 };
  if (rank[target.role] >= rank[u.role]) throw new HTTPException(403, { message: 'Nur für Mitglieder mit niedrigerer Rolle möglich' });
  // Passwörter gelten workspace-übergreifend: Wer auch woanders Mitglied ist, setzt sein Passwort selbst zurück
  const elsewhere = await c.env.DB.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND tenant_id != ?').bind(c.req.param('userId'), u.tenantId).first();
  if (elsewhere) {
    throw new HTTPException(403, { message: 'Diese Person ist auch in einem anderen Workspace Mitglied. Den Link kann nur ein Admin erzeugen, wenn das Konto ausschließlich zu diesem Workspace gehört.' });
  }
  const tok = token();
  await c.env.DB.prepare('INSERT INTO password_resets (token, user_id, created_by, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256Hex(tok), c.req.param('userId'), u.userId, now() + 86_400_000)
    .run();
  await logActivity(c, 'reset', 'member', c.req.param('userId'), 'Link zum Zurücksetzen des Passworts erzeugt');
  return c.json({ token: tok });
});

/** Inhaberschaft übertragen (bisherige/r Inhaber/in wird Admin). */
account.post('/members/:userId/transfer-ownership', async (c) => {
  const u = c.get('user');
  if (u.role !== 'owner') throw new HTTPException(403, { message: 'Nur Inhaber' });
  const target = c.req.param('userId');
  const m = await c.env.DB.prepare('SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ?').bind(u.tenantId, target).first();
  if (!m || target === u.userId) throw new HTTPException(400, { message: 'Ungültiges Mitglied' });
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE memberships SET role = 'owner' WHERE tenant_id = ? AND user_id = ?").bind(u.tenantId, target),
    c.env.DB.prepare("UPDATE memberships SET role = 'admin' WHERE tenant_id = ? AND user_id = ?").bind(u.tenantId, u.userId),
  ]);
  await logActivity(c, 'update', 'member', target, 'Inhaberschaft übertragen');
  return c.json({ ok: true });
});

account.delete('/members/:userId', async (c) => {
  requireRole(c, 'admin');
  const u = c.get('user');
  const target = c.req.param('userId');
  const cur = await c.env.DB.prepare('SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?')
    .bind(u.tenantId, target)
    .first<{ role: string }>();
  if (!cur) throw new HTTPException(404, { message: 'Mitglied nicht gefunden' });
  if (cur.role === 'owner') throw new HTTPException(400, { message: 'Inhaber kann nicht entfernt werden' });
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?').bind(u.tenantId, target),
    c.env.DB.prepare('DELETE FROM task_watchers WHERE tenant_id = ? AND user_id = ?').bind(u.tenantId, target),
    c.env.DB.prepare('DELETE FROM sessions WHERE tenant_id = ? AND user_id = ?').bind(u.tenantId, target),
    // API-Schlüssel der Person endgültig widerrufen (sonst wären sie nach erneuter Einladung wieder gültig)
    c.env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND created_by = ? AND revoked_at IS NULL').bind(now(), u.tenantId, target),
  ]);
  return c.json({ ok: true });
});

account.get('/activity', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.action, a.entity, a.entity_id AS entityId, a.summary, a.created_at AS createdAt, u.name AS userName
       FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.tenant_id = ?1 AND (?2 IS NULL OR a.user_id = ?2) ORDER BY a.created_at DESC LIMIT 200`,
  )
    // Eingeschränkte Mitglieder sehen nur ihre eigenen Einträge (das Protokoll nennt Objekte und Elemente des ganzen Workspaces)
    .bind(c.get('user').tenantId, c.get('user').scope ? c.get('user').userId : null)
    .all();
  return c.json(rows.results);
});

// ---------- API-Zugangsschlüssel ----------
account.get('/api-keys', async (c) => {
  requireRole(c, 'admin');
  const rows = await c.env.DB.prepare(
    `SELECT k.id, k.name, k.prefix, k.scope, k.created_at AS createdAt, k.expires_at AS expiresAt, k.last_used_at AS lastUsedAt, k.revoked_at AS revokedAt, u.name AS createdBy
       FROM api_keys k JOIN users u ON u.id = k.created_by WHERE k.tenant_id = ? ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC`,
  )
    .bind(c.get('user').tenantId)
    .all();
  return c.json(rows.results);
});

/** Eigener Anmeldeverlauf (letzte 90 Tage, höchstens 50 Einträge). */
account.get('/logins', async (c) => {
  const rows = await c.env.DB.prepare('SELECT at, success, user_agent AS userAgent, country FROM login_events WHERE user_id = ? AND at > ? ORDER BY at DESC LIMIT 50')
    .bind(c.get('user').userId, now() - 90 * 86_400_000)
    .all<{ at: number; success: number; userAgent: string; country: string }>();
  return c.json(rows.results.map((r) => ({ ...r, success: !!r.success })));
});

account.post('/api-keys', async (c) => {
  requireRole(c, 'admin');
  const b = z
    .object({ name: z.string().trim().min(2, 'Name fehlt').max(80), scope: z.enum(['read', 'write']), expiresInDays: z.number().int().min(1).max(730).nullable().default(null) })
    .parse(await c.req.json());
  const u = c.get('user');
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE tenant_id = ? AND revoked_at IS NULL').bind(u.tenantId).first<number>('n');
  if ((count ?? 0) >= 20) throw new HTTPException(400, { message: 'Höchstens 20 aktive Schlüssel' });
  const key = `${API_KEY_PREFIX}${token()}`;
  const kid = id();
  await c.env.DB.prepare('INSERT INTO api_keys (id, tenant_id, name, prefix, key_hash, scope, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(kid, u.tenantId, b.name, key.slice(0, 10), await sha256Hex(key), b.scope, u.userId, now(), b.expiresInDays ? now() + b.expiresInDays * 86_400_000 : null)
    .run();
  await logActivity(c, 'create', 'api_key', kid, `API-Schlüssel „${b.name}“ erstellt (${b.scope === 'write' ? 'lesen und schreiben' : 'nur lesen'})`);
  // Der Schlüssel wird nur dieses eine Mal im Klartext ausgegeben
  return c.json({ id: kid, key });
});

account.delete('/api-keys/:id', async (c) => {
  requireRole(c, 'admin');
  const u = c.get('user');
  const r = await c.env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL').bind(now(), c.req.param('id'), u.tenantId).run();
  if (!r.meta.changes) throw new HTTPException(404, { message: 'Schlüssel nicht gefunden' });
  await logActivity(c, 'delete', 'api_key', c.req.param('id'), 'API-Schlüssel widerrufen');
  return c.json({ ok: true });
});

// ---------- Speicherverbrauch ----------
account.get('/storage', async (c) => {
  requireRole(c, 'admin');
  const t = c.get('user').tenantId;
  // Dateien den Bereichen zuordnen, in denen sie verwendet werden
  const [plans, reports, attachments, defects, tenant] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT file_key AS k FROM floor_plans WHERE tenant_id = ?').bind(t),
    c.env.DB.prepare('SELECT file_key AS k FROM reports WHERE tenant_id = ?').bind(t),
    c.env.DB.prepare('SELECT file_key AS k FROM attachments WHERE tenant_id = ?').bind(t),
    c.env.DB.prepare('SELECT photo_key AS k FROM defects WHERE tenant_id = ? AND photo_key IS NOT NULL').bind(t),
    c.env.DB.prepare('SELECT logo_key AS k FROM tenants WHERE id = ?').bind(t),
  ]);
  const keys = (r: D1Result) => new Set((r.results as { k: string | null }[]).map((x) => x.k).filter(Boolean) as string[]);
  const groups: [string, Set<string>][] = [
    ['plans', keys(plans)],
    ['reports', keys(reports)],
    ['photos', new Set([...keys(attachments), ...keys(defects)])],
    ['logo', keys(tenant)],
  ];
  const sum: Record<string, { bytes: number; files: number }> = {};
  for (const g of ['plans', 'reports', 'photos', 'logo', 'other']) sum[g] = { bytes: 0, files: 0 };
  let cursor: string | undefined;
  let truncated = false;
  for (let page = 0; page < 50; page++) {
    const list = await c.env.FILES.list({ prefix: `${t}/`, cursor, limit: 1000 });
    for (const o of list.objects) {
      const g = groups.find(([, set]) => set.has(o.key))?.[0] ?? 'other';
      sum[g].bytes += o.size;
      sum[g].files++;
    }
    if (!list.truncated) break;
    cursor = list.cursor;
    truncated = page === 49;
  }
  const db = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM assets WHERE tenant_id = ?1 AND deleted_at IS NULL) AS assets,
            (SELECT COUNT(*) FROM inspections WHERE tenant_id = ?1) AS inspections,
            (SELECT COUNT(*) FROM defects WHERE tenant_id = ?1) AS defects,
            (SELECT COALESCE(SUM(LENGTH(signature)), 0) FROM inspections WHERE tenant_id = ?1) AS signatureBytes`,
  )
    .bind(t)
    .first<{ assets: number; inspections: number; defects: number; signatureBytes: number }>();
  const total = Object.values(sum).reduce((n, g) => n + g.bytes, 0);
  return c.json({ groups: sum, totalBytes: total, files: Object.values(sum).reduce((n, g) => n + g.files, 0), truncated, records: db });
});
