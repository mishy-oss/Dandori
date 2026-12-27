# 外部連携 API

Muse のスペースなどの外部ツールから、Dandori の同期済みデータを安全に読み取り・操作するための個人用 API です。第1段階（読み取り）と第2段階（限定的な更新：完了・配置・日時変更・未配置への差し戻し）の両方に対応しています。

ブラウザのセッション Cookie には依存せず、設定画面で発行した個人用トークンを `Authorization` ヘッダーで渡して認証します。別サイト（別オリジン）からの `fetch` 呼び出しにも対応しています。

## 1. 利用前の準備

- 「設定 → Googleアカウントと同期」が有効で、ログイン済みである必要があります。Google 同期の設定手順は [GOOGLE_SYNC.md](./GOOGLE_SYNC.md) を参照してください。
- 追加の Cloudflare 環境変数、シークレット、外部データベース、ライブラリの導入は不要です。既存の Cloudflare Worker と Durable Objects（`ACCOUNT_DATA` / `ACCOUNT_SESSIONS`）を利用します。
- 既存の Google 同期・Google カレンダー連携・iPhone ウィジェット（Scriptable）の設定や動作には影響しません。

## 2. 個人用トークンの発行と失効

### 権限範囲（スコープ）

トークン発行時に用途に合わせて権限を選べます。

| 権限 | スコープ | できること |
| --- | --- | --- |
| 読み取り専用（既定） | `["read"]` | 指定日の予定・未配置タスク・持ち越し候補の取得のみ。更新 API を呼ぶと `403` で拒否されます。 |
| 読み取り・操作 | `["read", "write"]` | 読み取りに加え、タスクの完了／未完了、未配置タスクの配置、配置の日時変更、未配置への差し戻しが可能。 |

### 発行手順

1. Dandori の「設定 → 外部連携 API」を開きます。
2. 「新しいトークンの名前」に用途が分かる名前（例：`Muse 朝のボード`、1〜60文字）を入力し、権限（「読み取り専用」または「読み取り・操作」）を選んで「トークンを発行」を押します。
3. 発行されたトークン（`dandori_pat_...`）が画面に1回だけ表示されます。「トークンをコピー」を押して、外部ツール側の安全な設定先へ保存してください。

### 失効手順

1. 「設定 → 外部連携 API → 発行済みトークン」から対象のトークンを探します。
2. 「失効」を押すと即座に無効になり、以降の API 呼び出しは `401 Unauthorized` を返します。

### 運用ルール

- 1アカウントあたり最大 10 件まで用途別にトークンを発行でき、個別に失効できます。
- サーバー側には SHA-256 ハッシュ（元の文字列に戻せない変換値）のみを保存します。発行画面を閉じると再表示できないため、紛失した場合は古いトークンを失効して新しく発行してください。
- トークンは URL のクエリパラメータ（`?token=...` など）に載せず、必ず `Authorization: Bearer <トークン>` ヘッダーで送信してください。

## 3. エンドポイント仕様

### 3-1. 予定・未配置・持ち越し候補の取得（必要権限：`read`）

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
| `date` | 任意 | 日本時間の今日 | 基準日（`YYYY-MM-DD` 形式、`2000-01-01`〜`2100-12-31` の実在する日付）。この日の配置済みタスクと、この日より前の未完了タスク（持ち越し候補）を返します。 |
| `unplacedScope` | 任意 | `month` | 未配置タスクの範囲。`month` は基準日の属する月の未配置タスク（Dandori 本体のタイムライン画面と同じ範囲）、`all` は全月の未配置タスクを返します。 |

---

### 3-2. タスクの完了・配置・日時変更・差し戻し（必要権限：`write`）

```text
PATCH /api/external/tasks/:id
```

既存のクラウド同期と同じ版番号（`revision`）による楽観的ロックを使います。別の端末や同期処理が先にデータを更新していた場合は上書きせず **`409 Conflict`** を返します。

#### ヘッダー

| ヘッダー名 | 必須 | 値 |
| --- | --- | --- |
| `Authorization` | 必須 | `Bearer dandori_pat_<43文字>`（`write` 権限を持つトークン） |
| `Content-Type` | 必須 | `application/json` |

#### リクエストボディ（許可される項目のみ）

