import { afterEach, expect, it, vi } from 'vitest'
import { handleAccountRequest } from './accountRoutes'
import { digest, randomToken } from './accountSecurity'
import { initialSyncData } from '../src/features/account/syncModel'
import { fixtureIssue } from '../src/features/account/syncFixtures'
import type { AuthRecord } from './accountObjects'
import { applyExternalTaskPatch, type ExternalApiTokenRecord, type ExternalTaskPatch } from './externalApi'

afterEach(() => vi.unstubAllGlobals())
function namespace(byName: (id: string) => object): DurableObjectNamespace {
  return { getByName: vi.fn((id: string) => ({ id: {} as DurableObjectId, ...byName(id) }) as DurableObjectStub), newUniqueId: vi.fn(), idFromName: vi.fn(), idFromString: vi.fn(), get: vi.fn(), jurisdiction: vi.fn() }
}
async function setup() {
  const records = new Map<string, AuthRecord>()
  const token = randomToken()
  records.set(await digest(token), { kind: 'session', user: { id: 'alice', name: 'Alice', email: 'alice@example.com' }, expiresAt: Date.now() + 60_000 })
  let docRevision = 3
  let docUpdatedAt = 2000
  let docData = (() => {
    const data = initialSyncData(1)
    data.issues.push(
      fixtureIssue({
        id: 'task-today',
        number: 1,
        title: '朝の準備',
        date: '2026-12-28',
        startMin: 8 * 60,
        durationMin: 30,
        updatedAt: 2000,
      }),
      fixtureIssue({
        id: 'task-unplaced',
        number: 2,
        title: '未配置タスク',
        planningMonth: '2026-12',
        date: null,
        startMin: null,
        durationMin: 30,
        updatedAt: 2000,
      }),
    )
    return data
  })()
  const getDocument = vi.fn(async () => ({ revision: 0, data: initialSyncData(1) }))
  const getDocumentWithMeta = vi.fn(async () => ({ revision: docRevision, data: structuredClone(docData), updatedAt: docUpdatedAt }))
  const saveTokens = vi.fn()
  let widgetHash: string | null = null
  let widgetCreatedAt: number | null = null
  let externalTokens: ExternalApiTokenRecord[] = []
  let failClearOnce = false
  const env = { VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '', PUSH_DEVICES: {} as Env['PUSH_DEVICES'], APP_ORIGIN: 'https://app.test', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_TOKEN_ENCRYPTION_KEY: randomToken(), GOOGLE_ALLOWED_EMAILS: 'alice@example.com',
    ACCOUNT_SESSIONS: namespace((id: string) => ({
      read: async () => records.get(id) ?? null,
      save: async (record: AuthRecord) => { records.set(id,record) },
      take: async () => { const record = records.get(id) ?? null; records.delete(id); return record },
      clear: async () => {
        if (failClearOnce) {
          failClearOnce = false
          throw new Error('transient clear error')
        }
        records.delete(id)
      },
      completePair: async (user: { id: string; email: string; name: string }) => { const old = records.get(id); if (old?.kind === 'pairing') records.set(id, { ...old, user }) },
      claimPair: async () => { const old = records.get(id); if (old?.kind !== 'pairing' || !old.user) return null; records.delete(id); return old.user },
    })),
    ACCOUNT_DATA: namespace(() => ({
      getDocument,
      getDocumentWithMeta,
      saveTokens,
      calendarStatus: async () => null,
      replaceDocument: async () => null,
      widgetTokenStatus: async () => ({ active: widgetHash !== null, createdAt: widgetCreatedAt }),
      setWidgetTokenHash: async (hash: string, createdAt: number) => { const prev = widgetHash; widgetHash = hash; widgetCreatedAt = createdAt; return prev },
      clearWidgetTokenHash: async () => { const prev = widgetHash; widgetHash = null; widgetCreatedAt = null; return prev },
      listExternalTokens: async () => externalTokens.map(({ id, name, scopes, createdAt }) => ({ id, name, scopes, createdAt })),
      getExternalTokenHash: async (id: string) => externalTokens.find((item) => item.id === id)?.hash ?? null,
      addExternalToken: async (record: ExternalApiTokenRecord) => {
        if (externalTokens.length >= 10) return { ok: false as const, error: '上限です' }
        externalTokens = [record, ...externalTokens]
        return { ok: true as const }
      },
      revokeExternalToken: async (id: string) => {
        const target = externalTokens.find((item) => item.id === id)
        if (!target) return null
        externalTokens = externalTokens.filter((item) => item.id !== id)
        return target.hash
      },
      patchExternalTask: async (revision: number, taskId: string, patch: ExternalTaskPatch) => {
        if (revision !== docRevision) {
          return {
            ok: false as const,
            status: 409 as const,
            error: '別の端末で先に更新されています。最新データを再取得してからやり直してください',
            code: 'REVISION_CONFLICT' as const,
            currentRevision: docRevision,
          }
        }
        const now = 3000
        const applied = applyExternalTaskPatch(docData, taskId, patch, now)
        if (!applied.ok) return applied
        docRevision += 1
        docUpdatedAt = now
        docData = applied.data
        return {
          ok: true as const,
          revision: docRevision,
          updatedAt: now,
          updatedAtIso: new Date(now).toISOString(),
          task: applied.task,
        }
      },
    })),
  } satisfies Env
  const request = (path: string, method = 'GET', body?: unknown, extra: Record<string,string> = {}) => new Request(`https://app.test${path}`, { method, headers: { Cookie: `dandori_session=${token}`, Origin: 'https://app.test', 'X-Dandori-Account': 'alice', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { env, request, records, token, getDocument, getDocumentWithMeta, saveTokens, failNextSessionClear: () => { failClearOnce = true } }
}
it('disables unconfigured authentication without leaking configured secret values', async () => {
  const response = await handleAccountRequest(new Request('https://app.test/api/auth/config'), {} as Env)
  expect(await response!.json()).toEqual({ enabled: false })
  expect(await handleAccountRequest(new Request('https://app.test/ordinary-page'), {} as Env)).toBeNull()
})
it('rejects unauthenticated reads, foreign-origin writes and cross-account requests before reading account data', async () => {
  const { env, request, getDocument } = await setup()
  expect((await handleAccountRequest(request('/api/account/sync', 'GET', undefined, { Cookie: '' }), env))!.status).toBe(401)
  expect((await handleAccountRequest(request('/api/account/sync', 'PUT', {}, { Origin: 'https://evil.test' }), env))!.status).toBe(403)
  expect((await handleAccountRequest(request('/api/account/sync', 'GET', undefined, { 'X-Dandori-Account': 'bob' }), env))!.status).toBe(403)
  expect(getDocument).not.toHaveBeenCalled()
})
it('scopes account reads using the authenticated identity and returns revision conflicts', async () => {
  const { env, request } = await setup()
  expect((await handleAccountRequest(request('/api/account/sync'), env))!.status).toBe(200)
  expect(env.ACCOUNT_DATA.getByName).toHaveBeenCalledWith('alice')
  const response = await handleAccountRequest(request('/api/account/sync', 'PUT', { revision: 0, data: initialSyncData(1) }), env)
  expect(response!.status).toBe(409)
})
it('binds a PKCE login to a cookie, rejects a mismatched callback and consumes a successful state once', async () => {
  const { env, request, records } = await setup()
  const start = await handleAccountRequest(request('/api/auth/google/start'), env)
  const target = new URL(start!.headers.get('Location')!)
  const state = target.searchParams.get('state')!
  const pending = records.get(await digest(state))!
  expect(pending.kind).toBe('pending')
  if (pending.kind !== 'pending') throw new Error('Expected pending')
  expect(target.searchParams.get('code_challenge')).toBe(await digest(pending.verifier))
  expect(target.searchParams.get('redirect_uri')).toBe('https://app.test/api/auth/google/callback')
  expect((await handleAccountRequest(request(`/api/auth/google/callback?state=${state}&code=code`), env))!.headers.get('Location')).toContain('invalid_state')
  const mockedFetch = vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600 })).mockResolvedValueOnce(Response.json({ sub: 'alice', email: 'alice@example.com', email_verified: true }))
  vi.stubGlobal('fetch', mockedFetch)
  const callback = request(`/api/auth/google/callback?state=${state}&code=code`, 'GET', undefined, { Cookie: `dandori_oauth=${state}` })
  const result = await handleAccountRequest(callback, env)
  expect(result!.headers.get('Location')).toBe('https://app.test/?google=connected')
  expect(result!.headers.get('Set-Cookie')).toContain('HttpOnly')
  expect(result!.headers.get('Set-Cookie')).not.toContain('google-access')
  expect((await handleAccountRequest(callback, env))!.headers.get('Location')).toContain('expired')
})
it('rejects unapproved Google identities without saving tokens or creating sessions', async () => {
  const { env, request, saveTokens } = await setup()
  const start = await handleAccountRequest(request('/api/auth/google/start?calendar=1'), env)
  const state = new URL(start!.headers.get('Location')!).searchParams.get('state')!
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ access_token: 'access', expires_in: 3600 })).mockResolvedValueOnce(Response.json({ sub: 'mallory', email: 'mallory@example.com', email_verified: true })))
  const result = await handleAccountRequest(request(`/api/auth/google/callback?state=${state}&code=c`, 'GET', undefined, { Cookie: `dandori_oauth=${state}` }), env)
  expect(result!.headers.get('Location')).toContain('not_allowed')
  expect(saveTokens).not.toHaveBeenCalled()
})
it('keeps an iOS pairing secret out of login URLs and permits a single successful claim', async () => {
  const { env, request, records } = await setup()
  const prepared = await handleAccountRequest(request('/api/auth/prepare', 'POST', {}), env)
  const body = await prepared!.json() as { secret: string; loginUrl: string }
  expect(body.loginUrl).not.toContain(body.secret)
  expect((await handleAccountRequest(request('/api/auth/claim', 'POST', { secret: body.secret }), env))!.status).toBe(202)
  const pairId = `pair:${await digest(body.secret)}`
  const pair = records.get(pairId)!
  expect(pair.kind).toBe('pairing')
  if (pair.kind !== 'pairing') throw new Error('Expected pairing')
  records.set(pairId, { ...pair, user: { id: 'alice', email: 'alice@example.com', name: 'Alice' } })
  const claimed = await handleAccountRequest(request('/api/auth/claim', 'POST', { secret: body.secret }), env)
  expect(claimed!.status).toBe(200)
  expect(claimed!.headers.get('Set-Cookie')).toContain('dandori_session=')
  expect((await handleAccountRequest(request('/api/auth/claim', 'POST', { secret: body.secret }), env))!.status).toBe(410)
})
it('logs out only on a same-origin POST and invalidates the stored session', async () => {
  const { env, request, records, token } = await setup()
  expect((await handleAccountRequest(request('/api/auth/logout', 'POST', undefined, { Origin: 'https://evil.test' }), env))!.status).toBe(403)
  expect(records.has(await digest(token))).toBe(true)
  const response = await handleAccountRequest(request('/api/auth/logout', 'POST'), env)
  expect(response!.status).toBe(204)
  expect(records.has(await digest(token))).toBe(false)
})

