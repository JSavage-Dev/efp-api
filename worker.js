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
//   Map contents arrive locked by the browser ({k, enc}); see "end-to-end encryption" below.
//
// Sharing scope: a player in a starter tribe (tribe id below 98000000, e.g. Clonebank 86 = 1000167)
// gets scope "private" - only they see their data. Anyone in a player tribe gets scope "tribe:<id>".

const SITE_TAG = 'evefrontierplanner.com sign-in';
const MAX_AGE_MIN = 10;          // a signed sign-in message is good for this long
const SESSION_HOURS = 12;        // a session token lasts this long, then the page renews it quietly...
const RENEW_DAYS = 30;           // ...re-checking the tribe on the chain each time, for up to this long after signing in
const PLAYER_TRIBE_MIN = 98000000;
const STARTER_TRIBES = { 1000167: 'Clonebank 86' };

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      if (url.pathname.endsWith('/api/login') && req.method === 'POST') return json(await login(req, env), 200, cors);
      if (url.pathname.endsWith('/api/renew') && req.method === 'POST') return json(await renew(req, env), 200, cors);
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
      if (['tribe', 'carry', 'sysreview', 'keys', 'rewrite', 'trash', 'audit', 'stock', 'claim', 'circle'].includes(route) || route.startsWith('admin/')) {
        const me = await readSession(req, env);
        if (!me) return json({ ok: false, error: 'Please sign in again' }, 401, cors);
        if (!env.DB) throw fail('Server has no database connected (binding DB)', 500);
        await ensureTables(env);
        if (route === 'tribe') return json(req.method === 'GET' ? await tribeView(env, me) : await tribeAction(req, env, me), 200, cors);
        if (route === 'carry') return json(await carryOver(req, env, me), 200, cors);
        if (route === 'sysreview') return json(await sysReview(req, env, me), 200, cors);
        if (route === 'keys') return json(req.method === 'GET' ? await keysView(req, env, me) : await keysAction(req, env, me), 200, cors);
        if (route === 'rewrite') return json(await rewrite(req, env, me), 200, cors);
        if (route === 'trash') return json(await trashRoute(req, env, me), 200, cors);
        if (route === 'audit') return json(await auditRoute(req, env, me, url), 200, cors);
        if (route === 'stock') return json(await stockRoute(req, env, me), 200, cors);
        if (route === 'claim') return json(await claimRoute(req, env, me), 200, cors);
        if (route === 'circle') return json(await circleRoute(req, env, me), 200, cors);
        if (route === 'admin/sandbox-people') {
          if (!isAdmin(env, me)) throw fail('Admins only', 403);
          let gone = await sandboxGone(env);
          if (req.method === 'POST') {
            const b = await req.json().catch(() => ({})), id = 'sbx:' + String(b.id || '');
            if (!SBX_PEOPLE.some(p => p[0] === id)) throw fail('Unknown player');
            gone = b.inTribe ? gone.filter(g => g !== id) : [...new Set([...gone, id])];
            await env.DB.prepare('INSERT INTO tribe_settings (cycle,tribe,json,updated) VALUES (?,?,?,?) ON CONFLICT(cycle,tribe) DO UPDATE SET json=excluded.json, updated=excluded.updated')
              .bind(SBX_STATE, SANDBOX_TRIBE, JSON.stringify({ gone }), Date.now()).run();
          }
          return json({ ok: true, people: SBX_PEOPLE.map(([id, name]) => ({ id: id.slice(4), name, inTribe: !gone.includes(id) })) }, 200, cors);
        }
        if (route === 'admin/sandbox-reset') { if (!me.sandbox) throw fail('Turn the sandbox on first', 400); return json(await sandboxReset(env, me), 200, cors); }
        return json(await admin(route.slice(6), req, url, env, me), 200, cors);
      }
      if (route === 'fit' || route.startsWith('fit/')) {   // short links for shared ship fits (public: no sign-in)
        if (!env.DB) throw fail('Server has no database connected (binding DB)', 500);
        await ensureTables(env);
        return json(await fitRoute(route, req, env), 200, cors);
      }
      if (route === 'dev' || route.startsWith('dev/')) {   // Dev Corner: reading is public, posting needs a session
        if (!env.DB) throw fail('Server has no database connected (binding DB)', 500);
        await ensureTables(env);
        const me = await readSession(req, env);
        return json(await devRoute(route.slice(4), req, env, me, url), 200, cors);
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
  if (env.DB) { await ensureTables(env); await noteCycle(env, who); }
  const claims = { a: address, c: who.characterId, n: who.name, t: who.tribeId, tn: who.tribeName, s: scope, cy: who.cycle,
                   si: Date.now(), exp: Date.now() + SESSION_HOURS * 3600000 };
  return { ok: true, token: await signToken(claims, env.SESSION_SECRET), ...view(claims) };
}
// A session (even one just ran out) is renewed without a new wallet signature for up to RENEW_DAYS after signing in.
// The character and tribe are read from the chain again every time, so leaving a tribe still takes effect within hours.
async function renew(req, env, lookup = lookupCharacter) {
  if (!env.SESSION_SECRET) throw fail('Server is missing SESSION_SECRET', 500);
  const h = req.headers.get('Authorization') || '', tok = h.startsWith('Bearer ') ? h.slice(7) : '';
  const c = tok && await checkToken(tok, env.SESSION_SECRET);
  if (!c || !c.si || !c.cy || Date.now() - c.si > RENEW_DAYS * 86400000) throw fail('Please sign in again with EVE Vault', 401);
  const who = await lookup(c.a, env);
  if (!who || !who.characterId) throw fail('Please sign in again with EVE Vault', 401);
  if (env.DB && who.kind) { await ensureTables(env); await noteCycle(env, who); }
  const scope = who.tribeId && who.tribeId >= PLAYER_TRIBE_MIN ? 'tribe:' + who.tribeId : 'private';
  const claims = { a: c.a, c: who.characterId, n: who.name, t: who.tribeId, tn: who.tribeName, s: scope, cy: who.cycle,
                   si: c.si, exp: Date.now() + SESSION_HOURS * 3600000 };
  return { ok: true, token: await signToken(claims, env.SESSION_SECRET), ...view(claims) };
}
function view(c) {
  return { address: c.a, character: c.n, characterId: c.c, tribeId: c.t, tribe: c.tn, scope: c.s, cycle: c.cy,
           shared: c.s !== 'private', expires: new Date(c.exp).toISOString() };
}
// Admin sandbox: with the header x-efp-sandbox: leader|officer|member, an admin acts inside a pretend tribe
// (id 1, "Sandbox tribe") with made-up members and sample data, to try each role. Real tribes are never touched.
// With x-efp-sandbox: as:<id> the admin acts AS one of the made-up players instead (their own pretend wallet,
// private map, browser keys and real role in the sandbox tribe), to test joining, key hand-offs and leaving.
const SANDBOX_TRIBE = 1, SANDBOX_PREV = 'sandbox-previous-cycle';
const SBX_PEOPLE = [['sbx:lead', 'Sandbox Founder'], ['sbx:off', 'Sandbox Officer'], ['sbx:m1', 'Sandbox Member A'], ['sbx:m2', 'Sandbox Member B'], ['sbx:new', 'Sandbox Newcomer']];
const SBX_STATE = 'sandbox-state';   // tribe_settings row (tribe 1) listing made-up players who have left
async function sandboxGone(env) {
  try {   // (read before the tables are made on a brand-new database)
    const r = await env.DB.prepare('SELECT json FROM tribe_settings WHERE cycle = ? AND tribe = ?').bind(SBX_STATE, SANDBOX_TRIBE).first();
    return (r && JSON.parse(r.json).gone) || [];
  } catch (e) { return []; }
}
const isAdmin = (env, me) => !!me && (env.ADMIN_ADDRS || '').toLowerCase().split(/[\s,]+/).includes(String(me.realAddress || me.address).toLowerCase());
async function readSession(req, env) {
  const me = await readSession0(req, env);
  const sb = me && req.headers.get('x-efp-sandbox');
  if (!me || !sb || !isAdmin(env, me)) return me;
  if (['leader', 'officer', 'member'].includes(sb)) return { ...me, realAddress: me.address, tribeId: SANDBOX_TRIBE, tribe: 'Sandbox tribe', scope: 'tribe:' + SANDBOX_TRIBE, shared: true, sandbox: sb };
  const m = /^as:([a-z0-9]{1,8})$/.exec(sb), p = m && SBX_PEOPLE.find(x => x[0] === 'sbx:' + m[1]);
  if (!p) return me;
  const gone = (await sandboxGone(env)).includes(p[0]);   // a made-up player who left is in no shared tribe
  return { ...me, realAddress: me.address, address: p[0], characterId: p[0], character: p[1], tribeId: gone ? null : SANDBOX_TRIBE,
           tribe: gone ? 'No tribe (left the Sandbox tribe)' : 'Sandbox tribe', scope: gone ? 'private' : 'tribe:' + SANDBOX_TRIBE, shared: !gone, sandbox: sb, persona: p[0] };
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
  rows.push(DB.prepare('INSERT OR IGNORE INTO roles (cycle,tribe,char_id,name,role,by_name,updated) VALUES (?,?,?,?,?,?,?)').bind(me.cycle, SANDBOX_TRIBE, SBX_PEOPLE[1][0], SBX_PEOPLE[1][1], 'officer', 'sandbox', now));
  await DB.batch(rows);
}
async function sandboxReset(env, me) {
  const t = 'tribe:' + SANDBOX_TRIBE + '@%', DB = env.DB;
  await DB.prepare('DELETE FROM trash WHERE scope LIKE ?').bind(t).run().catch(() => {});
  await DB.batch([DB.prepare('DELETE FROM dist WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM places WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM sysdetail WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM sysprop WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM carry WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM scope_keys WHERE scope LIKE ?').bind(t), DB.prepare('DELETE FROM keywraps WHERE kid NOT IN (SELECT kid FROM scope_keys)'),
    DB.prepare('DELETE FROM roles WHERE tribe = ?').bind(SANDBOX_TRIBE), DB.prepare('DELETE FROM tribe_settings WHERE tribe = ?').bind(SANDBOX_TRIBE)]);
  // the made-up players' own data, browsers and keys go too
  const pm = 'me:sbx:%';
  await DB.batch([DB.prepare('DELETE FROM dist WHERE scope LIKE ?').bind(pm), DB.prepare('DELETE FROM places WHERE scope LIKE ?').bind(pm), DB.prepare('DELETE FROM sysdetail WHERE scope LIKE ?').bind(pm),
    DB.prepare('DELETE FROM carry WHERE scope LIKE ?').bind(pm), DB.prepare('DELETE FROM scope_keys WHERE scope LIKE ?').bind(pm),
    DB.prepare("DELETE FROM keywraps WHERE device IN (SELECT id FROM devices WHERE addr LIKE 'sbx:%')"), DB.prepare("DELETE FROM devices WHERE addr LIKE 'sbx:%'"),
    DB.prepare('DELETE FROM keywraps WHERE kid NOT IN (SELECT kid FROM scope_keys)')]);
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
  const T = me.shared ? await tribeState(env, me) : null, member = !!T && T.role !== 'leader', set = perms(T, me.characterId);   // member: anyone the leader's limits can apply to
  if (route === 'space' && req.method === 'GET') {
    // ?cycle=previous shows last cycle's data, read-only
    let rc = cy, ro = false;
    if (url && url.searchParams.get('cycle') === 'previous') { rc = await prevOf(env, me); ro = true; if (!rc) return { ok: true, readOnly: true, dist: [], places: [], systems: [] }; }
    const m2 = 'me:' + me.address + '@' + rc, t2 = me.shared ? 'tribe:' + me.tribeId + '@' + rc : null, scopes = t2 ? [m2, t2] : [m2];
    // ?groups=1 (pages that know about circles and the master map): your circles' maps too, and the master map
    const groups = !!(url && url.searchParams.get('groups') === '1'), circles = groups ? await myCircles(env, me) : [];
    for (const c of circles) scopes.push('circle:' + c.id + '@' + rc);
    const q = '(' + scopes.map(() => '?').join(',') + ')';
    let dist = (await env.DB.prepare(`SELECT id,scope,a,b,ly,kid,enc,by_name,by_addr,updated FROM dist WHERE scope IN ${q} ORDER BY updated DESC`).bind(...scopes).all()).results;
    let places = (await env.DB.prepare(`SELECT id,scope,label,sys,ls,kid,enc,by_name,by_addr,updated FROM places WHERE scope IN ${q} ORDER BY updated DESC`).bind(...scopes).all()).results;
    let systems = (await env.DB.prepare(`SELECT rowid AS id,scope,sys,data,kid,enc,by_name,by_addr,updated FROM sysdetail WHERE scope IN ${q} ORDER BY updated DESC`).bind(...scopes).all()).results;
    // what the leader lets members see (your own entries always show)
    if (member) {
      if (!set.seeDist) dist = dist.filter(r => r.scope !== t2 || r.by_addr === me.address);
      if (!set.seePlaces) places = places.filter(r => r.scope !== t2 || r.by_addr === me.address);
      if (!set.seeScans) systems = systems.filter(r => r.scope !== t2 || r.by_addr === me.address);
    }
    const hideNames = member && !set.seeNames;
    const tag = r => ({ ...r, kid: r.kid || undefined, enc: r.enc || undefined, shared: r.scope !== m2, to: groups ? (r.scope === m2 ? 'me' : r.scope === t2 ? 'tribe' : 'c:' + r.scope.slice(7).split('@')[0]) : undefined, scope: undefined, mine: r.by_addr === me.address, by_name: hideNames && r.scope === t2 && r.by_addr !== me.address ? 'a tribemate' : r.by_name, by_addr: undefined });
    const you = { address: me.realAddress || me.address, character: me.character, tribe: me.tribe, shared: me.shared, cycle: cy, role: T ? T.role : null, leader: T && T.leader ? T.leader.name : null,
      limited: member ? Object.keys(DEFAULT_SETTINGS).filter(k => !set[k]) : [], settings: T ? publicSettings(T.settings) : null, mine: T ? set : null, admin: isAdmin(env, me), sandbox: me.sandbox || null, carry: ro ? null : await carryNeeded(env, me, T) };
    // scan suggestions: members see their own waiting ones; officers and the leader get the review list
    let pending = [], review = [];
    if (!ro && t2) {
      const rows = (await env.DB.prepare('SELECT p.id,p.sys,p.data,p.kid,p.enc,p.base,p.by_addr,p.by_name,p.created,(SELECT updated FROM sysdetail d WHERE d.scope=p.scope AND d.sys_key=p.sys_key) AS cur FROM sysprop p WHERE p.scope=? ORDER BY p.created').bind(t2).all()).results;
      const out = r => { let data = null; if (!r.kid) try { data = JSON.parse(r.data) } catch (e) {} return { id: r.id, sys: r.sys, data, kid: r.kid || undefined, enc: r.enc || undefined, by_name: r.by_name, created: r.created, base: r.base, current: r.cur, outdated: !!(r.cur && r.base !== r.cur), mine: r.by_addr === me.address } };
      pending = rows.filter(r => r.by_addr === me.address).map(out);
      if (T && T.role !== 'member' && set.review) review = rows.map(out);
    }
    const extra = groups ? { circles: circles.map(c => ({ id: c.id, name: c.name, extras: !!c.extras })), master: await masterView(env, me, rc) } : {};
    return { ok: true, readOnly: ro, you, pending, review, ...extra, dist: dist.map(tag), places: places.map(tag), systems: systems.map(r => { const t = tag(r); t.data = null; if (!r.kid) try { t.data = JSON.parse(r.data) } catch (e) {} return t }) };
  }
  const b = await req.json().catch(() => ({}));
  if (b.to === 'master') return masterWrite(route, req, env, me, b);
  if (b.to === 'tribe') b.share = true;
  let scope = b.share ? (tribe || fail('You are in a starter tribe, so your data stays private', 403)) : mine;
  if (scope instanceof Error) throw scope;
  if (typeof b.to === 'string' && b.to.startsWith('c:')) {   // one of your circles: only its members' browsers hold its key
    const id = b.to.slice(2);
    if (!await env.DB.prepare('SELECT 1 AS x FROM circle_members WHERE circle = ? AND addr = ?').bind(id, me.address).first()) throw fail('You are not in that sharing group', 403);
    if (b.share) throw fail('Choose one place to share to', 400);
    scope = 'circle:' + id + '@' + cy;
  }
  const now = Date.now();
  // members' limits on the shared map, as the leader set them
  const guard = async (table, where, binds) => {
    if (!b.share || !member) return;
    const ex = await env.DB.prepare(`SELECT by_addr FROM ${table} WHERE ${where}`).bind(...binds).first();
    if (ex && ex.by_addr !== me.address && !set.memberEditOthers) throw fail("Your tribe leader hasn't allowed you to change other people's entries", 403);
    if (!ex && req.method !== 'DELETE' && !set.memberAdd) throw fail("Your tribe leader hasn't allowed you to add to the shared map", 403);
  };
  // the activity log: added / changed / removed, by lookup code only
  const was = async (table, where, binds) => b.share ? !!(await env.DB.prepare(`SELECT 1 AS x FROM ${table} WHERE ${where}`).bind(...binds).first()) : false;
  const log = (act, tbl, k) => b.share ? audit(env, me, scope, act, tbl, k) : null;
  // contents arrive locked by the browser: k = a lookup code (the same name always gives the same code, but the
  // server can't turn it back into the name), enc = the locked contents. Only the tribe's browsers hold the key.
  const s = sealed(b, req.method === 'DELETE' ? 0 : route === 'sys' ? 98304 : 2048);
  if (s.kid && s.kid !== await currentKid(env, scope)) throw fail('Your map key changed: reload the page and try again', 409);
  const bin = (tbl, what) => b.share ? binIt(env, me, tbl, scope, s.k, what, now) : null;
  if (route === 'dist') {
    await guard('dist', "scope=? AND a_key=? AND b_key=''", [scope, s.k]);
    const had = await was('dist', "scope=? AND a_key=? AND b_key=''", [scope, s.k]);
    await bin('dist', req.method === 'DELETE' ? 'removed' : 'changed');
    if (req.method === 'DELETE') {
      const r = await env.DB.prepare("DELETE FROM dist WHERE scope=? AND a_key=? AND b_key=''").bind(scope, s.k).run();
      if (r.meta.changes) await log('removed', 'dist', s.k);
      return { ok: true, removed: r.meta.changes };
    }
    await log(had ? 'changed' : 'added', 'dist', s.k);
    await roomFor(env, 'dist', scope);
    await env.DB.prepare(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','','',0,?,?,?,?,?)
      ON CONFLICT(scope,a_key,b_key) DO UPDATE SET kid=excluded.kid,enc=excluded.enc,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`)
      .bind(scope, s.k, s.kid, s.enc, me.address, me.character, now).run();
    return { ok: true };
  }
  if (route === 'place') {
    await guard('places', 'scope=? AND by_addr=? AND label=?', [scope, me.address, s.k]);
    const had = await was('places', 'scope=? AND by_addr=? AND label=?', [scope, me.address, s.k]);
    await bin('places', req.method === 'DELETE' ? 'removed' : 'changed');
    if (req.method === 'DELETE') {
      const r = await env.DB.prepare('DELETE FROM places WHERE scope=? AND by_addr=? AND label=?').bind(scope, me.address, s.k).run();
      if (r.meta.changes) await log('removed', 'places', s.k);
      return { ok: true, removed: r.meta.changes };
    }
    await log(had ? 'changed' : 'added', 'places', s.k);
    await roomFor(env, 'places', scope);
    await env.DB.prepare(`INSERT INTO places (scope,label,sys,sys_key,ls,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','',NULL,?,?,?,?,?)
      ON CONFLICT(scope,by_addr,label) DO UPDATE SET kid=excluded.kid,enc=excluded.enc,by_name=excluded.by_name,updated=excluded.updated`)
      .bind(scope, s.k, s.kid, s.enc, me.address, me.character, now).run();
    return { ok: true };
  }
  if (route === 'sys') {
    // a scanned system is one shared document per tribe: anyone allowed to add can update it (the newest save wins)
    const k = s.k;
    if (b.share && member) {
      const ex = await env.DB.prepare('SELECT by_addr FROM sysdetail WHERE scope=? AND sys_key=?').bind(scope, k).first();
      if (req.method === 'DELETE' && ex && ex.by_addr !== me.address && !set.memberEditOthers) throw fail("Your tribe leader hasn't allowed you to remove other people's scans", 403);
      if (req.method !== 'DELETE' && !set.memberAdd) throw fail("Your tribe leader hasn't allowed you to add to the shared map", 403);
    }
    const had = await was('sysdetail', 'scope=? AND sys_key=?', [scope, k]);
    if (req.method === 'DELETE' || !(b.share && member && !set.memberScanDirect)) await bin('sysdetail', req.method === 'DELETE' ? 'removed' : 'changed');
    if (req.method === 'DELETE') {
      const r = await env.DB.prepare('DELETE FROM sysdetail WHERE scope=? AND sys_key=?').bind(scope, k).run();
      if (r.meta.changes) await log('removed', 'sysdetail', k);
      return { ok: true, removed: r.meta.changes };
    }
    if (b.share && member && !set.memberScanDirect) {
      const cur = await env.DB.prepare('SELECT updated FROM sysdetail WHERE scope=? AND sys_key=?').bind(scope, k).first();
      const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM sysprop WHERE scope=?').bind(scope).first();
      if (cnt && cnt.n >= 500) throw fail('Too many scan suggestions are waiting: ask an officer to review them', 429);
      await env.DB.prepare(`INSERT INTO sysprop (scope,sys_key,sys,data,kid,enc,base,by_addr,by_name,created) VALUES (?,?,'','',?,?,?,?,?,?)
        ON CONFLICT(scope,sys_key,by_addr) DO UPDATE SET kid=excluded.kid,enc=excluded.enc,base=excluded.base,by_name=excluded.by_name,created=excluded.created`)
        .bind(scope, k, s.kid, s.enc, cur ? cur.updated : null, me.address, me.character, now).run();
      await log('suggested', 'sysdetail', k);
      return { ok: true, pending: true, updated: now };
    }
    await roomFor(env, 'sysdetail', scope);
    await env.DB.prepare(`INSERT INTO sysdetail (scope,sys_key,sys,data,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','',?,?,?,?,?)
      ON CONFLICT(scope,sys_key) DO UPDATE SET sys='',data='',kid=excluded.kid,enc=excluded.enc,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`)
      .bind(scope, k, s.kid, s.enc, me.address, me.character, now).run();
    await log(had ? 'changed' : 'added', 'sysdetail', k);
    return { ok: true, updated: now };
  }
  throw fail('Not found', 404);
}

// ---- the 30-day bin for the tribe map
const BIN = { dist: { key: "a_key = ? AND b_key = ''", kcol: 'a_key', by: false }, places: { key: 'by_addr = ? AND label = ?', kcol: 'label', by: true }, sysdetail: { key: 'sys_key = ?', kcol: 'sys_key', by: false } };
const BIN_DAYS = 30;
async function binIt(env, me, tbl, scope, k, what, now) {
  const t = BIN[tbl], DB = env.DB;
  const old = await DB.prepare(`SELECT kid, enc, by_addr, by_name, updated FROM ${tbl} WHERE scope = ? AND ${t.key}`).bind(scope, ...(t.by ? [me.address, k] : [k])).first();
  if (!old || !old.enc) return;
  // a run of saves counts as one change: only the version from before it is kept
  if (what === 'changed' && now - (old.updated || 0) < 3600e3) return;
  await DB.batch([DB.prepare('INSERT INTO trash (tbl, scope, k, kid, enc, by_addr, by_name, updated, what, gone_by, gone_name, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(tbl, scope, k, old.kid, old.enc, old.by_addr, old.by_name, old.updated, what, me.address, me.character, now),
    DB.prepare('DELETE FROM trash WHERE at < ?').bind(now - BIN_DAYS * 864e5),
    DB.prepare('DELETE FROM trash WHERE scope = ? AND id NOT IN (SELECT id FROM trash WHERE scope = ? ORDER BY at DESC LIMIT 2000)').bind(scope, scope)]);
}
async function trashRoute(req, env, me) {
  if (!me.shared) throw fail('Starter tribes have no shared map', 403);
  const T = await tribeState(env, me);
  if (T.role === 'member') throw fail('Only officers and the leader can see removed entries', 403);
  if (!perms(T, me.characterId).bin) throw fail("Your tribe leader hasn't given you the bin", 403);
  const scope = 'tribe:' + me.tribeId + '@' + me.cycle, DB = env.DB, now = Date.now();
  if (req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const r = await DB.prepare('SELECT * FROM trash WHERE id = ? AND scope = ?').bind(Number(b.id) || 0, scope).first();
    if (!r) throw fail('That entry is no longer in the bin', 404);
    if (b.action !== 'forget') {
      if (r.tbl === 'dist') await DB.prepare(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','','',0,?,?,?,?,?)
        ON CONFLICT(scope,a_key,b_key) DO UPDATE SET kid=excluded.kid,enc=excluded.enc,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`).bind(scope, r.k, r.kid, r.enc, r.by_addr, r.by_name, now).run();
      else if (r.tbl === 'places') await DB.prepare(`INSERT INTO places (scope,label,sys,sys_key,ls,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','',NULL,?,?,?,?,?)
        ON CONFLICT(scope,by_addr,label) DO UPDATE SET kid=excluded.kid,enc=excluded.enc,by_name=excluded.by_name,updated=excluded.updated`).bind(scope, r.k, r.kid, r.enc, r.by_addr, r.by_name, now).run();
      else await DB.prepare(`INSERT INTO sysdetail (scope,sys_key,sys,data,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','',?,?,?,?,?)
        ON CONFLICT(scope,sys_key) DO UPDATE SET sys='',data='',kid=excluded.kid,enc=excluded.enc,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`).bind(scope, r.k, r.kid, r.enc, r.by_addr, r.by_name, now).run();
    }
    await DB.prepare('DELETE FROM trash WHERE id = ?').bind(r.id).run();
    await audit(env, me, scope, b.action === 'forget' ? 'cleared from bin' : 'restored', r.tbl, r.k, r.by_name);
  }
  const rows = (await DB.prepare('SELECT id, tbl, kid, enc, by_name, updated, what, gone_name, at FROM trash WHERE scope = ? AND at > ? ORDER BY at DESC LIMIT 300').bind(scope, now - BIN_DAYS * 864e5).all()).results;
  return { ok: true, days: BIN_DAYS, items: rows };
}

// officers and the leader approve (publish, credited to the member) or reject a suggested scan
async function sysReview(req, env, me) {
  if (!me.shared) throw fail('Starter tribes have no shared map', 403);
  const T = await tribeState(env, me);
  if (T.role === 'member') throw fail('Only officers and the leader can review scans', 403);
  if (!perms(T, me.characterId).review) throw fail("Your tribe leader hasn't given you scan reviews", 403);
  const b = await req.json().catch(() => ({}));
  const scope = 'tribe:' + me.tribeId + '@' + me.cycle;
  const p = await env.DB.prepare('SELECT * FROM sysprop WHERE id=? AND scope=?').bind(Number(b.id) || 0, scope).first();
  if (!p) throw fail('That suggestion is gone (already reviewed?)', 404);
  if (b.action === 'approve') {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sysdetail (scope,sys_key,sys,data,kid,enc,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(scope,sys_key) DO UPDATE SET sys=excluded.sys,data=excluded.data,kid=excluded.kid,enc=excluded.enc,by_addr=excluded.by_addr,by_name=excluded.by_name,updated=excluded.updated`)
        .bind(scope, p.sys_key, p.sys, p.data, p.kid, p.enc, p.by_addr, p.by_name, now),
      env.DB.prepare('DELETE FROM sysprop WHERE id=?').bind(p.id)]);
    await audit(env, me, scope, 'approved', 'sysdetail', p.sys_key, p.by_name);
    return { ok: true, approved: p.id, sys: p.sys, updated: now };
  }
  if (b.action === 'reject') { await env.DB.prepare('DELETE FROM sysprop WHERE id=?').bind(p.id).run(); await audit(env, me, scope, 'rejected', 'sysdetail', p.sys_key, p.by_name); return { ok: true, rejected: p.id }; }
  throw fail('Choose approve or reject');
}

// ---------------------------------------------------------------- cycles
// Each game cycle runs on its own world package; that package id is the cycle id.
// Map data is stored per cycle (scope "...@<package>"), so a new cycle starts clean and the old one stays as an archive.
const LEGACY_CYCLE = '0x7be18d6294e533bedd9a5d70a96ce8d9d4b87a7c74188ba65d3fe966bbed9d92';   // cycle 7 (data saved before cycles existed)
let TABLES_OK = false;
// ---------------------------------------------------------------- short links for shared ship fits
// POST /api/fit {d} stores a packed fit (the site's own #fit= text, at most 16 KB) and answers a short id made from its
// hash, so the same fit always gets the same id. GET /api/fit/<id> gives it back. No sign-in: a fit is not secret
// (whoever has the link sees it). Each network address may add 60 new fits an hour; only a hash of the address is kept.
async function fitRoute(route, req, env) {
  const DB = env.DB;
  if (req.method === 'GET') {
    const id = route.slice(4);
    if (!/^[A-Za-z0-9_-]{6,16}$/.test(id)) throw fail('Bad fit id');
    const r = await DB.prepare('SELECT d FROM fits WHERE id=?').bind(id).first();
    if (!r) throw fail('That fit link is not known (it may have been made on another site)', 404);
    await DB.prepare('UPDATE fits SET seen=? WHERE id=?').bind(Date.now(), id).run().catch(() => null);
    return { ok: true, d: r.d };
  }
  if (req.method !== 'POST' || route !== 'fit') throw fail('Not found', 404);
  const b = await req.json().catch(() => ({}));
  const d = String(b.d || '');
  if (!d || d.length > 16000 || !/^[A-Za-z0-9_-]+$/.test(d)) throw fail('Not a fit');
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(d)));
  const id = b64u(h).slice(0, 10);
  const have = await DB.prepare('SELECT id FROM fits WHERE id=?').bind(id).first();
  if (have) return { ok: true, id };
  const ip = req.headers.get('CF-Connecting-IP') || '';
  const ih = b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('efp-fit|' + ip)))).slice(0, 16);
  const n = await DB.prepare('SELECT COUNT(*) AS n FROM fits WHERE ip=? AND created>?').bind(ih, Date.now() - 3600000).first();
  if (n && n.n >= 60) throw fail('Too many new fit links from here this hour, try again later', 429);
  await DB.prepare('INSERT OR IGNORE INTO fits (id,d,created,ip,seen) VALUES (?,?,?,?,?)').bind(id, d, Date.now(), ih, null).run();
  return { ok: true, id };
}

// ---------------------------------------------------------------- Dev Corner
// Community projects for EVE Frontier: anyone signed in can post one; an author's first post waits for an admin
// (ADMIN_ADDRS) to approve it, after which their posts and updates show at once. Reading is public.
//   GET    dev/projects?type=&status=&platform=&q=&sort=new|updated|liked&mine=1&following=1
//   GET    dev/project/<id>                 project + updates + comments + likes / follows (and mine)
//   POST   dev/project  {title,type,hl,descr,links:{web,github,discord,media},status,platforms}
//   PUT    dev/project/<id> {...same}       owner or admin        DELETE dev/project/<id>
//   POST   dev/project/<id>/update {kind,title,body}   owner      POST dev/project/<id>/like | follow (toggle)
//   POST   dev/project/<id>/comment {text}  DELETE dev/comment/<cid>   POST dev/project/<id>/report {why, comment}
//   GET    dev/feed                         updates from the projects you follow
//   GET    dev/review   POST dev/review {id, action: approve|reject|hide|show, report}      admins
const DEV_TYPES = ['dApps & Smart Assemblies', 'Desktop tools', 'Maps & navigation', 'Industry & planning', 'Data, APIs & SDKs', 'Discord bots', 'Guides & tutorials', 'Tribe sites', 'Art & media'];
const DEV_STATUS = ['Idea', 'In progress', 'Released'], DEV_PLAT = ['Web', 'Windows', 'In-game dApp', 'Discord'], DEV_KINDS = ['Released', 'Working on', 'News'];
async function devRoute(r, req, env, me, url) {
  const DB = env.DB, now = Date.now(), adm = isAdmin(env, me), addr = me ? String(me.address).toLowerCase() : '';
  const need = () => { if (!me) throw fail('Sign in with EVE Vault first', 401); };
  const body = async () => req.method === 'GET' || req.method === 'DELETE' ? {} : await req.json().catch(() => ({}));
  const txt = (v, max, name, must) => { const t = String(v == null ? '' : v).replace(/\s+$/g, '').replace(/^\s+/, ''); if (must && !t) throw fail(name + ' is needed'); if (t.length > max) throw fail(`${name} is too long (${max} characters at most)`); return t; };
  const link = (v, name) => { const t = String(v || '').trim(); if (!t) return ''; if (t.length > 300 || !/^https?:\/\/[^\s<>"']+$/i.test(t)) throw fail(name + ' must be a web link (https://…)'); return t; };
  const proj = async id => { const p = await DB.prepare('SELECT * FROM dev_projects WHERE id=?').bind(id).first(); if (!p) throw fail('No such project', 404); return p; };
  const canSee = p => p.state === 'ok' || adm || (me && p.by_addr === addr);
  const mine = p => adm || (me && p.by_addr === addr);
  const out = p => ({ id: p.id, title: p.title, type: p.type, hl: p.hl, descr: p.descr || '', links: JSON.parse(p.links || '{}'), status: p.status,
    platforms: JSON.parse(p.platforms || '[]'), by: p.by_name || 'A pilot', tribe: p.tribe || '', state: p.state, created: p.created, updated: p.updated, mine: !!(me && p.by_addr === addr) });
  const fields = async (b, p0) => {
    const type = b.type != null ? String(b.type) : p0 && p0.type; if (!DEV_TYPES.includes(type)) throw fail('Pick a main type');
    const status = b.status != null ? String(b.status) : (p0 ? p0.status : 'In progress'); if (!DEV_STATUS.includes(status)) throw fail('Pick a status');
    const plats = b.platforms != null ? [...new Set((Array.isArray(b.platforms) ? b.platforms : []).map(String))].filter(x => DEV_PLAT.includes(x)) : JSON.parse((p0 && p0.platforms) || '[]');
    const L = b.links != null ? b.links || {} : JSON.parse((p0 && p0.links) || '{}');
    const links = { web: link(L.web, 'Website'), github: link(L.github, 'GitHub'), discord: link(L.discord, 'Discord'), media: link(L.media, 'Video or picture') };
    return { title: b.title != null ? txt(b.title, 80, 'Project name', true) : p0.title, type, hl: b.hl != null ? txt(b.hl, 140, 'Highlight', true) : p0.hl,
      descr: b.descr != null ? txt(b.descr, 4000, 'Description') : (p0 && p0.descr) || '', status, platforms: JSON.stringify(plats), links: JSON.stringify(links) };
  };
  const counts = async ids => { const L = {}, F = {}, C = {}; if (!ids.length) return { L, F, C }; const q = ids.map(() => '?').join(',');
    for (const [t, o] of [['dev_likes', L], ['dev_follows', F], ['dev_comments', C]]) (await DB.prepare(`SELECT project, COUNT(*) AS n FROM ${t} WHERE project IN (${q}) GROUP BY project`).bind(...ids).all()).results.forEach(x => o[x.project] = x.n);
    return { L, F, C }; };
  let m;
  if (r === 'projects' && req.method === 'GET') {
    const g = k => url.searchParams.get(k) || '';
    let rows = (await DB.prepare("SELECT * FROM dev_projects WHERE state='ok' OR by_addr=? ORDER BY updated DESC LIMIT 500").bind(addr || '-').all()).results;
    if (g('mine') && me) rows = rows.filter(p => p.by_addr === addr);
    if (g('following') && me) { const f = new Set((await DB.prepare('SELECT project FROM dev_follows WHERE addr=?').bind(addr).all()).results.map(x => x.project)); rows = rows.filter(p => f.has(p.id)); }
    if (g('type')) rows = rows.filter(p => p.type === g('type'));
    if (g('status')) rows = rows.filter(p => p.status === g('status'));
    if (g('platform')) rows = rows.filter(p => JSON.parse(p.platforms || '[]').includes(g('platform')));
    if (g('q')) { const q = g('q').toLowerCase(); rows = rows.filter(p => [p.title, p.hl, p.by_name, p.tribe, p.descr].join(' ').toLowerCase().includes(q)); }
    const { L, F, C } = await counts(rows.map(p => p.id));
    let list = rows.map(p => ({ ...out(p), likes: L[p.id] || 0, followers: F[p.id] || 0, comments: C[p.id] || 0 }));
    const sort = g('sort') || 'updated';
    list.sort(sort === 'new' ? (a, b) => b.created - a.created : sort === 'liked' ? (a, b) => b.likes - a.likes || b.updated - a.updated : (a, b) => b.updated - a.updated);
    const types = {}; (await DB.prepare("SELECT type, COUNT(*) AS n FROM dev_projects WHERE state='ok' GROUP BY type").all()).results.forEach(x => types[x.type] = x.n);
    return { ok: true, projects: list, types, me: me ? { name: me.character, tribe: me.tribe, admin: adm } : null };
  }
  if ((m = /^project\/([A-Za-z0-9_-]{6,16})$/.exec(r)) && req.method === 'GET') {
    const p = await proj(m[1]); if (!canSee(p)) throw fail('No such project', 404);
    const { L, F } = await counts([p.id]);
    const updates = (await DB.prepare('SELECT id,kind,title,body,created FROM dev_updates WHERE project=? ORDER BY created DESC LIMIT 100').bind(p.id).all()).results;
    const comments = (await DB.prepare('SELECT id,by_addr,by_name,text,created FROM dev_comments WHERE project=? ORDER BY created DESC LIMIT 200').bind(p.id).all()).results
      .map(c => ({ id: c.id, by: c.by_name || 'A pilot', text: c.text, created: c.created, canDelete: !!(me && (c.by_addr === addr || p.by_addr === addr)) || adm }));
    const liked = me ? !!(await DB.prepare('SELECT 1 AS x FROM dev_likes WHERE project=? AND addr=?').bind(p.id, addr).first()) : false;
    const following = me ? !!(await DB.prepare('SELECT 1 AS x FROM dev_follows WHERE project=? AND addr=?').bind(p.id, addr).first()) : false;
    return { ok: true, project: { ...out(p), likes: L[p.id] || 0, followers: F[p.id] || 0 }, updates, comments, liked, following, me: me ? { name: me.character, admin: adm } : null };
  }
  if (r === 'project' && req.method === 'POST') {
    need(); const b = await body(), f = await fields(b, null);
    const n = await DB.prepare('SELECT COUNT(*) AS n FROM dev_projects WHERE by_addr=? AND created>?').bind(addr, now - 86400000).first();
    if (n && n.n >= 5 && !adm) throw fail('That\'s 5 new projects today: add updates to them instead, or try again tomorrow', 429);
    const au = await DB.prepare('SELECT ok FROM dev_authors WHERE addr=?').bind(addr).first();
    if (au && au.ok === 0) throw fail('Posting in the Dev Corner is switched off for this pilot', 403);
    const state = adm || (au && au.ok) ? 'ok' : 'pending';
    const id = b64u(crypto.getRandomValues(new Uint8Array(8))).slice(0, 10);
    await DB.prepare('INSERT INTO dev_projects (id,by_addr,by_name,tribe,title,type,hl,descr,links,status,platforms,state,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, addr, me.character || '', me.tribe || '', f.title, f.type, f.hl, f.descr, f.links, f.status, f.platforms, state, now, now).run();
    return { ok: true, id, state };
  }
  if ((m = /^project\/([A-Za-z0-9_-]{6,16})$/.exec(r)) && (req.method === 'PUT' || req.method === 'DELETE')) {
    need(); const p = await proj(m[1]); if (!mine(p)) throw fail('Only its author can change this project', 403);
    if (req.method === 'DELETE') { for (const t of ['dev_updates', 'dev_likes', 'dev_follows', 'dev_comments', 'dev_reports']) await DB.prepare(`DELETE FROM ${t} WHERE project=?`).bind(p.id).run(); await DB.prepare('DELETE FROM dev_projects WHERE id=?').bind(p.id).run(); return { ok: true }; }
    const f = await fields(await body(), p);
    await DB.prepare('UPDATE dev_projects SET title=?,type=?,hl=?,descr=?,links=?,status=?,platforms=?,updated=? WHERE id=?').bind(f.title, f.type, f.hl, f.descr, f.links, f.status, f.platforms, now, p.id).run();
    return { ok: true };
  }
  if ((m = /^project\/([A-Za-z0-9_-]{6,16})\/(update|like|follow|comment|report)$/.exec(r)) && req.method === 'POST') {
    need(); const p = await proj(m[1]); if (!canSee(p)) throw fail('No such project', 404); const b = await body();
    if (m[2] === 'update') {
      if (!mine(p)) throw fail('Only its author can post updates', 403);
      const kind = DEV_KINDS.includes(b.kind) ? b.kind : 'News', title = txt(b.title, 120, 'Update title', true), bd = txt(b.body, 2000, 'Update');
      const n = await DB.prepare('SELECT COUNT(*) AS n FROM dev_updates WHERE project=? AND created>?').bind(p.id, now - 86400000).first();
      if (n && n.n >= 20 && !adm) throw fail('That\'s 20 updates today: try again tomorrow', 429);
      await DB.prepare('INSERT INTO dev_updates (project,kind,title,body,created) VALUES (?,?,?,?,?)').bind(p.id, kind, title, bd, now).run();
      if (kind === 'Released' && p.status !== 'Released') await DB.prepare("UPDATE dev_projects SET status='Released' WHERE id=?").bind(p.id).run();
      await DB.prepare('UPDATE dev_projects SET updated=? WHERE id=?').bind(now, p.id).run(); return { ok: true };
    }
    if (m[2] === 'like' || m[2] === 'follow') {
      if (p.state !== 'ok') throw fail('This project isn\'t showing yet');
      const t = m[2] === 'like' ? 'dev_likes' : 'dev_follows', has = await DB.prepare(`SELECT 1 AS x FROM ${t} WHERE project=? AND addr=?`).bind(p.id, addr).first();
      if (has) await DB.prepare(`DELETE FROM ${t} WHERE project=? AND addr=?`).bind(p.id, addr).run(); else await DB.prepare(`INSERT INTO ${t} (project,addr,created) VALUES (?,?,?)`).bind(p.id, addr, now).run();
      const c = await DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE project=?`).bind(p.id).first();
      return { ok: true, on: !has, n: c ? c.n : 0 };
    }
    if (m[2] === 'comment') {
      if (p.state !== 'ok') throw fail('This project isn\'t showing yet');
      const t = txt(b.text, 1000, 'Comment', true);
      const n = await DB.prepare('SELECT COUNT(*) AS n FROM dev_comments WHERE by_addr=? AND created>?').bind(addr, now - 3600000).first();
      if (n && n.n >= 30 && !adm) throw fail('That\'s a lot of comments this hour: try again later', 429);
      await DB.prepare('INSERT INTO dev_comments (project,by_addr,by_name,text,created) VALUES (?,?,?,?,?)').bind(p.id, addr, me.character || '', t, now).run(); return { ok: true };
    }
    const why = txt(b.why, 500, 'Reason'), cm = b.comment ? Number(b.comment) || null : null;
    await DB.prepare('INSERT INTO dev_reports (project,comment,by_addr,why,created) VALUES (?,?,?,?,?)').bind(p.id, cm, addr, why, now).run(); return { ok: true };
  }
  if ((m = /^comment\/(\d+)$/.exec(r)) && req.method === 'DELETE') {
    need(); const c = await DB.prepare('SELECT c.id, c.by_addr, p.by_addr AS owner FROM dev_comments c JOIN dev_projects p ON p.id=c.project WHERE c.id=?').bind(Number(m[1])).first();
    if (!c) throw fail('No such comment', 404); if (!(adm || c.by_addr === addr || c.owner === addr)) throw fail('You can only remove your own comments, or comments on your project', 403);
    await DB.prepare('DELETE FROM dev_comments WHERE id=?').bind(c.id).run(); return { ok: true };
  }
  if (r === 'feed' && req.method === 'GET') {
    need();
    const rows = (await DB.prepare("SELECT u.id,u.kind,u.title,u.body,u.created,p.id AS pid,p.title AS ptitle FROM dev_updates u JOIN dev_follows f ON f.project=u.project AND f.addr=? JOIN dev_projects p ON p.id=u.project AND p.state='ok' ORDER BY u.created DESC LIMIT 50").bind(addr).all()).results;
    return { ok: true, updates: rows };
  }
  if (r === 'review') {
    need(); if (!adm) throw fail('Admins only', 403);
    if (req.method === 'POST') {
      const b = await body();
      if (b.report) { await DB.prepare('UPDATE dev_reports SET done=? WHERE id=?').bind(now, Number(b.report)).run(); return { ok: true }; }
      const p = await proj(String(b.id || '')), a = String(b.action || '');
      if (a === 'approve') { await DB.prepare("UPDATE dev_projects SET state='ok' WHERE id=?").bind(p.id).run();
        await DB.prepare('INSERT INTO dev_authors (addr,ok,by,updated) VALUES (?,1,?,?) ON CONFLICT(addr) DO UPDATE SET ok=1, by=excluded.by, updated=excluded.updated').bind(p.by_addr, me.character || '', now).run(); }
      else if (a === 'reject') { await DB.prepare("UPDATE dev_projects SET state='rejected' WHERE id=?").bind(p.id).run(); }
      else if (a === 'hide') { await DB.prepare("UPDATE dev_projects SET state='hidden' WHERE id=?").bind(p.id).run(); }
      else if (a === 'show') { await DB.prepare("UPDATE dev_projects SET state='ok' WHERE id=?").bind(p.id).run(); }
      else if (a === 'block') { await DB.prepare("UPDATE dev_projects SET state='hidden' WHERE by_addr=?").bind(p.by_addr).run();
        await DB.prepare('INSERT INTO dev_authors (addr,ok,by,updated) VALUES (?,0,?,?) ON CONFLICT(addr) DO UPDATE SET ok=0, by=excluded.by, updated=excluded.updated').bind(p.by_addr, me.character || '', now).run(); }
      else throw fail('Unknown action');
      return { ok: true };
    }
    const pending = (await DB.prepare("SELECT * FROM dev_projects WHERE state='pending' ORDER BY created").all()).results.map(out);
    const reports = (await DB.prepare('SELECT r.id, r.project, r.comment, r.why, r.created, p.title FROM dev_reports r LEFT JOIN dev_projects p ON p.id=r.project WHERE r.done IS NULL ORDER BY r.created DESC LIMIT 100').all()).results;
    return { ok: true, pending, reports };
  }
  throw fail('Not found', 404);
}

