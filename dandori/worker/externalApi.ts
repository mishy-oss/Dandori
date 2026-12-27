import type { Issue, IssueType, Priority, StatusCategory, WorkflowStatus } from '../src/db/types'
import { normalizeSyncData, type SyncData } from '../src/features/account/syncModel'
import { currentWork } from '../src/lib/carryover'
import { issueMonth } from '../src/lib/month'
import { compareRank } from '../src/lib/rank'
import { recurrenceSource, ruleDates } from '../src/lib/recurrence'
import { taskColor } from '../src/lib/taskColor'
import { jstTodayStr } from './widgetCalendar'

export type ExternalApiScope = 'read' | 'write'
export type UnplacedScope = 'month' | 'all'

export interface ExternalApiTokenSummary {
  id: string
  name: string
  scopes: ExternalApiScope[]
  createdAt: number
}

export interface ExternalApiTokenRecord extends ExternalApiTokenSummary {
  hash: string
}

export interface ExternalTaskStatus {
  id: string
  name: string
  category: StatusCategory
}

export interface ExternalTaskItem {
  id: string
  number: number | null
  title: string
  description: string | null
  type: IssueType
  priority: Priority
  status: ExternalTaskStatus
  done: boolean
  labels: string[]
  dueDate: string | null
  planningMonth: string
  date: string | null
  allDay: boolean
  startMin: number | null
  endMin: number | null
  startTime: string | null
  endTime: string | null
  durationMin: number
  estimateMin: number | null
  color: string
  parentId: string | null
  recurrenceId: string | null
  virtual: boolean
  carriedOver: boolean
  calendarReadOnly: boolean
  completedAt: number | null
  updatedAt: number | null
}

export interface ExternalOverviewPayload {
  version: 1
  date: string
  month: string
  unplacedScope: UnplacedScope
  revision: number
  updatedAt: number | null
  updatedAtIso: string | null
  fetchedAt: number
  fetchedAtIso: string
  scheduled: ExternalTaskItem[]
  unplaced: ExternalTaskItem[]
  carryoverCandidates: ExternalTaskItem[]
}

export const EXTERNAL_TOKEN_PREFIX = 'dandori_pat_'
export const MAX_EXTERNAL_TOKENS = 10

export function isExternalApiToken(value: string): boolean {
  return /^dandori_pat_[\w-]{43}$/.test(value)
}

function formatMinutes(min: number): string {
  const hour = Math.floor(min / 60)
  const minute = min % 60
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** 更新時刻が未記録の既存データでは、各レコードの最大 updatedAt を最終更新時刻の近似として返す。 */
export function latestSyncUpdatedAt(rawData: SyncData): number | null {
  const data = normalizeSyncData(rawData)
  let latest = 0
  for (const list of [data.projects, data.workflows, data.issues, data.recurrenceRules, data.sprints, data.memos]) {
    for (const item of list) {
      if (typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) && item.updatedAt > latest) {
        latest = item.updatedAt
      }
    }
  }
  return latest > 0 ? latest : null
}

function resolveStatus(statusMap: Map<string, WorkflowStatus>, statusId: string): ExternalTaskStatus {
  const found = statusMap.get(statusId)
  if (found) return { id: found.id, name: found.name, category: found.category }
  return { id: statusId, name: statusId, category: 'todo' }
}

function toExternalTask(issue: Issue, statusMap: Map<string, WorkflowStatus>): ExternalTaskItem {
  const status = resolveStatus(statusMap, issue.statusId)
  const allDay = Boolean(issue.calendarAllDay)
  const startMin = allDay ? null : issue.startMin
  const endMin = startMin !== null ? startMin + issue.durationMin : null
  return {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    description: issue.description ?? null,
    type: issue.type,
    priority: issue.priority,
    status,
    done: status.category === 'done',
    labels: [...issue.labels],
    dueDate: issue.dueDate,
    planningMonth: issueMonth(issue),
    date: issue.date,
    allDay,
    startMin,
    endMin,
    startTime: startMin !== null ? formatMinutes(startMin) : null,
    endTime: endMin !== null ? formatMinutes(endMin) : null,
    durationMin: issue.durationMin,
    estimateMin: issue.estimateMin,
    color: taskColor(issue),
    parentId: issue.parentId,
    recurrenceId: issue.recurrenceId,
    virtual: false,
    carriedOver: Boolean(issue.carryoverToId),
    calendarReadOnly: Boolean(issue.calendarReadOnly),
    completedAt: issue.completedAt,
    updatedAt: issue.updatedAt,
  }
}

function compareScheduledItems(a: ExternalTaskItem, b: ExternalTaskItem): number {
  const allDayDiff = Number(b.allDay) - Number(a.allDay)
  if (allDayDiff !== 0) return allDayDiff
  const startA = a.startMin ?? Number.MAX_SAFE_INTEGER
  const startB = b.startMin ?? Number.MAX_SAFE_INTEGER
  if (startA !== startB) return startA - startB
  if (a.durationMin !== b.durationMin) return a.durationMin - b.durationMin
  return a.title.localeCompare(b.title, 'ja')
}

