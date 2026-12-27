import { describe, expect, it } from 'vitest'
import { initialSyncData } from '../src/features/account/syncModel'
import { fixtureIssue } from '../src/features/account/syncFixtures'
import { applyExternalTaskPatch, buildExternalOverview, latestSyncUpdatedAt, parseExternalTaskPatchBody } from './externalApi'

describe('buildExternalOverview', () => {
  it('returns scheduled tasks, unplaced tasks, carryover candidates, and revision metadata', () => {
    const data = initialSyncData(100)
    data.recurrenceRules = [
      {
        id: 'rule-standup',
        projectId: 'account-project',
        frequency: 'daily',
        interval: 1,
        startDate: '2026-12-20',
        endDate: null,
        active: true,
        createdAt: 100,
        updatedAt: 250,
      },
    ]
    data.issues = [
      fixtureIssue({
        id: 'standup-20',
        number: 1,
        title: '朝会',
        statusId: 'account-routine',
        isRoutine: true,
        date: '2026-12-20',
        startMin: 9 * 60,
        durationMin: 15,
        recurrenceId: 'rule-standup',
        recurrenceDate: '2026-12-20',
        updatedAt: 200,
      }),
      fixtureIssue({
        id: 'all-day',
        number: 2,
        title: '年末調整締切',
        date: '2026-12-28',
        startMin: null,
        durationMin: 1440,
        calendarAllDay: true,
        labels: ['事務'],
        dueDate: '2026-12-28',
        updatedAt: 300,
      }),
      fixtureIssue({
        id: 'today-work',
        number: 3,
        title: 'API設計レビュー',
        description: 'レスポンス形式の確認',
        statusId: 'account-doing',
        priority: 'high',
        date: '2026-12-28',
        startMin: 10 * 60 + 30,
        durationMin: 90,
        labels: ['開発', 'Muse'],
        dueDate: '2026-12-30',
        updatedAt: 400,
      }),
      fixtureIssue({
        id: 'unplaced-dec',
        number: 4,
        title: 'ドキュメント整備',
        planningMonth: '2026-12',
        date: null,
        startMin: null,
        rank: 'a1',
        updatedAt: 350,
      }),
      fixtureIssue({
        id: 'unplaced-jan',
        number: 5,
        title: '年明けの計画',
        planningMonth: '2027-01',
        date: null,
        startMin: null,
        rank: 'a0',
        updatedAt: 360,
      }),
      fixtureIssue({
        id: 'unplaced-done',
        number: 6,
        title: '完了済み未配置',
        statusId: 'account-done',
        planningMonth: '2026-12',
        date: null,
        startMin: null,
        completedAt: 370,
        updatedAt: 370,
      }),
      fixtureIssue({
        id: 'unplaced-epic',
        number: 7,
        title: '外部連携Epic',
        type: 'epic',
        planningMonth: '2026-12',
        date: null,
        startMin: null,
        updatedAt: 380,
      }),
      fixtureIssue({
        id: 'overdue-1',
        number: 8,
        title: '昨日の残り作業',
        statusId: 'account-doing',
        date: '2026-12-27',
        startMin: 15 * 60,
        durationMin: 60,
        updatedAt: 390,
      }),
      // 持ち越し済みの過去履歴は持ち越し候補に含めない。
      fixtureIssue({
        id: 'carried-old',
        number: 9,
        title: '持ち越し済み履歴',
        date: '2026-12-26',
        startMin: 11 * 60,
        durationMin: 30,
        carryoverToId: 'carried-new',
        updatedAt: 395,
      }),
      fixtureIssue({
        id: 'carried-new',
        number: 10,
        title: '持ち越し済み履歴',
        date: '2026-12-28',
        startMin: 14 * 60,
        durationMin: 30,
        carryoverFromId: 'carried-old',
        carryoverRootId: 'carried-old',
        carryoverSequence: 1,
        updatedAt: 410,
      }),
      fixtureIssue({
        id: 'deleted-today',
        number: 11,
        title: '削除済み予定',
        date: '2026-12-28',
        startMin: 12 * 60,
        durationMin: 30,
        deletedAt: 500,
        updatedAt: 500,
      }),
    ]

    const now = Date.UTC(2026, 11, 28, 0, 15, 0)
    const monthOverview = buildExternalOverview(data, {
      revision: 12,
      date: '2026-12-28',
      unplacedScope: 'month',
      updatedAt: 1_700_000_000_000,
      now,
    })

    expect(monthOverview.version).toBe(1)
    expect(monthOverview.date).toBe('2026-12-28')
    expect(monthOverview.month).toBe('2026-12')
    expect(monthOverview.revision).toBe(12)
    expect(monthOverview.updatedAt).toBe(1_700_000_000_000)
    expect(monthOverview.updatedAtIso).toBe('2023-11-14T22:13:20.000Z')
    expect(monthOverview.fetchedAt).toBe(now)
    expect(monthOverview.fetchedAtIso).toBe('2026-12-28T00:15:00.000Z')

    // 終日予定 → 09:00 仮想繰り返し → 10:30 実体予定 → 14:00 持ち越し先の順に並ぶ。
    expect(monthOverview.scheduled.map((item) => `${item.title}:${item.startTime}-${item.endTime}:${item.virtual}`)).toEqual([
      '年末調整締切:null-null:false',
      '朝会:09:00-09:15:true',
      'API設計レビュー:10:30-12:00:false',
      '持ち越し済み履歴:14:00-14:30:false',
    ])
    expect(monthOverview.scheduled[1].id).toBe('virtual:rule-standup:2026-12-28')
    expect(monthOverview.scheduled[1].status.category).toBe('routine')
    expect(monthOverview.scheduled[2]).toMatchObject({
      id: 'today-work',
      number: 3,
      priority: 'high',
      labels: ['開発', 'Muse'],
      dueDate: '2026-12-30',
      done: false,
      startMin: 630,
      endMin: 720,
    })

    // 未配置は月別スコープでは12月のみ（完了・epic除外）。
    expect(monthOverview.unplaced.map((item) => item.id)).toEqual(['unplaced-dec'])

    // 持ち越し候補は指定日より前の未完了配置のみ（持ち越し済み履歴は除外）。
    expect(monthOverview.carryoverCandidates.map((item) => item.id)).toEqual(['standup-20', 'overdue-1'])

    const allOverview = buildExternalOverview(data, {
      revision: 12,
      date: '2026-12-28',
      unplacedScope: 'all',
      now,
    })
    expect(allOverview.unplaced.map((item) => item.id)).toEqual(['unplaced-jan', 'unplaced-dec'])
    expect(allOverview.updatedAt).toBe(500)
    expect(latestSyncUpdatedAt(data)).toBe(500)
  })
})