async function ensureTables(env) {
  if (TABLES_OK) return;
  const DB = env.DB, run = sql => DB.prepare(sql).run().catch(() => null);
  await run('CREATE TABLE IF NOT EXISTS fits (id TEXT PRIMARY KEY, d TEXT NOT NULL, created INTEGER NOT NULL, ip TEXT, seen INTEGER)');
  // Dev Corner: community projects, their updates, likes, follows, comments and reports; authors you've approved post straight away
  await run('CREATE TABLE IF NOT EXISTS dev_projects (id TEXT PRIMARY KEY, by_addr TEXT NOT NULL, by_name TEXT, tribe TEXT, title TEXT NOT NULL, type TEXT NOT NULL, hl TEXT NOT NULL, descr TEXT, links TEXT, status TEXT NOT NULL, platforms TEXT, state TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL)');
  await run('CREATE INDEX IF NOT EXISTS devp_state ON dev_projects(state, updated)');
  await run('CREATE TABLE IF NOT EXISTS dev_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT, created INTEGER NOT NULL)');
  await run('CREATE INDEX IF NOT EXISTS devu_p ON dev_updates(project, created)');
  await run('CREATE TABLE IF NOT EXISTS dev_likes (project TEXT NOT NULL, addr TEXT NOT NULL, created INTEGER, PRIMARY KEY(project, addr))');
  await run('CREATE TABLE IF NOT EXISTS dev_follows (project TEXT NOT NULL, addr TEXT NOT NULL, created INTEGER, PRIMARY KEY(project, addr))');
  await run('CREATE TABLE IF NOT EXISTS dev_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, by_addr TEXT NOT NULL, by_name TEXT, text TEXT NOT NULL, created INTEGER NOT NULL)');
  await run('CREATE INDEX IF NOT EXISTS devc_p ON dev_comments(project, created)');
  await run('CREATE TABLE IF NOT EXISTS dev_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, comment INTEGER, by_addr TEXT NOT NULL, why TEXT, created INTEGER NOT NULL, done INTEGER)');
  await run('CREATE TABLE IF NOT EXISTS dev_authors (addr TEXT PRIMARY KEY, ok INTEGER NOT NULL, by TEXT, updated INTEGER)');
  await run('CREATE INDEX IF NOT EXISTS fits_ip ON fits (ip, created)');
  await run('CREATE TABLE IF NOT EXISTS cycles (pkg TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, label TEXT)');
  await run('ALTER TABLE cycles ADD COLUMN kind TEXT');   // how the chain is read: character (Cycle 7) or identity (Cycle 8+)
  await run('CREATE TABLE IF NOT EXISTS roles (cycle TEXT NOT NULL, tribe INTEGER NOT NULL, char_id TEXT NOT NULL, name TEXT, role TEXT NOT NULL, by_name TEXT, updated INTEGER, UNIQUE(cycle, tribe, char_id))');
  await run('CREATE TABLE IF NOT EXISTS tribe_settings (cycle TEXT NOT NULL, tribe INTEGER NOT NULL, json TEXT NOT NULL, updated INTEGER, UNIQUE(cycle, tribe))');
  await run('CREATE TABLE IF NOT EXISTS carry (scope TEXT PRIMARY KEY, choice TEXT NOT NULL, by_name TEXT, updated INTEGER)');
  // one scanned solar system per scope: suns, planets, belts, scan spots and readings, as the planner stores them
  // members' suggested scan changes, waiting for an officer (one per member per system; a newer one replaces it)
  await run('CREATE TABLE IF NOT EXISTS sysprop (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, sys_key TEXT NOT NULL, sys TEXT NOT NULL, data TEXT NOT NULL, base INTEGER, by_addr TEXT NOT NULL, by_name TEXT, created INTEGER NOT NULL, UNIQUE(scope, sys_key, by_addr))');
  await run('CREATE TABLE IF NOT EXISTS sysdetail (scope TEXT NOT NULL, sys_key TEXT NOT NULL, sys TEXT NOT NULL, data TEXT NOT NULL, by_addr TEXT NOT NULL, by_name TEXT, updated INTEGER NOT NULL, UNIQUE(scope, sys_key))');
  // end-to-end encryption: browsers' public keys, which map keys exist, and each key locked for each browser
  await run('CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, addr TEXT NOT NULL, char_id TEXT, name TEXT, tribe INTEGER, label TEXT, pub TEXT NOT NULL, created INTEGER, seen INTEGER)');
  await run('ALTER TABLE devices ADD COLUMN blocked INTEGER');
  await run('CREATE INDEX IF NOT EXISTS dev_addr ON devices(addr)');
  await run('CREATE INDEX IF NOT EXISTS dev_tribe ON devices(tribe)');
  await run('CREATE TABLE IF NOT EXISTS scope_keys (scope TEXT NOT NULL, kid TEXT NOT NULL, current INTEGER NOT NULL DEFAULT 0, chk TEXT, by_name TEXT, created INTEGER, rotate INTEGER DEFAULT 0, PRIMARY KEY(scope, kid))');
  await run('CREATE TABLE IF NOT EXISTS keywraps (kid TEXT NOT NULL, device TEXT NOT NULL, wrap TEXT NOT NULL, by_device TEXT, created INTEGER, PRIMARY KEY(kid, device))');
  await run('CREATE INDEX IF NOT EXISTS kw_dev ON keywraps(device)');
  // a recovery phrase: a key pair kept only as a copy locked with the owner's phrase; it gets map keys like any browser
  // removed or overwritten tribe entries, kept 30 days (still locked) so officers can undo spite or mistakes
  await run('CREATE TABLE IF NOT EXISTS trash (id INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, scope TEXT NOT NULL, k TEXT NOT NULL, kid TEXT, enc TEXT, by_addr TEXT, by_name TEXT, updated INTEGER, what TEXT NOT NULL, gone_by TEXT, gone_name TEXT, at INTEGER NOT NULL)');
  await run('CREATE INDEX IF NOT EXISTS trash_scope ON trash(scope, at)');
  // what each tribemate did on the shared map: the action and the entry's lookup code only (never its contents), kept 90 days
  await run('CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, char_id TEXT, name TEXT, act TEXT NOT NULL, tbl TEXT, k TEXT, extra TEXT, at INTEGER NOT NULL)');
  await run('CREATE INDEX IF NOT EXISTS audit_who ON audit(scope, char_id, at)');
  await run('CREATE INDEX IF NOT EXISTS audit_at ON audit(scope, at)');
  // a tribemate's shared stock (one per assembly, locked like the map) and the reservations others make against it
  await run('CREATE TABLE IF NOT EXISTS stock (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, k TEXT NOT NULL, owner_addr TEXT NOT NULL, owner_char TEXT, owner_name TEXT, kid TEXT, enc TEXT NOT NULL, audience TEXT NOT NULL, expire_days INTEGER NOT NULL DEFAULT 7, updated INTEGER NOT NULL, UNIQUE(scope, owner_addr, k))');
  await run('CREATE TABLE IF NOT EXISTS claims (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, stock_id INTEGER NOT NULL, by_addr TEXT NOT NULL, by_char TEXT, by_name TEXT, kid TEXT, enc TEXT NOT NULL, state TEXT NOT NULL DEFAULT \'open\', created INTEGER NOT NULL, updated INTEGER NOT NULL, expires INTEGER NOT NULL)');
  await run('CREATE INDEX IF NOT EXISTS claims_stock ON claims(stock_id)');
  await run('CREATE TABLE IF NOT EXISTS recovery (addr TEXT PRIMARY KEY, device TEXT NOT NULL, salt TEXT NOT NULL, blob TEXT NOT NULL, updated INTEGER)');
  for (const t of ['dist', 'places', 'sysdetail', 'sysprop']) { await run(`ALTER TABLE ${t} ADD COLUMN kid TEXT`); await run(`ALTER TABLE ${t} ADD COLUMN enc TEXT`); }
  await run('CREATE TABLE IF NOT EXISTS tribe_moves (character_id TEXT NOT NULL, name TEXT, tribe_from INTEGER, tribe_to INTEGER NOT NULL, at TEXT NOT NULL, how TEXT NOT NULL, tx TEXT NOT NULL, UNIQUE(tx, character_id))');
  await run('CREATE TABLE IF NOT EXISTS chain_scan (k TEXT PRIMARY KEY, cursor TEXT, done INTEGER, first_at TEXT, last_at TEXT, rows INTEGER, updated INTEGER)');
  await run('ALTER TABLE tribe_moves ADD COLUMN pkg TEXT');
  // circles: groups of friends anyone can make; no leader, joined by an invite link, each with its own locked map
  await run('CREATE TABLE IF NOT EXISTS circles (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL, extras INTEGER DEFAULT 0, by_name TEXT, created INTEGER)');
  await run('CREATE TABLE IF NOT EXISTS circle_members (circle TEXT NOT NULL, addr TEXT NOT NULL, char_id TEXT, name TEXT, joined INTEGER, PRIMARY KEY(circle, addr))');
  await run('CREATE INDEX IF NOT EXISTS cm_addr ON circle_members(addr)');
  // the master map: solar systems and distances anyone signed in can see (not locked), shown 24 hours after they are shared
  for (const t of ['dist', 'sysdetail']) { await run(`ALTER TABLE ${t} ADD COLUMN vis INTEGER`); await run(`ALTER TABLE ${t} ADD COLUMN pend TEXT`); await run(`ALTER TABLE ${t} ADD COLUMN pend_vis INTEGER`); }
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
    const r1 = await env.DB.prepare('INSERT OR IGNORE INTO dist (scope,a_key,b_key,a,b,ly,kid,enc,by_addr,by_name,updated) SELECT ?,a_key,b_key,a,b,ly,kid,enc,by_addr,by_name,updated FROM dist WHERE scope = ?').bind(to, from).run();
    const r2 = await env.DB.prepare('INSERT OR IGNORE INTO places (scope,label,sys,sys_key,ls,kid,enc,by_addr,by_name,updated) SELECT ?,label,sys,sys_key,ls,kid,enc,by_addr,by_name,updated FROM places WHERE scope = ?').bind(to, from).run();
    const r3 = await env.DB.prepare('INSERT OR IGNORE INTO sysdetail (scope,sys_key,sys,data,kid,enc,by_addr,by_name,updated) SELECT ?,sys_key,sys,data,kid,enc,by_addr,by_name,updated FROM sysdetail WHERE scope = ?').bind(to, from).run();
    copied = r1.meta.changes + r2.meta.changes + r3.meta.changes;
    // the copied rows stay locked with last cycle's key until a browser re-locks them with this cycle's key
    await env.DB.prepare('INSERT OR IGNORE INTO scope_keys (scope,kid,current,chk,by_name,created,rotate) SELECT ?,kid,0,chk,by_name,created,0 FROM scope_keys WHERE scope = ?').bind(to, from).run();
  }
  await env.DB.prepare('INSERT INTO carry (scope, choice, by_name, updated) VALUES (?,?,?,?) ON CONFLICT(scope) DO UPDATE SET choice=excluded.choice, by_name=excluded.by_name, updated=excluded.updated').bind(to, b.choice, me.character, Date.now()).run();
  return { ok: true, copied };
}

