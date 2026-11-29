import { useEffect, useState } from 'react'
import { accountApi, useAccountStore } from '../account/accountStore'
import { buildScriptableWidgetCode } from './scriptableTemplate'

interface WidgetTokenStatus {
  active: boolean
  createdAt: number | null
}

export function WidgetSettingsSection() {
  const enabled = useAccountStore((s) => s.enabled)
  const authenticated = useAccountStore((s) => s.authenticated)
  const [status, setStatus] = useState<WidgetTokenStatus>({ active: false, createdAt: null })
  const [loadedAuth, setLoadedAuth] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issuedToken, setIssuedToken] = useState<string | null>(null)
  const [weekStartsOn, setWeekStartsOn] = useState<0 | 1>(0)
  const [copied, setCopied] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!authenticated) return
    let cancelled = false
    void accountApi<WidgetTokenStatus>('/api/account/widget-token')
      .then((result) => {
        if (!cancelled) setStatus(result)
      })
      .catch(() => {
        if (!cancelled) setStatus({ active: false, createdAt: null })
      })
      .finally(() => {
        if (!cancelled) setLoadedAuth(true)
      })
    return () => {
      cancelled = true
    }
  }, [authenticated])

  const effectiveStatus = authenticated ? status : { active: false, createdAt: null }
  const effectiveToken = authenticated ? issuedToken : null
  const loading = authenticated && !loadedAuth

  async function issueToken() {
    setBusy(true)
    setError(null)
    setMessage(null)
    setCopied(false)
    try {
      const result = await accountApi<{ token: string; createdAt: number }>('/api/account/widget-token', {
        method: 'POST',
      })
      setIssuedToken(result.token)
      setStatus({ active: true, createdAt: result.createdAt })
      setMessage('ウィジェット用コードを発行しました。「コードをコピー」を押して Scriptable に貼り付けてください。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function revokeToken() {
    setBusy(true)
    setError(null)
    setMessage(null)
    setCopied(false)
    try {
      await accountApi<{ revoked: boolean }>('/api/account/widget-token', { method: 'DELETE' })
      setIssuedToken(null)
      setStatus({ active: false, createdAt: null })
      setMessage('ウィジェット用コードを無効化しました。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const scriptCode = effectiveToken
    ? buildScriptableWidgetCode({
        appOrigin: typeof location !== 'undefined' ? location.origin : '',
        token: effectiveToken,
        weekStartsOn,
      })
    : null

  async function copyScript() {
    if (!scriptCode) return
    try {
      await navigator.clipboard.writeText(scriptCode)
      setCopied(true)
      setError(null)
    } catch {
      setError('コピーできませんでした。下のコード欄を長押ししてコピーしてください。')
    }
  }

  return (
    <section aria-labelledby="widget-settings-heading" className="rounded-xl border border-border bg-surface p-4">
      <h2 id="widget-settings-heading" className="mb-3 text-sm font-semibold text-muted">
        iPhone ウィジェット（Scriptable）
      </h2>
      <p className="mb-3 text-sm text-muted">
        無料アプリ「Scriptable」を使い、今週から4週間分のカレンダーを iPhone のホーム画面に表示できます。予定の読み取り専用です。
      </p>

      {enabled === false || !authenticated ? (
        <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">
          ウィジェットはクラウド同期済みの予定を読み込みます。先に上の「Googleアカウントと同期」からログインしてください。
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-muted">
            状態：
            {loading
              ? '確認中…'
              : effectiveStatus.active
                ? `発行済み（${effectiveStatus.createdAt ? new Date(effectiveStatus.createdAt).toLocaleString('ja-JP') : '日時不明'}）`
                : '未発行'}
          </p>

          <div role="radiogroup" aria-label="ウィジェットの週の開始曜日" className="grid grid-cols-2 gap-2">
            {([
              { value: 0, label: '日曜始まり' },
              { value: 1, label: '月曜始まり' },
            ] as const).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={weekStartsOn === option.value}
                onClick={() => {
                  setWeekStartsOn(option.value)
                  setCopied(false)
                }}
                className={`min-h-11 rounded-lg border text-sm font-medium ${
                  weekStartsOn === option.value
                    ? 'border-accent bg-accent text-accent-text'
                    : 'border-border bg-surface-2'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void issueToken()}
              className="min-h-11 rounded-lg bg-accent px-4 text-sm font-semibold text-accent-text disabled:opacity-40"
            >
              {busy ? '処理中…' : effectiveStatus.active ? 'コードを再発行' : 'ウィジェット用コードを発行'}
            </button>
            {effectiveStatus.active && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void revokeToken()}
                className="min-h-11 rounded-lg border border-red-500 px-3 text-sm text-red-500 disabled:opacity-40"
              >
                無効化
              </button>
            )}
          </div>

          {effectiveStatus.active && !effectiveToken && (
            <p className="text-xs text-muted">
              安全のため、発行済みの合言葉は画面を閉じると再表示されません。もう一度コピーしたい場合は「コードを再発行」を押してください（以前のコードは自動で無効になります）。
            </p>
          )}

          {scriptCode && (
            <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-text">Scriptable 用コード</span>
                <button
                  type="button"
                  onClick={() => void copyScript()}
                  className="min-h-11 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-text"
                >
                  {copied ? 'コピーしました' : 'コードをコピー'}
                </button>
              </div>
              <textarea
                readOnly
                aria-label="Scriptable 用コード"
                value={scriptCode}
                rows={6}
                onFocus={(event) => event.currentTarget.select()}
                className="w-full rounded-lg border border-border bg-surface p-2 font-mono text-xs text-text"
              />
              <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
                <li>App Store で「Scriptable」をインストールして開きます。</li>
                <li>右上の「＋」を押し、上の「コードをコピー」した内容を貼り付けて名前を「Dandori」にします。</li>
                <li>iPhone のホーム画面を長押し → 左上の「＋」→「Scriptable」の大きいサイズ（Large）を追加し、ウィジェットを長押し →「ウィジェットを編集」で Script に「Dandori」を選びます。</li>
              </ol>
            </div>
          )}

          {message && (
            <p role="status" className="text-xs text-muted">
              {message}
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs text-red-500">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
