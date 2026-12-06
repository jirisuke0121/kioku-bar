# 記録を守るサーバー（Cloudflare Workers + D1）

名前と4桁の合言葉で、アルバム（思い出した人）と続きの場所をサーバーにも残し、別のブラウザや端末で呼び戻すためのサーバーです。
しくみは空中回廊の `gunrun-runs` と同じです（Worker + D1、`ALLOWED_ORIGINS` で受け付けるページを絞る）。

- `GET /`：動作確認。ゲームはこれが通ったときだけ、開店画面に「記録を守る」を出します。
- `POST /register`：新しく残す。名前が使われていて合言葉が違えば `409 name_taken`。合言葉が合えば本人として足し合わせます。
- `POST /sync`：呼び戻す・残す。名前か合言葉が違えば `401 bad_login`。

## 残すもの

| 列 | 中身 |
| --- | --- |
| `name` | 正規化した名前（`../save-rules.js`。空中回廊・ナイトラインと同じ決まり） |
| `salt`, `pin_hash` | 合言葉そのものは残さず、人ごとの salt と秘密の `PIN_PEPPER` で HMAC-SHA256 にしたものだけ |
| `album` | 思い出した人の key（減ることはなく、足し合わせる） |
| `prog` | 続きから：次に来るお客さんの番号 |

アルバムの絵や、作った一杯の画像は送りません。

## 総当たりへの備え

4桁は1万通りしかないので、回数に上限を設けています（`worker.js` の `LIMITS`）。

- 同じ名前で合言葉を10回間違えると、その名前は1時間呼び戻せない（正しい合言葉でも）
- 同じ接続元で30回間違えると、1時間はどの名前も呼び戻せない
- 同じ接続元から新しく残せるのは、1時間に20件まで

接続元の IP は HMAC にしてから数え、2時間で消します。

## 公開手順（初回だけ・Mac のターミナルで）

```bash
cd server
npx wrangler login                                   # 空中回廊で済んでいれば不要
npx wrangler d1 create kioku-bar-save                # 表示される database_id を控える
```

1. `wrangler.toml` の `database_id` を、表示された ID に書き換える
2. 続けて実行：

```bash
npx wrangler d1 execute kioku-bar-save --remote --file schema.sql   # 表を作る
openssl rand -hex 32 | npx wrangler secret put PIN_PEPPER           # 合言葉を守る秘密の鍵（自動で作る。控えなくてよい）
npx wrangler deploy                                                  # https://kioku-bar-save.jirisuke0121.workers.dev に公開
```

3. `curl https://kioku-bar-save.jirisuke0121.workers.dev/` で `{"ok":true,...}` が返れば完了

ゲーム（`index.html` の `SAVE_URL`）はこの URL を向いています。Worker を公開するまでは入口が出ないだけなので、ゲームを先に公開しても困りません。

**`PIN_PEPPER` は一度決めたら変えないでください。** 変えると、それまでの合言葉がすべて合わなくなります。

## 手元での確認

```bash
cd server
npx wrangler d1 execute kioku-bar-save --local --file schema.sql
echo PIN_PEPPER=test > .dev.vars
npx wrangler dev --local --var ALLOWED_ORIGINS:http://localhost:8765
node test-save.mjs        # 別のターミナルで
```

## 記録を見る

```bash
npx wrangler d1 execute kioku-bar-save --remote --command "SELECT name, album, prog, datetime(updated_at/1000,'unixepoch','+9 hours') AS updated FROM players ORDER BY updated_at DESC LIMIT 50"
```
