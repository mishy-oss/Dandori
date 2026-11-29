import { format, getDay, parseISO } from 'date-fns'
import { ja } from 'date-fns/locale/ja'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { DoneCheckButton } from '../../app/DoneCheckButton'
import type { Issue } from '../../db/types'
import { todayStr } from '../../lib/date'
import { currentMonth } from '../../lib/month'
import { selectCurrentProject, useDataStore } from '../../store/data'
import { IssueEditor } from '../issue-editor/IssueEditor'
import { MonthNavigator } from '../monthly/MonthNavigator'
import { taskAppearance } from '../timeline/taskAppearance'
import { formatMin } from '../timeline/timelineLogic'
import { calendarMonthDays, groupCalendarEventsByDate, weekdayHeaders } from './calendarLogic'

type EditorState = { issue: Issue } | { create: { date: string } } | null

interface CalendarScreenProps {
  selectedDate?: string
  onSelectDate?: (date: string) => void
  onOpenTimeline?: (date: string) => void
}

const MAX_CELL_EVENTS = 2

function dayTextClass(dayOfWeek: number, inMonth: boolean): string {
  if (dayOfWeek === 0) return inMonth ? 'text-red-500' : 'text-red-500/45'
  if (dayOfWeek === 6) return inMonth ? 'text-blue-500' : 'text-blue-500/45'
  return inMonth ? 'text-text' : 'text-muted/55'
}