| 項目 | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `revision` | `number` | 必須 | 直前に `GET /api/external/overview` 等で取得した版番号（0 以上の整数） |
| `done` | `boolean` | 任意 | `true` で完了、`false` で未完了へ戻す |
| `schedule` | `object \| null` | 任意 | 配置・日時変更の内容、または `null` で未配置へ差し戻し |

※ `done` と `schedule` の少なくとも一方を指定してください。これら以外の項目（`title`・`description`・`deletedAt`・繰り返し設定など）が含まれると `400` で拒否されます。

#### `schedule` に指定できる項目

| 項目 | 型 | 説明 |
| --- | --- | --- |
| `date` | `string \| null` | 配置日（`YYYY-MM-DD`、`2000-01-01`〜`2100-12-31`）。既存の配置済みタスクの時刻だけ変える場合は省略可。`null` のみ（または `startMin: null`）で未配置へ差し戻し。 |
| `startTime` / `startMin` | `string` / `number` | 開始時刻。`"HH:MM"`（`00:00`〜`23:59`）または 0:00 からの経過分（`0`〜`1439`）。配置済みタスクの日付だけ変える場合は省略可。 |
| `endTime` / `endMin` | `string` / `number` | 終了時刻。`"HH:MM"`（`00:01`〜`24:00`）または経過分（`1`〜`1440`）。`durationMin` の代わりに指定可。 |
| `durationMin` | `number` | 所要時間（分単位の整数、`5`〜`1440`、終了が `24:00` 以内）。省略時は既存の所要時間を維持（終日予定からの変換時は既定の所要時間）。 |

#### リクエスト例

```json
// 1. タスクを完了にする（未完了に戻す場合は done: false）
{ "revision": 42, "done": true }
```

```json
// 2. 未配置タスクを配置する（終了時刻で指定）
{
  "revision": 42,
  "schedule": {
    "date": "2026-12-28",
    "startTime": "10:00",
    "endTime": "11:00"
  }
}
```

```json
// 3. 配置済みタスクの時刻・所要時間を変更する（日付は維持）
{
  "revision": 43,
  "schedule": {
    "startMin": 840,
    "durationMin": 45
  }
}
```

```json
// 4. 配置済みタスクを未配置へ差し戻す
{ "revision": 44, "schedule": null }
```

#### 更新時の自動連動と制約

- **ステータスの自動切替**：未配置から配置すると `To Do` は自動で `In Progress` になります。配置から未配置へ戻すと `In Progress` は自動で `To Do` に戻ります（`Recurring` と `Done` は維持）。
- **親タスクと繰り返しの連動**：子タスクを完了／未完了にすると親タスクのステータスも再計算されます。繰り返しタスクを完了すると、次回分が自動生成されます。
- **対象外（エラーで保護）**：
  - タスクの削除・新規作成・タイトル変更・繰り返しルールの編集
  - 持ち越し済みの過去配置履歴（`carriedOver: true`）の更新
  - 未生成の仮想繰り返し予定（`virtual: true`、`id` が `virtual:...`）の直接更新
  - Google カレンダー由来の読み取り専用予定（`calendarReadOnly: true`）の日時変更・差し戻し

#### CORS とキャッシュ

- 別オリジンからの通信を許可するため、`Access-Control-Allow-Origin: *` を返します。ブラウザからのプリフライト（`OPTIONS`、`GET, PATCH, OPTIONS`）にも対応しています。
- レスポンスには常に `Cache-Control: no-store` を付け、古いデータが途中キャッシュに残らないようにしています。

## 4. レスポンス形式

### 4-1. 取得レスポンス例（`GET /api/external/overview`）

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

### 4-2. 更新レスポンス例（`PATCH /api/external/tasks/:id`）

成功時（`200 OK`）：

```json
{
  "version": 1,
  "revision": 43,
  "updatedAt": 1798384600000,
  "updatedAtIso": "2026-12-27T15:16:40.000Z",
  "task": {
    "id": "01J...",
    "done": true,
    "...": "..."
  }
}
```

競合時（`409 Conflict`）：

```json
{
  "error": "別の端末で先に更新されています。最新データを再取得してからやり直してください",
  "code": "REVISION_CONFLICT",
  "currentRevision": 44
}
```

競合が返った場合は、`GET /api/external/overview` で最新データと新しい `revision` を取得し直してから再実行してください。

### データの鮮度を確認する目安

