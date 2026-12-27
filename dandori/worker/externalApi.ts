import type { Issue, IssueType, Priority, StatusCategory, Workflow, WorkflowStatus } from '../src/db/types'
import { isSyncData, MAX_SYNC_BYTES, normalizeSyncData, type SyncData } from '../src/features/account/syncModel'
import { currentWork } from '../src/lib/carryover'
import { isValidDateStr } from '../src/lib/date'
import { issueMonth } from '../src/lib/month'
import { compareRank, rankAfter } from '../src/lib/rank'
import { nextRuleDate, recurrenceSource, ruleDates } from '../src/lib/recurrence'
import { scheduleError } from '../src/lib/schedule'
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

export interface ExternalSchedulePatch {
  date?: string | null
  startMin?: number | null
  startTime?: string | null
  endMin?: number
  endTime?: string
  durationMin?: number
}

export interface ExternalTaskPatch {
  done?: boolean
  schedule?: ExternalSchedulePatch | null
}

export interface ExternalTaskMutationSuccess {
  ok: true
  revision: number
  updatedAt: number
  updatedAtIso: string
  task: ExternalTaskItem
}

export interface ExternalTaskMutationFailure {
  ok: false
  status: 400 | 404 | 409
  error: string
  code?: 'REVISION_CONFLICT'
  currentRevision?: number
}

export type ExternalTaskMutationResult = ExternalTaskMutationSuccess | ExternalTaskMutationFailure

export const EXTERNAL_TOKEN_PREFIX = 'dandori_pat_'
export const MAX_EXTERNAL_TOKENS = 10
export const EXTERNAL_MIN_DATE = '2000-01-01'
export const EXTERNAL_MAX_DATE = '2100-12-31'

export function isExternalApiToken(value: string): boolean {
  return /^dandori_pat_[\w-]{43}$/.test(value)
}

export function isValidExternalDate(value: string): boolean {
  return isValidDateStr(value) && value >= EXTERNAL_MIN_DATE && value <= EXTERNAL_MAX_DATE
}

function parseTimeMinutes(value: unknown, allowEndOfDay: boolean): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (minute > 59) return null
  if (allowEndOfDay && hour === 24 && minute === 0) return 1440
  if (hour > 23) return null
  return hour * 60 + minute
}

const ALLOWED_PATCH_KEYS = new Set(['revision', 'done', 'schedule'])
const ALLOWED_SCHEDULE_KEYS = new Set(['date', 'startMin', 'startTime', 'endMin', 'endTime', 'durationMin'])

export function parseExternalTaskPatchBody(raw: unknown): { ok: true; revision: number; patch: ExternalTaskPatch } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'JSONオブジェクトを指定してください' }
  }
  const body = raw as Record<string, unknown>
  for (const key of Object.keys(body)) {
    if (!ALLOWED_PATCH_KEYS.has(key)) {
      return { ok: false, error: `許可されていない項目が含まれています: ${key}` }
    }
  }
  if (typeof body.revision !== 'number' || !Number.isInteger(body.revision) || body.revision < 0) {
    return { ok: false, error: '更新には現在の revision（0以上の整数）が必要です' }
  }
  if (!('done' in body) && !('schedule' in body)) {
    return { ok: false, error: 'done または schedule のいずれかを指定してください' }
  }
  const patch: ExternalTaskPatch = {}
  if ('done' in body) {
    if (typeof body.done !== 'boolean') {
      return { ok: false, error: 'done は true または false で指定してください' }
    }
    patch.done = body.done
  }
  if ('schedule' in body) {
    if (body.schedule === null) {
      patch.schedule = null
    } else if (!body.schedule || typeof body.schedule !== 'object' || Array.isArray(body.schedule)) {
      return { ok: false, error: 'schedule はオブジェクトまたは null で指定してください' }
    } else {
      const schedule = body.schedule as Record<string, unknown>
      for (const key of Object.keys(schedule)) {
        if (!ALLOWED_SCHEDULE_KEYS.has(key)) {
          return { ok: false, error: `schedule に許可されていない項目が含まれています: ${key}` }
        }
      }
      patch.schedule = schedule as ExternalSchedulePatch
    }
  }
  return { ok: true, revision: body.revision, patch }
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

