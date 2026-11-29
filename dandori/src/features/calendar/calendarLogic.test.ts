import { describe, expect, it } from 'vitest'
import { task } from '../../test/dom'
import { calendarDayEvents, calendarMonthDays, groupCalendarEventsByDate, weekdayHeaders } from './calendarLogic'

describe('calendarLogic', () => {
  it('builds weekday headers according to weekStartsOn', () => {
    expect(weekdayHeaders(0).map((h) => h.label)).toEqual(['日', '月', '火', '水', '木', '金', '土'])
    expect(weekdayHeaders(1).map((h) => h.label)).toEqual(['月', '火', '水', '木', '金', '土', '日'])
  })

  it('builds full calendar grid weeks for Sunday-start and Monday-start', () => {
    // 2026-11 starts on Sunday (2026-11-01) and ends on Monday (2026-11-30).
    const sundayGrid = calendarMonthDays('2026-11', 0)
    expect(sundayGrid[0]).toBe('2026-11-01')
    expect(sundayGrid[sundayGrid.length - 1]).toBe('2026-12-05')
    expect(sundayGrid.length % 7).toBe(0)

    const mondayGrid = calendarMonthDays('2026-11', 1)
    expect(mondayGrid[0]).toBe('2026-10-26')
    expect(mondayGrid[mondayGrid.length - 1]).toBe('2026-12-06')
    expect(mondayGrid.length % 7).toBe(0)
  })

  it('orders all-day events before timed events and ignores unscheduled or deleted issues', () => {
    const issues = [
      task('late', { title: '夕方ミーティング', date: '2026-11-25', startMin: 17 * 60, durationMin: 60 }),
      task('unscheduled', { title: '未配置', date: '2026-11-25', startMin: null }),
      task('allday', { title: '交通費申請', date: '2026-11-25', startMin: null, calendarAllDay: true }),
      task('early', { title: '朝会', date: '2026-11-25', startMin: 9 * 60, durationMin: 30 }),
      task('deleted', { title: '削除済み', date: '2026-11-25', startMin: 8 * 60, deletedAt: 100 }),
    ]

    expect(calendarDayEvents(issues, '2026-11-25').map((issue) => issue.id)).toEqual(['allday', 'early', 'late'])
    const grouped = groupCalendarEventsByDate(issues)
    expect(grouped.get('2026-11-25')?.map((issue) => issue.id)).toEqual(['allday', 'early', 'late'])
  })
})