export function CalendarScreen({ selectedDate, onSelectDate, onOpenTimeline }: CalendarScreenProps) {
  const project = useDataStore(selectCurrentProject)
  const workflow = useDataStore((s) => (project ? s.workflows[project.workflowId] : undefined))
  const issues = useDataStore((s) => s.issues)
  const settings = useDataStore((s) => s.settings)
  const month = useDataStore((s) => s.selectedMonth)
  const selectMonth = useDataStore((s) => s.selectMonth)
  const ready = useDataStore((s) => s.ready)
  const toggleIssueDone = useDataStore((s) => s.toggleIssueDone)

  const today = todayStr()
  const [localDate, setLocalDate] = useState(today)
  const activeDate = selectedDate ?? localDate
  const setActiveDate = onSelectDate ?? setLocalDate
  const [editor, setEditor] = useState<EditorState>(null)
  const [error, setError] = useState<string | null>(null)
  const initializedRef = useRef(false)

  // 初回表示時は選択日に合わせて月を揃え、以降は月ナビゲーターの変更に選択日を追従させる。
  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true
      const dateMonth = activeDate.slice(0, 7)
      if (dateMonth !== month) {
        void selectMonth(dateMonth).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
      }
      return
    }
    if (activeDate.slice(0, 7) !== month) {
      setActiveDate(month === currentMonth() ? today : `${month}-01`)
    }
  }, [month, activeDate, selectMonth, setActiveDate, today])

  const doneIds = useMemo(
    () => new Set((workflow?.statuses ?? []).filter((s) => s.category === 'done').map((s) => s.id)),
    [workflow],
  )
  const headers = useMemo(() => weekdayHeaders(settings.weekStartsOn), [settings.weekStartsOn])
  const days = useMemo(() => calendarMonthDays(month, settings.weekStartsOn), [month, settings.weekStartsOn])
  const eventsByDate = useMemo(() => groupCalendarEventsByDate(issues), [issues])
  const dayEvents = eventsByDate.get(activeDate) ?? []

  function handleSelectDay(date: string) {
    setActiveDate(date)
    const targetMonth = date.slice(0, 7)
    if (targetMonth !== month) {
      void selectMonth(targetMonth).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
    }
  }

  async function handleToggleDone(issue: Issue) {
    if (issue.carryoverToId) return
    try {
      setError(null)
      await toggleIssueDone(issue.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  if (!ready || !project) return null

  const activeDateLabel = format(parseISO(activeDate), 'M月d日 (E)', { locale: ja })

  return (
    <section className="flex min-h-full flex-col gap-4 p-4">
      <h1 className="text-2xl font-bold">カレンダー</h1>

      <MonthNavigator />

      {error && (
        <p role="alert" className="rounded-lg border border-red-500 p-3 text-sm text-red-500">
          {error}
        </p>
      )}

      <div className="rounded-2xl border border-border bg-surface p-2">
        <div aria-hidden className="mb-1 grid grid-cols-7 text-center text-xs font-medium">
          {headers.map((header) => (
            <div
              key={header.day}
              className={`py-1 ${
                header.day === 0 ? 'text-red-500' : header.day === 6 ? 'text-blue-500' : 'text-muted'
              }`}
            >
              {header.label}
            </div>
          ))}
        </div>

        <div role="group" aria-label="月間カレンダー" className="grid grid-cols-7 gap-1">
          {days.map((date) => {
            const parsed = parseISO(date)
            const inMonth = date.slice(0, 7) === month
            const isToday = date === today
            const isSelected = date === activeDate
            const list = eventsByDate.get(date) ?? []
            const visible = list.slice(0, MAX_CELL_EVENTS)
            const extra = list.length - visible.length
            const dayOfWeek = getDay(parsed)
            const ariaLabel = `${format(parsed, 'M月d日(E)', { locale: ja })}${list.length > 0 ? ` 予定${list.length}件` : ''}`

            return (
              <button
                key={date}
                type="button"
                aria-label={ariaLabel}
                aria-pressed={isSelected}
                onClick={() => handleSelectDay(date)}
                className={`flex min-h-16 min-w-0 flex-col items-stretch gap-1 rounded-xl p-1 text-left transition-colors ${
                  isSelected
                    ? 'bg-surface-2 ring-2 ring-accent'
                    : isToday
                      ? 'bg-surface-2'
                      : 'hover:bg-surface-2/60'
                }`}
              >
                <span
                  className={`self-center text-xs font-semibold tabular-nums ${
                    isToday ? 'rounded-full bg-accent px-1.5 py-0.5 text-accent-text' : dayTextClass(dayOfWeek, inMonth)
                  }`}
                >
                  {format(parsed, 'd')}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  {visible.map((issue) => {
                    const { color } = taskAppearance(issue)
                    const done = doneIds.has(issue.statusId)
                    return (
                      <span
                        key={issue.id}
                        className={`block truncate rounded px-1 py-0.5 text-xs leading-none ${done ? 'line-through opacity-50' : ''}`}
                        style={{
                          '--task-color': color,
                          background: 'color-mix(in srgb, var(--task-color) 16%, var(--surface))',
                          borderLeft: '2px solid var(--task-color)',
                        } as CSSProperties}
                      >
                        {issue.title}
                      </span>
                    )
                  })}
                  {extra > 0 && (
                    <span className="truncate px-1 text-xs leading-none text-muted">
                      +{extra}
                    </span>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <section aria-label={`${activeDateLabel}の予定`} className="rounded-2xl border border-border bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-base font-semibold">{activeDateLabel}</h2>
            <span className="text-xs text-muted">{dayEvents.length}件</span>
          </div>
          {onOpenTimeline && (
            <button
              type="button"
              onClick={() => onOpenTimeline(activeDate)}
              className="min-h-11 rounded-full border border-border bg-surface-2 px-3 text-xs font-medium text-accent"
            >
              予定タブで開く
            </button>
          )}
        </div>

        {dayEvents.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted">
            この日の予定はありません。右下の＋から作成できます。
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {dayEvents.map((issue) => {
              const { color } = taskAppearance(issue)
              const done = doneIds.has(issue.statusId)
              const timeText = issue.calendarAllDay
                ? '終日'
                : `${formatMin(issue.startMin!)}–${formatMin(issue.startMin! + issue.durationMin)}`
              return (
                <li key={issue.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setEditor({ issue })}
                    onKeyDown={(event) => {
                      if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault()
                        setEditor({ issue })
                      }
                    }}
                    className={`flex min-h-14 items-center gap-2 rounded-xl px-2 py-2 text-left ${done ? 'opacity-55' : ''}`}
                    style={{
                      '--task-color': color,
                      background: 'color-mix(in srgb, var(--task-color) 12%, var(--surface))',
                      borderLeft: '3px solid var(--task-color)',
                    } as CSSProperties}
                  >
                    {!issue.carryoverToId && (
                      <DoneCheckButton done={done} onToggle={() => void handleToggleDone(issue)} />
                    )}
                    <div className="min-w-0 flex-1 py-1">
                      <p className="text-xs tabular-nums text-muted">{timeText}</p>
                      <p className={`truncate text-sm font-semibold ${done ? 'line-through' : ''}`}>
                        {issue.recurrenceId && '↻ '}
                        {issue.title}
                      </p>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <button
        type="button"
        aria-label="Issueを作成"
        onClick={() => setEditor({ create: { date: activeDate } })}
        className="app-fab"
      >
        +
      </button>

      {editor && (
        <IssueEditor
          key={'issue' in editor ? editor.issue.id : `calendar-new-${editor.create.date}`}
          issue={'issue' in editor ? editor.issue : null}
          defaultPlanningMonth={activeDate.slice(0, 7)}
          initialSchedule={'create' in editor ? { date: editor.create.date, startMin: null } : undefined}
          onClose={() => setEditor(null)}
        />
      )}
    </section>
  )
}
