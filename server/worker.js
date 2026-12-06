// 記憶のバー「記録を守る」サーバー（Cloudflare Workers + D1）
//
// 名前と4桁の合言葉で、アルバム（思い出した人）と続きの場所を残し、別のブラウザや端末で呼び戻す。
//   GET  /          動作確認
//   POST /register  新しく残す   {name, pin, album, prog}
//   POST /sync      呼び戻す・残す {name, pin, album, prog, prefer:'server'|'client'}
//
// アルバムは、サーバーとブラウザの両方にある人を足し合わせる（減ることはない）。
// 続きの場所は prefer で決める。'client' はブラウザの値を、'server' はサーバーの値を残す。
// 合言葉はそのまま保存しない。人ごとの salt と秘密の PIN_PEPPER を使った HMAC-SHA256 で保存する。
// 4桁は総当たりしやすいので、同じ名前への失敗と、同じ接続元からの失敗・新規登録に回数の上限を設ける。
import { normalizeName, normalizePin, cleanAlbum, cleanProg } from '../save-rules.js';
import { originAllowed, corsOrigin } from './origins.js';

const HOUR = 3600_000;
export const LIMITS = {
  nameFails: 10,  // 同じ名前で合言葉を間違えられる回数（1時間あたり）
  ipFails: 30,    // 同じ接続元で合言葉を間違えられる回数（1時間あたり、名前をまたいで）
  ipRegisters: 20, // 同じ接続元から新しく残せる数（1時間あたり）
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': corsOrigin(origin, allowed),
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const reply = (data, status = 200) => Response.json(data, { status, headers: { ...cors, 'cache-control': 'no-store' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      if (url.pathname === '/' && req.method === 'GET') return reply({ ok: true, service: 'kioku-bar-save', version: 1 });
      if (req.method !== 'POST' || !['/register', '/sync'].includes(url.pathname)) return reply({ error: 'not_found' }, 404);
      if (!originAllowed(origin, allowed)) return reply({ error: 'origin' }, 403);
      if (!env.PIN_PEPPER) return reply({ error: 'not_ready' }, 503);
      const body = await readBody(req);
      if (!body) return reply({ error: 'bad_request' }, 400);
      const name = normalizeName(body.name), pin = normalizePin(body.pin);
      if (!name) return reply({ error: 'bad_name' }, 400);
      if (!pin) return reply({ error: 'bad_pin' }, 400);
      const ctx = { env, now: Date.now(), ip: await ipKey(req, env), name, pin, album: cleanAlbum(body.album), prog: cleanProg(body.prog) };
      const result = url.pathname === '/register' ? await register(ctx) : await sync(ctx, body.prefer === 'client' ? 'client' : 'server');
      return reply(result.body, result.status);
    } catch (e) {
      return reply({ error: 'server' }, 500);
    }
  },
};

async function readBody(req) {
  const text = await req.text();
  if (text.length > 2000) return null;
  try { const o = JSON.parse(text); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

async function register(ctx) {
  const { env, now, ip, name, pin, album, prog } = ctx;
  const row = await findPlayer(env, name);
  // もう使われている名前：合言葉が合えば本人なので、このブラウザの記録を足し合わせて残す
  if (row) return await signIn(ctx, row, 'client', 'name_taken');
  if (await overLimit(env, `reg:${ip}`, LIMITS.ipRegisters, now)) return { status: 429, body: { error: 'too_many' } };
  const salt = randomHex(16), hash = await pinHash(env, salt, pin);
  const inserted = await env.DB.prepare(
    'INSERT INTO players (name, salt, pin_hash, album, prog, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO NOTHING'
  ).bind(name, salt, hash, JSON.stringify(album), prog, now, now).run();
  if (!inserted.meta.changes) {
    // 同時に同じ名前で登録された
    const again = await findPlayer(env, name);
    return again ? await signIn(ctx, again, 'client', 'name_taken') : { status: 500, body: { error: 'server' } };
  }
  await bump(env, `reg:${ip}`, now);
  return { status: 201, body: { ok: true, created: true, name, album, prog, updatedAt: now } };
}

async function sync(ctx, prefer) {
  const row = await findPlayer(ctx.env, ctx.name);
  if (!row) {
    // 名前があるかどうかは、間違いの回数としても数える（名前を探る総当たりを抑える）
    if (await overLimit(ctx.env, `fail:${ctx.ip}`, LIMITS.ipFails, ctx.now)) return { status: 429, body: { error: 'locked' } };
    await bump(ctx.env, `fail:${ctx.ip}`, ctx.now);
    return { status: 401, body: { error: 'bad_login' } };
  }
  return await signIn(ctx, row, prefer, 'bad_login');
}

// 合言葉を確かめて、記録を足し合わせて返す。間違いなら回数を数える。
async function signIn(ctx, row, prefer, failError) {
  const { env, now, ip, pin, album, prog } = ctx;
  const nameLocked = row.fails >= LIMITS.nameFails && now - row.fail_since < HOUR;
  if (nameLocked || await overLimit(env, `fail:${ip}`, LIMITS.ipFails, now)) {
    return { status: 429, body: { error: 'locked' } };
  }
  const ok = safeEqual(await pinHash(env, row.salt, pin), row.pin_hash);
  if (!ok) {
    const fresh = now - row.fail_since >= HOUR;
    await env.DB.batch([
      env.DB.prepare('UPDATE players SET fails = ?, fail_since = ? WHERE name = ?').bind(fresh ? 1 : row.fails + 1, fresh ? now : row.fail_since, row.name),
      bumpStatement(env, `fail:${ip}`, now),
    ]);
    return { status: failError === 'name_taken' ? 409 : 401, body: { error: failError } };
  }
  let stored = [];
  try { stored = JSON.parse(row.album); } catch {}
  const merged = cleanAlbum([...cleanAlbum(stored), ...album]);
  const nextProg = prefer === 'client' ? prog : cleanProg(row.prog);
  const changed = JSON.stringify(merged) !== JSON.stringify(cleanAlbum(stored)) || nextProg !== row.prog;
  const updatedAt = changed ? now : row.updated_at;
  await env.DB.prepare('UPDATE players SET album = ?, prog = ?, updated_at = ?, fails = 0, fail_since = 0 WHERE name = ?')
    .bind(JSON.stringify(merged), nextProg, updatedAt, row.name).run();
  return { status: 200, body: { ok: true, created: false, name: row.name, album: merged, prog: nextProg, updatedAt } };
}

const findPlayer = (env, name) => env.DB.prepare('SELECT * FROM players WHERE name = ?').bind(name).first();

// 回数の上限（1時間ごとに数え直す）
async function overLimit(env, key, max, now) {
  const row = await env.DB.prepare('SELECT count, since FROM limits WHERE key = ?').bind(key).first();
  return !!row && now - row.since < HOUR && row.count >= max;
}
const bumpStatement = (env, key, now) => env.DB.prepare(
  `INSERT INTO limits (key, count, since) VALUES (?1, 1, ?2)
   ON CONFLICT(key) DO UPDATE SET count = CASE WHEN ?2 - since >= ${HOUR} THEN 1 ELSE count + 1 END,
                                  since = CASE WHEN ?2 - since >= ${HOUR} THEN ?2 ELSE since END`
).bind(key, now);
async function bump(env, key, now) {
  await env.DB.batch([
    bumpStatement(env, key, now),
    env.DB.prepare('DELETE FROM limits WHERE since < ?').bind(now - 2 * HOUR),
  ]);
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const pinHash = (env, salt, pin) => hmacHex(env.PIN_PEPPER, `pin:${salt}:${pin}`);
// 接続元は、そのまま残さず HMAC にしてから数える
async function ipKey(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  return (await hmacHex(env.PIN_PEPPER, `ip:${ip}`)).slice(0, 32);
}
function randomHex(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