it('returns 400 for malformed JSON and 413 for oversized sync payloads', async () => {
  const { env, request } = await setup()
  const badType = await handleAccountRequest(new Request('https://app.test/api/account/sync', {
    method: 'PUT',
    headers: { Cookie: request('/api/account/sync').headers.get('Cookie')!, Origin: 'https://app.test', 'X-Dandori-Account': 'alice', 'Content-Type': 'text/plain' },
    body: 'plain text',
  }), env)
  expect(badType!.status).toBe(400)
  expect((await badType!.json() as { error: string }).error).toBe('JSON形式が必要です')

  const oversized = await handleAccountRequest(new Request('https://app.test/api/account/sync', {
    method: 'PUT',
    headers: { Cookie: request('/api/account/sync').headers.get('Cookie')!, Origin: 'https://app.test', 'X-Dandori-Account': 'alice', 'Content-Type': 'application/json' },
    body: JSON.stringify({ padding: 'x'.repeat(1_000_050) }),
  }), env)
  expect(oversized!.status).toBe(413)
})

it('issues, rotates, authenticates, and revokes read-only Scriptable widget tokens', async () => {
  const { env, request } = await setup()
  expect((await handleAccountRequest(new Request('https://app.test/api/widget/calendar'), env))!.status).toBe(401)

  const issued = await handleAccountRequest(request('/api/account/widget-token', 'POST'), env)
  expect(issued!.status).toBe(200)
  const first = await issued!.json() as { token: string; createdAt: number }

  const calendar = await handleAccountRequest(
    new Request('https://app.test/api/widget/calendar?date=2026-11-29&weekStartsOn=0', {
      headers: { Authorization: `Bearer ${first.token}` },
    }),
    env,
  )
  expect(calendar!.status).toBe(200)
  const body = await calendar!.json() as { today: string; days: unknown[] }
  expect(body.today).toBe('2026-11-29')
  expect(body.days).toHaveLength(28)

  // 再発行すると古いトークンは即座に無効になる。
  const reissued = await handleAccountRequest(request('/api/account/widget-token', 'POST'), env)
  const second = await reissued!.json() as { token: string }
  const oldAttempt = await handleAccountRequest(
    new Request('https://app.test/api/widget/calendar', { headers: { Authorization: `Bearer ${first.token}` } }),
    env,
  )
  expect(oldAttempt!.status).toBe(401)

  const revoked = await handleAccountRequest(request('/api/account/widget-token', 'DELETE'), env)
  expect(revoked!.status).toBe(200)
  const afterRevoke = await handleAccountRequest(
    new Request('https://app.test/api/widget/calendar', { headers: { Authorization: `Bearer ${second.token}` } }),
    env,
  )
  expect(afterRevoke!.status).toBe(401)
})

