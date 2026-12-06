// 「記録を守る」サーバーの動作確認。ローカルで動かした Worker に対して実行する。
//   cd server
//   npx wrangler d1 execute kioku-bar-save --local --file schema.sql
//   echo PIN_PEPPER=test > .dev.vars
//   npx wrangler dev --local --var ALLOWED_ORIGINS:http://localhost:8765
//   node test-save.mjs            （別のターミナルで。URL を変えるときは第1引数）
// 毎回ちがう名前を使うので、同じローカルDBで何度でも実行できる。本番には向けないこと。
import assert from 'node:assert/strict';

const BASE = process.argv[2] || 'http://localhost:8787';
const ORIGIN = 'http://localhost:8765';
const tag = Date.now().toString(36).slice(-5).toUpperCase();
let ip = 0;
const call = async (path, body, opts = {}) => {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Origin: opts.origin || ORIGIN, 'CF-Connecting-IP': opts.ip || `10.0.0.${ip}` },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: r.status, ...(await r.json()) };
};
const step = async (label, fn) => { ip++; await fn(); console.log('ok -', label); };

await step('動作確認', async () => {
  const r = await (await fetch(BASE + '/')).json();
  assert.equal(r.ok, true);
});

const A = `テスト${tag}`;
await step('新しく残す', async () => {
  const r = await call('/register', { name: ` ${A} `, pin: '１２３４', album: ['kaisha', 'yaoya', 'nobody', 'yaoya'], prog: 2 });
  assert.equal(r.status, 201);
  assert.equal(r.name, A);
  assert.deepEqual(r.album, ['yaoya', 'kaisha']);
  assert.equal(r.prog, 2);
});

await step('同じ名前・ちがう合言葉では登録できない', async () => {
  const r = await call('/register', { name: A, pin: '9999', album: [], prog: 0 });
  assert.equal(r.status, 409);
  assert.equal(r.error, 'name_taken');
});

await step('同じ名前・同じ合言葉で登録すると、本人として足し合わせる', async () => {
  const r = await call('/register', { name: A, pin: '1234', album: ['kimono'], prog: 3 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.album, ['yaoya', 'kaisha', 'kimono']);
  assert.equal(r.prog, 3);
});

await step('呼び戻す（サーバーの続きの場所を使い、アルバムは足し合わせる）', async () => {
  const r = await call('/sync', { name: A.toLowerCase(), pin: '1234', album: ['ojisan'], prog: 1, prefer: 'server' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.album, ['yaoya', 'kaisha', 'kimono', 'ojisan']);
  assert.equal(r.prog, 3);
});

await step('残す（ブラウザの続きの場所を使う。0 も残せる）', async () => {
  const r = await call('/sync', { name: A, pin: '1234', album: [], prog: 0, prefer: 'client' });
  assert.equal(r.status, 200);
  assert.equal(r.prog, 0);
  assert.equal(r.album.length, 4);
});

await step('名前か合言葉がちがうと 401', async () => {
  assert.equal((await call('/sync', { name: A, pin: '0000', album: [], prog: 0 })).error, 'bad_login');
  assert.equal((await call('/sync', { name: `ないひと${tag}`, pin: '1234', album: [], prog: 0 })).error, 'bad_login');
});

await step('入力のまちがい', async () => {
  assert.equal((await call('/sync', { name: 'A', pin: '1234' })).error, 'bad_name');
  assert.equal((await call('/sync', { name: 'スペース あり', pin: '1234' })).error, 'bad_name');
  assert.equal((await call('/sync', { name: A, pin: '123' })).error, 'bad_pin');
  assert.equal((await call('/sync', '{broken')).error, 'bad_request');
  assert.equal((await call('/sync', { name: A, pin: '1234', pad: 'x'.repeat(3000) })).error, 'bad_request');
});

await step('許可していないページからは受け付けない', async () => {
  const r = await call('/sync', { name: A, pin: '1234' }, { origin: 'https://example.com' });
  assert.equal(r.status, 403);
});

const B = `ロック${tag}`;
await step('同じ名前で10回まちがえると、正しい合言葉でも1時間は呼び戻せない', async () => {
  await call('/register', { name: B, pin: '4321', album: ['yaoya'], prog: 1 });
  for (let i = 0; i < 10; i++) {
    const r = await call('/sync', { name: B, pin: String(1000 + i) }, { ip: `10.1.${i}.1` });
    assert.equal(r.status, 401, `${i + 1}回目`);
  }
  const r = await call('/sync', { name: B, pin: '4321' }, { ip: '10.2.0.1' });
  assert.equal(r.status, 429);
  assert.equal(r.error, 'locked');
});

await step('同じ接続元から30回まちがえると、別の名前でも止まる', async () => {
  const C = `接続元${tag}`, from = `10.3.${ip}.1`;
  await call('/register', { name: C, pin: '1111', album: [], prog: 0 }, { ip: '10.4.0.1' });
  for (let i = 0; i < 30; i++) await call('/sync', { name: `ちがう${tag}${i}`, pin: '1111' }, { ip: from });
  const r = await call('/sync', { name: C, pin: '1111' }, { ip: from });
  assert.equal(r.status, 429);
  const other = await call('/sync', { name: C, pin: '1111' }, { ip: '10.5.0.1' });
  assert.equal(other.status, 200);
});

await step('同じ接続元から新しく残せるのは1時間に20件まで', async () => {
  const from = `10.6.${ip}.1`;
  for (let i = 0; i < 20; i++) assert.equal((await call('/register', { name: `登録${tag}${i}`, pin: '2222' }, { ip: from })).status, 201);
  assert.equal((await call('/register', { name: `登録${tag}X`, pin: '2222' }, { ip: from })).error, 'too_many');
});

console.log('all ok');
