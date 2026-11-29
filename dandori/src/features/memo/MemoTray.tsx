import { useState, type FormEvent } from 'react'
import { DoneCheckButton } from '../../app/DoneCheckButton'
import { FIELD_CLASS } from '../../app/fields'
import type { Memo } from '../../db/types'
import { useDataStore } from '../../store/data'

interface MemoTrayProps {
  onPromoteToIssue: (memo: Memo) => void
}

export function MemoTray({ onPromoteToIssue }: MemoTrayProps) {
  const memos = useDataStore((s) => s.memos)
  const createMemo = useDataStore((s) => s.createMemo)
  const toggleMemoDone = useDataStore((s) => s.toggleMemoDone)
  const deleteMemo = useDataStore((s) => s.deleteMemo)
  const clearDoneMemos = useDataStore((s) => s.clearDoneMemos)

  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pendingCount = memos.filter((memo) => !memo.done).length
  const doneCount = memos.length - pendingCount

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!draft.trim() || busy) return
    const text = draft
    void run(async () => {
      await createMemo(text)
      setDraft('')
    })
  }

  return (
    <details
      data-no-drag
      className="mx-4 mt-3 shrink-0 rounded-xl border border-border bg-surface-2/60 px-3 text-sm"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 py-2.5 text-xs font-medium text-text">
        <span>メモ置き場</span>
        <span className="text-muted">
          {pendingCount > 0 ? `未完了 ${pendingCount}件` : memos.length > 0 ? `完了 ${doneCount}件` : 'できれば今日やりたいこと'}
        </span>
      </summary>

      <div className="flex flex-col gap-2.5 pb-3 pt-1">
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            type="text"
            aria-label="メモを追加"
            placeholder="できれば今日やりたいことを入力"
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            className={`${FIELD_CLASS} min-w-0 flex-1`}
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            className="min-h-11 shrink-0 rounded-lg bg-accent px-4 text-sm font-semibold text-accent-text disabled:opacity-40"
          >
            追加
          </button>
        </form>

        {error && (
          <p role="alert" className="text-xs text-red-500">
            {error}
          </p>
        )}

        {memos.length === 0 ? (
          <p className="py-1 text-xs text-muted">
            いつやってもいいけど、できれば今日やりたいことを気軽に置いておけます。ボードの件数には含まれません。
          </p>
        ) : (
          <>
            <ul aria-label="メモ一覧" className="flex max-h-52 flex-col gap-1 overflow-y-auto">
              {memos.map((memo) => (
                <li
                  key={memo.id}
                  className="flex min-h-11 items-center gap-1 rounded-lg bg-surface px-1 py-0.5"
                >
                  <DoneCheckButton done={memo.done} onToggle={() => void run(() => toggleMemoDone(memo.id))} />
                  <span
                    className={`min-w-0 flex-1 break-words text-sm ${
                      memo.done ? 'text-muted line-through' : 'text-text'
                    }`}
                  >
                    {memo.title}
                  </span>
                  {!memo.done && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onPromoteToIssue(memo)}
                      className="min-h-11 shrink-0 rounded-lg px-2 text-xs font-medium text-accent"
                    >
                      予定へ
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`${memo.title}を削除`}
                    onClick={() => void run(() => deleteMemo(memo.id))}
                    className="min-h-11 shrink-0 rounded-lg px-2 text-xs text-muted"
                  >
                    削除
                  </button>
                </li>
              ))}
            </ul>
            {doneCount > 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => clearDoneMemos())}
                  className="min-h-11 rounded-lg px-2 text-xs text-muted underline-offset-2 hover:underline"
                >
                  完了済みを整理（{doneCount}件）
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </details>
  )
}
