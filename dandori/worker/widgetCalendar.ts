import { addDays, format, parseISO, startOfWeek } from 'date-fns'
import type { Issue } from '../src/db/types'
import { DATE_FORMAT } from '../src/lib/date'
import { recurrenceSource, ruleDates } from '../src/lib/recurrence'
import { normalizeSyncData, type SyncData } from '../src/features/account/syncModel'
import { taskColor } from '../src/lib/taskColor'

export interface WidgetCalendarEvent {
  title: string
  color: string
  allDay: boolean
  startMin: number | null
  done: boolean
}

export interface WidgetCalendarDay {
  date: string
  events: WidgetCalendarEvent[]
}

export interface WidgetCalendarPayload {
  today: string
  startDate: string
  endDate: string
  weekStartsOn: 0 | 1
  days: WidgetCalendarDay[]
  generatedAt: number
}

const TOTAL_DAYS = 28

/** サーバー（UTC）でも日本時間の日付を既定の「今日」として扱う。 */
export function jstTodayStr(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function compareWidgetEvents(a: WidgetCalendarEvent, b: WidgetCalendarEvent): number {
  const allDayDiff = Number(b.allDay) - Number(a.allDay)
  if (allDayDiff !== 0) return allDayDiff
  const startA = a.startMin ?? Number.MAX_SAFE_INTEGER
  const startB = b.startMin ?? Number.MAX_SAFE_INTEGER
  if (startA !== startB) return startA - startB
  return a.title.localeCompare(b.title, 'ja')
}

function toWidgetEvent(issue: Pick<Issue, 'title' | 'color' | 'calendarAllDay' | 'startMin'>, done: boolean): WidgetCalendarEvent {
  return {
    title: issue.title,
    color: taskColor(issue),
    allDay: Boolean(issue.calendarAllDay),
    startMin: issue.calendarAllDay ? null : issue.startMin,
    done,
  }
}

export function buildWidgetCalendar(
  rawData: SyncData,
  today: string = jstTodayStr(),
  weekStartsOnOverride?: 0 | 1,
  now = Date.now(),
): WidgetCalendarPayload {
  const data = normalizeSyncData(rawData)
  const weekStartsOn: 0 | 1 = weekStartsOnOverride ?? data.settings[0]?.weekStartsOn ?? 0
  const start = startOfWeek(parseISO(today), { weekStartsOn })
  const dates = Array.from({ length: TOTAL_DAYS }, (_, index) => format(addDays(start, index), DATE_FORMAT))
  const startDate = dates[0]
  const endDate = dates[dates.length - 1]

  const doneIds = new Set(
    (data.workflows[0]?.statuses ?? [])
      .filter((status) => status.category === 'done')
      .map((status) => status.id),
  )

  const byDate = new Map<string, WidgetCalendarEvent[]>(dates.map((date) => [date, []]))

  for (const issue of data.issues) {
    if (issue.deletedAt !== null || !issue.date) continue
    if (issue.startMin === null && !issue.calendarAllDay) continue
    const bucket = byDate.get(issue.date)
    if (!bucket) continue
    bucket.push(toWidgetEvent(issue, doneIds.has(issue.statusId)))
  }

  // 翌月をまだアプリで開いていない場合でも、4週間分の繰り返し予定が途切れないよう未生成分を補う。
  for (const rule of data.recurrenceRules) {
    if (!rule.active) continue
    const linked = data.issues.filter((issue) => issue.recurrenceId === rule.id)
    const existingDates = new Set(linked.map((issue) => issue.recurrenceDate ?? issue.date))
    const activeSource = linked.find((issue) => issue.deletedAt === null) ?? linked[0]
    const template = activeSource ? recurrenceSource(activeSource, rule) : rule.template
    if (!template) continue
    if (template.startMin === null && !template.calendarAllDay) continue

    for (const cursor of ruleDates(rule, startDate, endDate)) {
      if (existingDates.has(cursor)) continue
      const bucket = byDate.get(cursor)
      if (!bucket) continue
      bucket.push(toWidgetEvent(template, false))
    }
  }

  const days: WidgetCalendarDay[] = dates.map((date) => ({
    date,
    events: (byDate.get(date) ?? []).sort(compareWidgetEvents),
  }))

  return {
    today,
    startDate,
    endDate,
    weekStartsOn,
    days,
    generatedAt: now,
  }
}
