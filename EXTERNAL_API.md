# 外部連携 API（読み取り専用）

Muse のスペースなどの外部ツールから、Dandori の同期済みデータを安全に読み取るための個人用 API です。現在の第1段階では**読み取り専用（`read`）**のみを提供しています。

ブラウザのセッション Cookie には依存せず、設定画面で発行した個人用トークンを `Authorization` ヘッダーで渡して認証します。別サイト（別オリジン）からの `fetch` 呼び出しにも対応しています。

## 1. 利用前の準備

- 「設定 → Googleアカウントと同期」が有効で、ログイン済みである必要があります。Google 同期の設定手順は [GOOGLE_SYNC.md](./GOOGLE_SYNC.md) を参照してください。
- 追加の Cloudflare 環境変数、シークレット、外部データベース、ライブラリの導入は不要です。既存の Cloudflare Worker と Durable Objects（`ACCOUNT_DATA` / `ACCOUNT_SESSIONS`）を利用します。
- 既存の Google 同期・Google カレンダー連携・iPhone ウィジェット（Scriptable）の設定や動作には影響しません。

## 2. 個人用トークンの発行と失効

### 発行手順

1. Dandori の「設定 → 外部連携 API（読み取り専用）」を開きます。
2. 「新しいトークンの名前」に用途が分かる名前（例：`Muse 朝のボード`、1〜60文字）を入力し、「トークンを発行」を押します。
3. 発行されたトークン（`dandori_pat_...`）が画面に1回だけ表示されます。「トークンをコピー」を押して、外部ツール側の安全な設定先へ保存してください。

### 失効手順

1. 「設定 → 外部連携 API（読み取り専用） → 発行済みトークン」から対象のトークンを探します。
2. 「失効」を押すと即座に無効になり、以降の API 呼び出しは `401 Unauthorized` を返します。

### 運用ルール

- 1アカウントあたり最大 10 件まで用途別にトークンを発行でき、個別に失効できます。
- サーバー側には SHA-256 ハッシュ（元の文字列に戻せない変換値）のみを保存します。発行画面を閉じると再表示できないため、紛失した場合は古いトークンを失効して新しく発行してください。
- トークンは URL のクエリパラメータ（`?token=...` など）に載せず、必ず `Authorization: Bearer <トークン>` ヘッダーで送信してください。

## 3. エンドポイント仕様

### 予定・未配置・持ち越し候補の取得

```text
GET /api/external/overview
```

#### ヘッダー

| ヘッダー名 | 必須 | 値 |
| --- | --- | --- |
| `Authorization` | 必須 | `Bearer dandori_pat_<43文字>` |

#### クエリパラメータ

| パラメータ | 必須 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `date` | 任意 | 日本時間の今日 | 基準日（`YYYY-MM-DD` 形式）。この日の配置済みタスクと、この日より前の未完了タスク（持ち越し候補）を返します。 |
| `unplacedScope` | 任意 | `month` | 未配置タスクの範囲。`month` は基準日の属する月の未配置タスク（Dandori 本体のタイムライン画面と同じ範囲）、`all` は全月の未配置タスクを返します。 |

#### CORS とキャッシュ

- 別オリジンからの読み取りを許可するため、`Access-Control-Allow-Origin: *` を返します。ブラウザからのプリフライト（`OPTIONS /api/external/overview`）にも対応しています。
- レスポンスには常に `Cache-Control: no-store` を付け、古いデータが途中キャッシュに残らないようにしています。

## 4. レスポンス形式

### レスポンス例

```json
{
  "version": 1,
  "date": "2026-12-28",
  "month": "2026-12",
  "unplacedScope": "month",
  "revision": 42,
  "updatedAt": 1798383600000,
  "updatedAtIso": "2026-12-27T15:00:00.000Z",
  "fetchedAt": 1798384500000,
  "fetchedAtIso": "2026-12-27T15:15:00.000Z",
  "scheduled": [
    {
      "id": "01J...",
      "number": 12,
      "title": "API設計レビュー",
      "description": "レスポンス形式の確認",
      "type": "task",
      "priority": "high",
      "status": {
        "id": "account-doing",
        "name": "In Progress",
        "category": "doing"
      },
      "done": false,
      "labels": ["開発", "Muse"],
      "dueDate": "2026-12-30",
      "planningMonth": "2026-12",
      "date": "2026-12-28",
      "allDay": false,
      "startMin": 630,
      "endMin": 720,
      "startTime": "10:30",
      "endTime": "12:00",
      "durationMin": 90,
      "estimateMin": 90,
      "color": "#38bdf8",
      "parentId": null,
      "recurrenceId": null,
      "virtual": false,
      "carriedOver": false,
      "calendarReadOnly": false,
      "completedAt": null,
      "updatedAt": 1798383600000
    }
  ],
  "unplaced": [],
  "carryoverCandidates": []
}
```

### トップレベル項目

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `version` | `1` | レスポンス形式のバージョン |
| `date` | `string` | 取得の基準日（`YYYY-MM-DD`） |
| `month` | `string` | 基準日の対象月（`YYYY-MM`） |
| `unplacedScope` | `"month" \| "all"` | 未配置タスクの取得範囲 |
| `revision` | `number` | クラウド同期データの版番号。更新のたびに 1 ずつ増えます。 |
| `updatedAt` | `number \| null` | クラウド同期データの最終更新時刻（Unix ミリ秒）。更新履歴がない初期状態では `null`。 |
| `updatedAtIso` | `string \| null` | `updatedAt` の ISO 8601（UTC）表記 |
| `fetchedAt` | `number` | サーバーがこの応答を生成した時刻（Unix ミリ秒） |
| `fetchedAtIso` | `string` | `fetchedAt` の ISO 8601（UTC）表記 |
| `scheduled` | `ExternalTaskItem[]` | 基準日の配置済みタスク（終日予定が先頭、その後は開始時刻順）。まだアプリで開いていない月のアクティブな繰り返し予定も補完します。 |
| `unplaced` | `ExternalTaskItem[]` | 未完了・未配置のタスク（Epic・完了済み・持ち越し済み履歴は除外、ボードの表示順）。 |
| `carryoverCandidates` | `ExternalTaskItem[]` | 基準日より前の日付に配置されたまま未完了のタスク（日付昇順・開始時刻順、持ち越し済み履歴は除外）。 |

