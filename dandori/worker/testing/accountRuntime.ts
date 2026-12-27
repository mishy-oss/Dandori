import { AccountData, AccountSession } from '../accountObjects'
import { handleAccountRequest } from '../accountRoutes'
import { digest, randomToken } from '../accountSecurity'
export { AccountSession }

// 本番のエントリーポイントからは参照せず、ローカル実行テストでだけ内部の暗号化状態を確認する。
export class TestAccountData extends AccountData {
  async encryptedOnly(): Promise<boolean> {
    const value = this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM account_state WHERE key = ?', 'tokens').toArray()[0]?.value
    return typeof value === 'string' && !value.includes('test-refresh') && !value.includes('test-access')
  }
  async calendarArchiveRoundTrip(): Promise<boolean> {
    const selection = { id: 'test-calendar', name: 'Test', timeZone: 'Asia/Tokyo' }
    const calendar = { ...selection, links: { task: { eventId: 'event', etag: 'etag', fingerprint: '{}', readOnly: false } } }
    this.ctx.storage.sql.exec('INSERT INTO account_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'calendar', JSON.stringify(calendar))
    await this.configureCalendar({ ...selection, id: 'other-calendar' })
    await this.configureCalendar(selection)
    this.ctx.storage.sql.exec('DELETE FROM account_state WHERE key = ?', 'tokens')
    await this.disconnectCalendar()
    const disconnected = await this.calendarStatus() === null
    await this.configureCalendar(selection)
    const saved = JSON.parse(this.ctx.storage.sql.exec<{ value: string }>('SELECT value FROM account_state WHERE key = ?', 'calendar').toArray()[0].value) as typeof calendar
    return disconnected && saved.links.task.eventId === 'event'
  }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== '/__runtime-test') return await handleAccountRequest(request, env) ?? new Response('Not found', { status: 404 })
    const accounts = env.ACCOUNT_DATA as DurableObjectNamespace<TestAccountData>
    const sessions = env.ACCOUNT_SESSIONS as DurableObjectNamespace<AccountSession>
    const suffix = crypto.randomUUID()
    const alice = accounts.getByName(`alice-${suffix}`), bob = accounts.getByName(`bob-${suffix}`)
    const initial = await alice.getDocument()
    const copy = structuredClone(initial.data)
    copy.settings[0].defaultDuration = 45
    copy.issues.push({
      id: 'ext-task-1',
      projectId: 'account-project',
      number: 1,
      type: 'task',
      title: '外部操作テスト',
      statusId: 'account-todo',
      priority: 'medium',
      parentId: null,
      labels: [],
      dueDate: null,
      estimateMin: null,
      sprintId: null,
      planningMonth: '2026-12',
      rank: 'a0',
      date: null,
      startMin: null,
      durationMin: 30,
      icon: '',
      color: '#38bdf8',
      reminderOffsetMin: null,
      recurrenceId: null,
      assigneeId: null,
      completedAt: null,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    })
    copy.projects[0].nextNumber = 2
    const writes = await Promise.all([alice.replaceDocument(initial.revision, copy), alice.replaceDocument(initial.revision, copy)])
    const retained = await accounts.getByName(`alice-${suffix}`).getDocument()
    const separate = await bob.getDocument()
    await alice.saveTokens({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600, scope: 'test' })
    await alice.saveTokens({ access_token: 'test-access-next', expires_in: 3600 })
    const encrypted = await alice.encryptedOnly()
    const calendarArchive = await alice.calendarArchiveRoundTrip()
    const session = sessions.getByName(`session-${suffix}`)
    const user = { id: `alice-${suffix}`, email: 'alice@example.com', name: 'Alice' }
    await session.save({ kind: 'session', user, expiresAt: Date.now() + 60000 })
    const read = await session.read(), first = await session.take(), second = await session.take()
    const pair = sessions.getByName(`pair-${suffix}`)
    await pair.save({ kind: 'pairing', calendar: true, userId: user.id, expiresAt: Date.now() + 60000 })
    const pending = await pair.claimPair()
    await pair.completePair({ ...user, id: 'wrong-account' })
    const wrong = await pair.claimPair()
    await pair.completePair(user)
    const claimed = await pair.claimPair(), replay = await pair.claimPair()
    const token = randomToken()
    await sessions.getByName(await digest(token)).save({ kind: 'session', user, expiresAt: Date.now() + 60000 })
    const origin = env.APP_ORIGIN!
    const authenticated = await handleAccountRequest(new Request(`${origin}/api/account/sync`, { headers: { Cookie: `dandori_session=${token}`, 'X-Dandori-Account': user.id } }), env)
    const crossAccount = await handleAccountRequest(new Request(`${origin}/api/account/sync`, { headers: { Cookie: `dandori_session=${token}`, 'X-Dandori-Account': 'bob' } }), env)
    const issuedWidget = await handleAccountRequest(new Request(`${origin}/api/account/widget-token`, { method: 'POST', headers: { Cookie: `dandori_session=${token}`, Origin: origin, 'X-Dandori-Account': user.id } }), env)
    const widgetPayload = issuedWidget?.status === 200 ? await issuedWidget.json() as { token: string } : null
    const widgetRead = widgetPayload ? await handleAccountRequest(new Request(`${origin}/api/widget/calendar?date=2026-11-29&weekStartsOn=0`, { headers: { Authorization: `Bearer ${widgetPayload.token}` } }), env) : null
    const widgetRevoke = await handleAccountRequest(new Request(`${origin}/api/account/widget-token`, { method: 'DELETE', headers: { Cookie: `dandori_session=${token}`, Origin: origin, 'X-Dandori-Account': user.id } }), env)
    const widgetAfterRevoke = widgetPayload ? await handleAccountRequest(new Request(`${origin}/api/widget/calendar?date=2026-11-29`, { headers: { Authorization: `Bearer ${widgetPayload.token}` } }), env) : null
    const issuedExternal = await handleAccountRequest(new Request(`${origin}/api/account/external-tokens`, { method: 'POST', headers: { Cookie: `dandori_session=${token}`, Origin: origin, 'X-Dandori-Account': user.id, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Muse' }) }), env)
    const externalPayload = issuedExternal?.status === 200 ? await issuedExternal.json() as { id: string; token: string } : null
    const externalRead = externalPayload ? await handleAccountRequest(new Request(`${origin}/api/external/overview?date=2026-12-28`, { headers: { Origin: 'https://muse.example', Authorization: `Bearer ${externalPayload.token}` } }), env) : null
    const externalData = externalRead?.status === 200 ? await externalRead.json() as { revision: number; updatedAt: number | null; fetchedAt: number } : null
    const readOnlyPatch = externalPayload ? await handleAccountRequest(new Request(`${origin}/api/external/tasks/ext-task-1`, { method: 'PATCH', headers: { Authorization: `Bearer ${externalPayload.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: 1, done: true }) }), env) : null
    const issuedExternalRw = await handleAccountRequest(new Request(`${origin}/api/account/external-tokens`, { method: 'POST', headers: { Cookie: `dandori_session=${token}`, Origin: origin, 'X-Dandori-Account': user.id, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Muse RW', scopes: ['read', 'write'] }) }), env)
    const externalRwPayload = issuedExternalRw?.status === 200 ? await issuedExternalRw.json() as { id: string; token: string } : null
    const concurrentPatches = externalRwPayload ? await Promise.all([
      handleAccountRequest(new Request(`${origin}/api/external/tasks/ext-task-1`, { method: 'PATCH', headers: { Origin: 'https://muse.example', Authorization: `Bearer ${externalRwPayload.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: 1, schedule: { date: '2026-12-28', startTime: '09:00', endTime: '10:00' } }) }), env),
      handleAccountRequest(new Request(`${origin}/api/external/tasks/ext-task-1`, { method: 'PATCH', headers: { Origin: 'https://muse.example', Authorization: `Bearer ${externalRwPayload.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: 1, done: true }) }), env),
    ]) : []
    const patchStatuses = concurrentPatches.map((res) => res?.status).sort()
    const externalAfterPatch = await accounts.getByName(`alice-${suffix}`).getDocument()
    const externalRevoke = externalPayload ? await handleAccountRequest(new Request(`${origin}/api/account/external-tokens/${externalPayload.id}`, { method: 'DELETE', headers: { Cookie: `dandori_session=${token}`, Origin: origin, 'X-Dandori-Account': user.id } }), env) : null
    const externalRwRevoke = externalRwPayload ? await handleAccountRequest(new Request(`${origin}/api/account/external-tokens/${externalRwPayload.id}`, { method: 'DELETE', headers: { Cookie: `dandori_session=${token}`, Origin: origin, 'X-Dandori-Account': user.id } }), env) : null
    const externalAfterRevoke = externalPayload ? await handleAccountRequest(new Request(`${origin}/api/external/overview?date=2026-12-28`, { headers: { Authorization: `Bearer ${externalPayload.token}` } }), env) : null
    return Response.json({
      casOneWinner: writes.filter(Boolean).length === 1,
      durableStateRetained: retained.revision === 1 && retained.data.settings[0].defaultDuration === 45 && calendarArchive,
      accountIsolation: separate.revision === 0 && separate.data.settings[0].defaultDuration === 30,
      tokensEncrypted: encrypted,
      sessionSingleUse: read?.kind === 'session' && first?.kind === 'session' && second === null,
      pairingSingleUse: pending === null && wrong === null && claimed?.id === user.id && replay === null,
      authenticatedRoute: authenticated?.status === 200,
      crossAccountBlocked: crossAccount?.status === 403,
      widgetTokenLifecycle: issuedWidget?.status === 200 && widgetRead?.status === 200 && widgetRevoke?.status === 200 && widgetAfterRevoke?.status === 401,
      externalTokenLifecycle: issuedExternal?.status === 200 && externalRead?.status === 200 && externalRead?.headers.get('Access-Control-Allow-Origin') === '*' && externalData?.revision === 1 && typeof externalData.updatedAt === 'number' && typeof externalData.fetchedAt === 'number' && externalRevoke?.status === 200 && externalAfterRevoke?.status === 401,
      externalWriteConflictAndScope: readOnlyPatch?.status === 403 && issuedExternalRw?.status === 200 && patchStatuses[0] === 200 && patchStatuses[1] === 409 && externalAfterPatch.revision === 2 && externalRwRevoke?.status === 200,
    })
  },
}