it('issues, lists without hashes, authenticates cross-origin, and revokes external API tokens', async () => {
  const { env, request, records } = await setup()

  // CORS プリフライトは Cookie なしで応答する。
  const preflight = await handleAccountRequest(
    new Request('https://app.test/api/external/overview', {
      method: 'OPTIONS',
      headers: { Origin: 'https://muse.example' },
    }),
    env,
  )
  expect(preflight!.status).toBe(204)
  expect(preflight!.headers.get('Access-Control-Allow-Origin')).toBe('*')
  expect(preflight!.headers.get('Access-Control-Allow-Methods')).toContain('PATCH')
  expect(preflight!.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')

  // トークンなし・不正トークン・クエリ渡しを拒否する。
  expect((await handleAccountRequest(new Request('https://app.test/api/external/overview'), env))!.status).toBe(401)
  expect((await handleAccountRequest(new Request('https://app.test/api/external/overview?token=abc'), env))!.status).toBe(400)

  // 不正なスコープ指定は 400 で拒否する。
  const invalidScopeAttempt = await handleAccountRequest(
    request('/api/account/external-tokens', 'POST', { name: 'Bad scope', scopes: ['admin'] }),
    env,
  )
  expect(invalidScopeAttempt!.status).toBe(400)

  // 読み取り専用トークンを発行する。
  const issued = await handleAccountRequest(
    request('/api/account/external-tokens', 'POST', { name: 'Muse 朝の司令塔' }),
    env,
  )
  expect(issued!.status).toBe(200)
  const created = await issued!.json() as { id: string; name: string; scopes: string[]; createdAt: number; token: string }
  expect(created.name).toBe('Muse 朝の司令塔')
  expect(created.scopes).toEqual(['read'])
  expect(created.token).toMatch(/^dandori_pat_[\w-]{43}$/)

  // 一覧にはハッシュも生トークンも含めない。
  const listed = await handleAccountRequest(request('/api/account/external-tokens'), env)
  expect(listed!.status).toBe(200)
  const listBody = await listed!.json() as { tokens: Array<Record<string, unknown>> }
  expect(listBody.tokens).toHaveLength(1)
  expect(listBody.tokens[0]).not.toHaveProperty('hash')
  expect(listBody.tokens[0]).not.toHaveProperty('token')

  // 別オリジン・Cookie なしで読み取りできる。
  const overview = await handleAccountRequest(
    new Request('https://app.test/api/external/overview?date=2026-12-28', {
      headers: {
        Origin: 'https://muse.example',
        Authorization: `Bearer ${created.token}`,
      },
    }),
    env,
  )
  expect(overview!.status).toBe(200)
  expect(overview!.headers.get('Access-Control-Allow-Origin')).toBe('*')
  expect(env.ACCOUNT_DATA.getByName).toHaveBeenCalledWith('alice')
  const payload = await overview!.json() as { revision: number; updatedAt: number; fetchedAt: number; scheduled: Array<{ id: string }> }
  expect(payload.revision).toBe(3)
  expect(payload.updatedAt).toBe(2000)
  expect(typeof payload.fetchedAt).toBe('number')
  expect(payload.scheduled.map((item) => item.id)).toEqual(['task-today'])

  // 読み取り権限を持たないトークンは 403 になる。
  const hash = await digest(created.token)
  const stored = records.get(`ext:${hash}`)
  if (stored?.kind === 'external_api') {
    records.set(`ext:${hash}`, { ...stored, scopes: ['write'] })
  }
  const forbidden = await handleAccountRequest(
    new Request('https://app.test/api/external/overview', { headers: { Authorization: `Bearer ${created.token}` } }),
    env,
  )
  expect(forbidden!.status).toBe(403)
  if (stored?.kind === 'external_api') {
    records.set(`ext:${hash}`, stored)
  }

  // 失効すると即座に 401 になる。
  const revoked = await handleAccountRequest(request(`/api/account/external-tokens/${created.id}`, 'DELETE'), env)
  expect(revoked!.status).toBe(200)
  const afterRevoke = await handleAccountRequest(
    new Request('https://app.test/api/external/overview', { headers: { Authorization: `Bearer ${created.token}` } }),
    env,
  )
  expect(afterRevoke!.status).toBe(401)
})

it('keeps external tokens listed for retry if session clear fails and rejects out-of-range dates', async () => {
  const { env, request, failNextSessionClear } = await setup()
  const issued = await handleAccountRequest(
    request('/api/account/external-tokens', 'POST', { name: 'Muse' }),
    env,
  )
  const created = await issued!.json() as { id: string; token: string }

  // 存在しない日付や極端な過去・未来日は 400 で拒否する。
  for (const invalidDate of ['2026-02-30', '1999-12-31', '9999-12-31']) {
    const res = await handleAccountRequest(
      new Request(`https://app.test/api/external/overview?date=${invalidDate}`, {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      env,
    )
    expect(res!.status).toBe(400)
  }

  // 認証レコード削除が途中で失敗しても一覧に残り、再試行で確実に失効できる。
  failNextSessionClear()
  const failedRevoke = await handleAccountRequest(request(`/api/account/external-tokens/${created.id}`, 'DELETE'), env)
  expect(failedRevoke!.status).toBe(502)

  const stillListed = await handleAccountRequest(request('/api/account/external-tokens'), env)
  expect((await stillListed!.json() as { tokens: Array<{ id: string }> }).tokens.map((t) => t.id)).toEqual([created.id])

  const retriedRevoke = await handleAccountRequest(request(`/api/account/external-tokens/${created.id}`, 'DELETE'), env)
  expect(retriedRevoke!.status).toBe(200)
  const afterRetry = await handleAccountRequest(
    new Request('https://app.test/api/external/overview', { headers: { Authorization: `Bearer ${created.token}` } }),
    env,
  )
  expect(afterRetry!.status).toBe(401)
})

it('enforces write scope and revision conflict checks on PATCH /api/external/tasks/:id', async () => {
  const { env, request } = await setup()
  const readIssued = await handleAccountRequest(
    request('/api/account/external-tokens', 'POST', { name: 'Read only', scopes: ['read'] }),
    env,
  )
  const readToken = (await readIssued!.json() as { token: string }).token

  // 読み取り専用トークンでの更新は 403 で拒否する。
  const forbiddenWrite = await handleAccountRequest(
    new Request('https://app.test/api/external/tasks/task-today', {
      method: 'PATCH',
      headers: {
        Origin: 'https://muse.example',
        Authorization: `Bearer ${readToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 3, done: true }),
    }),
    env,
  )
  expect(forbiddenWrite!.status).toBe(403)

  // 読み取り・操作トークンを発行する。
  const rwIssued = await handleAccountRequest(
    request('/api/account/external-tokens', 'POST', { name: 'Muse full', scopes: ['read', 'write'] }),
    env,
  )
  expect(rwIssued!.status).toBe(200)
  const rwCreated = await rwIssued!.json() as { scopes: string[]; token: string }
  expect(rwCreated.scopes).toEqual(['read', 'write'])

  // 1. 未配置タスクの配置（revision 3 → 4）。
  const placed = await handleAccountRequest(
    new Request('https://app.test/api/external/tasks/task-unplaced', {
      method: 'PATCH',
      headers: {
        Origin: 'https://muse.example',
        Authorization: `Bearer ${rwCreated.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        revision: 3,
        schedule: { date: '2026-12-28', startTime: '10:00', endTime: '11:00' },
      }),
    }),
    env,
  )
  expect(placed!.status).toBe(200)
  expect(placed!.headers.get('Access-Control-Allow-Origin')).toBe('*')
  const placedBody = await placed!.json() as { revision: number; task: { date: string; startTime: string; endTime: string } }
  expect(placedBody.revision).toBe(4)
  expect(placedBody.task).toMatchObject({ date: '2026-12-28', startTime: '10:00', endTime: '11:00' })

  // 2. 古い revision（3）のまま更新すると 409 Conflict で上書きせず失敗する。
  const conflict = await handleAccountRequest(
    new Request('https://app.test/api/external/tasks/task-today', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${rwCreated.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 3, done: true }),
    }),
    env,
  )
  expect(conflict!.status).toBe(409)
  const conflictBody = await conflict!.json() as { code: string; currentRevision: number }
  expect(conflictBody).toMatchObject({ code: 'REVISION_CONFLICT', currentRevision: 4 })

  // 3. 最新 revision（4）で完了にできる（revision 4 → 5）。
  const completed = await handleAccountRequest(
    new Request('https://app.test/api/external/tasks/task-today', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${rwCreated.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 4, done: true }),
    }),
    env,
  )
  expect(completed!.status).toBe(200)
  const completedBody = await completed!.json() as { revision: number; task: { done: boolean } }
  expect(completedBody.revision).toBe(5)
  expect(completedBody.task.done).toBe(true)

  // 4. 未配置への差し戻し（revision 5 → 6）。
  const unplaced = await handleAccountRequest(
    new Request('https://app.test/api/external/tasks/task-unplaced', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${rwCreated.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: 5, schedule: null }),
    }),
    env,
  )
  expect(unplaced!.status).toBe(200)
  const unplacedBody = await unplaced!.json() as { revision: number; task: { date: string | null; startMin: number | null } }
  expect(unplacedBody.revision).toBe(6)
  expect(unplacedBody.task).toMatchObject({ date: null, startMin: null })
})