// ---------------------------------------------------------------- tribe roles
// Leader: whoever holds the role on the site, else the earliest member (by join history) still in the tribe.
// The leader can hand the role on and name officers. Officers see everything; members see what the leader allows.
const DEFAULT_SETTINGS = { seeDist: true, seePlaces: true, seeScans: true, seeNames: true, memberAdd: true, memberEditOthers: false, memberScanDirect: false, seeStock: true };
// what one person may do: the leader everything; officers everything unless the leader turned something off for them;
// members the tribe's settings, unless the leader set something differently for them. review/bin are officers' extras.
const PERM_KEYS = [...Object.keys(DEFAULT_SETTINGS), 'review', 'bin'];
function perms(T, charId) {
  if (!T) return { ...DEFAULT_SETTINGS, review: false, bin: false };
  if (T.role === 'leader' && (!T.leader || T.leader.char_id === charId)) return Object.fromEntries(PERM_KEYS.map(k => [k, true]));
  const s = T.settings || DEFAULT_SETTINGS, own = ((s.people || {})[charId]) || {};
  const off = T.leader && T.leader.char_id === charId ? false : T.officers.some(o => o.char_id === charId);
  const base = off ? Object.fromEntries(PERM_KEYS.map(k => [k, true])) : { ...Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map(k => [k, !!s[k]])), review: false, bin: false };
  for (const k of PERM_KEYS) if (typeof own[k] === 'boolean' && (off || (k !== 'review' && k !== 'bin'))) base[k] = own[k];
  return base;
}
const publicSettings = s => { const o = { ...s }; delete o.people; return o; };
async function audit(env, me, scope, act, tbl, k, extra) {
  if (!scope || !String(scope).startsWith('tribe:')) return;
  const now = Date.now();
  try { await env.DB.batch([env.DB.prepare('INSERT INTO audit (scope,char_id,name,act,tbl,k,extra,at) VALUES (?,?,?,?,?,?,?,?)').bind(scope, String(me.characterId || ''), me.character || null, act, tbl || null, k || null, extra ? String(extra).slice(0, 200) : null, now),
    env.DB.prepare('DELETE FROM audit WHERE scope = ? AND at < ?').bind(scope, now - 90 * 864e5)]); } catch (e) { /* the log never blocks a save */ }
}
async function auditRoute(req, env, me, url) {
  if (!me.shared) throw fail('Starter tribes have no shared map', 403);
  const T = await tribeState(env, me);
  if (T.role !== 'leader') throw fail('Only the tribe leader can see what each person did', 403);
  const scope = 'tribe:' + me.tribeId + '@' + me.cycle, who = url.searchParams.get('char'), before = Number(url.searchParams.get('before')) || 9e15;
  const rows = who ? (await env.DB.prepare('SELECT id, char_id, name, act, tbl, k, extra, at FROM audit WHERE scope = ? AND char_id = ? AND at < ? ORDER BY at DESC LIMIT 200').bind(scope, who, before).all()).results
    : (await env.DB.prepare('SELECT id, char_id, name, act, tbl, k, extra, at FROM audit WHERE scope = ? AND at < ? ORDER BY at DESC LIMIT 200').bind(scope, before).all()).results;
  const counts = (await env.DB.prepare('SELECT char_id, COUNT(*) AS n, MAX(at) AS last FROM audit WHERE scope = ? GROUP BY char_id').bind(scope).all()).results;
  return { ok: true, days: 90, items: rows, counts };
}

