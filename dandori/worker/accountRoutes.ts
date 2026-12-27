import { cookie, digest, HttpError, randomToken, readCookie, readLimitedJson, trustedOrigin } from './accountSecurity'
import { isSyncData, MAX_SYNC_BYTES, type SyncData } from '../src/features/account/syncModel'
import { isValidDateStr } from '../src/lib/date'
import type { AccountIdentity, GoogleTokens, AccountData, AccountSession } from './accountObjects'
import { buildWidgetCalendar, jstTodayStr } from './widgetCalendar'
import {
  buildExternalOverview,
  EXTERNAL_MAX_DATE,
  EXTERNAL_MIN_DATE,
  EXTERNAL_TOKEN_PREFIX,
  isExternalApiToken,
  isValidExternalDate,
  parseExternalTaskPatchBody,
  type ExternalApiScope,
  type UnplacedScope,
} from './externalApi'

const SESSION = 'dandori_session'
const STATE = 'dandori_oauth'
const SESSION_SECONDS = 30 * 24 * 60 * 60
const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly']
const accountFor = (env: Env, id: string) => env.ACCOUNT_DATA.getByName(id) as DurableObjectStub<AccountData>
const sessionFor = (env: Env, id: string) => env.ACCOUNT_SESSIONS.getByName(id) as DurableObjectStub<AccountSession>
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } }) }
// 外部連携APIはCookieに依存しないBearer認証のため、別オリジンから読み取れるようCORSを許可する。
function externalJson(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      Vary: 'Origin',
    },
  })
}
function externalPreflight() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      'Cache-Control': 'no-store',
    },
  })
}
const FORBIDDEN_TOKEN_QUERY_KEYS = ['token', 'access_token', 'api_key', 'apikey', 'auth']
function parseExternalScopes(raw: unknown): ExternalApiScope[] | null {
  if (raw === undefined) return ['read']
  if (!Array.isArray(raw) || raw.length === 0) return null
  const unique = [...new Set(raw)]
  if (!unique.every((item): item is ExternalApiScope => item === 'read' || item === 'write')) return null
  return unique
}
function configured(env: Env): boolean { return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_TOKEN_ENCRYPTION_KEY && env.APP_ORIGIN && env.GOOGLE_ALLOWED_EMAILS) }
function redirect(url: string, cookies: string[] = []) {
  const headers = new Headers({ Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  for (const value of cookies) headers.append('Set-Cookie', value)
  return new Response(null, { status: 303, headers })
}
async function session(request: Request, env: Env) {
  const token = readCookie(request, SESSION)
  if (!token || !/^[\w-]{43}$/.test(token)) return null
  const record = await sessionFor(env, await digest(token)).read()
  return record?.kind === 'session' ? record.user : null
}
export async function handleAccountRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url)
  const isExternal = url.pathname.startsWith('/api/external/')
  if (!isExternal && !url.pathname.startsWith('/api/auth/') && !url.pathname.startsWith('/api/account/') && !url.pathname.startsWith('/api/widget/')) return null
  if (url.pathname === '/api/auth/config' && request.method === 'GET') return json({ enabled: configured(env) })
  if (isExternal && request.method === 'OPTIONS') return externalPreflight()
  const respond = isExternal ? externalJson : json
  if (!configured(env)) return respond({ error: 'Google連携のサーバー設定が未完了です' }, 503)
  const origin = env.APP_ORIGIN!
  if (url.origin !== origin || (!origin.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) return respond({ error: '許可されていない接続先です' }, 403)
  if (isExternal) {
    if (request.method !== 'GET' && request.method !== 'PATCH') return externalJson({ error: 'Method not allowed' }, 405)
    if (FORBIDDEN_TOKEN_QUERY_KEYS.some((key) => url.searchParams.has(key))) {
      return externalJson({ error: 'トークンはURLに含めず、Authorizationヘッダーで指定してください' }, 400)
    }
    try {
      const auth = request.headers.get('Authorization')
      const match = auth?.match(/^Bearer\s+(\S+)$/)
      if (!match || !isExternalApiToken(match[1])) {
        return externalJson({ error: '有効な外部連携トークンが必要です' }, 401)
      }
      const record = await sessionFor(env, `ext:${await digest(match[1])}`).read()
      if (record?.kind !== 'external_api') {
        return externalJson({ error: '外部連携トークンが無効、または失効済みです' }, 401)
      }
      if (url.pathname === '/api/external/overview' && request.method === 'GET') {
        if (!record.scopes.includes('read')) {
          return externalJson({ error: 'このトークンには読み取り権限がありません' }, 403)
        }
        const dateParam = url.searchParams.get('date')
        if (dateParam !== null && !isValidExternalDate(dateParam)) {
          return externalJson({ error: `日付は ${EXTERNAL_MIN_DATE}〜${EXTERNAL_MAX_DATE} の実在する日付（YYYY-MM-DD）で指定してください` }, 400)
        }
        const scopeParam = url.searchParams.get('unplacedScope')
        if (scopeParam !== null && scopeParam !== 'month' && scopeParam !== 'all') {
          return externalJson({ error: 'unplacedScope は month または all を指定してください' }, 400)
        }
        const doc = await accountFor(env, record.userId).getDocumentWithMeta()
        return externalJson(buildExternalOverview(doc.data, {
          revision: doc.revision,
          date: dateParam ?? jstTodayStr(),
          unplacedScope: (scopeParam as UnplacedScope | null) ?? 'month',
          updatedAt: doc.updatedAt,
        }))
      }
      if (url.pathname.startsWith('/api/external/tasks/') && request.method === 'PATCH') {
        if (!record.scopes.includes('write')) {
          return externalJson({ error: 'このトークンには更新権限（write）がありません' }, 403)
        }
        const rawTaskId = url.pathname.slice('/api/external/tasks/'.length)
        let taskId = ''
        try {
          taskId = decodeURIComponent(rawTaskId)
        } catch {
          return externalJson({ error: 'タスクIDの形式が正しくありません' }, 400)
        }
        if (!taskId || taskId.includes('/') || !/^[a-zA-Z0-9:_-]{1,160}$/.test(taskId)) {
          return externalJson({ error: 'タスクIDの形式が正しくありません' }, 400)
        }
        const body = await readLimitedJson<unknown>(request, 16_384, 'リクエストサイズの上限を超えています')
        const parsed = parseExternalTaskPatchBody(body)
        if (!parsed.ok) return externalJson({ error: parsed.error }, 400)
        const result = await accountFor(env, record.userId).patchExternalTask(parsed.revision, taskId, parsed.patch)
        if (!result.ok) {
          return externalJson({
            error: result.error,
            ...(result.code ? { code: result.code } : {}),
            ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
          }, result.status)
        }
        return externalJson({
          version: 1,
          revision: result.revision,
          updatedAt: result.updatedAt,
          updatedAtIso: result.updatedAtIso,
          task: result.task,
        })
      }
      return externalJson({ error: 'Not found' }, 404)
    } catch (error) {
      if (error instanceof HttpError) return externalJson({ error: error.message }, error.status)
      return externalJson({ error: '外部連携APIの処理に失敗しました' }, 502)
    }
  }
  if (!['GET','POST','PUT','DELETE'].includes(request.method)) return json({ error: 'Method not allowed' }, 405)
  if (request.method !== 'GET' && !trustedOrigin(request, origin)) return json({ error: '別サイトからの操作は受け付けません' }, 403)
  try {
    if (url.pathname === '/api/widget/calendar' && request.method === 'GET') {
      const auth = request.headers.get('Authorization')
      const match = auth?.match(/^Bearer\s+([\w-]{43})$/)
      if (!match) return json({ error: 'ウィジェットの合言葉が必要です' }, 401)
      const record = await sessionFor(env, `widget:${await digest(match[1])}`).read()
      if (record?.kind !== 'widget') return json({ error: 'ウィジェットの合言葉が無効です。設定画面で再発行してください' }, 401)
      const dateParam = url.searchParams.get('date')
      if (dateParam && !isValidDateStr(dateParam)) return json({ error: '日付の指定が正しくありません' }, 400)
      const weekParam = url.searchParams.get('weekStartsOn')
      if (weekParam !== null && weekParam !== '0' && weekParam !== '1') return json({ error: '週の開始曜日の指定が正しくありません' }, 400)
      const doc = await accountFor(env, record.userId).getDocument()
      const weekStartsOn = weekParam === null ? undefined : (Number(weekParam) as 0 | 1)
      return json(buildWidgetCalendar(doc.data, dateParam ?? jstTodayStr(), weekStartsOn))
    }
    if (url.pathname === '/api/auth/prepare' && request.method === 'POST') {
      const body = await readLimitedJson<{ calendar?: boolean }>(request, 1000)
      const user = await session(request, env)
      if (body.calendar && !user) return json({ error: '先にGoogleでログインしてください' }, 401)
      const secret = randomToken(), pairId = await digest(secret)
      await sessionFor(env, `pair:${pairId}`).save({ kind: 'pairing', calendar: !!body.calendar, userId: body.calendar ? user?.id : undefined, expiresAt: Date.now() + 600_000 })
      return json({ secret, loginUrl: `/api/auth/google/start?pair=${pairId}` })
    }
    if (url.pathname === '/api/auth/claim' && request.method === 'POST') {
      const body = await readLimitedJson<{ secret: string }>(request, 1000)
      if (typeof body.secret !== 'string' || !/^[\w-]{43}$/.test(body.secret)) return json({ error: '認証の確認情報が不正です' }, 400)
      const pairing = sessionFor(env, `pair:${await digest(body.secret)}`)
      if (!await pairing.read()) return json({ error: 'ログインの確認期限が切れました。もう一度ログインしてください' }, 410)
      const user = await pairing.claimPair()
      if (!user) return json({ pending: true }, 202)
      const token = randomToken()
      await sessionFor(env, await digest(token)).save({ kind: 'session', user, expiresAt: Date.now() + SESSION_SECONDS * 1000 })
      return new Response(JSON.stringify({ user }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': cookie(SESSION, token, SESSION_SECONDS, origin) } })
    }
    if (url.pathname === '/api/auth/google/start' && request.method === 'GET') {
      const pairId = url.searchParams.get('pair')
      const pair = pairId && /^[\w-]{43}$/.test(pairId) ? await sessionFor(env, `pair:${pairId}`).read() : null
      if (pairId && pair?.kind !== 'pairing') return json({ error: 'ログインの確認期限が切れました' }, 410)
      const calendar = pair?.kind === 'pairing' ? pair.calendar : url.searchParams.get('calendar') === '1'
      const user = await session(request, env)
      const expectedUser = pair?.kind === 'pairing' ? pair.userId : user?.id
      if (calendar && !expectedUser) return json({ error: '先にGoogleでログインしてください' }, 401)
      const state = randomToken(), verifier = randomToken()
      await sessionFor(env, await digest(state)).save({ kind: 'pending', verifier, calendar, userId: expectedUser, pairId: pairId ?? undefined, expiresAt: Date.now() + 10 * 60_000 })
      const target = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      target.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, redirect_uri: `${origin}/api/auth/google/callback`, response_type: 'code', scope: ['openid', 'email', 'profile', ...(calendar ? CALENDAR_SCOPES : [])].join(' '), state, code_challenge: await digest(verifier), code_challenge_method: 'S256', access_type: 'offline', include_granted_scopes: 'true', prompt: calendar ? 'consent' : 'select_account', ...(calendar && user ? { login_hint: user.email } : {}) }).toString()
      return redirect(target.href, [cookie(STATE, state, 600, origin)])
    }
    if (url.pathname === '/api/auth/google/callback' && request.method === 'GET') {
      const state = url.searchParams.get('state'), browserState = readCookie(request, STATE)
      const clear = cookie(STATE, '', 0, origin)
      if (!state || !browserState || !/^[\w-]{43}$/.test(state) || await digest(state) !== await digest(browserState)) return redirect(`${origin}/?google=invalid_state`, [clear])
      const pending = await sessionFor(env, await digest(state)).take()
      if (pending?.kind !== 'pending') return redirect(`${origin}/?google=expired`, [clear])
      const code = url.searchParams.get('code')
      if (url.searchParams.has('error') || !code) return redirect(`${origin}/?google=cancelled`, [clear])
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, redirect_uri: `${origin}/api/auth/google/callback`, grant_type: 'authorization_code', code_verifier: pending.verifier }), signal: AbortSignal.timeout(15_000) })
      if (!tokenResponse.ok) return redirect(`${origin}/?google=failed`, [clear])
      const tokens = await tokenResponse.json<GoogleTokens>()
      // JWTの中身を読むだけで本人確認せず、Googleの認証済みuserinfo応答を利用する。
      const identityResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(15_000) })
      if (!identityResponse.ok) return redirect(`${origin}/?google=failed`, [clear])
      const profile = await identityResponse.json<{ sub: string; email: string; email_verified: boolean; name?: string }>()
      const allowed = env.GOOGLE_ALLOWED_EMAILS!.split(',').map(email => email.trim().toLowerCase())
      if (!profile.email_verified || !profile.sub || !allowed.includes(profile.email.toLowerCase()) || (pending.calendar && pending.userId !== profile.sub)) return redirect(`${origin}/?google=not_allowed`, [clear])
      if (pending.calendar && !CALENDAR_SCOPES.every(scope => tokens.scope?.split(' ').includes(scope))) return redirect(`${origin}/?google=missing_scope`, [clear])
      const user: AccountIdentity = { id: profile.sub, email: profile.email, name: profile.name || profile.email }
      if (pending.calendar) await accountFor(env, profile.sub).saveTokens(tokens)
      if (pending.pairId) await sessionFor(env, `pair:${pending.pairId}`).completePair(user)
      const token = randomToken()
      await sessionFor(env, await digest(token)).save({ kind: 'session', user, expiresAt: Date.now() + SESSION_SECONDS * 1000 })
      const old = readCookie(request, SESSION)
      if (old && /^[\w-]{43}$/.test(old)) await sessionFor(env, await digest(old)).clear()
      return redirect(`${origin}/?google=${pending.calendar ? 'calendar_connected' : 'connected'}`, [clear, cookie(SESSION, token, SESSION_SECONDS, origin)])
    }
    const user = await session(request, env)
    if (!user) return json({ error: 'Googleへのログインが必要です' }, 401)
    if (url.pathname.startsWith('/api/account/') && request.headers.get('X-Dandori-Account') !== user.id) return json({ error: '別のタブでアカウントが切り替わりました。画面を再読み込みしてください' }, 403)
    const account = accountFor(env, user.id)
    if (url.pathname === '/api/auth/session' && request.method === 'GET') return json({ user, calendar: await account.calendarStatus() })
    if (url.pathname === '/api/auth/logout' && request.method === 'POST') {
      await sessionFor(env, await digest(readCookie(request, SESSION)!)).clear()
      return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION, '', 0, origin), 'Cache-Control': 'no-store' } })
    }
    if (url.pathname === '/api/account/sync' && request.method === 'GET') return json(await account.getDocument())
    if (url.pathname === '/api/account/sync' && request.method === 'PUT') {
      const body = await readLimitedJson<{ revision: number; data: SyncData }>(request, MAX_SYNC_BYTES)
      if (!Number.isInteger(body.revision) || body.revision < 0 || !isSyncData(body.data)) return json({ error: '同期データの形式が正しくありません' }, 400)
      const next = await account.replaceDocument(body.revision, body.data)
      return next ? json(next) : json({ error: '別の端末が先に更新しました。再同期してください' }, 409)
    }
    if (url.pathname === '/api/account/calendars' && request.method === 'GET') return json({ calendars: await account.listCalendars() })
    if (url.pathname === '/api/account/calendar' && request.method === 'POST') {
      const body = await readLimitedJson<{ id: string }>(request, 4096)
      const selected = (await account.listCalendars()).find(calendar => calendar.id === body.id)
      if (!selected) return json({ error: '自分が所有するカレンダーを選択してください' }, 400)
      await account.configureCalendar(selected)
      return json({ calendar: selected })
    }
    if (url.pathname === '/api/account/calendar' && request.method === 'DELETE') { await account.disconnectCalendar(); return json({ disconnected: true }) }
    if (url.pathname === '/api/account/calendar-sync' && request.method === 'POST') return json(await account.synchronizeCalendar())
    if (url.pathname === '/api/account/widget-token' && request.method === 'GET') return json(await account.widgetTokenStatus())
    if (url.pathname === '/api/account/widget-token' && request.method === 'POST') {
      const widgetToken = randomToken()
      const hash = await digest(widgetToken)
      const createdAt = Date.now()
      await sessionFor(env, `widget:${hash}`).save({ kind: 'widget', userId: user.id, createdAt })
      const previousHash = await account.setWidgetTokenHash(hash, createdAt)
      if (previousHash && previousHash !== hash) await sessionFor(env, `widget:${previousHash}`).clear()
      return json({ token: widgetToken, createdAt })
    }
    if (url.pathname === '/api/account/widget-token' && request.method === 'DELETE') {
      const previousHash = await account.clearWidgetTokenHash()
      if (previousHash) await sessionFor(env, `widget:${previousHash}`).clear()
      return json({ revoked: true })
    }
    if (url.pathname === '/api/account/external-tokens' && request.method === 'GET') {
      return json({ tokens: await account.listExternalTokens() })
    }
    if (url.pathname === '/api/account/external-tokens' && request.method === 'POST') {
      const body = await readLimitedJson<{ name?: unknown; scopes?: unknown }>(request, 4096)
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      if (!name || name.length > 60) {
        return json({ error: 'トークン名は1〜60文字で入力してください' }, 400)
      }
      const scopes = parseExternalScopes(body.scopes)
      if (!scopes) return json({ error: '権限範囲の指定が正しくありません' }, 400)
      const normalizedScopes: ExternalApiScope[] = scopes.includes('write') && !scopes.includes('read')
        ? ['read', 'write']
        : scopes
      const tokenId = crypto.randomUUID()
      const rawToken = `${EXTERNAL_TOKEN_PREFIX}${randomToken()}`
      const hash = await digest(rawToken)
      const createdAt = Date.now()
      const added = await account.addExternalToken({ id: tokenId, name, hash, scopes: normalizedScopes, createdAt })
      if (!added.ok) return json({ error: added.error }, 400)
      try {
        await sessionFor(env, `ext:${hash}`).save({
          kind: 'external_api',
          tokenId,
          userId: user.id,
          scopes: normalizedScopes,
          createdAt,
        })
      } catch (cause) {
        await account.revokeExternalToken(tokenId)
        throw cause
      }
      return json({ id: tokenId, name, scopes: normalizedScopes, createdAt, token: rawToken })
    }
    const revokeMatch = url.pathname.match(/^\/api\/account\/external-tokens\/([a-zA-Z0-9_-]{1,80})$/)
    if (revokeMatch && request.method === 'DELETE') {
      // 認証レコード削除の途中失敗で「一覧にないのに有効なトークン」が残らないよう、先に認証側を無効化する。
      const hash = await account.getExternalTokenHash(revokeMatch[1])
      if (!hash) return json({ error: '対象のトークンが見つかりません' }, 404)
      await sessionFor(env, `ext:${hash}`).clear()
      await account.revokeExternalToken(revokeMatch[1])
      return json({ revoked: true, id: revokeMatch[1] })
    }
    return json({ error: 'Not found' }, 404)
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status)
    // Googleの応答本文や認証コードをエラー応答・ログへ流さない。
    const message = error instanceof Error && /^[\u3040-\u9fff]/.test(error.message) ? error.message : 'Google連携に失敗しました。接続と権限を確認して再試行してください'
    return json({ error: message }, 502)
  }
}