function compareCarryoverItems(a: ExternalTaskItem, b: ExternalTaskItem): number {
  const dateDiff = (a.date ?? '').localeCompare(b.date ?? '')
  if (dateDiff !== 0) return dateDiff
  return compareScheduledItems(a, b)
}

export function buildExternalOverview(
  rawData: SyncData,
  options: {
    revision: number
    date?: string
    unplacedScope?: UnplacedScope
    updatedAt?: number | null
    now?: number
  },
): ExternalOverviewPayload {
  const data = normalizeSyncData(rawData)
  const now = options.now ?? Date.now()
  const date = options.date ?? jstTodayStr(new Date(now))
  const month = date.slice(0, 7)
  const unplacedScope: UnplacedScope = options.unplacedScope ?? 'month'
  const statuses = data.workflows[0]?.statuses ?? []
  const statusMap = new Map(statuses.map((status) => [status.id, status]))
  const doneIds = new Set(statuses.filter((status) => status.category === 'done').map((status) => status.id))
  const defaultTodoStatus = statuses.find((status) => status.category === 'todo') ?? statuses[0]
  const defaultRoutineStatus = statuses.find((status) => status.category === 'routine') ?? defaultTodoStatus

  const scheduled: ExternalTaskItem[] = []
  for (const issue of data.issues) {
    if (issue.deletedAt !== null || issue.date !== date) continue
    if (issue.startMin === null && !issue.calendarAllDay) continue
    scheduled.push(toExternalTask(issue, statusMap))
  }

  // 指定日がまだアプリで開かれていない月でも、アクティブな繰り返し予定が欠落しないよう補完する。
  for (const rule of data.recurrenceRules) {
    if (!rule.active) continue
    if (!ruleDates(rule, date, date).includes(date)) continue
    const linked = data.issues.filter((issue) => issue.recurrenceId === rule.id)
    const existingDates = new Set(linked.map((issue) => issue.recurrenceDate ?? issue.date))
    if (existingDates.has(date)) continue
    const activeSource = linked.find((issue) => issue.deletedAt === null) ?? linked[0]
    const template = activeSource ? recurrenceSource(activeSource, rule) : rule.template
    if (!template) continue
    if (template.startMin === null && !template.calendarAllDay) continue

    const allDay = Boolean(template.calendarAllDay)
    const startMin = allDay ? null : template.startMin
    const endMin = startMin !== null ? startMin + template.durationMin : null
    const templateStatus = template.isRoutine ? defaultRoutineStatus : defaultTodoStatus
    const status: ExternalTaskStatus = templateStatus
      ? { id: templateStatus.id, name: templateStatus.name, category: templateStatus.category }
      : { id: 'account-todo', name: 'To Do', category: 'todo' }

    scheduled.push({
      id: `virtual:${rule.id}:${date}`,
      number: null,
      title: template.title,
      description: template.description ?? null,
      type: template.type,
      priority: template.priority,
      status,
      done: false,
      labels: [...template.labels],
      dueDate: template.dueDate === template.date ? date : template.dueDate,
      planningMonth: month,
      date,
      allDay,
      startMin,
      endMin,
      startTime: startMin !== null ? formatMinutes(startMin) : null,
      endTime: endMin !== null ? formatMinutes(endMin) : null,
      durationMin: template.durationMin,
      estimateMin: template.estimateMin,
      color: taskColor(template),
      parentId: template.parentId,
      recurrenceId: rule.id,
      virtual: true,
      carriedOver: false,
      calendarReadOnly: false,
      completedAt: null,
      updatedAt: rule.updatedAt,
    })
  }
  scheduled.sort(compareScheduledItems)

  const activeWork = currentWork(data.issues)

  const unplaced = activeWork
    .filter((issue) => {
      if (issue.startMin !== null || issue.calendarAllDay) return false
      if (issue.type === 'epic' || doneIds.has(issue.statusId)) return false
      return unplacedScope === 'all' || issueMonth(issue) === month
    })
    .sort(compareRank)
    .map((issue) => toExternalTask(issue, statusMap))

  const carryoverCandidates = activeWork
    .filter((issue) =>
      issue.date !== null &&
      issue.date < date &&
      (issue.startMin !== null || Boolean(issue.calendarAllDay)) &&
      issue.type !== 'epic' &&
      !doneIds.has(issue.statusId),
    )
    .map((issue) => toExternalTask(issue, statusMap))
    .sort(compareCarryoverItems)

  const updatedAt = options.updatedAt === undefined ? latestSyncUpdatedAt(data) : options.updatedAt

  return {
    version: 1,
    date,
    month,
    unplacedScope,
    revision: options.revision,
    updatedAt,
    updatedAtIso: updatedAt !== null ? new Date(updatedAt).toISOString() : null,
    fetchedAt: now,
    fetchedAtIso: new Date(now).toISOString(),
    scheduled,
    unplaced,
    carryoverCandidates,
  }
}