// ---- shared stock: an owner shares one assembly's contents (locked) with the tribe, officers, or people they pick.
// Others reserve against it (claims); the owner's next update replaces the contents and clears claims marked taken.
async function stockCtx(env, me) {
  if (!me.shared) throw fail('Starter tribes have no tribe stock', 403);
  const T = await tribeState(env, me), scope = 'tribe:' + me.tribeId + '@' + me.cycle, now = Date.now();
  await env.DB.prepare("DELETE FROM claims WHERE scope = ? AND expires < ? AND state = 'open'").bind(scope, now).run();
  const role = T.role, set = perms(T, me.characterId), char = String(me.characterId || '');
  const sees = s => s.owner_addr === me.address || role === 'leader' || (set.seeStock && (() => { let a = s.audience; try { a = JSON.parse(a) } catch (e) {}
    return a === 'tribe' || (a === 'officers' && role !== 'member') || (Array.isArray(a) && a.map(String).includes(char)) })());
  return { T, scope, now, sees, char };
}
async function stockRoute(req, env, me) {
  const C = await stockCtx(env, me), DB = env.DB;
  if (req.method === 'GET') {
    const rows = (await DB.prepare('SELECT * FROM stock WHERE scope = ? ORDER BY updated DESC').bind(C.scope).all()).results.filter(C.sees);
    const ids = rows.map(r => r.id), claims = ids.length ? (await DB.prepare(`SELECT id, stock_id, by_addr, by_char, by_name, kid, enc, state, created, updated, expires FROM claims WHERE stock_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results : [];
    let a; return { ok: true, stock: rows.map(r => ({ id: r.id, k: r.k, kid: r.kid, enc: r.enc, owner_name: r.owner_name, owner_char: r.owner_char, mine: r.owner_addr === me.address, audience: (() => { try { a = JSON.parse(r.audience) } catch (e) { a = r.audience } return r.owner_addr === me.address ? a : undefined })(), expire_days: r.expire_days, updated: r.updated })),
      claims: claims.map(c => ({ id: c.id, stock_id: c.stock_id, kid: c.kid, enc: c.enc, state: c.state, by_name: c.by_name, by_char: c.by_char, mine: c.by_addr === me.address, created: c.created, updated: c.updated, expires: c.expires })) };
  }
  const b = await req.json().catch(() => ({}));
  if (!b.k || String(b.k).length > 200) throw fail('Missing which assembly this is');
  if (req.method === 'DELETE') {
    const s = await DB.prepare('SELECT id FROM stock WHERE scope = ? AND owner_addr = ? AND k = ?').bind(C.scope, me.address, b.k).first();
    if (s) { await DB.batch([DB.prepare('DELETE FROM claims WHERE stock_id = ?').bind(s.id), DB.prepare('DELETE FROM stock WHERE id = ?').bind(s.id)]); await audit(env, me, C.scope, 'stopped sharing stock', 'stock', b.k); }
    return { ok: true, removed: s ? 1 : 0 };
  }
  if (!b.enc || String(b.enc).length > 200000) throw fail('Missing the stock');
  if (b.kid && b.kid !== await currentKid(env, C.scope)) throw fail('Your map key changed: reload the page and try again', 409);
  let aud = b.audience; if (!(aud === 'tribe' || aud === 'officers' || (Array.isArray(aud) && aud.length <= 200))) throw fail('Pick who may see it');
  if (Array.isArray(aud)) aud = aud.map(String);
  const days = Math.max(1, Math.min(60, Math.floor(Number(b.expire_days) || 7)));
  const ex = await DB.prepare('SELECT id FROM stock WHERE scope = ? AND owner_addr = ? AND k = ?').bind(C.scope, me.address, b.k).first();
  await DB.prepare('INSERT INTO stock (scope,k,owner_addr,owner_char,owner_name,kid,enc,audience,expire_days,updated) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,owner_addr,k) DO UPDATE SET kid=excluded.kid, enc=excluded.enc, audience=excluded.audience, expire_days=excluded.expire_days, owner_name=excluded.owner_name, updated=excluded.updated')
    .bind(C.scope, b.k, me.address, String(me.characterId || ''), me.character || null, b.kid || null, b.enc, JSON.stringify(aud), days, C.now).run();
  const s = await DB.prepare('SELECT id FROM stock WHERE scope = ? AND owner_addr = ? AND k = ?').bind(C.scope, me.address, b.k).first();
  // a fresh count already includes what people took: those claims are done
  let cleared = 0; if (b.counted !== false) cleared = (await DB.prepare("DELETE FROM claims WHERE stock_id = ? AND state = 'taken'").bind(s.id).run()).meta.changes;
  if (!ex) await audit(env, me, C.scope, 'shared stock', 'stock', b.k);
  return { ok: true, id: s.id, updated: C.now, cleared };
}
async function claimRoute(req, env, me) {
  const C = await stockCtx(env, me), DB = env.DB, b = await req.json().catch(() => ({}));
  if (req.method === 'POST') {
    const s = await DB.prepare('SELECT * FROM stock WHERE id = ? AND scope = ?').bind(Number(b.stock_id), C.scope).first();
    if (!s || !C.sees(s)) throw fail('That stock is not shared with you', 403);
    if (s.owner_addr === me.address) throw fail('That is your own stock');
    if (!b.enc || String(b.enc).length > 50000) throw fail('Missing what you reserve');
    if (b.kid && b.kid !== await currentKid(env, C.scope)) throw fail('Your map key changed: reload the page and try again', 409);
    const r = await DB.prepare("INSERT INTO claims (scope,stock_id,by_addr,by_char,by_name,kid,enc,state,created,updated,expires) VALUES (?,?,?,?,?,?,?,'open',?,?,?) RETURNING id")
      .bind(C.scope, s.id, me.address, C.char, me.character || null, b.kid || null, b.enc, C.now, C.now, C.now + s.expire_days * 864e5).first();
    await audit(env, me, C.scope, 'reserved from stock of', 'stock', s.k, s.owner_name);
    return { ok: true, id: r && r.id };
  }
  const c = await DB.prepare('SELECT c.*, s.owner_addr, s.k AS sk, s.owner_name, s.expire_days FROM claims c JOIN stock s ON s.id = c.stock_id WHERE c.id = ? AND c.scope = ?').bind(Number(b.id), C.scope).first();
  if (!c) throw fail('No such reservation', 404);
  const own = c.by_addr === me.address, owner = c.owner_addr === me.address;
  if (req.method === 'DELETE') {
    if (!own && !owner && C.T.role !== 'leader') throw fail('Only whoever made it, or the stock owner, can remove a reservation', 403);
    await DB.prepare('DELETE FROM claims WHERE id = ?').bind(c.id).run();
    await audit(env, me, C.scope, own ? 'cancelled a reservation on' : 'cleared a reservation on', 'stock', c.sk, own ? c.owner_name : c.by_name);
    return { ok: true };
  }
  if (!own) throw fail('Only whoever made a reservation can change it', 403);
  if (b.state === 'taken') { await DB.prepare("UPDATE claims SET state = 'taken', updated = ? WHERE id = ?").bind(C.now, c.id).run(); await audit(env, me, C.scope, 'took reserved items from', 'stock', c.sk, c.owner_name); }
  else if (b.enc) { if (String(b.enc).length > 50000) throw fail('Too long'); await DB.prepare('UPDATE claims SET enc = ?, kid = ?, updated = ?, expires = ? WHERE id = ?').bind(b.enc, b.kid || c.kid, C.now, C.now + c.expire_days * 864e5, c.id).run(); }
  return { ok: true };
}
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
    await sandboxSeed(env, me);   // sample data + starting roles, once
    const gone = await sandboxGone(env);
    const ros = [...(me.persona ? [] : [[me.characterId, me.character + ' (you)']]), ...SBX_PEOPLE.filter(p => !gone.includes(p[0]))]
      .map(([id, name], i) => ({ character_id: id, name, first_at: id === 'sbx:new' ? new Date(Date.now() - 3600000).toISOString() : new Date(Date.parse('2026-10-01T12:00:00Z') + i * 3600000).toISOString() }));
    const roles = (await env.DB.prepare('SELECT char_id, name, role FROM roles WHERE cycle = ? AND tribe = ?').bind(cy, tribe).all()).results;
    const st = await env.DB.prepare('SELECT json FROM tribe_settings WHERE cycle = ? AND tribe = ?').bind(cy, tribe).first();
    const settings = { ...DEFAULT_SETTINGS, ...(st ? JSON.parse(st.json) : {}) };
    if (me.persona) {   // acting as a made-up player: the same rules as a real tribe
      const inT = new Set(ros.map(r => r.character_id));
      const lr = roles.find(r => r.role === 'leader' && inT.has(r.char_id));
      const leader = lr ? { char_id: lr.char_id, name: lr.name, source: 'site' } : ros[0] ? { char_id: ros[0].character_id, name: ros[0].name, source: 'first' } : null;
      const officers = roles.filter(r => r.role === 'officer' && inT.has(r.char_id) && (!leader || r.char_id !== leader.char_id));
      const role = leader && leader.char_id === me.characterId ? 'leader' : officers.some(o => o.char_id === me.characterId) ? 'officer' : 'member';
      return { role, leader, officers, roster: ros, settings, scanDone: true };
    }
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
  if (me.character) await env.DB.prepare('UPDATE tribe_moves SET name = ? WHERE pkg = ? AND character_id = ? AND name IS NULL').bind(me.character, cy, me.characterId).run().catch(() => {});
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
    officers: T.officers.map(o => ({ id: o.char_id, name: o.name })), settings: publicSettings(T.settings), historyComplete: T.scanDone,
    people: boss ? ((T.settings || {}).people || {}) : undefined, mine: perms(T, me.characterId),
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
    await audit(env, me, 'tribe:' + tribe + '@' + cy, b.on ? 'made officer' : 'made member', null, null, r.name);
  } else if (b.action === 'handoff') {
    const r = who(String(b.id));
    if (me.sandbox && !me.persona) return { ok: true, sandboxNote: `In a real tribe, ${r.name} would now be leader and you'd become an officer. (The sandbox keeps you in the view you picked: switch the sandbox to "officer" to see that side.)`, ...(await tribeView(env, me)) };
    if (r.character_id === me.characterId) throw fail('You are already the leader');
    await env.DB.prepare("UPDATE roles SET role = 'officer' WHERE cycle = ? AND tribe = ? AND role = 'leader'").bind(cy, tribe).run();
    await setRole(me.characterId, me.character, 'officer');     // the old leader stays on as an officer
    await setRole(r.character_id, r.name, 'leader');
    await audit(env, me, 'tribe:' + tribe + '@' + cy, 'handed leadership to', null, null, r.name);
  } else if (b.action === 'person') {
    // the leader's choices for one person; null puts a setting back to the tribe's (or, for officers, to "allowed")
    const r = who(String(b.id));
    if (T.leader && r.character_id === T.leader.char_id) throw fail('The leader can always do everything');
    const people = { ...((T.settings || {}).people || {}) }, cur = { ...(people[r.character_id] || {}) };
    for (const k of PERM_KEYS) if (b.perms && k in b.perms) { if (b.perms[k] === null) delete cur[k]; else cur[k] = !!b.perms[k]; }
    if (Object.keys(cur).length) people[r.character_id] = cur; else delete people[r.character_id];
    const ns = { ...T.settings, people };
    await env.DB.prepare('INSERT INTO tribe_settings (cycle,tribe,json,updated) VALUES (?,?,?,?) ON CONFLICT(cycle,tribe) DO UPDATE SET json=excluded.json, updated=excluded.updated').bind(cy, tribe, JSON.stringify(ns), now).run();
    await audit(env, me, 'tribe:' + tribe + '@' + cy, 'changed permissions of', null, null, r.name);
  } else if (b.action === 'settings') {
    const ns = { people: (T.settings || {}).people || {} };
    for (const k of Object.keys(DEFAULT_SETTINGS)) ns[k] = b.settings && k in b.settings ? !!b.settings[k] : T.settings[k];
    await env.DB.prepare('INSERT INTO tribe_settings (cycle,tribe,json,updated) VALUES (?,?,?,?) ON CONFLICT(cycle,tribe) DO UPDATE SET json=excluded.json, updated=excluded.updated').bind(cy, tribe, JSON.stringify(ns), now).run();
    await audit(env, me, 'tribe:' + tribe + '@' + cy, 'changed the tribe settings', null, null, null);
  } else throw fail('Unknown action');
  return { ok: true, ...(await tribeView(env, me)) };
}

// ---------------------------------------------------------------- end-to-end encryption
// The map is locked in the browser before it is sent here, with a key the server never sees:
//  - each browser makes its own key pair; only the public half is stored here (table devices)
//  - each map (your private one, your tribe's) has its own random key; it is stored here only locked
//    ("wrapped") separately for each browser allowed to read it (table keywraps), so only those browsers can open it
//  - any browser that already holds a key passes it on to tribemates' new browsers automatically (grants);
//    the server only decides who is allowed, from the tribe membership on the chain
//  - when someone leaves the tribe (or a browser is removed) the tribe gets a new key and the map is re-locked with it
const LOST_DAYS = 7, RECOVERY_LABEL = 'Recovery phrase';
const KID_RE = /^[0-9a-f]{16}$/, K_RE = /^[0-9a-f]{32}$/, DEV_RE = /^[0-9a-f]{32}$/, ENC_RE = /^e1\.([0-9a-f]{16})\.[A-Za-z0-9+/]+={0,2}$/;
function sealed(b, max) {   // max 0: only the lookup code (deleting)
  const k = String(b.k || '');
  if (!K_RE.test(k)) throw fail('Please reload the page: the map is now locked in your browser before it is saved', 400);
  if (!max) return { k };
  const enc = String(b.enc || ''), m = enc.match(ENC_RE);
  if (!m) throw fail('Please reload the page: the map is now locked in your browser before it is saved', 400);
  if (enc.length > max) throw fail('That is too much detail to save', 413);
  return { k, enc, kid: m[1] };
}
async function currentKid(env, scope) {
  const r = await env.DB.prepare('SELECT kid FROM scope_keys WHERE scope = ? AND current = 1').bind(scope).first();
  return r ? r.kid : null;
}
async function myScopes(env, me) {
  const cy = me.cycle, prev = await prevOf(env, me);
  const S = { me: 'me:' + me.address + '@' + cy, tribe: me.shared ? 'tribe:' + me.tribeId + '@' + cy : null,
           mePrev: prev ? 'me:' + me.address + '@' + prev : null, tribePrev: prev && me.shared ? 'tribe:' + me.tribeId + '@' + prev : null };
  for (const c of await myCircles(env, me)) S['c:' + c.id] = 'circle:' + c.id + '@' + cy;   // each circle you are in has its own map key
  return S;
}
async function myDevice(req, env, me) {
  const id = String(req.headers.get('x-efp-device') || '');
  if (!DEV_RE.test(id)) return null;
  const d = await env.DB.prepare('SELECT * FROM devices WHERE id = ?').bind(id).first();
  if (d && d.addr !== me.address) throw fail('This browser key belongs to another wallet: reload the page', 403);
  return d || null;
}
// browsers allowed to hold a map's key: your own browsers for your map; tribemates' browsers for the tribe map
async function eligible(env, me, scope, T) {
  if (scope.startsWith('me:')) return (await env.DB.prepare('SELECT id, pub FROM devices WHERE addr = ?').bind(scope.slice(3).split('@')[0]).all()).results;
  if (scope.startsWith('circle:')) return (await env.DB.prepare('SELECT d.id, d.pub FROM devices d JOIN circle_members m ON m.addr = d.addr WHERE m.circle = ? AND d.blocked IS NULL').bind(scope.slice(7).split('@')[0]).all()).results;
  if (me.sandbox) {   // the sandbox tribe: your own browsers (in any sandbox view) + the made-up players still in it
    const T2 = T || await tribeState(env, me), addrs = [me.realAddress || me.address, ...T2.roster.map(r => r.character_id).filter(id => id.startsWith('sbx:'))];
    return (await env.DB.prepare(`SELECT id, pub FROM devices WHERE blocked IS NULL AND addr IN (${addrs.map(() => '?').join(',')})`).bind(...addrs).all()).results;
  }
  const devs = (await env.DB.prepare('SELECT id, pub, char_id FROM devices WHERE tribe = ? AND blocked IS NULL').bind(me.tribeId).all()).results;
  const inT = new Set((T && T.roster || []).map(r => r.character_id));
  return devs.filter(d => !T || !T.scanDone || inT.has(d.char_id) || d.char_id === me.characterId);
}
async function keysView(req, env, me) {
  const dev = await myDevice(req, env, me), now = Date.now(), DB = env.DB;
  if (dev) await DB.prepare(me.sandbox ? 'UPDATE devices SET seen = ? WHERE id = ?' : 'UPDATE devices SET seen = ?, tribe = ?, char_id = ?, name = ? WHERE id = ?')
    .bind(...(me.sandbox ? [now, dev.id] : [now, me.tribeId || null, me.characterId, me.character, dev.id])).run();
  const rec = await DB.prepare('SELECT device, updated FROM recovery WHERE addr = ?').bind(me.address).first().catch(() => null);
  if (rec && !me.sandbox) await DB.prepare('UPDATE devices SET seen = ?, tribe = ?, char_id = ?, name = ? WHERE id = ?').bind(now, me.tribeId || null, me.characterId, me.character, rec.device).run();
  const S = await myScopes(env, me), T = me.shared ? await tribeState(env, me) : null, boss = !!T && T.role !== 'member';
  const scopes = {}, allKids = [];
  for (const [w, sc] of Object.entries(S)) {
    if (!sc) { scopes[w] = null; continue; }
    const ks = (await DB.prepare('SELECT kid, current, chk, rotate FROM scope_keys WHERE scope = ?').bind(sc).all()).results;
    scopes[w] = { current: (ks.find(k => k.current) || {}).kid || null, kids: ks.map(k => ({ kid: k.kid, chk: k.chk })), rotate: ks.some(k => k.current && k.rotate) };
    ks.forEach(k => allKids.push(k.kid));
  }
  // someone left the tribe (or moved to another): their browsers lose the tribe key, and the key gets changed
  if (S.tribe && scopes.tribe.current && !me.sandbox && T) {
    const inT = new Set(T.roster.map(r => r.character_id));
    const holders = (await DB.prepare('SELECT w.device, d.char_id, d.tribe FROM keywraps w JOIN devices d ON d.id = w.device WHERE w.kid = ?').bind(scopes.tribe.current).all()).results;
    const gone = holders.filter(h => h.tribe !== me.tribeId || (T.scanDone && !inT.has(h.char_id) && h.char_id !== me.characterId));
    if (gone.length) {
      const tk = scopes.tribe.kids.map(k => k.kid);
      for (const g of gone) await DB.prepare(`DELETE FROM keywraps WHERE device = ? AND kid IN (${tk.map(() => '?').join(',')})`).bind(g.device, ...tk).run();
      await DB.prepare('UPDATE scope_keys SET rotate = 1 WHERE scope = ? AND current = 1').bind(S.tribe).run();
      scopes.tribe.rotate = true;
    }
  }
  if (S.tribe && scopes.tribe.current && me.sandbox && T) {
    const ok = new Set((await eligible(env, me, S.tribe, T)).map(d => d.id));
    const holders = (await DB.prepare('SELECT device FROM keywraps WHERE kid = ?').bind(scopes.tribe.current).all()).results.filter(h => !ok.has(h.device));
    if (holders.length) {
      const tk = scopes.tribe.kids.map(k => k.kid);
      for (const g of holders) await DB.prepare(`DELETE FROM keywraps WHERE device = ? AND kid IN (${tk.map(() => '?').join(',')})`).bind(g.device, ...tk).run();
      await DB.prepare('UPDATE scope_keys SET rotate = 1 WHERE scope = ? AND current = 1').bind(S.tribe).run();
      scopes.tribe.rotate = true;
    }
  }
  // how many browsers can open each map, and whether any of them has been seen lately (a key on lost browsers only can be started fresh)
  for (const [w, s] of Object.entries(scopes)) {
    if (!s || !s.current) continue;
    const hs = (await DB.prepare('SELECT d.seen, d.addr, d.label FROM keywraps k JOIN devices d ON d.id = k.device WHERE k.kid = ? AND d.blocked IS NULL').bind(s.current).all()).results;
    const recent = hs.filter(x => now - (x.seen || 0) < LOST_DAYS * 864e5);
    s.copies = hs.length; s.recovery = hs.some(x => x.label === RECOVERY_LABEL && x.addr === me.address);
    s.lastSeen = hs.reduce((m, x) => Math.max(m, x.seen || 0), 0) || null;
    s.entries = (await DB.prepare('SELECT (SELECT COUNT(*) FROM dist WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM places WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM sysdetail WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM sysprop WHERE scope = ?1 AND kid = ?2) AS n').bind(S[w], s.current).first()).n;
    s.canRestart = w === 'me' ? true : w.startsWith('c:') ? !recent.length : (boss && !recent.length);
  }
  const wraps = dev && allKids.length ? (await DB.prepare(`SELECT kid, wrap FROM keywraps WHERE device = ? AND kid IN (${allKids.map(() => '?').join(',')})`).bind(dev.id, ...allKids).all()).results : [];
  const held = new Set(wraps.map(w => w.kid)), grants = [], seen = new Set();
  // browsers waiting for a key that this browser holds: it locks a copy for each of them
  if (dev) for (const [w, sc] of Object.entries(S)) {
    if (!sc || !scopes[w]) continue;
    const kids = scopes[w].kids.map(k => k.kid).filter(k => held.has(k));
    if (!kids.length) continue;
    const el = await eligible(env, me, sc, T);
    for (const kid of kids) {
      const have = new Set((await DB.prepare('SELECT device FROM keywraps WHERE kid = ?').bind(kid).all()).results.map(r => r.device));
      for (const d of el) if (d.id !== dev.id && !have.has(d.id) && !seen.has(kid + d.id) && grants.length < 60) { seen.add(kid + d.id); grants.push({ kid, device: d.id, pub: d.pub }); }
    }
  }
  const list = sql => DB.prepare(sql);
  const holders = boss && scopes.tribe && scopes.tribe.current ? (await list('SELECT d.id, d.name, d.label, d.created, d.seen FROM keywraps w JOIN devices d ON d.id = w.device WHERE w.kid = ? ORDER BY d.name, d.created').bind(scopes.tribe.current).all()).results : undefined;
  const mine = (await list('SELECT id, label, created, seen FROM devices WHERE addr = ? ORDER BY created').bind(me.address).all()).results;
  const rotate = boss && !!(scopes.tribe && scopes.tribe.rotate);
  // the browsers a new tribe key must be locked for
  const rotateTo = rotate ? (await eligible(env, me, S.tribe, T)).map(d => ({ device: d.id, pub: d.pub })) : undefined;
  // a circle's key is changed by any member's browser once someone has left it
  const rotateCircles = [];
  for (const [w, s] of Object.entries(scopes)) if (w.startsWith('c:') && s && s.rotate) rotateCircles.push({ which: w, to: (await eligible(env, me, S[w], T)).map(d => ({ device: d.id, pub: d.pub })) });
  return { ok: true, device: dev ? dev.id : null, role: T ? T.role : null, scopes, wraps, grants, rotate, rotateTo, rotateCircles, holders, devices: mine.filter(d => d.label !== RECOVERY_LABEL), recovery: rec ? { set: true, updated: rec.updated } : null };
}
async function keysAction(req, env, me) {
  const b = await req.json().catch(() => ({})), now = Date.now(), DB = env.DB;
  const wrapOk = w => typeof w === 'string' && w.length < 400 && /^[A-Za-z0-9+/]+={0,2}$/.test(w);
  if (b.action === 'register') {
    const id = String(b.device || ''), pub = String(b.pub || '');
    let pk; try { pk = b64d(pub) } catch (e) {}
    if (!DEV_RE.test(id) || !pk || pk.length !== 65 || pk[0] !== 4) throw fail('Bad browser key');
    const ex = await DB.prepare('SELECT addr, pub FROM devices WHERE id = ?').bind(id).first();
    if (ex && (ex.addr !== me.address || ex.pub !== pub)) throw fail('That browser key is already taken', 409);
    if (!ex) {
      const n = await DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE addr = ?').bind(me.address).first();
      if (n && n.n >= 20) throw fail('You have 20 browsers set up: remove an old one first', 429);
      await DB.prepare('INSERT INTO devices (id, addr, char_id, name, tribe, label, pub, created, seen) VALUES (?,?,?,?,?,?,?,?,?)')
        .bind(id, me.address, me.characterId, me.character, me.sandbox ? null : (me.tribeId || null), String(b.label || '').slice(0, 60), pub, now, now).run();
    }
    const r2 = new Request(req.url, { headers: { 'x-efp-device': id } });
    return keysView(r2, env, me);
  }
  const dev = await myDevice(req, env, me);
  if (!dev) throw fail('Reload the page to set up this browser', 400);
  const S = await myScopes(env, me), T = me.shared ? await tribeState(env, me) : null, boss = !!T && T.role !== 'member';
  const scopeOf = w => { if (!Object.prototype.hasOwnProperty.call(S, w) || !S[w]) throw fail('Unknown map'); return S[w]; };
  const newKey = () => { if (!KID_RE.test(String(b.kid || '')) || !K_RE.test(String(b.chk || ''))) throw fail('Bad key'); };
  if (b.action === 'create') {   // the first browser to need a map's key makes it
    const scope = scopeOf(b.which); newKey(); if (!wrapOk(b.wrap)) throw fail('Bad key');
    const r = await DB.prepare('INSERT INTO scope_keys (scope, kid, current, chk, by_name, created, rotate) SELECT ?,?,1,?,?,?,0 WHERE NOT EXISTS (SELECT 1 FROM scope_keys WHERE scope = ? AND current = 1)')
      .bind(scope, b.kid, b.chk, me.character, now, scope).run();
    if (!r.meta.changes) throw fail('Someone just set up this key: reload the page', 409);
    await DB.prepare('INSERT OR REPLACE INTO keywraps (kid, device, wrap, by_device, created) VALUES (?,?,?,?,?)').bind(b.kid, dev.id, b.wrap, dev.id, now).run();
  } else if (b.action === 'grant') {   // pass a key on to browsers allowed to have it (or restore your own from a backup)
    const list = Array.isArray(b.wraps) ? b.wraps.slice(0, 100) : [], elig = {};
    for (const w of list) {
      const kid = String(w.kid || ''), to = String(w.device || '');
      if (!KID_RE.test(kid) || !DEV_RE.test(to) || !wrapOk(w.wrap)) continue;
      const inScopes = [];
      for (const [k, sc] of Object.entries(S)) if (sc && await DB.prepare('SELECT 1 AS x FROM scope_keys WHERE scope = ? AND kid = ?').bind(sc, kid).first()) inScopes.push(sc);
      if (!inScopes.length) continue;
      if (to !== dev.id && !await DB.prepare('SELECT 1 AS x FROM keywraps WHERE kid = ? AND device = ?').bind(kid, dev.id).first()) continue;
      let ok = to === dev.id;
      for (const sc of inScopes) { if (ok) break; elig[sc] = elig[sc] || new Set((await eligible(env, me, sc, T)).map(d => d.id)); ok = elig[sc].has(to); }
      if (ok) await DB.prepare('INSERT OR IGNORE INTO keywraps (kid, device, wrap, by_device, created) VALUES (?,?,?,?,?)').bind(kid, to, w.wrap, dev.id, now).run();
    }
  } else if (b.action === 'restart') {   // nobody can open this map any more (its browsers are lost): retire the key so a new one can be made
    const scope = scopeOf(b.which), cur = await currentKid(env, scope);
    if (!cur) throw fail('There is no key to replace');
    if (await DB.prepare('SELECT 1 AS x FROM keywraps WHERE kid = ? AND device = ?').bind(cur, dev.id).first()) throw fail('This browser can already open that map');
    if (b.which === 'tribe' || String(b.which).startsWith('c:')) {
      if (b.which === 'tribe' && !boss) throw fail('Only officers and the leader can start the tribe map fresh', 403);
      const live = await DB.prepare('SELECT COUNT(*) AS n FROM keywraps k JOIN devices d ON d.id = k.device WHERE k.kid = ? AND d.blocked IS NULL AND d.seen > ?').bind(cur, now - LOST_DAYS * 864e5).first();
      if (live && live.n) throw fail(`A browser that can open this map was used in the last ${LOST_DAYS} days: it unlocks this one when it next opens the planner`, 409);
    }
    await DB.prepare('UPDATE scope_keys SET current = 0, rotate = 0 WHERE scope = ? AND kid = ?').bind(scope, cur).run();
  } else if (b.action === 'recovery-set') {   // a new recovery phrase (replaces the old one)
    const id = String(b.device || ''), pub = String(b.pub || ''), salt = String(b.salt || ''), blob = String(b.blob || '');
    let pk; try { pk = b64d(pub) } catch (e) {}
    if (!DEV_RE.test(id) || !pk || pk.length !== 65 || pk[0] !== 4 || !/^[A-Za-z0-9+/]{20,40}={0,2}$/.test(salt) || !/^[A-Za-z0-9+/]{100,600}={0,2}$/.test(blob)) throw fail('Bad recovery data');
    if (await DB.prepare('SELECT 1 AS x FROM devices WHERE id = ?').bind(id).first()) throw fail('Try again', 409);
    const old = await DB.prepare('SELECT device FROM recovery WHERE addr = ?').bind(me.address).first();
    await DB.batch([...(old ? [DB.prepare('DELETE FROM keywraps WHERE device = ?').bind(old.device), DB.prepare('DELETE FROM devices WHERE id = ?').bind(old.device)] : []),
      DB.prepare('INSERT INTO devices (id, addr, char_id, name, tribe, label, pub, created, seen) VALUES (?,?,?,?,?,?,?,?,?)').bind(id, me.address, me.characterId, me.character, me.sandbox ? null : (me.tribeId || null), RECOVERY_LABEL, pub, now, now),
      DB.prepare('INSERT OR REPLACE INTO recovery (addr, device, salt, blob, updated) VALUES (?,?,?,?,?)').bind(me.address, id, salt, blob, now)]);
  } else if (b.action === 'recovery-get') {   // the locked copy (only its owner can fetch it; it opens only with the phrase)
    const r = await DB.prepare('SELECT device, salt, blob FROM recovery WHERE addr = ?').bind(me.address).first();
    if (!r) throw fail('You have no recovery phrase set', 404);
    const kids = Object.values(S).filter(Boolean);
    const wraps = kids.length ? (await DB.prepare(`SELECT k.kid, k.wrap FROM keywraps k JOIN scope_keys s ON s.kid = k.kid WHERE k.device = ? AND s.scope IN (${kids.map(() => '?').join(',')})`).bind(r.device, ...kids).all()).results : [];
    return { ok: true, recovery: { device: r.device, salt: r.salt, blob: r.blob, wraps } };
  } else if (b.action === 'recovery-drop') {
    const old = await DB.prepare('SELECT device FROM recovery WHERE addr = ?').bind(me.address).first();
    if (old) await DB.batch([DB.prepare('DELETE FROM keywraps WHERE device = ?').bind(old.device), DB.prepare('DELETE FROM devices WHERE id = ?').bind(old.device), DB.prepare('DELETE FROM recovery WHERE addr = ?').bind(me.address)]);
  } else if (b.action === 'drop') {   // a copy that didn't open (so another browser can pass on a good one)
    await DB.prepare('DELETE FROM keywraps WHERE kid = ? AND device = ?').bind(String(b.kid || ''), dev.id).run();
  } else if (b.action === 'rotate') {   // officers and the leader: a new tribe key, locked for every tribemate's browser (a circle: any member)
    const circ = String(b.which || '').startsWith('c:'), rs = circ ? scopeOf(b.which) : S.tribe;
    if (!circ && (!S.tribe || !boss)) throw fail('Only officers and the leader can change the tribe key', 403);
    newKey();
    const el = new Set((await eligible(env, me, rs, T)).map(d => d.id)); el.add(dev.id);
    const ws = (Array.isArray(b.wraps) ? b.wraps : []).filter(w => el.has(String(w.device)) && wrapOk(w.wrap));
    if (!ws.some(w => w.device === dev.id)) throw fail('Bad key');
    await DB.batch([DB.prepare('UPDATE scope_keys SET current = 0, rotate = 0 WHERE scope = ?').bind(rs),
      DB.prepare('INSERT INTO scope_keys (scope, kid, current, chk, by_name, created, rotate) VALUES (?,?,1,?,?,?,0)').bind(rs, b.kid, b.chk, me.character, now),
      ...ws.map(w => DB.prepare('INSERT OR REPLACE INTO keywraps (kid, device, wrap, by_device, created) VALUES (?,?,?,?,?)').bind(b.kid, w.device, w.wrap, dev.id, now))]);
  } else if (b.action === 'revoke') {   // remove a browser: yours (lost laptop) or, for officers, a tribemate's
    const d = await DB.prepare('SELECT * FROM devices WHERE id = ?').bind(String(b.device || '')).first();
    if (!d) throw fail('That browser is already gone', 404);
    if (d.id === dev.id) throw fail('That is the browser you are using now');
    const own = d.addr === me.address;
    if (!own && !(boss && S.tribe)) throw fail('Only officers and the leader can remove a tribemate\'s browser', 403);
    const tcur = S.tribe ? await currentKid(env, S.tribe) : null;
    const hadTribe = tcur && await DB.prepare('SELECT 1 AS x FROM keywraps WHERE kid = ? AND device = ?').bind(tcur, d.id).first();
    if (own) await DB.batch([DB.prepare('DELETE FROM keywraps WHERE device = ?').bind(d.id), DB.prepare('DELETE FROM devices WHERE id = ?').bind(d.id)]);
    else await DB.batch([DB.prepare('DELETE FROM keywraps WHERE device = ? AND kid IN (SELECT kid FROM scope_keys WHERE scope IN (?, ?))').bind(d.id, S.tribe, S.tribePrev || S.tribe),
      DB.prepare('UPDATE devices SET blocked = 1 WHERE id = ?').bind(d.id)]);   // never offered the tribe key again (its owner can set up a new browser)
    if (hadTribe) await DB.prepare('UPDATE scope_keys SET rotate = 1 WHERE scope = ? AND current = 1').bind(S.tribe).run();
  } else throw fail('Unknown action');
  return keysView(req, env, me);
}
// re-lock rows with a map's current key: old unlocked rows, rows carried over from last cycle, and after a key change
const SEAL_TABLES = {
  dist: { uniq: "a_key = ? AND b_key = ''", set: "a_key = ?, b_key = '', a = '', b = '', ly = 0" },
  places: { uniq: 'by_addr = ? AND label = ?', by: true, set: "label = ?, sys = '', sys_key = '', ls = NULL" },
  sysdetail: { uniq: 'sys_key = ?', set: "sys_key = ?, sys = '', data = ''" },
  sysprop: { uniq: 'by_addr = ? AND sys_key = ?', by: true, set: "sys_key = ?, sys = '', data = ''" } };
async function rewrite(req, env, me) {
  const b = await req.json().catch(() => ({})), DB = env.DB;
  const S = await myScopes(env, me), scopes = Object.values(S).filter(Boolean);
  const T = me.shared ? await tribeState(env, me) : null, boss = !!T && T.role !== 'member', cur = {};
  let done = 0, skipped = 0;
  for (const it of (Array.isArray(b.items) ? b.items.slice(0, 200) : [])) {
    const t = SEAL_TABLES[it.table];
    let s; try { s = t && sealed(it, it.table.startsWith('sys') ? 98304 : 2048) } catch (e) { s = null }
    const row = s && await DB.prepare(`SELECT rowid AS id, scope, by_addr, ${it.table === 'sysprop' ? 'created' : 'updated'} AS updated FROM ${it.table} WHERE rowid = ?`).bind(Number(it.id) || 0).first();
    if (!row || !scopes.includes(row.scope) || (!row.scope.startsWith('me:') && !row.scope.startsWith('circle:') && !boss && row.by_addr !== me.address)) { skipped++; continue; }   // a circle has no leader: any member re-locks after a key change
    if (!(row.scope in cur)) cur[row.scope] = await currentKid(env, row.scope);
    if (s.kid !== cur[row.scope]) { skipped++; continue; }
    const keyArgs = t.by ? [row.by_addr, s.k] : [s.k];
    // the same entry already locked with this key? keep the newer one
    const dup = await DB.prepare(`SELECT rowid AS id, ${it.table === 'sysprop' ? 'created' : 'updated'} AS u FROM ${it.table} WHERE scope = ? AND ${t.uniq} AND rowid <> ?`).bind(row.scope, ...keyArgs, row.id).first();
    const mineU = row.updated;
    if (dup) {
      if (dup.u >= mineU) { await DB.prepare(`DELETE FROM ${it.table} WHERE rowid = ?`).bind(row.id).run(); done++; continue; }
      await DB.prepare(`DELETE FROM ${it.table} WHERE rowid = ?`).bind(dup.id).run();
    }
    await DB.prepare(`UPDATE ${it.table} SET ${t.set}, kid = ?, enc = ? WHERE rowid = ?`).bind(s.k, s.kid, s.enc, row.id).run();
    done++;
  }
  await dropOldKeys(env, scopes);
  return { ok: true, done, skipped };
}
// an old key nothing is locked with any more is deleted (with every browser's copy of it)
async function dropOldKeys(env, scopes) {
  const DB = env.DB;
  for (const sc of scopes) {
    for (const { kid } of (await DB.prepare('SELECT kid FROM scope_keys WHERE scope = ? AND current = 0').bind(sc).all()).results) {
      const n = await DB.prepare('SELECT (SELECT COUNT(*) FROM dist WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM places WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM sysdetail WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM sysprop WHERE scope = ?1 AND kid = ?2) + (SELECT COUNT(*) FROM trash WHERE scope = ?1 AND kid = ?2) AS n').bind(sc, kid).first();
      if (n && n.n) continue;
      await DB.prepare('DELETE FROM scope_keys WHERE scope = ? AND kid = ?').bind(sc, kid).run();
      if (!await DB.prepare('SELECT 1 AS x FROM scope_keys WHERE kid = ?').bind(kid).first()) await DB.prepare('DELETE FROM keywraps WHERE kid = ?').bind(kid).run();
    }
  }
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
      b.prepare('DELETE FROM chain_scan WHERE k LIKE ?').bind('%:' + pkg), b.prepare('DELETE FROM scope_keys WHERE scope LIKE ?').bind(lk),
      b.prepare('DELETE FROM keywraps WHERE kid NOT IN (SELECT kid FROM scope_keys)')]);
    return { ok: true, cleared: pkg };
  }
  throw fail('Not found', 404);
}

