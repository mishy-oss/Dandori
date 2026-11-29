import { eachDayOfInterval, endOfMonth, endOfWeek, format, parseISO, startOfMonth, startOfWeek } from 'date-fns'
import type { Issue } from '../../db/types'
import { DATE_FORMAT } from '../../lib/date'

const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'] as const

export interface WeekdayHeader {
  /** JavaScript weekday number: Sunday = 0 through Saturday = 6. */
  day: number
  label: string
}

export function weekdayHeaders(weekStartsOn: 0 | 1): WeekdayHeader[] {
  return Array.from({ length: 7 }, (_, index) => {
    const day = (weekStartsOn + index) % 7
    return { day, label: WEEKDAY_LABELS[day] }
  })
}

export function calendarMonthDays(month: string, weekStartsOn: 0 | 1): string[] {
  const first = startOfMonth(parseISO(`${month}-01`))
  const last = endOfMonth(first)
  return eachDayOfInterval({
    start: startOfWeek(first, { weekStartsOn }),
    end: endOfWeek(last, { weekStartsOn }),
  }).map((date) => format(date, DATE_FORMAT))
}

function compareDayEvents(a: Issue, b: Issue): number {
  const allDayDiff = Number(Boolean(b.calendarAllDay)) - Number(Boolean(a.calendarAllDay))
  if (allDayDiff !== 0) return allDayDiff
  const startA = a.startMin ?? Number.MAX_SAFE_INTEGER
  const startB = b.startMin ?? Number.MAX_SAFE_INTEGER
  if (startA !== startB) return startA - startB
  return a.title.localeCompare(b.title, 'ja')
}

export function calendarDayEvents(issues: Issue[], date: string): Issue[] {
  return issues
    .filter((issue) => issue.deletedAt === null && issue.date === date && (issue.startMin !== null || Boolean(issue.calendarAllDay)))
    .sort(compareDayEvents)
}

export function groupCalendarEventsByDate(issues: Issue[]): Map<string, Issue[]> {
  const map = new Map<string, Issue[]>()
  for (const issue of issues) {
    if (issue.deletedAt !== null || !issue.date) continue
    if (issue.startMin === null && !issue.calendarAllDay) continue
    const list = map.get(issue.date)
    if (list) list.push(issue)
    else map.set(issue.date, [issue])
  }
  for (const list of map.values()) list.sort(compareDayEvents)
  return map
}
