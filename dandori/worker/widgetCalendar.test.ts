import { describe, expect, it } from 'vitest'
import { initialSyncData } from '../src/features/account/syncModel'
import { fixtureIssue } from '../src/features/account/syncFixtures'
import { buildWidgetCalendar } from './widgetCalendar'

describe('buildWidgetCalendar', () => {
  it('builds a 4-week range starting from Sunday and expands cross-month recurrences without resurrecting deleted ones', () => {
    const data = initialSyncData(1)
    data.settings[0].weekStartsOn = 0
    data.recurrenceRules = [
      {
        id: 'rule-cheat',
        projectId: 'account-project',
        frequency: 'weekly',
        interval: 1,
        weekdays: [5], // Friday
        startDate: '2026-11-27',
        endDate: null,
        active: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    data.issues = [
      fixtureIssue({
        id: 'cheat-nov27',
        number: 1,
        title: 'チートデイ',
        date: '2026-11-27',
        startMin: null,
        calendarAllDay: true,
        recurrenceId: 'rule-cheat',
        recurrenceDate: '2026-11-27',
      }),
      // 12月11日は削除済みなので再生成されない。
      fixtureIssue({
        id: 'cheat-dec11-deleted',
        number: 2,
        title: 'チートデイ',
        date: '2026-12-11',
        startMin: null,
        calendarAllDay: true,
        recurrenceId: 'rule-cheat',
        recurrenceDate: '2026-12-11',
        deletedAt: 50,
      }),
      fixtureIssue({
        id: 'contact',
        number: 3,
        title: 'コンタクト',
        date: '2026-12-06',
        startMin: 9 * 60,
        durationMin: 30,
      }),
      fixtureIssue({
        id: 'expense',
        number: 4,
        title: '交通費申請',
        date: '2026-12-25',
        startMin: null,
        calendarAllDay: true,
        statusId: 'account-done',
      }),
      fixtureIssue({
        id: 'unscheduled',
        number: 5,
        title: '未配置タスク',
        date: '2026-12-06',
        startMin: null,
      }),
    ]

    const payload = buildWidgetCalendar(data, '2026-11-29', 0, 12345)
    expect(payload.today).toBe('2026-11-29')
    expect(payload.startDate).toBe('2026-11-29')
    expect(payload.endDate).toBe('2026-12-26')
    expect(payload.days).toHaveLength(28)

    const byDate = new Map(payload.days.map((day) => [day.date, day.events]))
    expect(byDate.get('2026-12-04')?.map((e) => e.title)).toEqual(['チートデイ'])
    expect(byDate.get('2026-12-06')?.map((e) => e.title)).toEqual(['コンタクト'])
    expect(byDate.get('2026-12-11')).toEqual([])
    expect(byDate.get('2026-12-18')?.map((e) => e.title)).toEqual(['チートデイ'])
    expect(byDate.get('2026-12-25')?.map((e) => `${e.title}:${e.done}`)).toEqual(['チートデイ:false', '交通費申請:true'])
  })

  it('respects Monday-start when specified', () => {
    const data = initialSyncData(1)
    const payload = buildWidgetCalendar(data, '2026-11-29', 1)
    expect(payload.weekStartsOn).toBe(1)
    expect(payload.startDate).toBe('2026-11-23')
    expect(payload.endDate).toBe('2026-12-20')
  })
})
