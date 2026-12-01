// EVE Frontier Planner - sign-in server (Cloudflare Worker, no dependencies).
// Routes (put the Worker on  evefrontierplanner.com/api/* ):
//   POST /api/login  {address, bytes, signature}  -> checks the wallet signature, reads the
//                    player's Character and tribe from Sui, returns a session token
//   GET  /api/me     (Authorization: Bearer <token>) -> who you are and your sharing scope
// Settings (Worker > Settings > Variables):
//   SESSION_SECRET  (secret)  any long random text - signs the session tokens
//   SUI_GRAPHQL     optional, default https://graphql.testnet.sui.io/graphql
//   WORLD_API       optional, default https://world-api-stillness.live.pub.evefrontier.com
//   ORIGINS         optional, comma list of extra sites allowed to call this (CORS)
// Binding (Worker > Settings > Bindings):  DB = the D1 database efp-tribe-data
//
// Shared map data (needs a session):
//   GET    /api/tribe-founder[?tribe=]  -> TEST: who joined the tribe first (reads chain history into D1)
//   GET    /api/space                      -> your private rows + your tribe's shared rows
//   PUT    /api/dist   {a, b, ly, share}   -> save a distance between two systems (light-years)
//   DELETE /api/dist   {a, b, share}
//   PUT    /api/place  {label, sys, ls, share}  -> where one of your nodes is
//   DELETE /api/place  {label, share}
//   share:true saves it for your tribe; share:false (or a starter-tribe player) keeps it private.
//
// Sharing scope: a player in a starter tribe (tribe id below 98000000, e.g. Clonebank 86 = 1000167)
// gets scope "private" - only they see their data. Anyone in a player tribe gets scope "tribe:<id>".

const SITE_TAG = 'evefrontierplanner.com sign-in';
const MAX_AGE_MIN = 10;          // a signed sign-in message is good for this long
const SESSION_HOURS = 12;        // then sign in again (tribe is re-checked every sign-in)
const PLAYER_TRIBE_MIN = 98000000;
const STARTER_TRIBES = { 1000167: 'Clonebank 86' };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      if (url.pathname.endsWith('/api/login') && req.method === 'POST') return json(await login(req, env), 200, cors);
      if (url.pathname.endsWith('/api/me')) {
        const s = await readSession(req, env);
        return s ? json({ ok: true, ...s }, 200, cors) : json({ ok: false, error: 'Not signed in' }, 401, cors);
      }
      if (url.pathname.endsWith('/api/health')) return json({ ok: true, db: !!env.DB }, 200, cors);
      const route = url.pathname.replace(/^.*\/api\//, '');
      if (['space', 'dist', 'place', 'sys'].includes(route)) {
        const me = await readSession(req, env);
        if (!me) return json({ ok: false, error: 'Please sign in again' }, 401, cors);
        if (!env.DB) throw fail('Server has no database connected (binding DB)', 500);
        await ensureTables(env);
        return json(await space(route, req, env, me, url), 200, cors);
      }
      if (['tribe', 'carry', 'sysreview'].includes(route) || route.startsWith('admin/')) {
        const me = await readSession(req, env);
        if (!me) return json({ ok: false, error: 'Please sign in again' }, 401, cors);
        if (!env.DB) throw fail('Server has no database connected (binding DB)', 500);
        await ensureTables(env);
        if (route === 'tribe') return json(req.method === 'GET' ? await tribeView(env, me) : await tribeAction(req, env, me), 200, cors);
        if (route === 'carry') return json(await carryOver(req, env, me), 200, cors);
        if (route === 'sysreview') return json(await sysReview(req, env, me), 200, cors);
        if (route === 'admin/sandbox-reset') { if (!me.sandbox) throw fail('Turn the sandbox on first', 400); return json(await sandboxReset(env, me), 200, cors); }
        return json(await admin(route.slice(6), req, url, env, me), 200, cors);
      }
      if (route === 'tribe-founder') {   // TEST: who joined this tribe first (from the chain's history)
        const me = await readSession(req, env);
        if (!me) return json({ ok: false, error: 'Please sign in again' }, 401, cors);
        if (!env.DB) throw fail('Server has no database connected (binding DB)', 500);
        await ensureTables(env);
        return json(await tribeFounder(url, env, me), 200, cors);
      }
      return json({ ok: false, error: 'Not found' }, 404, cors);
    } catch (e) {
      return json({ ok: false, error: String(e && e.message || e) }, e.status || 400, cors);
    }
  }
};