### タスク項目（`ExternalTaskItem`）の主なフィールド

| フィールド | 型 | 説明 |
| --- | --- | --- |
| `id` | `string` | タスク ID。未生成の繰り返し予定は `virtual:<ruleId>:<date>` 形式になります。 |
| `number` | `number \| null` | タスク番号。未生成の繰り返し予定は `null`。 |
| `title` / `description` | `string` / `string \| null` | タイトルと説明文 |
| `type` / `priority` | `string` | 種別（`task` / `bug` / `story` / `epic`）と優先度（`urgent` / `highest` / `high` / `medium` / `low`） |
| `status` | `{ id, name, category }` | ステータス情報（`category` は `todo` / `doing` / `routine` / `done`） |
| `done` | `boolean` | 完了状態かどうか（`status.category === "done"`） |
| `labels` | `string[]` | ラベル一覧 |
| `dueDate` | `string \| null` | 期限（`YYYY-MM-DD`） |
| `date` / `allDay` | `string \| null` / `boolean` | 配置日と終日予定フラグ |
| `startMin` / `endMin` | `number \| null` | 0:00 からの経過分（例：`10:30` は `630`）。終日・未配置は `null`。 |
| `startTime` / `endTime` | `string \| null` | `"HH:MM"` 形式の開始・終了時刻。終日・未配置は `null`。 |
| `durationMin` | `number` | 所要時間（分） |
| `virtual` | `boolean` | `true` の場合、繰り返しルールから補完した未生成の予定 |
| `carriedOver` | `boolean` | `true` の場合、別の日へ持ち越し済みの過去配置履歴 |
| `calendarReadOnly` | `boolean` | `true` の場合、Google カレンダー由来の読み取り専用予定 |

### データの鮮度を確認する目安

取得側（Muse など）では、次の2点を使ってデータの鮮度を表示できます。

- **更新があったかの判定**：前回取得した `revision` と比較し、値が増えていれば Dandori 側で変更が起きています。
- **いつのデータかの表示**：`updatedAt`（最終更新時刻）と `fetchedAt`（取得時点）を表示することで、「最後に同期された時刻」と「最後に読み込んだ時刻」を区別できます。

## 5. 呼び出し例

### curl

```bash
curl -sS \
  -H "Authorization: Bearer dandori_pat_あなたのトークン" \
  "https://あなたの本番ホスト名/api/external/overview?date=2026-12-28"
```

### JavaScript（fetch）

```javascript
const response = await fetch(
  'https://あなたの本番ホスト名/api/external/overview?date=2026-12-28',
  {
    headers: {
      Authorization: `Bearer ${DANDORI_API_TOKEN}`,
    },
  },
)

if (!response.ok) {
  const err = await response.json().catch(() => ({}))
  throw new Error(err.error ?? `HTTP ${response.status}`)
}

const overview = await response.json()
console.log(overview.revision, overview.scheduled)
```

## 6. エラー応答

エラー時は JSON 形式で `{ "error": "エラー内容" }` を返します。

| ステータス | 主な原因 |
| --- | --- |
| `400` | `date` や `unplacedScope` の指定が不正、または URL クエリにトークンが含まれている |
| `401` | `Authorization` ヘッダーがない、トークン形式が不正、または失効済み |
| `403` | トークンに必要な権限範囲がない、または許可されていない接続先 |
| `404` | 存在しないパス |
| `405` | `GET` / `OPTIONS` 以外のメソッドで呼び出した |
| `503` | サーバー側の Google 連携設定が未完了 |

## 7. 認証・セキュリティ設計

- **本人アカウント限定**：トークンは発行した Google アカウントの `userId` に紐づき、他のアカウントのデータは参照できません。
- **ハッシュのみ保存**：`ACCOUNT_SESSIONS` には `ext:<SHA-256ハッシュ>` をキーとして記録し、`ACCOUNT_DATA` の管理一覧にもハッシュのみを保持します。管理画面の一覧取得 API（`GET /api/account/external-tokens`）にはハッシュも生トークンも含めません。
- **Cookie 非依存**：`/api/external/*` ではブラウザのセッション Cookie を参照しません。
- **権限範囲（スコープ）の将来拡張**：各トークンは内部で `scopes` 配列（現在は `["read"]` のみ）を保持しており、将来的に第2段階（完了・配置の限定更新）を追加する際も同じ認証基盤へ安全に拡張できます。

## 8. 開発時の検証

```bash
cd dandori
npm test
npm run test:google-worker
npm run lint
npm run build
```

`worker/externalApi.test.ts`・`worker/accountRoutes.test.ts`・`src/features/settings/ExternalApiSettingsSection.test.ts` および `test:google-worker`（Miniflare 上の SQLite Durable Objects 実行テスト）で、トークン発行・一覧の非露出・CORS・失効後の `401`・URL クエリ拒否・データ抽出を検証しています。