describe('applyExternalTaskPatch', () => {
  it('places an unplaced task, updates schedule, unplaces it, and handles completion with parent & recurrence sync', () => {
    const data = initialSyncData(100)
    data.projects[0].nextNumber = 5
    data.recurrenceRules = [
      {
        id: 'rule-daily',
        projectId: 'account-project',
        frequency: 'daily',
        interval: 1,
        startDate: '2026-12-28',
        endDate: null,
        active: true,
        createdAt: 100,
        updatedAt: 100,
      },
    ]
    data.issues = [
      fixtureIssue({
        id: 'parent-1',
        number: 1,
        title: '親タスク',
        statusId: 'account-todo',
        planningMonth: '2026-12',
      }),
      fixtureIssue({
        id: 'child-1',
        number: 2,
        title: '子タスク',
        parentId: 'parent-1',
        statusId: 'account-todo',
        planningMonth: '2026-12',
        date: null,
        startMin: null,
        durationMin: 30,
      }),
      fixtureIssue({
        id: 'routine-1',
        number: 3,
        title: '日次ルーティン',
        statusId: 'account-routine',
        isRoutine: true,
        date: '2026-12-28',
        startMin: 9 * 60,
        durationMin: 15,
        recurrenceId: 'rule-daily',
        recurrenceDate: '2026-12-28',
        planningMonth: '2026-12',
      }),
      fixtureIssue({
        id: 'readonly-cal',
        number: 4,
        title: '外部会議',
        date: '2026-12-28',
        startMin: 13 * 60,
        durationMin: 60,
        calendarReadOnly: true,
      }),
    ]

    // 1. 未配置タスクを配置（終了時刻指定）→ To Do から In Progress へ自動切替。
    const placed = applyExternalTaskPatch(data, 'child-1', {
      schedule: { date: '2026-12-28', startTime: '10:00', endTime: '11:30' },
    }, 1000)
    expect(placed.ok).toBe(true)
    if (!placed.ok) throw new Error('expected ok')
    expect(placed.task).toMatchObject({
      date: '2026-12-28',
      startMin: 600,
      endMin: 690,
      startTime: '10:00',
      endTime: '11:30',
      durationMin: 90,
      status: { category: 'doing' },
    })
    expect(placed.data.issues.find((i) => i.id === 'parent-1')?.statusId).toBe('account-doing')

    // 2. 配置の日時を変更（時刻と所要時間のみ指定して日付は引き継ぐ）。
    const moved = applyExternalTaskPatch(placed.data, 'child-1', {
      schedule: { startMin: 840, durationMin: 45 },
    }, 1100)
    expect(moved.ok).toBe(true)
    if (!moved.ok) throw new Error('expected ok')
    expect(moved.task).toMatchObject({
      date: '2026-12-28',
      startTime: '14:00',
      endTime: '14:45',
      durationMin: 45,
    })

    // 3. 未配置へ差し戻す → In Progress から To Do へ戻る。
    const unplaced = applyExternalTaskPatch(moved.data, 'child-1', { schedule: null }, 1200)
    expect(unplaced.ok).toBe(true)
    if (!unplaced.ok) throw new Error('expected ok')
    expect(unplaced.task).toMatchObject({
      date: null,
      startMin: null,
      startTime: null,
      endTime: null,
      status: { category: 'todo' },
    })
    expect(unplaced.data.issues.find((i) => i.id === 'parent-1')?.statusId).toBe('account-todo')

    // 4. 子タスクを完了 → 親タスクも Done へ連動する。
    const completedChild = applyExternalTaskPatch(unplaced.data, 'child-1', { done: true }, 1300)
    expect(completedChild.ok).toBe(true)
    if (!completedChild.ok) throw new Error('expected ok')
    expect(completedChild.task.done).toBe(true)
    expect(completedChild.task.completedAt).toBe(1300)
    expect(completedChild.data.issues.find((i) => i.id === 'parent-1')?.statusId).toBe('account-done')

    // 5. 繰り返しタスクを完了 → 翌日の次回分が自動生成される。
    const completedRoutine = applyExternalTaskPatch(completedChild.data, 'routine-1', { done: true }, 1400)
    expect(completedRoutine.ok).toBe(true)
    if (!completedRoutine.ok) throw new Error('expected ok')
    const nextOccurrence = completedRoutine.data.issues.find((i) => i.recurrenceId === 'rule-daily' && i.date === '2026-12-29')
    expect(nextOccurrence).toBeDefined()
    expect(nextOccurrence?.statusId).toBe('account-routine')

    // 6. 完了を取り消す → ルーティンは Recurring に戻る。
    const reopened = applyExternalTaskPatch(completedRoutine.data, 'routine-1', { done: false }, 1500)
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) throw new Error('expected ok')
    expect(reopened.task.done).toBe(false)
    expect(reopened.task.status.category).toBe('routine')
    expect(reopened.task.completedAt).toBeNull()

    // 7. 読み取り専用Google予定の日時変更や仮想予定は拒否する。
    const roSchedule = applyExternalTaskPatch(reopened.data, 'readonly-cal', { schedule: null }, 1600)
    expect(roSchedule.ok).toBe(false)
    if (!roSchedule.ok) expect(roSchedule.status).toBe(400)

    const virtualAttempt = applyExternalTaskPatch(reopened.data, 'virtual:rule-daily:2026-12-30', { done: true }, 1600)
    expect(virtualAttempt.ok).toBe(false)
    if (!virtualAttempt.ok) expect(virtualAttempt.status).toBe(400)
  })

  it('rejects unknown fields and invalid patch bodies', () => {
    expect(parseExternalTaskPatchBody({ revision: 1, title: '改ざん' }).ok).toBe(false)
    expect(parseExternalTaskPatchBody({ revision: 1 }).ok).toBe(false)
    expect(parseExternalTaskPatchBody({ done: true }).ok).toBe(false)
    expect(parseExternalTaskPatchBody({ revision: 1, done: true }).ok).toBe(true)
  })
})