// ---------------------------------------------------------------- sign in
async function login(req, env) {
  if (!env.SESSION_SECRET) throw fail('Server is missing SESSION_SECRET', 500);
  const b = await req.json();
  const address = normAddr(b.address);
  const msgBytes = b64d(b.bytes);
  const text = new TextDecoder().decode(msgBytes);
  // the message must be ours, for this wallet, and fresh
  if (!text.startsWith(SITE_TAG)) throw fail('Not a sign-in message for this site');
  const mw = text.match(/Wallet: (0x[0-9a-fA-F]+)/), mt = text.match(/Time: (\S+)/);
  if (!mw || normAddr(mw[1]) !== address) throw fail('Message is for a different wallet');
  const t = Date.parse(mt && mt[1]);
  if (!t || Math.abs(Date.now() - t) > MAX_AGE_MIN * 60000) throw fail('Sign-in message expired, try again');
  await verifyPersonalMessage(msgBytes, b.signature, address, env);
  const who = await lookupCharacter(address, env);
  const scope = who.tribeId && who.tribeId >= PLAYER_TRIBE_MIN ? 'tribe:' + who.tribeId : 'private';
  if (env.DB) { await ensureTables(env); await env.DB.prepare('INSERT OR IGNORE INTO cycles (pkg, first_seen) VALUES (?, ?)').bind(who.cycle, Date.now()).run(); }
  const claims = { a: address, c: who.characterId, n: who.name, t: who.tribeId, tn: who.tribeName, s: scope, cy: who.cycle,
                   exp: Date.now() + SESSION_HOURS * 3600000 };
  return { ok: true, token: await signToken(claims, env.SESSION_SECRET), ...view(claims) };
}
function view(c) {
  return { address: c.a, character: c.n, characterId: c.c, tribeId: c.t, tribe: c.tn, scope: c.s, cycle: c.cy,
           shared: c.s !== 'private', expires: new Date(c.exp).toISOString() };
}
// Admin sandbox: with the header x-efp-sandbox: leader|officer|member, an admin acts inside a pretend tribe
// (id 1, "Sandbox tribe") with made-up members and sample data, to try each role. Real tribes are never touched.
const SANDBOX_TRIBE = 1, SANDBOX_PREV = 'sandbox-previous-cycle';
const SBX_PEOPLE = [['sbx:lead', 'Sandbox Founder'], ['sbx:off', 'Sandbox Officer'], ['sbx:m1', 'Sandbox Member A'], ['sbx:m2', 'Sandbox Member B']];
const isAdmin = (env, me) => !!me && (env.ADMIN_ADDRS || '').toLowerCase().split(/[\s,]+/).includes(String(me.realAddress || me.address).toLowerCase());
async function readSession(req, env) {
  const me = await readSession0(req, env);
  const sb = me && req.headers.get('x-efp-sandbox');
  if (!me || !['leader', 'officer', 'member'].includes(sb) || !isAdmin(env, me)) return me;
  return { ...me, realAddress: me.address, tribeId: SANDBOX_TRIBE, tribe: 'Sandbox tribe', scope: 'tribe:' + SANDBOX_TRIBE, shared: true, sandbox: sb };
}
async function sandboxSeed(env, me) {
  const t = 'tribe:' + SANDBOX_TRIBE, now = Date.now(), DB = env.DB;
  const has = await DB.prepare('SELECT COUNT(*) AS n FROM dist WHERE scope = ?').bind(t + '@' + me.cycle).first();
  if (has && has.n) return;
  const rows = [];
  for (const [cy, list] of [[me.cycle, [['Sandbox A', 'Sandbox B', 12.5, 1], ['Sandbox B', 'Sandbox C', 8.1, 2], ['Sandbox A', 'Sandbox D', 21, 3]]], [SANDBOX_PREV, [['Old Sys 1', 'Old Sys 2', 30, 2], ['Old Sys 2', 'Old Sys 3', 14, 3]]]])
    for (const [a, b, ly, who] of list) rows.push(DB.prepare('INSERT OR IGNORE INTO dist (scope,a_key,b_key,a,b,ly,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?,?)').bind(t + '@' + cy, a.toLowerCase(), b.toLowerCase(), a, b, ly, SBX_PEOPLE[who][0], SBX_PEOPLE[who][1], now));
  rows.push(DB.prepare('INSERT OR IGNORE INTO places (scope,label,sys,sys_key,ls,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?)').bind(t + '@' + me.cycle, 'Member A base', 'Sandbox B', 'sandbox b', 140, SBX_PEOPLE[2][0], SBX_PEOPLE[2][1], now));
  rows.push(DB.prepare('INSERT OR IGNORE INTO places (scope,label,sys,sys_key,ls,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?)').bind(t + '@' + SANDBOX_PREV, 'Old base', 'Old Sys 2', 'old sys 2', 60, SBX_PEOPLE[3][0], SBX_PEOPLE[3][1], now));
  await DB.batch(rows);
}
async function sandboxReset(env, me) {
  const t = 'tribe:' + SANDBOX_TRIBE + '@%', DB = env.DB;
  await DB.batch([DB.prepare('DELETE FROM dist WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM places WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM sysdetail WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM sysprop WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM carry WHERE scope LIKE ?').bind(t),
    DB.prepare('DELETE FROM roles WHERE tribe = ?').bind(SANDBOX_TRIBE), DB.prepare('DELETE FROM tribe_settings WHERE tribe = ?').bind(SANDBOX_TRIBE)]);
  await sandboxSeed(env, me);
  return { ok: true, reset: true };
}
async function readSession0(req, env) {
  const h = req.headers.get('Authorization') || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!tok || !env.SESSION_SECRET) return null;
  const c = await checkToken(tok, env.SESSION_SECRET);
  return c && c.exp > Date.now() && c.cy ? view(c) : null;   // sessions from before cycles existed: sign in again
}