function nextRankInStatus(issues: Issue[], projectId: string, statusId: string): string {
  const last = issues
    .filter((item) => item.deletedAt === null && !item.carryoverToId && item.projectId === projectId && item.statusId === statusId)
    .reduce<string | null>((max, item) => (max === null || item.rank > max ? item.rank : max), null)
  return rankAfter(last)
}

function syncParentStatusesInData(data: SyncData, workflow: Workflow, ids: (string | null)[], timestamp: number): void {
  const byId = new Map(data.issues.map((issue) => [issue.id, issue]))
  for (const id of ids) {
    let parentId = id
    const seen = new Set<string>()
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId)
      const parent = byId.get(parentId)
      if (!parent || parent.deletedAt !== null || parent.carryoverToId) break
      const children = data.issues.filter(
        (child) => child.deletedAt === null && !child.carryoverToId && child.projectId === parent.projectId && child.parentId === parent.id,
      )
      if (children.length > 0) {
        const categories = children.map((child) => workflow.statuses.find((status) => status.id === child.statusId)?.category)
        const category = categories.every((value) => value === 'done')
          ? 'done'
          : categories.some((value) => value === 'doing' || value === 'done' || value === 'routine')
            ? 'doing'
            : 'todo'
        const targetCategory = parent.isRoutine && category !== 'done' ? 'routine' : category
        const target = workflow.statuses.find((status) => status.category === targetCategory)
        const currentCategory = workflow.statuses.find((status) => status.id === parent.statusId)?.category
        if (target && currentCategory !== targetCategory) {
          parent.statusId = target.id
          parent.completedAt = category === 'done' ? timestamp : null
          parent.rank = nextRankInStatus(data.issues, parent.projectId, target.id)
          parent.updatedAt = timestamp
        }
      }
      parentId = parent.parentId
    }
  }
}

function createNextOccurrenceInData(data: SyncData, workflow: Workflow, completed: Issue, timestamp: number): void {
  if (!completed.recurrenceId) return
  const rule = data.recurrenceRules.find((item) => item.id === completed.recurrenceId)
  if (!rule?.active) return
  const currentDate = completed.recurrenceDate ?? completed.date ?? rule.startDate
  let nextDate = nextRuleDate(rule, currentDate)
  while (rule.excludedDates?.includes(nextDate) || (rule.effectiveFrom && nextDate < rule.effectiveFrom)) {
    nextDate = nextRuleDate(rule, nextDate)
  }
  if (rule.endDate && nextDate > rule.endDate) return

  const alreadyExists = data.issues.some(
    (issue) =>
      issue.recurrenceId === rule.id &&
      (rule.seriesId !== undefined || completed.planningMonth !== undefined || issue.deletedAt === null) &&
      (issue.recurrenceDate ?? issue.date) === nextDate,
  )
  if (alreadyExists) return

  const project = data.projects[0]
  const source = recurrenceSource(completed, rule)
  const todoStatus = workflow.statuses.find((status) => status.category === (source.isRoutine ? 'routine' : 'todo'))
  if (!project || !todoStatus) return

  const nextIssue: Issue = {
    ...source,
    carryoverFromId: undefined,
    carryoverToId: undefined,
    carryoverRootId: undefined,
    carryoverSequence: undefined,
    id: rule.seriesId ? `r-${rule.id}-${nextDate}` : crypto.randomUUID(),
    number: project.nextNumber,
    statusId: todoStatus.id,
    sprintId: null,
    planningMonth: completed.planningMonth ? nextDate.slice(0, 7) : undefined,
    rank: nextRankInStatus(data.issues, project.id, todoStatus.id),
    date: nextDate,
    recurrenceDate: nextDate,
    dueDate: source.dueDate === source.date ? nextDate : source.dueDate,
    completedAt: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    deletedAt: null,
  }
  data.issues.push(nextIssue)
  project.nextNumber += 1
  project.updatedAt = timestamp
}