取得側（Muse など）では、次の2点を使ってデータの鮮度を表示できます。

- **更新があったかの判定**：前回取得した `revision` と比較し、値が増えていれば Dandori 側で変更が起きています。
- **いつのデータかの表示**：`updatedAt`（最終更新時刻）と `fetchedAt`（取得時点）を表示することで、「最後に同期された時刻」と「最後に読み込んだ時刻」を区別できます。

## 5. 呼び出し例

### curl（取得）

```bash
curl -sS \
  -H "Authorization: Bearer dandori_pat_あなたのトークン" \
  "https://あなたの本番ホスト名/api/external/overview?date=2026-12-28"
```

### curl（完了・配置の更新）

```bash
curl -sS -X PATCH \
  -H "Authorization: Bearer dandori_pat_あなたの書き込みトークン" \
  -H "Content-Type: application/json" \
  -d '{"revision":42,"schedule":{"date":"2026-12-28","startTime":"10:00","endTime":"11:00"}}' \
  "https://あなたの本番ホスト名/api/external/tasks/タスクID"
```

### JavaScript（fetch で取得→完了）

```javascript
const headers = {
  Authorization: `Bearer ${DANDORI_API_TOKEN}`,
  'Content-Type': 'application/json',
}

const overviewRes = await fetch(
  'https://あなたの本番ホスト名/api/external/overview?date=2026-12-28',
  { headers: { Authorization: headers.Authorization } },
)
const overview = await overviewRes.json()

const target = overview.scheduled[0]
const patchRes = await fetch(
  `https://あなたの本番ホスト名/api/external/tasks/${encodeURIComponent(target.id)}`,
  {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ revision: overview.revision, done: true }),
  },
)

if (patchRes.status === 409) {
  // 別端末が先に更新したため、最新データを再取得する
}
```

## 6. エラー応答

エラー時は JSON 形式で `{ "error": "エラー内容" }` を返します（`409` では `code` と `currentRevision` も付与されます）。

| ステータス | 主な原因 |
| --- | --- |
| `400` | パラメータ・日付・時刻が不正、許可外の項目が含まれている、URL クエリにトークンが含まれている、持ち越し履歴・仮想繰り返し・読み取り専用予定への操作 |
| `401` | `Authorization` ヘッダーがない、トークン形式が不正、または失効済み |
| `403` | トークンに必要な権限範囲（`read` / `write`）がない、または許可されていない接続先 |
| `404` | 存在しないパス、または対象のタスクが存在しない（削除済みを含む） |
| `405` | 許可されていない HTTP メソッド（`GET` / `PATCH` / `OPTIONS` 以外） |
| `409` | 指定した `revision` がサーバーの最新版と一致しない（別端末が先に更新済み） |
| `503` | サーバー側の Google 連携設定が未完了 |

## 7. 認証・セキュリティ設計

- **本人アカウント限定**：トークンは発行した Google アカウントの `userId` に紐づき、他のアカウントのデータは参照・更新できません。
- **ハッシュのみ保存**：`ACCOUNT_SESSIONS` には `ext:<SHA-256ハッシュ>` をキーとして記録し、`ACCOUNT_DATA` の管理一覧にもハッシュのみを保持します。管理画面の一覧取得 API（`GET /api/account/external-tokens`）にはハッシュも生トークンも含めません。
- **安全な失効順序**：トークン失効時は先に認証レコード（`ACCOUNT_SESSIONS`）を削除してから一覧から外すため、通信途中で失敗しても一覧に残り、画面から再試行できます。
- **Cookie 非依存**：`/api/external/*` ではブラウザのセッション Cookie を参照しません。
- **排他制御**：更新はアカウント単位の Durable Object 内で既存の端末間同期・Google カレンダー同期と直列化（`serialize`）され、`revision` が一致しない場合は上書きせずに `409` で拒否します。

## 8. 開発時の検証

```bash
cd dandori
npm test
npm run test:google-worker
npm run lint
npm run build
```

`worker/externalApi.test.ts`・`worker/accountRoutes.test.ts`・`src/features/settings/ExternalApiSettingsSection.test.ts` および `test:google-worker`（Miniflare 上の SQLite Durable Objects 実行テスト）で、トークン発行・権限分離・CORS・失効順序・日付検証・完了／配置／変更／差し戻し・競合時の `409` 拒否を検証しています。