// ---------------------------------------------------------------- shared map data (D1)
const MAX_ROWS = 5000;  // per tribe / person, per table - keeps one account from filling the database
const keyOf = s => String(s || '').trim().toLowerCase();
const clean = (s, n) => { s = String(s || '').trim().replace(/\s+/g, ' '); if (!s || s.length > n) throw fail('Names must be 1-' + n + ' characters'); return s; };
async function space(route, req, env, me, url) {
  const cy = me.cycle, mine = 'me:' + me.address + '@' + cy, tribe = me.shared ? 'tribe:' + me.tribeId + '@' + cy : null;
  if (me.sandbox) await sandboxSeed(env, me);
  const T = me.shared ? await tribeState(env, me) : null, member = T && T.role === 'member', set = T ? T.settings : DEFAULT_SETTINGS;
  if (route === 'space' && req.method === 'GET') {
    // ?cycle=previous shows last cycle's data, read-only
    let rc = cy, ro = false;
    if (url && url.searchParams.get('cycle') === 'previous') { rc = await prevOf(env, me); ro = true; if (!rc) return { ok: true, readOnly: true, dist: [], places: [], systems: [] }; }
    const m2 = 'me:' + me.address + '@' + rc, t2 = me.shared ? 'tribe:' + me.tribeId + '@' + rc : null, scopes = t2 ? [m2, t2] : [m2];
    const q = '(' + scopes.map(() => '?').join(',') + ')';
    let dist = (await env.DB.prepare(`SELECT scope,a,b,ly,by_name,by_addr,updated FROM dist WHERE scope IN ${q} ORDER BY updated DESC`).bind(...scopes).all()).results;
    let places = (await env.DB.prepare(`SELECT scope,label,sys,ls,by_name,by_addr,updated FROM places WHERE scope IN ${q} ORDER BY updated DESC`).bind(...scopes).all()).results;
    let systems = (await env.DB.prepare(`SELECT scope,sys,data,by_name,by_addr,updated FROM sysdetail WHERE scope IN ${q} ORDER BY updated DESC`).bind(...scopes).all()).results;
    // what the leader lets members see (your own entries always show)
    if (member) {
      if (!set.seeDist) dist = dist.filter(r => r.scope === m2 || r.by_addr === me.address);
      if (!set.seePlaces) places = places.filter(r => r.scope === m2 || r.by_addr === me.address);
      if (!set.seeScans) systems = systems.filter(r => r.scope === m2 || r.by_addr === me.address);
    }
    const hideNames = member && !set.seeNames;
    const tag = r => ({ ...r, shared: r.scope !== m2, scope: undefined, mine: r.by_addr === me.address, by_name: hideNames && r.by_addr !== me.address ? 'a tribemate' : r.by_name, by_addr: undefined });
    const you = { address: me.realAddress || me.address, character: me.character, tribe: me.tribe, shared: me.shared, cycle: cy, role: T ? T.role : null, leader: T && T.leader ? T.leader.name : null,
      limited: member ? Object.keys(DEFAULT_SETTINGS).filter(k => !set[k]) : [], settings: T ? set : null, admin: isAdmin(env, me), sandbox: me.sandbox || null, carry: ro ? null : await carryNeeded(env, me, T) };
    // scan suggestions: members see their own waiting ones; officers and the leader get the review list
    let pending = [], review = [];
    if (!ro && t2) {
      const rows = (await env.DB.prepare('SELECT p.id,p.sys,p.data,p.base,p.by_addr,p.by_name,p.created,(SELECT updated FROM sysdetail d WHERE d.scope=p.scope AND d.sys_key=p.sys_key) AS cur FROM sysprop p WHERE p.scope=? ORDER BY p.created').bind(t2).all()).results;
      const out = r => { let data = null; try { data = JSON.parse(r.data) } catch (e) {} return { id: r.id, sys: r.sys, data, by_name: r.by_name, created: r.created, base: r.base, current: r.cur, outdated: !!(r.cur && r.base !== r.cur), mine: r.by_addr === me.address } };
      pending = rows.filter(r => r.by_addr === me.address).map(out);
      if (T && T.role !== 'member') review = rows.map(out);
    }
    return { ok: true, readOnly: ro, you, pending, review, dist: dist.map(tag), places: places.map(tag), systems: systems.map(r => { const t = tag(r); try { t.data = JSON.parse(r.data) } catch (e) { t.data = null } return t }) };
  }
  const b = await req.json().catch(() => ({}));
  const scope = b.share ? (tribe || fail('You are in a starter tribe, so your data stays private', 403)) : mine;
  if (scope instanceof Error) throw scope;
  const now = Date.now();
  // members' limits on the shared map, as the leader set them
  const guard = async (table, where, binds) => {
    if (!b.share || !member) return;
    const ex = await env.DB.prepare(`SELECT by_addr FROM ${table} WHERE ${where}`).bind(...binds).first();
    if (ex && ex.by_addr !== me.address && !set.memberEditOthers) throw fail("Your tribe leader has set it so only officers can change other people's entries", 403);
    if (!ex && req.method !== 'DELETE' && !set.memberAdd) throw fail('Your tribe leader has set it so only officers can add to the shared map', 403);
  };
  if (route === 'dist') {
    let a = clean(b.a, 60), c = clean(b.b, 60);
    if (keyOf(a) === keyOf(c)) throw fail('Pick two different systems');
    if (keyOf(a) > keyOf(c)) [a, c] = [c, a];
    await guard('dist', 'scope=? AND a_key=? AND b_key=?', [scope, keyOf(a), keyOf(c)]);
    if (req.method === 'DELETE') {
      const r = await env.DB.prepare('DELETE FROM dist WHERE scope=? AND a_key=? AND b_key=?').bind(scope, keyOf(a), keyOf(c)).run();
      return { ok: true, removed: r.meta.changes };
    }
    const ly = Number(b.ly);
    if (!(ly > 0 && ly < 100000)) throw fail('Light-years must be a positive number');
    await roomFor(env, 'dist', scope);
    await env.DB.prepare(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(scope,a_key,b_key) DO UPDATE SET ly=excluded.ly,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`)
      .bind(scope, keyOf(a), keyOf(c), a, c, ly, me.address, me.character, now).run();
    return { ok: true };
  }
  if (route === 'place') {
    const label = clean(b.label, 80);
    await guard('places', 'scope=? AND by_addr=? AND label=?', [scope, me.address, label]);
    if (req.method === 'DELETE') {
      const r = await env.DB.prepare('DELETE FROM places WHERE scope=? AND by_addr=? AND label=?').bind(scope, me.address, label).run();
      return { ok: true, removed: r.meta.changes };
    }
    const sys = clean(b.sys, 60), ls = b.ls == null || b.ls === '' ? null : Number(b.ls);
    if (ls != null && !(ls >= 0 && ls < 1e7)) throw fail('Light-seconds must be a positive number');
    await roomFor(env, 'places', scope);
    await env.DB.prepare(`INSERT INTO places (scope,label,sys,sys_key,ls,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(scope,by_addr,label) DO UPDATE SET sys=excluded.sys,sys_key=excluded.sys_key,ls=excluded.ls,by_name=excluded.by_name,updated=excluded.updated`)
      .bind(scope, label, sys, keyOf(sys), ls, me.address, me.character, now).run();
    return { ok: true };
  }
  if (route === 'sys') {
    // a scanned system is one shared document per tribe: anyone allowed to add can update it (the newest save wins)
    const sys = clean(b.sys, 60), k = keyOf(sys);
    if (b.share && member) {
      const ex = await env.DB.prepare('SELECT by_addr FROM sysdetail WHERE scope=? AND sys_key=?').bind(scope, k).first();
      if (req.method === 'DELETE' && ex && ex.by_addr !== me.address && !set.memberEditOthers) throw fail("Your tribe leader has set it so only officers can remove other people's scans", 403);
      if (req.method !== 'DELETE' && !set.memberAdd) throw fail('Your tribe leader has set it so only officers can add to the shared map', 403);
    }
    if (req.method === 'DELETE') {
      const r = await env.DB.prepare('DELETE FROM sysdetail WHERE scope=? AND sys_key=?').bind(scope, k).run();
      return { ok: true, removed: r.meta.changes };
    }
    const data = JSON.stringify(b.data || {});
    if (data.length > 65536) throw fail('That system has too much detail to save (64 KB limit)', 413);
    if (b.share && member && !set.memberScanDirect) {
      const cur = await env.DB.prepare('SELECT updated FROM sysdetail WHERE scope=? AND sys_key=?').bind(scope, k).first();
      const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM sysprop WHERE scope=?').bind(scope).first();
      if (cnt && cnt.n >= 500) throw fail('Too many scan suggestions are waiting: ask an officer to review them', 429);
      await env.DB.prepare(`INSERT INTO sysprop (scope,sys_key,sys,data,base,by_addr,by_name,created) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(scope,sys_key,by_addr) DO UPDATE SET sys=excluded.sys,data=excluded.data,base=excluded.base,by_name=excluded.by_name,created=excluded.created`)
        .bind(scope, k, sys, data, cur ? cur.updated : null, me.address, me.character, now).run();
      return { ok: true, pending: true, updated: now };
    }
    await roomFor(env, 'sysdetail', scope);
    await env.DB.prepare(`INSERT INTO sysdetail (scope,sys_key,sys,data,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(scope,sys_key) DO UPDATE SET sys=excluded.sys,data=excluded.data,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`)
      .bind(scope, k, sys, data, me.address, me.character, now).run();
    return { ok: true, updated: now };
  }
  throw fail('Not found', 404);
}

// officers and the leader approve (publish, credited to the member) or reject a suggested scan
async function sysReview(req, env, me) {
  if (!me.shared) throw fail('Starter tribes have no shared map', 403);
  const T = await tribeState(env, me);
  if (T.role === 'member') throw fail('Only officers and the leader can review scans', 403);
  const b = await req.json().catch(() => ({}));
  const scope = 'tribe:' + me.tribeId + '@' + me.cycle;
  const p = await env.DB.prepare('SELECT * FROM sysprop WHERE id=? AND scope=?').bind(Number(b.id) || 0, scope).first();
  if (!p) throw fail('That suggestion is gone (already reviewed?)', 404);
  if (b.action === 'approve') {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sysdetail (scope,sys_key,sys,data,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(scope,sys_key) DO UPDATE SET sys=excluded.sys,data=excluded.data,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`)
        .bind(scope, p.sys_key, p.sys, p.data, p.by_addr, p.by_name, now),
      env.DB.prepare('DELETE FROM sysprop WHERE id=?').bind(p.id)]);
    return { ok: true, approved: p.id, sys: p.sys, updated: now };
  }
  if (b.action === 'reject') { await env.DB.prepare('DELETE FROM sysprop WHERE id=?').bind(p.id).run(); return { ok: true, rejected: p.id }; }
  throw fail('Choose approve or reject');
}