export function applyExternalTaskPatch(
  rawData: SyncData,
  taskId: string,
  patch: ExternalTaskPatch,
  timestamp = Date.now(),
): { ok: true; data: SyncData; task: ExternalTaskItem } | { ok: false; status: 400 | 404; error: string } {
  if (taskId.startsWith('virtual:')) {
    return { ok: false, status: 400, error: '未生成の繰り返し予定は直接更新できません。Dandoriアプリで対象月を開いてから操作してください' }
  }
  const data = structuredClone(normalizeSyncData(rawData))
  const workflow = data.workflows[0]
  if (!workflow) {
    return { ok: false, status: 400, error: 'ワークフローが見つかりません' }
  }
  const index = data.issues.findIndex((item) => item.id === taskId && item.deletedAt === null)
  if (index === -1) {
    return { ok: false, status: 404, error: '対象のタスクが見つかりません' }
  }
  const current = data.issues[index]
  if (current.carryoverToId) {
    return { ok: false, status: 400, error: '持ち越し済みの配置は履歴です。持ち越し先を操作してください' }
  }

  const next: Issue = { ...current, updatedAt: timestamp }
  let clearedSchedule = false

  if (patch.schedule !== undefined) {
    if (current.calendarReadOnly) {
      return { ok: false, status: 400, error: 'Googleカレンダー由来の読み取り専用予定は日時を変更できません' }
    }
    const schedule = patch.schedule
    const isUnplace =
      schedule === null ||
      ((schedule.date === null || schedule.date === undefined) &&
        (schedule.startMin === null || schedule.startTime === null)) ||
      (schedule.date === null && schedule.startMin === undefined && schedule.startTime === undefined)

    if (isUnplace) {
      if (
        schedule !== null &&
        ((schedule.startMin !== undefined && schedule.startMin !== null) ||
          (schedule.startTime !== undefined && schedule.startTime !== null) ||
          schedule.endMin !== undefined ||
          schedule.endTime !== undefined ||
          schedule.durationMin !== undefined)
      ) {
        return { ok: false, status: 400, error: '未配置へ戻す場合は時刻や所要時間を同時に指定できません' }
      }
      next.date = null
      next.startMin = null
      next.calendarAllDay = false
      if (current.calendarAllDay && next.durationMin === 1440) {
        next.durationMin = data.settings[0]?.defaultDuration ?? 30
      }
      clearedSchedule = true
    } else {
      let nextDate = current.date
      if (schedule.date !== undefined) {
        if (schedule.date === null || typeof schedule.date !== 'string' || !isValidExternalDate(schedule.date)) {
          return { ok: false, status: 400, error: `日付は ${EXTERNAL_MIN_DATE}〜${EXTERNAL_MAX_DATE} の実在する日付（YYYY-MM-DD）で指定してください` }
        }
        nextDate = schedule.date
      }
      if (!nextDate) {
        return { ok: false, status: 400, error: 'タスクを配置するには日付（date）を指定してください' }
      }

      let nextStartMin: number | null = current.calendarAllDay ? null : current.startMin
      const hasStartMin = schedule.startMin !== undefined
      const hasStartTime = schedule.startTime !== undefined
      if (hasStartMin || hasStartTime) {
        let fromMin: number | null = null
        let fromTime: number | null = null
        if (hasStartMin) {
          if (typeof schedule.startMin !== 'number' || !Number.isInteger(schedule.startMin) || schedule.startMin < 0 || schedule.startMin >= 1440) {
            return { ok: false, status: 400, error: 'startMin は 0〜1439 の整数で指定してください' }
          }
          fromMin = schedule.startMin
        }
        if (hasStartTime) {
          fromTime = parseTimeMinutes(schedule.startTime, false)
          if (fromTime === null) {
            return { ok: false, status: 400, error: 'startTime は HH:MM 形式（00:00〜23:59）で指定してください' }
          }
        }
        if (fromMin !== null && fromTime !== null && fromMin !== fromTime) {
          return { ok: false, status: 400, error: 'startMin と startTime の値が一致していません' }
        }
        nextStartMin = fromMin ?? fromTime
      }
      if (nextStartMin === null) {
        return { ok: false, status: 400, error: 'タスクを配置するには開始時刻（startTime または startMin）を指定してください' }
      }

      let endMin: number | null = null
      if (schedule.endMin !== undefined || schedule.endTime !== undefined) {
        let fromEndMin: number | null = null
        let fromEndTime: number | null = null
        if (schedule.endMin !== undefined) {
          if (typeof schedule.endMin !== 'number' || !Number.isInteger(schedule.endMin) || schedule.endMin <= 0 || schedule.endMin > 1440) {
            return { ok: false, status: 400, error: 'endMin は 1〜1440 の整数で指定してください' }
          }
          fromEndMin = schedule.endMin
        }
        if (schedule.endTime !== undefined) {
          fromEndTime = parseTimeMinutes(schedule.endTime, true)
          if (fromEndTime === null) {
            return { ok: false, status: 400, error: 'endTime は HH:MM 形式（00:01〜24:00）で指定してください' }
          }
        }
        if (fromEndMin !== null && fromEndTime !== null && fromEndMin !== fromEndTime) {
          return { ok: false, status: 400, error: 'endMin と endTime の値が一致していません' }
        }
        endMin = fromEndMin ?? fromEndTime
      }

      let nextDurationMin = current.calendarAllDay && current.durationMin === 1440
        ? (data.settings[0]?.defaultDuration ?? 30)
        : current.durationMin
      if (schedule.durationMin !== undefined) {
        if (typeof schedule.durationMin !== 'number' || !Number.isInteger(schedule.durationMin)) {
          return { ok: false, status: 400, error: 'durationMin は分単位の整数で指定してください' }
        }
        if (endMin !== null && endMin - nextStartMin !== schedule.durationMin) {
          return { ok: false, status: 400, error: 'durationMin と終了時刻の差が一致していません' }
        }
        nextDurationMin = schedule.durationMin
      } else if (endMin !== null) {
        nextDurationMin = endMin - nextStartMin
      }

      const error = scheduleError(nextDate, nextStartMin, nextDurationMin)
      if (error) {
        return { ok: false, status: 400, error }
      }
      next.date = nextDate
      next.startMin = nextStartMin
      next.durationMin = nextDurationMin
      next.calendarAllDay = false
      if (current.planningMonth) {
        next.planningMonth = nextDate.slice(0, 7)
      }
    }
  }

  const statuses = workflow.statuses
  const statusMap = new Map(statuses.map((status) => [status.id, status]))
  const previousStatus = statusMap.get(current.statusId)
  const newlyScheduled = (current.date === null || current.startMin === null) && next.date !== null && next.startMin !== null

  if (patch.done !== undefined) {
    if (patch.done) {
      const doneStatus = statuses.find((status) => status.category === 'done')
      if (!doneStatus) return { ok: false, status: 400, error: '完了ステータスが見つかりません' }
      next.statusId = doneStatus.id
      next.completedAt = previousStatus?.category === 'done' ? (current.completedAt ?? timestamp) : timestamp
    } else if (previousStatus?.category === 'done') {
      const reopenCategory = next.isRoutine ? 'routine' : (next.date !== null && next.startMin !== null ? 'doing' : 'todo')
      const reopenStatus = statuses.find((status) => status.category === reopenCategory) ?? statuses.find((status) => status.category === 'todo')
      if (!reopenStatus) return { ok: false, status: 400, error: '未完了ステータスが見つかりません' }
      next.statusId = reopenStatus.id
      next.completedAt = null
    }
  } else {
    if (newlyScheduled && previousStatus?.category === 'todo') {
      next.statusId = statuses.find((status) => status.category === 'doing')?.id ?? next.statusId
    }
    if (clearedSchedule && previousStatus && previousStatus.category !== 'done' && previousStatus.category !== 'routine') {
      next.statusId = statuses.find((status) => status.category === 'todo')?.id ?? next.statusId
    }
  }

  const nextStatus = statusMap.get(next.statusId)
  const newlyCompleted = nextStatus?.category === 'done' && previousStatus?.category !== 'done'
  if (next.statusId !== current.statusId) {
    next.rank = nextRankInStatus(data.issues, next.projectId, next.statusId)
    if (nextStatus?.category !== 'done') {
      next.completedAt = null
    } else if (next.completedAt === null) {
      next.completedAt = timestamp
    }
  }

  data.issues[index] = next

  // 子の進捗が親の完了を上書きする場合は、繰り返しの次回分を生成しない（本体 issueRepo と同じ順序）。
  syncParentStatusesInData(data, workflow, [next.id], timestamp)
  const saved = data.issues[index]
  if (newlyCompleted && statusMap.get(saved.statusId)?.category === 'done') {
    createNextOccurrenceInData(data, workflow, saved, timestamp)
  }
  syncParentStatusesInData(data, workflow, [current.parentId, next.id], timestamp)

  if (!isSyncData(data) || new TextEncoder().encode(JSON.stringify(data)).length > MAX_SYNC_BYTES) {
    return { ok: false, status: 400, error: '更新後の同期データが不正、または上限を超えています' }
  }

  return {
    ok: true,
    data,
    task: toExternalTask(data.issues[index], statusMap),
  }
}