// ---------------------------------------------------------------- circles (groups of friends, no leader)
const CIRCLE_MAX = 10, CIRCLE_PEOPLE = 50, CID_RE = /^[0-9a-f]{16}$/, CODE_RE = /^[0-9a-f]{24}$/;
const hexOf = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');
async function myCircles(env, me) {
  if (me.sandbox) return [];
  return (await env.DB.prepare('SELECT c.id, c.name, c.code, c.extras FROM circles c JOIN circle_members m ON m.circle = c.id WHERE m.addr = ? ORDER BY c.created').bind(me.address).all().catch(() => ({ results: [] }))).results;
}
async function circleRoute(req, env, me) {
  const DB = env.DB, now = Date.now();
  if (me.sandbox) throw fail('Sharing groups are not part of the sandbox', 400);
  const list = async () => {
    const cs = await myCircles(env, me), out = [];
    for (const c of cs) {
      const ms = (await DB.prepare('SELECT name, joined, addr FROM circle_members WHERE circle = ? ORDER BY joined').bind(c.id).all()).results;
      out.push({ id: c.id, name: c.name, code: c.code, extras: !!c.extras, members: ms.map(m => ({ name: m.name, joined: m.joined, you: m.addr === me.address })) });
    }
    return { ok: true, circles: out, max: CIRCLE_MAX };
  };
  if (req.method === 'GET') return list();
  const b = await req.json().catch(() => ({})), id = String(b.id || '');
  const mineC = async () => { if (!CID_RE.test(id) || !await DB.prepare('SELECT 1 AS x FROM circle_members WHERE circle = ? AND addr = ?').bind(id, me.address).first()) throw fail('You are not in that sharing group', 403); };
  const count = async () => (await DB.prepare('SELECT COUNT(*) AS n FROM circle_members WHERE addr = ?').bind(me.address).first()).n;
  if (b.action === 'create') {
    const name = clean(b.name, 40);
    if (await count() >= CIRCLE_MAX) throw fail('You are in ' + CIRCLE_MAX + ' sharing groups: leave one first', 429);
    const nid = hexOf(8);
    await DB.batch([DB.prepare('INSERT INTO circles (id, name, code, extras, by_name, created) VALUES (?,?,?,0,?,?)').bind(nid, name, hexOf(12), me.character, now),
      DB.prepare('INSERT INTO circle_members (circle, addr, char_id, name, joined) VALUES (?,?,?,?,?)').bind(nid, me.address, me.characterId, me.character, now)]);
    const r = await list(); r.created = nid; return r;
  }
  if (b.action === 'join') {
    const code = String(b.code || '');
    if (!CID_RE.test(id) || !CODE_RE.test(code)) throw fail('That invite link is not complete');
    const c = await DB.prepare('SELECT id, code FROM circles WHERE id = ?').bind(id).first();
    if (!c || c.code !== code) throw fail('That invite link no longer works: ask for a new one', 404);
    if (await DB.prepare('SELECT 1 AS x FROM circle_members WHERE circle = ? AND addr = ?').bind(id, me.address).first()) return list();
    if (await count() >= CIRCLE_MAX) throw fail('You are in ' + CIRCLE_MAX + ' sharing groups: leave one first', 429);
    if ((await DB.prepare('SELECT COUNT(*) AS n FROM circle_members WHERE circle = ?').bind(id).first()).n >= CIRCLE_PEOPLE) throw fail('That sharing group is full (' + CIRCLE_PEOPLE + ' people)', 429);
    await DB.prepare('INSERT INTO circle_members (circle, addr, char_id, name, joined) VALUES (?,?,?,?,?)').bind(id, me.address, me.characterId, me.character, now).run();
    const r = await list(); r.joined = id; return r;
  }
  await mineC();
  if (b.action === 'leave') {   // only you can take yourself out; what you shared stays, but your browsers lose the key and it is changed
    const sc = 'circle:' + id + '@';
    await DB.batch([DB.prepare('DELETE FROM circle_members WHERE circle = ? AND addr = ?').bind(id, me.address),
      DB.prepare("DELETE FROM keywraps WHERE device IN (SELECT id FROM devices WHERE addr = ?) AND kid IN (SELECT kid FROM scope_keys WHERE scope LIKE ?)").bind(me.address, sc + '%'),
      DB.prepare("UPDATE scope_keys SET rotate = 1 WHERE scope LIKE ? AND current = 1").bind(sc + '%')]);
    const left = (await DB.prepare('SELECT COUNT(*) AS n FROM circle_members WHERE circle = ?').bind(id).first()).n;
    if (!left) {   // the last one out: the circle and its map are removed
      const like = sc + '%';
      await DB.batch([DB.prepare('DELETE FROM circles WHERE id = ?').bind(id), DB.prepare('DELETE FROM dist WHERE scope LIKE ?').bind(like), DB.prepare('DELETE FROM places WHERE scope LIKE ?').bind(like),
        DB.prepare('DELETE FROM sysdetail WHERE scope LIKE ?').bind(like), DB.prepare('DELETE FROM keywraps WHERE kid IN (SELECT kid FROM scope_keys WHERE scope LIKE ?)').bind(like), DB.prepare('DELETE FROM scope_keys WHERE scope LIKE ?').bind(like)]);
    }
    return list();
  }
  if (b.action === 'extras') { await DB.prepare('UPDATE circles SET extras = ? WHERE id = ?').bind(b.on ? 1 : 0, id).run(); return list(); }   // any member
  if (b.action === 'rename') { await DB.prepare('UPDATE circles SET name = ? WHERE id = ?').bind(clean(b.name, 40), id).run(); return list(); }
  if (b.action === 'newlink') { await DB.prepare('UPDATE circles SET code = ? WHERE id = ?').bind(hexOf(12), id).run(); return list(); }   // the old invite link stops working
  throw fail('Unknown sharing group action', 400);
}