// ---------------------------------------------------------------- cycles
// Each game cycle runs on its own world package; that package id is the cycle id.
// Map data is stored per cycle (scope "...@<package>"), so a new cycle starts clean and the old one stays as an archive.
const LEGACY_CYCLE = '0x7be18d6294e533bedd9a5d70a96ce8d9d4b87a7c74188ba65d3fe966bbed9d92';   // cycle 7 (data saved before cycles existed)
let TABLES_OK = false;
async function ensureTables(env) {
  if (TABLES_OK) return;
  const DB = env.DB, run = sql => DB.prepare(sql).run().catch(() => null);
  await run('CREATE TABLE IF NOT EXISTS cycles (pkg TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, label TEXT)');
  await run('CREATE TABLE IF NOT EXISTS roles (cycle TEXT NOT NULL, tribe INTEGER NOT NULL, char_id TEXT NOT NULL, name TEXT, role TEXT NOT NULL, by_name TEXT, updated INTEGER, UNIQUE(cycle, tribe, char_id))');
  await run('CREATE TABLE IF NOT EXISTS tribe_settings (cycle TEXT NOT NULL, tribe INTEGER NOT NULL, json TEXT NOT NULL, updated INTEGER, UNIQUE(cycle, tribe))');
  await run('CREATE TABLE IF NOT EXISTS carry (scope TEXT PRIMARY KEY, choice TEXT NOT NULL, by_name TEXT, updated INTEGER)');
  // one scanned solar system per scope: suns, planets, belts, scan spots and readings, as the planner stores them
  // members' suggested scan changes, waiting for an officer (one per member per system; a newer one replaces it)
  await run('CREATE TABLE IF NOT EXISTS sysprop (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, sys_key TEXT NOT NULL, sys TEXT NOT NULL, data TEXT NOT NULL, base INTEGER, by_addr TEXT NOT NULL, by_name TEXT, created INTEGER NOT NULL, UNIQUE(scope, sys_key, by_addr))');
  await run('CREATE TABLE IF NOT EXISTS sysdetail (scope TEXT NOT NULL, sys_key TEXT NOT NULL, sys TEXT NOT NULL, data TEXT NOT NULL, by_addr TEXT NOT NULL, by_name TEXT, updated INTEGER NOT NULL, UNIQUE(scope, sys_key))');
  await run('CREATE TABLE IF NOT EXISTS tribe_moves (character_id TEXT NOT NULL, name TEXT, tribe_from INTEGER, tribe_to INTEGER NOT NULL, at TEXT NOT NULL, how TEXT NOT NULL, tx TEXT NOT NULL, UNIQUE(tx, character_id))');
  await run('CREATE TABLE IF NOT EXISTS chain_scan (k TEXT PRIMARY KEY, cursor TEXT, done INTEGER, first_at TEXT, last_at TEXT, rows INTEGER, updated INTEGER)');
  await run('ALTER TABLE tribe_moves ADD COLUMN pkg TEXT');
  await run(`UPDATE tribe_moves SET pkg='${LEGACY_CYCLE}' WHERE pkg IS NULL`);
  await run('CREATE INDEX IF NOT EXISTS tm_char ON tribe_moves(pkg, character_id, at)');
  await run('CREATE INDEX IF NOT EXISTS tm_to ON tribe_moves(pkg, tribe_to, character_id, at)');
  await run(`UPDATE dist SET scope = scope || '@${LEGACY_CYCLE}' WHERE scope NOT LIKE '%@%'`);
  await run(`UPDATE places SET scope = scope || '@${LEGACY_CYCLE}' WHERE scope NOT LIKE '%@%'`);
  await run(`INSERT OR IGNORE INTO cycles (pkg, first_seen, label) VALUES ('${LEGACY_CYCLE}', ${Date.parse('2026-09-29T00:00:00Z')}, 'Cycle 7')`);
  TABLES_OK = true;
}
async function prevOf(env, me) { return me.sandbox ? SANDBOX_PREV : prevCycle(env, me.cycle); }
async function prevCycle(env, cy) {
  const r = await env.DB.prepare('SELECT pkg FROM cycles WHERE first_seen < (SELECT first_seen FROM cycles WHERE pkg = ?) ORDER BY first_seen DESC LIMIT 1').bind(cy).first();
  return r ? r.pkg : null;
}
// New cycle and last cycle had data? Then you (and, for the tribe map, the leader) choose: carry it over or start fresh.
async function carryNeeded(env, me, T) {
  const prev = await prevOf(env, me);
  if (!prev) return null;
  const out = {}, check = async (k, base) => {
    const done = await env.DB.prepare('SELECT choice FROM carry WHERE scope = ?').bind(base + '@' + me.cycle).first();
    if (done) return;
    const n = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM dist WHERE scope = ?1) AS d, (SELECT COUNT(*) FROM places WHERE scope = ?1) AS p, (SELECT COUNT(*) FROM sysdetail WHERE scope = ?1) AS s').bind(base + '@' + prev).first();
    if (n && (n.d || n.p || n.s)) out[k] = { distances: n.d, nodes: n.p, systems: n.s };
  };
  if (!me.sandbox) await check('me', 'me:' + me.address);
  if (T && T.role === 'leader') await check('tribe', 'tribe:' + me.tribeId);
  return Object.keys(out).length ? out : null;
}
async function carryOver(req, env, me) {
  const b = await req.json().catch(() => ({}));
  if (!['carry', 'fresh'].includes(b.choice)) throw fail('Choose carry or fresh');
  let base;
  if (b.target === 'tribe') {
    if (!me.shared) throw fail('Starter tribes have no shared map', 403);
    const T = await tribeState(env, me);
    if (T.role !== 'leader') throw fail('Only your tribe leader can decide this for the tribe map', 403);
    base = 'tribe:' + me.tribeId;
  } else base = 'me:' + me.address;
  const prev = await prevOf(env, me), to = base + '@' + me.cycle;
  let copied = 0;
  if (b.choice === 'carry' && prev) {
    const from = base + '@' + prev;
    const r1 = await env.DB.prepare('INSERT OR IGNORE INTO dist (scope,a_key,b_key,a,b,ly,by_addr,by_name,updated) SELECT ?,a_key,b_key,a,b,ly,by_addr,by_name,updated FROM dist WHERE scope = ?').bind(to, from).run();
    const r2 = await env.DB.prepare('INSERT OR IGNORE INTO places (scope,label,sys,sys_key,ls,by_addr,by_name,updated) SELECT ?,label,sys,sys_key,ls,by_addr,by_name,updated FROM places WHERE scope = ?').bind(to, from).run();
    const r3 = await env.DB.prepare('INSERT OR IGNORE INTO sysdetail (scope,sys_key,sys,data,by_addr,by_name,updated) SELECT ?,sys_key,sys,data,by_addr,by_name,updated FROM sysdetail WHERE scope = ?').bind(to, from).run();
    copied = r1.meta.changes + r2.meta.changes + r3.meta.changes;
  }
  await env.DB.prepare('INSERT INTO carry (scope, choice, by_name, updated) VALUES (?,?,?,?) ON CONFLICT(scope) DO UPDATE SET choice=excluded.choice, by_name=excluded.by_name, updated=excluded.updated').bind(to, b.choice, me.character, Date.now()).run();
  return { ok: true, copied };
}

