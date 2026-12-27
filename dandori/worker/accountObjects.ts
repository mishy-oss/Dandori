import { DurableObject } from 'cloudflare:workers'
import { initialSyncData, isSyncData, MAX_SYNC_BYTES, normalizeSyncData, type SyncData, type SyncDocument } from '../src/features/account/syncModel'
import { GoogleApiError, synchronizeCalendar, type CalendarState } from './calendarSync'
import { seal, unseal } from './accountSecurity'
import {
  applyExternalTaskPatch,
  latestSyncUpdatedAt,
  MAX_EXTERNAL_TOKENS,
  type ExternalApiScope,
  type ExternalApiTokenRecord,
  type ExternalApiTokenSummary,
  type ExternalTaskMutationResult,
  type ExternalTaskPatch,
} from './externalApi'

export interface AccountIdentity { id: string; email: string; name: string }
export interface GoogleTokens { access_token: string; refresh_token?: string; expires_in: number; scope?: string }
interface SavedTokens { accessToken: string; refreshToken: string; expiresAt: number; scope: string }
export type AuthRecord =
  | { kind: 'pending'; verifier: string; calendar: boolean; userId?: string; pairId?: string; expiresAt: number }
  | { kind: 'session'; user: AccountIdentity; expiresAt: number }
  | { kind: 'pairing'; calendar: boolean; userId?: string; user?: AccountIdentity; expiresAt: number }
  | { kind: 'widget'; userId: string; createdAt: number }
  | { kind: 'external_api'; tokenId: string; userId: string; scopes: ExternalApiScope[]; createdAt: number }

function isRecordActive(record: AuthRecord | undefined): record is AuthRecord {
  if (!record) return false
  return !('expiresAt' in record) || record.expiresAt > Date.now()
}

export class AccountSession extends DurableObject<Env> {
  async save(record: AuthRecord): Promise<void> {
    await this.ctx.storage.put('record', record)
    if ('expiresAt' in record) await this.ctx.storage.setAlarm(record.expiresAt)
    else await this.ctx.storage.deleteAlarm()
  }
  async read(): Promise<AuthRecord | null> {
    const record = await this.ctx.storage.get<AuthRecord>('record')
    return isRecordActive(record) ? record : null
  }
  async take(): Promise<AuthRecord | null> {
    return this.ctx.storage.transaction(async transaction => {
      const record = await transaction.get<AuthRecord>('record')
      await transaction.delete('record')
      return isRecordActive(record) ? record : null
    })
  }
  async clear(): Promise<void> { await this.ctx.storage.deleteAll() }
  async completePair(user: AccountIdentity): Promise<void> {
    await this.ctx.storage.transaction(async transaction => {
      const record = await transaction.get<AuthRecord>('record')
      if (record?.kind === 'pairing' && record.expiresAt > Date.now() && (!record.userId || record.userId === user.id)) await transaction.put('record', { ...record, user })
    })
  }
  async claimPair(): Promise<AccountIdentity | null> {
    return this.ctx.storage.transaction(async transaction => {
      const record = await transaction.get<AuthRecord>('record')
      if (record?.kind !== 'pairing' || record.expiresAt <= Date.now() || !record.user) return null
      await transaction.delete('record')
      return record.user
    })
  }
  async alarm(): Promise<void> { await this.ctx.storage.deleteAll() }
}

