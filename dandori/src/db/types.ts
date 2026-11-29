import type { ID } from '../lib/id'

export type { ID }

export type StatusCategory = 'todo' | 'doing' | 'done' | 'routine'

export interface WorkflowStatus {
  id: ID
  name: string
  category: StatusCategory
  wipLimit?: number
}

export interface Workflow {
  id: ID
  statuses: WorkflowStatus[]
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export interface Project {
  id: ID
  key: string
  name: string
  color: string
  workflowId: ID
  nextNumber: number
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type IssueType = 'task' | 'bug' | 'story' | 'epic'
export type Priority = 'low' | 'medium' | 'high' | 'highest' | 'urgent'

export interface Issue {
  id: ID
  projectId: ID
  number: number
  type: IssueType
  title: string
  description?: string
  statusId: ID
  /** 完了後の再開と繰り返し生成で、定期タスクとしての扱いを引き継ぐ。 */
  isRoutine?: boolean
  priority: Priority
  parentId: ID | null
  labels: string[]
  dueDate: string | null
  estimateMin: number | null
  sprintId: ID | null
  /** 月単位の計画対象。旧データは起動時に日付・期限・作成日から補う。 */
  planningMonth?: string
  /** 移行前の所属を保存し、既存のスプリント情報を失わないようにする。 */
  legacySprintId?: ID | null
  rank: string
  date: string | null
  startMin: number | null
  durationMin: number
  icon: string
  color: string
  reminderOffsetMin: number | null
  recurrenceId: ID | null
  /** 個別に日付を変更しても、元の発生日を再生成しないための識別日。 */
  recurrenceDate?: string
  recurrenceSeriesId?: ID
  assigneeId: ID | null
  calendarAllDay?: boolean
  calendarSource?: string
  calendarReadOnly?: boolean
  calendarSeriesId?: string
  /** 過去の配置を残しつつ、同じ作業の持ち越し先だけを進捗に数える。 */
  carryoverFromId?: ID
  carryoverToId?: ID
  carryoverRootId?: ID
  carryoverSequence?: number
  completedAt: number | null
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly'
export type RecurrenceTemplate = Pick<Issue, 'title' | 'description' | 'type' | 'priority' | 'labels' | 'parentId' | 'dueDate' | 'estimateMin' | 'date' | 'startMin' | 'durationMin' | 'calendarAllDay' | 'reminderOffsetMin' | 'icon' | 'color' | 'isRoutine'>

export interface RecurrenceRule {
  id: ID
  projectId: ID
  frequency: RecurrenceFrequency
  interval: number
  /** JavaScript weekday numbers: Sunday = 0 through Saturday = 6. */
  weekdays?: number[]
  startDate: string
  endDate: string | null
  active: boolean
  template?: RecurrenceTemplate
  effectiveFrom?: string
  excludedDates?: string[]
  /** 分割前後のルールを同じカードにまとめるための系列ID。 */
  seriesId?: ID
  createdAt: number
  updatedAt: number
}

export const ISSUE_TYPES: IssueType[] = ['task', 'bug', 'story', 'epic']
export const PRIORITIES: Priority[] = ['urgent', 'highest', 'high', 'medium', 'low']
export const PRIORITY_LABELS: Record<Priority, string> = {
  urgent: 'urgent', highest: 'highest', high: 'high', medium: 'medium', low: 'low',
}

export type SprintState = 'planned' | 'active' | 'closed'

// テーマは初回描画前に適用する必要があるため localStorage に保存し、ここには含めない
export interface Settings {
  id: 'main'
  dayStartHour: number
  dayEndHour: number
  defaultDuration: number
  weekStartsOn: 0 | 1
  lastBackupAt: number | null
}

export const DEFAULT_SETTINGS: Settings = {
  id: 'main',
  dayStartHour: 6,
  dayEndHour: 24,
  defaultDuration: 30,
  weekStartsOn: 1,
  lastBackupAt: null,
}

export interface SprintSnapshot {
  date: string
  remainingMin: number
  remainingCount: number
  /** Total sprint scope at the time of the snapshot; optional for existing stored snapshots. */
  totalMin?: number
  totalCount?: number
}

export interface MonthlySnapshot {
  id: string
  projectId: ID
  month: string
  date: string
  totalCount: number
  remainingCount: number
}

export interface Sprint {
  id: ID
  projectId: ID
  name: string
  goal?: string
  startDate: string
  endDate: string
  state: SprintState
  snapshots: SprintSnapshot[]
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

/** ボードやバーンダウンの集計に含めない、軽いメモ（「できれば今日やりたい」など）。 */
export interface Memo {
  id: ID
  title: string
  done: boolean
  rank: string
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}