// ---------------------------------------------------------------- tribe roles
// Leader: whoever holds the role on the site, else the earliest member (by join history) still in the tribe.
// The leader can hand the role on and name officers. Officers see everything; members see what the leader allows.
const DEFAULT_SETTINGS = { seeDist: true, seePlaces: true, seeScans: true, seeNames: true, memberAdd: true, memberEditOthers: false, memberScanDirect: false };
async function roster(env, cy, tribe) {
  // members now: everyone who ever joined this tribe whose latest move still has them in it (index-only lookups)
  const r = await env.DB.prepare(`SELECT f.character_id,
      COALESCE((SELECT y.name FROM tribe_moves y WHERE y.pkg = ?1 AND y.character_id = f.character_id AND y.name IS NOT NULL ORDER BY y.at DESC LIMIT 1), f.name) AS name, f.first_at
    FROM (SELECT character_id, MIN(at) AS first_at, MAX(name) AS name FROM tribe_moves WHERE pkg = ?1 AND tribe_to = ?2 GROUP BY character_id) f
    WHERE (SELECT x.tribe_to FROM tribe_moves x WHERE x.pkg = ?1 AND x.character_id = f.character_id ORDER BY x.at DESC LIMIT 1) = ?2
    ORDER BY f.first_at`).bind(cy, tribe).all();
  return r.results;
}
async function tribeState(env, me, opts) {
  const cy = me.cycle, tribe = me.tribeId;
  if (me.sandbox) {
    const ros = [[me.characterId, me.character + ' (you)'], ...SBX_PEOPLE].map(([id, name], i) => ({ character_id: id, name, first_at: new Date(Date.parse('2026-10-01T12:00:00Z') + i * 3600000).toISOString() }));
    const roles = (await env.DB.prepare('SELECT char_id, name, role FROM roles WHERE cycle = ? AND tribe = ?').bind(cy, tribe).all()).results;
    const st = await env.DB.prepare('SELECT json FROM tribe_settings WHERE cycle = ? AND tribe = ?').bind(cy, tribe).first();
    const you = ros[0], fakeLead = ros[1];
    const leader = me.sandbox === 'leader' ? { char_id: you.character_id, name: you.name, source: 'site' } : { char_id: fakeLead.character_id, name: fakeLead.name, source: 'site' };
    let officers = roles.filter(r => r.role === 'officer' && r.char_id !== leader.char_id && r.char_id !== you.character_id);
    if (me.sandbox === 'officer') officers = [{ char_id: you.character_id, name: you.name }, ...officers];
    return { role: me.sandbox, leader, officers, roster: ros, settings: { ...DEFAULT_SETTINGS, ...(st ? JSON.parse(st.json) : {}) }, scanDone: true };
  }
  // keep the join history fresh (at most every 10 minutes, a few pages at a time)
  const sc = await env.DB.prepare("SELECT MIN(done) AS done, MIN(updated) AS upd FROM chain_scan WHERE k IN (?, ?)").bind('created:' + cy, 'moved:' + cy).first();
  if (!sc || sc.upd == null || !sc.done || Date.now() - sc.upd > 600000 || (opts && opts.fresh)) { try { await scanHistory(env, cy, opts && opts.fresh ? 18 : 6); } catch (e) { /* use what we have */ } }
  const scanDone = !!(await env.DB.prepare("SELECT MIN(done) AS d FROM chain_scan WHERE k IN (?, ?)").bind('created:' + cy, 'moved:' + cy).first() || {}).d;
  const ros = await roster(env, cy, tribe), inT = new Set(ros.map(r => r.character_id));
  const roles = (await env.DB.prepare('SELECT char_id, name, role FROM roles WHERE cycle = ? AND tribe = ?').bind(cy, tribe).all()).results;
  // a role only counts while that character is still in the tribe (or the history isn't fully read yet)
  const live = r => !scanDone || inT.has(r.char_id) || r.char_id === me.characterId;
  let lr = roles.find(r => r.role === 'leader' && live(r));
  let leader = lr ? { char_id: lr.char_id, name: lr.name, source: 'site' } : ros[0] ? { char_id: ros[0].character_id, name: ros[0].name, source: 'first' } : null;
  const officers = roles.filter(r => r.role === 'officer' && live(r) && (!leader || r.char_id !== leader.char_id));
  const role = leader && leader.char_id === me.characterId ? 'leader' : officers.some(o => o.char_id === me.characterId) ? 'officer' : 'member';
  const st = await env.DB.prepare('SELECT json FROM tribe_settings WHERE cycle = ? AND tribe = ?').bind(cy, tribe).first();
  const settings = { ...DEFAULT_SETTINGS, ...(st ? JSON.parse(st.json) : {}) };
  return { role, leader, officers, roster: ros, settings, scanDone };
}
async function tribeView(env, me) {
  if (!me.shared) return { ok: true, starter: true, role: null };
  const T = await tribeState(env, me);
  const boss = T.role !== 'member', roleOf = id => T.leader && T.leader.char_id === id ? 'leader' : T.officers.some(o => o.char_id === id) ? 'officer' : 'member';
  return { ok: true, cycle: me.cycle, role: T.role, leader: T.leader && { id: T.leader.char_id, name: T.leader.name, how: T.leader.source },
    officers: T.officers.map(o => ({ id: o.char_id, name: o.name })), settings: T.settings, historyComplete: T.scanDone,
    roster: boss ? T.roster.map(r => ({ id: r.character_id, name: r.name, joined: r.first_at, role: roleOf(r.character_id) })) : undefined };
}
async function tribeAction(req, env, me) {
  if (!me.shared) throw fail('Starter tribes have no leader', 403);
  const b = await req.json().catch(() => ({}));
  const T = await tribeState(env, me);
  if (T.role !== 'leader') throw fail('Only your tribe leader can do that', 403);
  const cy = me.cycle, tribe = me.tribeId, now = Date.now();
  const who = id => { const r = T.roster.find(x => x.character_id === id); if (!r) throw fail('That character is not in your tribe (by the join history)', 400); return r; };
  const setRole = (id, name, role) => env.DB.prepare('INSERT INTO roles (cycle,tribe,char_id,name,role,by_name,updated) VALUES (?,?,?,?,?,?,?) ON CONFLICT(cycle,tribe,char_id) DO UPDATE SET role=excluded.role, name=excluded.name, by_name=excluded.by_name, updated=excluded.updated').bind(cy, tribe, id, name, role, me.character, now).run();
  if (b.action === 'officer') {
    const r = who(String(b.id));
    if (r.character_id === me.characterId) throw fail('You are the leader');
    if (b.on) await setRole(r.character_id, r.name, 'officer');
    else await env.DB.prepare('DELETE FROM roles WHERE cycle = ? AND tribe = ? AND char_id = ?').bind(cy, tribe, r.character_id).run();
  } else if (b.action === 'handoff') {
    const r = who(String(b.id));
    if (me.sandbox) return { ok: true, sandboxNote: `In a real tribe, ${r.name} would now be leader and you'd become an officer. (The sandbox keeps you in the view you picked: switch the sandbox to "officer" to see that side.)`, ...(await tribeView(env, me)) };
    if (r.character_id === me.characterId) throw fail('You are already the leader');
    await env.DB.prepare("UPDATE roles SET role = 'officer' WHERE cycle = ? AND tribe = ? AND role = 'leader'").bind(cy, tribe).run();
    await setRole(me.characterId, me.character, 'officer');     // the old leader stays on as an officer
    await setRole(r.character_id, r.name, 'leader');
  } else if (b.action === 'settings') {
    const ns = {};
    for (const k of Object.keys(DEFAULT_SETTINGS)) ns[k] = b.settings && k in b.settings ? !!b.settings[k] : T.settings[k];
    await env.DB.prepare('INSERT INTO tribe_settings (cycle,tribe,json,updated) VALUES (?,?,?,?) ON CONFLICT(cycle,tribe) DO UPDATE SET json=excluded.json, updated=excluded.updated').bind(cy, tribe, JSON.stringify(ns), now).run();
  } else throw fail('Unknown action');
  return { ok: true, ...(await tribeView(env, me)) };
}