export class AccountData extends DurableObject<Env> {
  private queue: Promise<void> = Promise.resolve()
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS account_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    if (!this.read<SyncDocument>('document')) this.write('document', { revision: 0, data: initialSyncData() })
  }
  private read<T>(key: string): T | null {
    const row = this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM account_state WHERE key = ?', key).toArray()[0]
    return row ? JSON.parse(row.value) as T : null
  }
  private write(key: string, value: unknown): void {
    this.ctx.storage.sql.exec('INSERT INTO account_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value))
  }
  // 外部APIへの通信中にも別端末が書き込めるため、アカウント単位の更新を直列化する。
  private async serialize<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.queue
    let release!: () => void
    this.queue = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await operation() } finally { release() }
  }
  async getDocument(): Promise<SyncDocument> {
    const doc = this.read<SyncDocument>('document')!
    return { revision: doc.revision, data: normalizeSyncData(doc.data) }
  }
  async getDocumentWithMeta(): Promise<{ revision: number; data: SyncData; updatedAt: number | null }> {
    const doc = this.read<SyncDocument>('document')!
    const data = normalizeSyncData(doc.data)
    const updatedAt = this.read<number>('document_updated_at') ?? latestSyncUpdatedAt(data)
    return { revision: doc.revision, data, updatedAt }
  }
  async replaceDocument(revision: number, data: SyncData): Promise<SyncDocument | null> {
    return this.serialize(() => {
      const current = this.read<SyncDocument>('document')!
      if (current.revision !== revision) return null
      if (!isSyncData(data) || new TextEncoder().encode(JSON.stringify(data)).length > MAX_SYNC_BYTES) throw new Error('同期データが不正、または上限を超えています')
      const next = { revision: revision + 1, data }
      this.ctx.storage.transactionSync(() => {
        this.write('document', next)
        this.write('document_updated_at', Date.now())
      })
      return next
    })
  }
  async saveTokens(tokens: GoogleTokens): Promise<void> {
    return this.serialize(async () => {
      const encrypted = this.read<string>('tokens')
      let old: SavedTokens | null = null
      if (encrypted) {
        try { old = await unseal<SavedTokens>(encrypted, this.env.GOOGLE_TOKEN_ENCRYPTION_KEY!) }
        catch { if (!tokens.refresh_token) throw new Error('暗号化キーが変わりました。Googleカレンダーを再認証してください') }
      }
      const record: SavedTokens = { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || old?.refreshToken || '', expiresAt: Date.now() + tokens.expires_in * 1000, scope: tokens.scope ?? old?.scope ?? '' }
      this.write('tokens', await seal(record, this.env.GOOGLE_TOKEN_ENCRYPTION_KEY!))
    })
  }
  private async accessToken(): Promise<string> {
    const encrypted = this.read<string>('tokens')
    if (!encrypted) throw new Error('Googleカレンダーを連携してください')
    const tokens = await unseal<SavedTokens>(encrypted, this.env.GOOGLE_TOKEN_ENCRYPTION_KEY!)
    if (tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken
    if (!tokens.refreshToken) throw new Error('Googleカレンダーの再連携が必要です')
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: this.env.GOOGLE_CLIENT_ID!, client_secret: this.env.GOOGLE_CLIENT_SECRET!, refresh_token: tokens.refreshToken, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('Googleの認証期限が切れました。再連携してください')
    const fresh = await response.json<GoogleTokens>()
    tokens.accessToken = fresh.access_token; tokens.expiresAt = Date.now() + fresh.expires_in * 1000
    if (fresh.refresh_token) tokens.refreshToken = fresh.refresh_token
    this.write('tokens', await seal(tokens, this.env.GOOGLE_TOKEN_ENCRYPTION_KEY!))
    return tokens.accessToken
  }
  private async google(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${await this.accessToken()}`)
    if (init.body) headers.set('Content-Type', 'application/json')
    return fetch(`https://www.googleapis.com/calendar/v3${path}`, { ...init, headers, signal: AbortSignal.timeout(15_000) })
  }
  async listCalendars(): Promise<Array<{ id: string; name: string; timeZone: string }>> {
    return this.serialize(async () => {
      const calendars: Array<{ id: string; name: string; timeZone: string }> = []
      let page: string | undefined
      do {
        const query = new URLSearchParams({ minAccessRole: 'owner', maxResults: '100' })
        if (page) query.set('pageToken', page)
        const response = await this.google(`/users/me/calendarList?${query}`)
        if (!response.ok) throw new GoogleApiError(response.status)
        const result = await response.json<{ items?: Array<{ id: string; summary: string; timeZone: string }>; nextPageToken?: string }>()
        calendars.push(...(result.items ?? []).map(item => ({ id: item.id, name: item.summary, timeZone: item.timeZone || 'Asia/Tokyo' })))
        page = result.nextPageToken
      } while (page && calendars.length < 1000)
      return calendars
    })
  }
  async calendarStatus(): Promise<{ id: string; name: string; timeZone: string } | null> {
    const current = this.read<CalendarState>('calendar')
    return current ? { id: current.id, name: current.name, timeZone: current.timeZone } : null
  }
  async configureCalendar(selection: { id: string; name: string; timeZone: string } | null): Promise<void> {
    return this.serialize(() => {
      const old = this.read<CalendarState>('calendar')
      if (old) this.write(`calendar-history:${old.id}`, old)
      const prior = selection ? (old?.id === selection.id ? old : this.read<CalendarState>(`calendar-history:${selection.id}`)) : null
      this.write('calendar', selection ? { ...selection, links: prior?.links ?? {}, syncToken: prior?.syncToken } : null)
    })
  }
  async synchronizeCalendar(): Promise<{ imported: number; exported: number; skipped: number; more: boolean }> {
    return this.serialize(async () => {
      const current = this.read<SyncDocument>('document')!
      const calendar = this.read<CalendarState>('calendar')
      if (!calendar) throw new Error('同期するカレンダーを選択してください')
      const result = await synchronizeCalendar(normalizeSyncData(current.data), calendar, (path, init) => this.google(path, init))
      if (!isSyncData(result.data) || new TextEncoder().encode(JSON.stringify(result.data)).length > MAX_SYNC_BYTES) throw new Error('同期後のデータが上限を超えています')
      this.ctx.storage.transactionSync(() => {
        this.write('document', { revision: current.revision + 1, data: result.data })
        this.write('document_updated_at', Date.now())
        this.write('calendar', result.calendar)
      })
      return { imported: result.imported, exported: result.exported, skipped: result.skipped, more: result.more }
    })
  }
  async disconnectCalendar(): Promise<void> {
    return this.serialize(async () => {
      const encrypted = this.read<string>('tokens')
      if (encrypted) {
        const tokens = await unseal<SavedTokens>(encrypted, this.env.GOOGLE_TOKEN_ENCRYPTION_KEY!)
        const response = await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: tokens.refreshToken || tokens.accessToken }), signal: AbortSignal.timeout(15_000) })
        if (!response.ok && response.status !== 400) throw new Error('Googleの権限解除に失敗しました。もう一度お試しください')
      }
      this.ctx.storage.transactionSync(() => {
        // 再連携時に同じ予定を二重登録しないよう、認証情報とは別に予定IDの対応を保持する。
        const calendar = this.read<CalendarState>('calendar')
        if (calendar) this.write(`calendar-history:${calendar.id}`, calendar)
        this.ctx.storage.sql.exec('DELETE FROM account_state WHERE key IN (?, ?)', 'tokens', 'calendar')
      })
    })
  }
  async widgetTokenStatus(): Promise<{ active: boolean; createdAt: number | null }> {
    const current = this.read<{ hash: string; createdAt: number }>('widget_token')
    return current ? { active: true, createdAt: current.createdAt } : { active: false, createdAt: null }
  }
  async setWidgetTokenHash(hash: string, createdAt: number): Promise<string | null> {
    return this.serialize(() => {
      const previous = this.read<{ hash: string; createdAt: number }>('widget_token')?.hash ?? null
      this.write('widget_token', { hash, createdAt })
      return previous
    })
  }
  async clearWidgetTokenHash(): Promise<string | null> {
    return this.serialize(() => {
      const previous = this.read<{ hash: string; createdAt: number }>('widget_token')?.hash ?? null
      this.ctx.storage.sql.exec('DELETE FROM account_state WHERE key = ?', 'widget_token')
      return previous
    })
  }
  async listExternalTokens(): Promise<ExternalApiTokenSummary[]> {
    const tokens = this.read<ExternalApiTokenRecord[]>('external_api_tokens') ?? []
    return tokens.map(({ id, name, scopes, createdAt }) => ({ id, name, scopes, createdAt }))
  }
  async addExternalToken(record: ExternalApiTokenRecord): Promise<{ ok: true } | { ok: false; error: string }> {
    return this.serialize(() => {
      const tokens = this.read<ExternalApiTokenRecord[]>('external_api_tokens') ?? []
      if (tokens.length >= MAX_EXTERNAL_TOKENS) {
        return { ok: false, error: `外部連携トークンは最大${MAX_EXTERNAL_TOKENS}件まで発行できます。不要なトークンを失効してから再試行してください` }
      }
      this.write('external_api_tokens', [record, ...tokens])
      return { ok: true }
    })
  }
  async getExternalTokenHash(id: string): Promise<string | null> {
    const tokens = this.read<ExternalApiTokenRecord[]>('external_api_tokens') ?? []
    return tokens.find((token) => token.id === id)?.hash ?? null
  }
  async revokeExternalToken(id: string): Promise<string | null> {
    return this.serialize(() => {
      const tokens = this.read<ExternalApiTokenRecord[]>('external_api_tokens') ?? []
      const target = tokens.find((token) => token.id === id)
      if (!target) return null
      this.write('external_api_tokens', tokens.filter((token) => token.id !== id))
      return target.hash
    })
  }
  async patchExternalTask(revision: number, taskId: string, patch: ExternalTaskPatch): Promise<ExternalTaskMutationResult> {
    return this.serialize(() => {
      const current = this.read<SyncDocument>('document')!
      if (current.revision !== revision) {
        return {
          ok: false,
          status: 409,
          error: '別の端末で先に更新されています。最新データを再取得してからやり直してください',
          code: 'REVISION_CONFLICT',
          currentRevision: current.revision,
        }
      }
      const now = Date.now()
      const applied = applyExternalTaskPatch(current.data, taskId, patch, now)
      if (!applied.ok) return applied
      const nextRevision = revision + 1
      this.ctx.storage.transactionSync(() => {
        this.write('document', { revision: nextRevision, data: applied.data })
        this.write('document_updated_at', now)
      })
      return {
        ok: true,
        revision: nextRevision,
        updatedAt: now,
        updatedAtIso: new Date(now).toISOString(),
        task: applied.task,
      }
    })
  }
}