// ---------------------------------------------------------------- the master map (anyone signed in can see it)
// Only solar systems and star distances, not locked (everyone reads them). Each finder keeps their own copy (scope
// master:<wallet>@<cycle>), so nobody can overwrite anyone else's. A share shows 24 hours later unless the finder
// pushes it now; a newer scan of a system already showing waits its own 24 hours while the old one stays up.
const MASTER_WAIT = 864e5;
async function masterView(env, me, rc) {
  // (no LIKE here: the database refuses patterns over 50 characters, and a cycle id alone is 66)
  const DB = env.DB, now = Date.now(), tail = '@' + rc, mine = 'master:' + me.address + '@' + rc, IN_M = "scope > 'master:' AND scope < 'master;' AND substr(scope, -length(?1)) = ?1";
  for (const t of ['sysdetail', 'dist']) {   // pending updates whose time has come
    const set = t === 'sysdetail' ? 'data = pend' : 'ly = CAST(pend AS REAL)';
    await DB.prepare(`UPDATE ${t} SET ${set}, vis = pend_vis, updated = pend_vis, pend = NULL, pend_vis = NULL WHERE ${IN_M} AND pend_vis IS NOT NULL AND pend_vis <= ?2`).bind(tail, now).run().catch(() => null);
  }
  const sys = (await DB.prepare('SELECT scope, sys, data, by_name, updated, vis, pend, pend_vis FROM sysdetail WHERE ' + IN_M + ' AND (vis <= ?2 OR scope = ?3) ORDER BY updated DESC LIMIT 3000').bind(tail, now, mine).all()).results;
  const dist = (await DB.prepare('SELECT scope, a, b, ly, by_name, updated, vis, pend, pend_vis FROM dist WHERE ' + IN_M + ' AND (vis <= ?2 OR scope = ?3) ORDER BY updated DESC LIMIT 5000').bind(tail, now, mine).all()).results;
  const out = r => { const m = r.scope === mine, o = { by_name: r.by_name || (m ? me.character : 'A player'), named: !!r.by_name, updated: r.updated, mine: m };
    if (m) { o.vis = r.vis; o.waiting = r.vis > now ? r.vis : r.pend_vis || null; }
    return o; };
  const J = s => { try { return JSON.parse(s) } catch (e) { return null } };
  return { wait: MASTER_WAIT,
    systems: sys.map(r => ({ ...out(r), sys: r.sys, data: J(r.data), next: r.scope === mine && r.pend ? J(r.pend) : undefined })),
    dist: dist.map(r => ({ ...out(r), a: r.a, b: r.b, ly: r.ly })) };
}
async function masterWrite(route, req, env, me, b) {
  const DB = env.DB, now = Date.now(), scope = 'master:' + me.address + '@' + me.cycle;
  if (me.sandbox) throw fail('The sandbox stays off the master map', 400);
  if (route !== 'sys' && route !== 'dist') throw fail('Only solar systems and star distances go on the master map', 400);
  const when = b.now ? now : now + MASTER_WAIT, named = b.named ? me.character : null;
  if (route === 'sys') {
    const sys = clean(b.sys, 80), k = keyOf(sys);
    const ex = await DB.prepare('SELECT vis FROM sysdetail WHERE scope = ? AND sys_key = ?').bind(scope, k).first();
    if (req.method === 'DELETE') {   // stop: what already shows stays; what hasn't shown yet never will (b.all: take it down too)
      if (!ex) return { ok: true, removed: 0 };
      if (b.all || ex.vis > now) { await DB.prepare('DELETE FROM sysdetail WHERE scope = ? AND sys_key = ?').bind(scope, k).run(); return { ok: true, removed: 1 }; }
      await DB.prepare('UPDATE sysdetail SET pend = NULL, pend_vis = NULL WHERE scope = ? AND sys_key = ?').bind(scope, k).run(); return { ok: true, removed: 0, kept: true };
    }
    const data = JSON.stringify(b.data && typeof b.data === 'object' ? b.data : {});
    if (data.length > 98304) throw fail('That is too much detail to save', 413);
    if (ex && ex.vis <= now && !b.now) {
      await DB.prepare('UPDATE sysdetail SET pend = ?, pend_vis = ?, by_name = ? WHERE scope = ? AND sys_key = ?').bind(data, when, named, scope, k).run();
      return { ok: true, showsAt: when };
    }
    if (!ex) await roomFor(env, 'sysdetail', scope);
    await DB.prepare(`INSERT INTO sysdetail (scope,sys_key,sys,data,by_addr,by_name,updated,vis,pend,pend_vis) VALUES (?,?,?,?,?,?,?,?,NULL,NULL)
      ON CONFLICT(scope,sys_key) DO UPDATE SET sys=excluded.sys,data=excluded.data,by_name=excluded.by_name,updated=excluded.updated,vis=excluded.vis,pend=NULL,pend_vis=NULL`)
      .bind(scope, k, sys, data, me.address, named, when, when).run();
    return { ok: true, showsAt: when };
  }
  const [a, c] = [clean(b.a, 80), clean(b.b, 80)].sort((x, y) => keyOf(x) < keyOf(y) ? -1 : 1), ak = keyOf(a), bk = keyOf(c);
  const ex = await DB.prepare('SELECT vis FROM dist WHERE scope = ? AND a_key = ? AND b_key = ?').bind(scope, ak, bk).first();
  if (req.method === 'DELETE') {
    if (!ex) return { ok: true, removed: 0 };
    if (b.all || ex.vis > now) { await DB.prepare('DELETE FROM dist WHERE scope = ? AND a_key = ? AND b_key = ?').bind(scope, ak, bk).run(); return { ok: true, removed: 1 }; }
    await DB.prepare('UPDATE dist SET pend = NULL, pend_vis = NULL WHERE scope = ? AND a_key = ? AND b_key = ?').bind(scope, ak, bk).run(); return { ok: true, removed: 0, kept: true };
  }
  const ly = Number(b.ly);
  if (!(ly > 0 && ly < 1e6)) throw fail('Light years must be a positive number');
  if (ex && ex.vis <= now && !b.now) {
    await DB.prepare('UPDATE dist SET pend = ?, pend_vis = ?, by_name = ? WHERE scope = ? AND a_key = ? AND b_key = ?').bind(String(ly), when, named, scope, ak, bk).run();
    return { ok: true, showsAt: when };
  }
  if (!ex) await roomFor(env, 'dist', scope);
  await DB.prepare(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,by_addr,by_name,updated,vis,pend,pend_vis) VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL)
    ON CONFLICT(scope,a_key,b_key) DO UPDATE SET ly=excluded.ly,by_name=excluded.by_name,updated=excluded.updated,vis=excluded.vis,pend=NULL,pend_vis=NULL`)
    .bind(scope, ak, bk, a, c, ly, me.address, named, when, when).run();
  return { ok: true, showsAt: when };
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
// Cycle 8+ (entity model): the wallet holds a soulbound AccessCap pointing at its character Entity; the entity's
// Identity component holds the tribe and the owning wallet. Cycle 7: a PlayerProfile object pointing at a Character.
// The newest model found wins; a wallet with only Cycle 7 objects still signs in as before.
const hex64 = a => '0x' + String(a || '').toLowerCase().replace(/^0x/, '').padStart(64, '0');
async function readEntity(env, id) {
  const d = await gql(env, `query($id:SuiAddress!){object(address:$id){dynamicFields(first:50){nodes{value{__typename ... on MoveValue{type{repr} json}}}}}}`, { id });
  const out = { id };
  for (const n of (d.object && d.object.dynamicFields && d.object.dynamicFields.nodes) || []) {
    const v = n.value, t = (v && v.type && v.type.repr) || '', j = v && v.json, inner = j && (j.inner || j);
    const m = t.match(/::component::Component<(0x[0-9a-fA-F]+)::identity::Identity>/);
    if (m && inner) { out.identity = inner; out.pkg = hex64(m[1]); }
    if (/::metadata::Metadata>/.test(t) && inner && inner.name) out.name = inner.name;
  }
  return out;
}
async function tribeNameOf(env, tribeId) {
  if (!tribeId) return null;
  if (STARTER_TRIBES[tribeId]) return STARTER_TRIBES[tribeId];
  try {
    const r = await fetch((env.WORLD_API || 'https://world-api-stillness.live.pub.evefrontier.com') + '/v2/tribes/' + tribeId);
    if (r.ok) { const t = await r.json(); if (t.name) return t.name + (t.nameShort ? ' [' + t.nameShort + ']' : ''); }
  } catch (e) { /* name is only for display */ }
  return 'Tribe ' + tribeId;
}
async function lookupCharacter(address, env) {
  const q = `query($o:SuiAddress!,$after:String){address(address:$o){objects(first:50,after:$after){pageInfo{hasNextPage endCursor}nodes{contents{type{repr}json}}}}}`;
  let after = null, prof = null;
  const caps = [];
  for (let i = 0; i < 10; i++) {
    const d = await gql(env, q, { o: address, after });
    const conn = d.address && d.address.objects;
    if (!conn) break;
    for (const n of conn.nodes) {
      const t = (n.contents && n.contents.type && n.contents.type.repr) || '';
      if (t.endsWith('::character::PlayerProfile') && !prof) prof = n;
      else if (t.endsWith('::access_cap::AccessCap') && n.contents.json && n.contents.json.entity) caps.push(n.contents.json);
    }
    if (!conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  // Cycle 8+: the character's own pass is the non-transferable one; check a few in case
  let c8 = null;
  for (const cap of [...caps.filter(c => !c.transferable), ...caps.filter(c => c.transferable)].slice(0, 6)) {
    try { const e = await readEntity(env, cap.entity); if (e.identity && hex64(e.identity.owner) === hex64(address)) { c8 = e; break; } } catch (e) { /* try the next */ }
  }
  let legacy = null;
  if (prof) {
    try {
      const cid = prof.contents.json.character_id;
      const d = await gql(env, `query($id:SuiAddress!){object(address:$id){asMoveObject{contents{type{repr} json}}}}`, { id: cid });
      const cc = d.object && d.object.asMoveObject && d.object.asMoveObject.contents, ch = cc && cc.json;
      if (ch) legacy = { characterId: cid, cycle: (cc.type.repr || '').split('::')[0] || LEGACY_CYCLE, kind: 'character', name: ch.metadata && ch.metadata.name || 'Unknown', tribeId: Number(ch.tribe_id) || null };
    } catch (e) { if (!c8) throw e; }
  }
  const who = c8 ? { characterId: hex64(c8.id), cycle: c8.pkg, kind: 'identity', name: c8.name || (legacy && legacy.name) || 'Unknown', tribeId: Number(c8.identity.tribe_id) || null } : legacy;
  if (!who) throw fail('No EVE Frontier character found for this wallet');
  return { ...who, tribeName: await tribeNameOf(env, who.tribeId) };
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
async function noteCycle(env, who) {
  await env.DB.prepare('INSERT INTO cycles (pkg, first_seen, kind) VALUES (?, ?, ?) ON CONFLICT(pkg) DO UPDATE SET kind = excluded.kind').bind(who.cycle, Date.now(), who.kind || 'character').run();
}
async function cycleKind(env, pkg) {
  const r = await env.DB.prepare('SELECT kind FROM cycles WHERE pkg = ?').bind(pkg).first().catch(() => null);
  return (r && r.kind) || 'character';
}
async function scanHistory(env, pkg, pages) {
  let budget = pages;
  if (await cycleKind(env, pkg) === 'identity') {
    // Cycle 8+: identity::CharacterCreated (new characters) and identity::CharacterUpdated (tribe changes, the new tribe only)
    const ev = (type, how, keep) => async after => {
      const d = await gql(env, `query($t:String!,$a:String){events(first:50,after:$a,filter:{type:$t}){pageInfo{hasNextPage endCursor}nodes{timestamp contents{json} transaction{digest}}}}`, { t: pkg + '::identity::' + type, a: after });
      const c = d.events;
      return { page: c.pageInfo, rows: c.nodes.filter(n => keep(Number(n.contents.json.tribe_id))).map(n => ({ cid: hex64(n.contents.json.character_id), name: null, from: null, to: Number(n.contents.json.tribe_id), at: n.timestamp, how, tx: n.transaction && n.transaction.digest || n.timestamp })) };
    };
    const created = await scanStream(env, pkg, 'created:' + pkg, () => budget-- > 0, ev('CharacterCreated', 'created', t => t >= PLAYER_TRIBE_MIN));
    const moved = await scanStream(env, pkg, 'moved:' + pkg, () => budget-- > 0, ev('CharacterUpdated', 'moved', () => true));
    return { created, moved, complete: created.done && moved.done };
  }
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
  const h = { 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'content-type, authorization, x-efp-sandbox, x-efp-device', 'Vary': 'Origin' };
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