// ---------------------------------------------------------------- admin (you): list, export and clear old cycles
async function admin(what, req, url, env, me) {
  if (!(env.ADMIN_ADDRS || '').toLowerCase().split(/[\s,]+/).includes(me.address.toLowerCase())) throw fail('Admins only', 403);
  const cycles = (await env.DB.prepare('SELECT pkg, first_seen, label FROM cycles ORDER BY first_seen').all()).results;
  const latest = cycles.length ? cycles[cycles.length - 1].pkg : null;
  const count = async pkg => env.DB.prepare(`SELECT (SELECT COUNT(*) FROM dist WHERE scope LIKE ?1) AS distances, (SELECT COUNT(*) FROM places WHERE scope LIKE ?1) AS nodes, (SELECT COUNT(*) FROM sysdetail WHERE scope LIKE ?1) AS systems,
    (SELECT COUNT(*) FROM roles WHERE cycle = ?2) AS roles, (SELECT COUNT(*) FROM tribe_moves WHERE pkg = ?2) AS history`).bind('%@' + pkg, pkg).first();
  if (what === 'cycles') return { ok: true, current: latest, cycles: await Promise.all(cycles.map(async c => ({ ...c, current: c.pkg === latest, ...(await count(c.pkg)) }))) };
  const pkg = url.searchParams.get('cycle') || (await req.clone().json().catch(() => ({}))).cycle;
  if (!cycles.some(c => c.pkg === pkg)) throw fail('Unknown cycle');
  const lk = '%@' + pkg, all = (sql, ...a) => env.DB.prepare(sql).bind(...a).all().then(r => r.results);
  if (what === 'export') return { ok: true, cycle: cycles.find(c => c.pkg === pkg), exported: new Date().toISOString(),
    dist: await all('SELECT * FROM dist WHERE scope LIKE ?', lk), places: await all('SELECT * FROM places WHERE scope LIKE ?', lk), systems: await all('SELECT * FROM sysdetail WHERE scope LIKE ?', lk), suggestions: await all('SELECT * FROM sysprop WHERE scope LIKE ?', lk),
    roles: await all('SELECT * FROM roles WHERE cycle = ?', pkg), settings: await all('SELECT * FROM tribe_settings WHERE cycle = ?', pkg),
    carry: await all('SELECT * FROM carry WHERE scope LIKE ?', lk), tribeHistory: await all('SELECT * FROM tribe_moves WHERE pkg = ?', pkg) };
  if (what === 'clear' && req.method === 'POST') {
    if (pkg === latest) throw fail('That is the current cycle: it can only be cleared once a newer one has started', 400);
    const b = env.DB;
    await b.batch([b.prepare('DELETE FROM dist WHERE scope LIKE ?').bind(lk), b.prepare('DELETE FROM places WHERE scope LIKE ?').bind(lk), b.prepare('DELETE FROM sysdetail WHERE scope LIKE ?').bind(lk), b.prepare('DELETE FROM sysprop WHERE scope LIKE ?').bind(lk),
      b.prepare('DELETE FROM roles WHERE cycle = ?').bind(pkg), b.prepare('DELETE FROM tribe_settings WHERE cycle = ?').bind(pkg),
      b.prepare('DELETE FROM carry WHERE scope LIKE ?').bind(lk), b.prepare('DELETE FROM tribe_moves WHERE pkg = ?').bind(pkg),
      b.prepare('DELETE FROM chain_scan WHERE k LIKE ?').bind('%:' + pkg)]);
    return { ok: true, cleared: pkg };
  }
  throw fail('Not found', 404);
}

async function roomFor(env, table, scope) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE scope=?`).bind(scope).first();
  if (r && r.n >= MAX_ROWS) throw fail('Storage limit reached for this tribe', 429);
}

// ---------------------------------------------------------------- Sui signatures
// A Sui signature is flag || ... ; flag 0 = Ed25519, 2 = Secp256r1 (passkeys), 5 = zkLogin.
async function verifyPersonalMessage(msgBytes, sigB64, address, env) {
  const sig = b64d(sigB64);
  const flag = sig[0];
  if (flag === 5) return verifyZkLogin(msgBytes, sigB64, address, env);
  // signed bytes: blake2b-256( intent [3,0,0] || bcs(vector<u8>) )
  const intent = concat(new Uint8Array([3, 0, 0]), uleb(msgBytes.length), msgBytes);
  const digest = blake2b(intent, 32);
  if (flag === 0) {
    const s = sig.slice(1, 65), pk = sig.slice(65, 97);
    if (pk.length !== 32) throw fail('Bad signature');
    if (toHex(blake2b(concat(new Uint8Array([0]), pk), 32)) !== address.slice(2)) throw fail('Signature is from a different wallet');
    const key = await crypto.subtle.importKey('raw', pk, { name: 'Ed25519' }, false, ['verify']);
    if (!(await crypto.subtle.verify({ name: 'Ed25519' }, key, s, digest))) throw fail('Signature check failed');
    return;
  }
  if (flag === 2) {
    const s = sig.slice(1, 65), pk = sig.slice(65, 98);
    if (toHex(blake2b(concat(new Uint8Array([2]), pk), 32)) !== address.slice(2)) throw fail('Signature is from a different wallet');
    const key = await crypto.subtle.importKey('raw', p256Uncompress(pk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, s, digest))) throw fail('Signature check failed');
    return;
  }
  throw fail('This wallet signature type is not supported yet (flag ' + flag + ')');
}
async function verifyZkLogin(msgBytes, sigB64, address, env) {
  const q = `query($b:Base64!,$s:Base64!,$a:SuiAddress!){verifyZkLoginSignature(bytes:$b,signature:$s,intentScope:PERSONAL_MESSAGE,author:$a){success}}`;
  const d = await gql(env, q, { b: b64e(msgBytes), s: sigB64, a: address });
  if (!(d.verifyZkLoginSignature && d.verifyZkLoginSignature.success)) throw fail('Signature check failed');
}

// ---------------------------------------------------------------- who is this (Sui: wallet -> PlayerProfile -> Character)
async function lookupCharacter(address, env) {
  const q = `query($o:SuiAddress!,$after:String){address(address:$o){objects(first:50,after:$after){pageInfo{hasNextPage endCursor}nodes{contents{type{repr}json}}}}}`;
  let after = null, prof = null;
  for (let i = 0; i < 10 && !prof; i++) {
    const d = await gql(env, q, { o: address, after });
    const conn = d.address && d.address.objects;
    if (!conn) break;
    prof = conn.nodes.find(n => n.contents && n.contents.type.repr.endsWith('::character::PlayerProfile'));
    if (!conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  if (!prof) throw fail('No EVE Frontier character found for this wallet');
  const cid = prof.contents.json.character_id;
  const d = await gql(env, `query($id:SuiAddress!){object(address:$id){asMoveObject{contents{type{repr} json}}}}`, { id: cid });
  const cc = d.object && d.object.asMoveObject && d.object.asMoveObject.contents, ch = cc && cc.json;
  const cycle = (cc && cc.type && cc.type.repr || '').split('::')[0] || LEGACY_CYCLE;
  if (!ch) throw fail('Could not read your character');
  const tribeId = Number(ch.tribe_id) || null;
  let tribeName = STARTER_TRIBES[tribeId] || null;
  if (!tribeName && tribeId) {
    try {
      const r = await fetch((env.WORLD_API || 'https://world-api-stillness.live.pub.evefrontier.com') + '/v2/tribes/' + tribeId);
      if (r.ok) { const t = await r.json(); tribeName = t.name ? t.name + (t.nameShort ? ' [' + t.nameShort + ']' : '') : null; }
    } catch (e) { /* name is only for display */ }
  }
  return { characterId: cid, cycle, name: ch.metadata && ch.metadata.name || 'Unknown', tribeId, tribeName: tribeName || (tribeId ? 'Tribe ' + tribeId : null) };
}
async function gql(env, query, variables) {
  const r = await fetch(env.SUI_GRAPHQL || 'https://graphql.testnet.sui.io/graphql', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const j = await r.json();
  if (j.errors && j.errors.length) throw fail('Sui lookup failed: ' + j.errors[0].message, 502);
  return j.data || {};
}

// ---------------------------------------------------------------- tribe history (TEST): who joined each tribe, and when
// Tribe moves are admin calls to <world>::character::update_tribe; new characters come with CharacterCreatedEvent.
// Each call reads a few more pages of that history (oldest first) into D1, so it fills in over several calls.
// Note: Sui's index only keeps filtered history for a rolling window (about 90 days), so very old founding may be out of reach.
const SCAN_PAGES = 18;   // GraphQL pages per call (Cloudflare limits outgoing requests per call)
async function scanHistory(env, pkg, pages) {
  let budget = pages;
  const created = await scanStream(env, pkg, 'created:' + pkg, () => budget-- > 0, async after => {
    const d = await gql(env, `query($t:String!,$a:String){events(first:50,after:$a,filter:{type:$t}){pageInfo{hasNextPage endCursor}nodes{timestamp contents{json} transaction{digest}}}}`, { t: pkg + '::character::CharacterCreatedEvent', a: after });
    const c = d.events;
    return { page: c.pageInfo, rows: c.nodes.filter(n => Number(n.contents.json.tribe_id) >= PLAYER_TRIBE_MIN).map(n => ({ cid: n.contents.json.character_id, name: null, from: null, to: Number(n.contents.json.tribe_id), at: n.timestamp, how: 'created', tx: n.transaction && n.transaction.digest || n.timestamp })) };
  });
  const moved = await scanStream(env, pkg, 'moved:' + pkg, () => budget-- > 0, async after => {
    const d = await gql(env, `query($f:String!,$a:String){transactions(first:50,after:$a,filter:{function:$f}){pageInfo{hasNextPage endCursor}nodes{digest effects{timestamp objectChanges{nodes{address inputState{asMoveObject{contents{json}}} outputState{asMoveObject{contents{type{repr} json}}}}}}}}}`, { f: pkg + '::character::update_tribe', a: after });
    const c = d.transactions, rows = [];
    c.nodes.forEach(t => (t.effects && t.effects.objectChanges && t.effects.objectChanges.nodes || []).forEach(ch => {
      const o = ch.outputState && ch.outputState.asMoveObject && ch.outputState.asMoveObject.contents;
      if (!o || !o.type.repr.endsWith('::character::Character')) return;
      const i = ch.inputState && ch.inputState.asMoveObject && ch.inputState.asMoveObject.contents.json;
      const from = i ? Number(i.tribe_id) : null, to = Number(o.json.tribe_id);
      if (from === to || !((from || 0) >= PLAYER_TRIBE_MIN || to >= PLAYER_TRIBE_MIN)) return;
      rows.push({ cid: ch.address, name: o.json.metadata && o.json.metadata.name || null, from, to, at: t.effects.timestamp, how: 'moved', tx: t.digest });
    }));
    return { page: c.pageInfo, rows };
  });
  return { created, moved, complete: created.done && moved.done };
}
async function tribeFounder(url, env, me) {
  const tribe = Number(url.searchParams.get('tribe')) || me.tribeId;
  if (tribe !== me.tribeId && !(env.ADMIN_ADDRS || '').toLowerCase().includes(me.address.toLowerCase())) throw fail('You can only look up your own tribe', 403);
  const pkg = env.WORLD_PKG || me.cycle;
  const scan = await scanHistory(env, pkg, Number(env.SCAN_PAGES) || SCAN_PAGES);
  // one row per person: their first arrival in the tribe; "still in" from their latest move
  const joins = (await env.DB.prepare(`SELECT f.character_id, COALESCE(f.name, (SELECT MAX(name) FROM tribe_moves x WHERE x.character_id = f.character_id AND x.pkg = ?1)) AS name, f.at, f.how FROM
    (SELECT character_id, name, at, how, ROW_NUMBER() OVER (PARTITION BY character_id ORDER BY at) AS rn FROM tribe_moves WHERE pkg = ?1 AND tribe_to = ?2) f WHERE f.rn = 1 ORDER BY f.at LIMIT 15`).bind(pkg, tribe).all()).results;
  const ros = await roster(env, pkg, tribe), inT = new Set(ros.map(r => r.character_id));
  const counts = await env.DB.prepare('SELECT SUM(tribe_to = ?2) AS joined, SUM(tribe_from = ?2) AS left FROM tribe_moves WHERE pkg = ?1').bind(pkg, tribe).first();
  const list = joins.map(j => ({ ...j, stillIn: scan.complete ? inT.has(j.character_id) : null }));
  const sameMinute = list.length > 3 && list[0].how === 'created' && new Date(list[3].at) - new Date(list[0].at) < 60000;
  return {
    ok: true, tribe, pkg, scan,
    founder: list[0] || null,
    leaderGuess: ros[0] ? { character_id: ros[0].character_id, name: ros[0].name, at: ros[0].first_at } : null,
    warning: !scan.complete ? 'Still reading the history: call again until scan.complete is true.' :
      sameMinute ? "The first members all arrived within a minute as new characters: looks like a bulk import (for example a cycle start), so the founder can't be read from this." :
      !list.length ? 'No joins found in the readable history (the chain index may not reach back to when this tribe started).' : null,
    earliestJoins: list, members: ros.length,
    joinedTotal: counts && counts.joined || 0, leftTotal: counts && counts.left || 0
  };
}
async function scanStream(env, pkg, key, more, page) {
  let st = await env.DB.prepare('SELECT * FROM chain_scan WHERE k = ?').bind(key).first() || { k: key, cursor: null, done: 0, first_at: null, last_at: null, rows: 0 };
  let pages = 0, hasNext = !st.done;
  if (st.done) hasNext = true; // finished before: check for anything new since
  while (hasNext && more()) {
    const { page: p, rows } = await page(st.cursor);
    pages++;
    if (rows.length) await env.DB.batch(rows.map(r => env.DB.prepare('INSERT OR IGNORE INTO tribe_moves (character_id, name, tribe_from, tribe_to, at, how, tx, pkg) VALUES (?,?,?,?,?,?,?,?)').bind(r.cid, r.name, r.from, r.to, r.at, r.how, r.tx, pkg)));
    for (const r of rows) {
      if (!st.first_at || r.at < st.first_at) st.first_at = r.at;
      if (!st.last_at || r.at > st.last_at) st.last_at = r.at;
    }
    st.rows = (st.rows || 0) + rows.length;
    if (p.endCursor) st.cursor = p.endCursor;
    hasNext = p.hasNextPage;
    st.done = hasNext ? 0 : 1;
  }
  await env.DB.prepare('INSERT INTO chain_scan (k, cursor, done, first_at, last_at, rows, updated) VALUES (?,?,?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET cursor=excluded.cursor, done=excluded.done, first_at=excluded.first_at, last_at=excluded.last_at, rows=excluded.rows, updated=excluded.updated')
    .bind(key, st.cursor, st.done, st.first_at, st.last_at, st.rows, Date.now()).run();
  return { done: !!st.done, pagesThisCall: pages, rowsSeen: st.rows, oldest: st.first_at, newest: st.last_at };
}

// ---------------------------------------------------------------- session tokens (HMAC-signed, nothing stored)
async function hmac(secret, data) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data)));
}
async function signToken(claims, secret) {
  const body = b64u(new TextEncoder().encode(JSON.stringify(claims)));
  return body + '.' + b64u(await hmac(secret, body));
}
async function checkToken(tok, secret) {
  const [body, mac] = tok.split('.');
  if (!body || !mac) return null;
  const want = b64u(await hmac(secret, body));
  if (want.length !== mac.length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ mac.charCodeAt(i);
  if (diff) return null;
  try { return JSON.parse(new TextDecoder().decode(b64d(body.replace(/-/g, '+').replace(/_/g, '/')))); } catch (e) { return null; }
}

// ---------------------------------------------------------------- helpers
function corsHeaders(req, env) {
  const o = req.headers.get('Origin') || '';
  const ok = ['https://evefrontierplanner.com', 'https://www.evefrontierplanner.com',
              ...String(env.ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)];
  const h = { 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, authorization, x-efp-sandbox', 'Vary': 'Origin' };
  if (ok.includes(o)) h['Access-Control-Allow-Origin'] = o;
  return h;
}
function json(o, status, headers) { return new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...headers } }); }
function fail(m, status) { const e = new Error(m); e.status = status || 400; return e; }
function normAddr(a) { a = String(a || '').toLowerCase(); if (!/^0x[0-9a-f]{1,64}$/.test(a)) throw fail('Bad wallet address'); return '0x' + a.slice(2).padStart(64, '0'); }
function b64d(s) { const bin = atob(String(s || '')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
function b64e(u) { let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); }
function b64u(u) { return b64e(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function toHex(u) { return [...u].map(x => x.toString(16).padStart(2, '0')).join(''); }
function concat(...a) { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; }
function uleb(n) { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return new Uint8Array(o); }
function p256Uncompress(c) { // 33-byte compressed P-256 point -> 65-byte uncompressed
  const p = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn, b = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
  const x = BigInt('0x' + toHex(c.slice(1)));
  const pw = (a, e) => { let r = 1n; a %= p; while (e) { if (e & 1n) r = r * a % p; a = a * a % p; e >>= 1n; } return r; };
  let y = pw((x * x * x - 3n * x + b) % p, (p + 1n) / 4n);
  if ((y & 1n) !== BigInt(c[0] & 1)) y = p - y;
  const hx = v => v.toString(16).padStart(64, '0');
  return Uint8Array.from(('04' + hx(x) + hx(y)).match(/../g).map(h => parseInt(h, 16)));
}
// BLAKE2b (RFC 7693), small and dependency-free
function blake2b(input, outlen) {
  const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
  const S = [[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],[14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],[11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],[7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],[9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],[2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],[12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],[13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],[6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],[10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0]];
  const M64 = (1n << 64n) - 1n, rot = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & M64;
  const h = IV.slice(); h[0] ^= 0x01010000n ^ BigInt(outlen);
  const blocks = Math.max(1, Math.ceil(input.length / 128));
  for (let bi = 0; bi < blocks; bi++) {
    const last = bi === blocks - 1, blk = new Uint8Array(128);
    blk.set(input.slice(bi * 128, bi * 128 + 128));
    const m = []; for (let i = 0; i < 16; i++) { let w = 0n; for (let j = 7; j >= 0; j--) w = (w << 8n) | BigInt(blk[i * 8 + j]); m.push(w); }
    const v = [...h, ...IV];
    const t = BigInt(last ? input.length : (bi + 1) * 128);
    v[12] ^= t & M64; v[13] ^= t >> 64n; if (last) v[14] ^= M64;
    const G = (a, b, c, d, x, y) => {
      v[a] = (v[a] + v[b] + x) & M64; v[d] = rot(v[d] ^ v[a], 32); v[c] = (v[c] + v[d]) & M64; v[b] = rot(v[b] ^ v[c], 24);
      v[a] = (v[a] + v[b] + y) & M64; v[d] = rot(v[d] ^ v[a], 16); v[c] = (v[c] + v[d]) & M64; v[b] = rot(v[b] ^ v[c], 63); };
    for (let r = 0; r < 12; r++) { const s = S[r % 10];
      G(0,4,8,12,m[s[0]],m[s[1]]); G(1,5,9,13,m[s[2]],m[s[3]]); G(2,6,10,14,m[s[4]],m[s[5]]); G(3,7,11,15,m[s[6]],m[s[7]]);
      G(0,5,10,15,m[s[8]],m[s[9]]); G(1,6,11,12,m[s[10]],m[s[11]]); G(2,7,8,13,m[s[12]],m[s[13]]); G(3,4,9,14,m[s[14]],m[s[15]]); }
    for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  }
  const out = new Uint8Array(outlen);
  for (let i = 0; i < outlen; i++) out[i] = Number((h[i >> 3] >> BigInt(8 * (i & 7))) & 0xffn);
  return out;
}
