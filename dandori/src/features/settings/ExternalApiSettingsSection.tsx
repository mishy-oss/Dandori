import { useEffect, useState, type FormEvent } from 'react'
import { FIELD_CLASS } from '../../app/fields'
import { accountApi, useAccountStore } from '../account/accountStore'

type ExternalApiScope = 'read' | 'write'
type ScopePreset = 'read' | 'read_write'

interface ExternalTokenSummary {
  id: string
  name: string
  scopes: ExternalApiScope[]
  createdAt: number
}

interface IssuedExternalToken extends ExternalTokenSummary {
  token: string
}

const SCOPE_OPTIONS: { value: ScopePreset; label: string; scopes: ExternalApiScope[] }[] = [
  { value: 'read', label: '読み取り専用', scopes: ['read'] },
  { value: 'read_write', label: '読み取り・操作', scopes: ['read', 'write'] },
]

function formatScopes(scopes: ExternalApiScope[]): string {
  return scopes.includes('write') ? '読み取り・操作' : '読み取り専用'
}

export function ExternalApiSettingsSection() {
  const enabled = useAccountStore((s) => s.enabled)
  const authenticated = useAccountStore((s) => s.authenticated)
  const [tokens, setTokens] = useState<ExternalTokenSummary[]>([])
  const [loadedAuth, setLoadedAuth] = useState(false)
  const [name, setName] = useState('')
  const [scopePreset, setScopePreset] = useState<ScopePreset>('read')
  const [busy, setBusy] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [issued, setIssued] = useState<IssuedExternalToken | null>(null)
  const [copied, setCopied] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!authenticated) return
    let cancelled = false
    void accountApi<{ tokens: ExternalTokenSummary[] }>('/api/account/external-tokens')
      .then((result) => {
        if (!cancelled) setTokens(result.tokens)
      })
      .catch((cause) => {
        if (!cancelled) {
          setTokens([])
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (!cancelled) setLoadedAuth(true)
      })
    return () => {
      cancelled = true
    }
  }, [authenticated])

  const effectiveTokens = authenticated ? tokens : []
  const effectiveIssued = authenticated ? issued : null
  const loading = authenticated && !loadedAuth
  const origin = typeof location !== 'undefined' ? location.origin : ''
  const overviewUrl = `${origin}/api/external/overview`
  const taskPatchUrl = `${origin}/api/external/tasks/{id}`

  async function issueToken(event: FormEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setError('トークン名を入力してください（例：Muse 朝のボード）')
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    setCopied(false)
    try {
      const selectedScopes = SCOPE_OPTIONS.find((option) => option.value === scopePreset)?.scopes ?? ['read']
      const result = await accountApi<IssuedExternalToken>('/api/account/external-tokens', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed, scopes: selectedScopes }),
      })
      setIssued(result)
      setTokens((prev) => [{ id: result.id, name: result.name, scopes: result.scopes, createdAt: result.createdAt }, ...prev])
      setName('')
      setMessage('外部連携トークンを発行しました。下のトークンは画面を閉じると再表示されません。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function revokeToken(target: ExternalTokenSummary) {
    setRevokingId(target.id)
    setError(null)
    setMessage(null)
    try {
      await accountApi<{ revoked: boolean; id: string }>(`/api/account/external-tokens/${target.id}`, {
        method: 'DELETE',
      })
      setTokens((prev) => prev.filter((item) => item.id !== target.id))
      setIssued((prev) => (prev?.id === target.id ? null : prev))
      setMessage(`「${target.name}」を失効しました。`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRevokingId(null)
    }
  }

  async function copyToken() {
    if (!effectiveIssued) return
    try {
      await navigator.clipboard.writeText(effectiveIssued.token)
      setCopied(true)
      setError(null)
    } catch {
      setError('コピーできませんでした。下のトークン欄を長押ししてコピーしてください。')
    }
  }

  return (
    <section aria-labelledby="external-api-settings-heading" className="rounded-xl border border-border bg-surface p-4">
      <h2 id="external-api-settings-heading" className="mb-3 text-sm font-semibold text-muted">
        外部連携 API
      </h2>
      <p className="mb-3 text-sm text-muted">
        Muse などの外部ツールから、あなたの予定・未配置タスク・持ち越し候補を JSON 形式で安全に読み取り・操作するための個人用トークンを発行・失効できます。
      </p>

      {enabled === false || !authenticated ? (
        <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">
          外部連携 API はクラウド同期済みの予定を利用します。先に上の「Googleアカウントと同期」からログインしてください。
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <form onSubmit={(event) => void issueToken(event)} className="flex flex-col gap-2">
            <label htmlFor="external-token-name" className="text-xs font-medium text-muted">
              新しいトークンの名前
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="external-token-name"
                type="text"
                maxLength={60}
                value={name}
                disabled={busy}
                placeholder="例：Muse 朝のボード"
                onChange={(event) => setName(event.target.value)}
                className={`${FIELD_CLASS} min-w-44 flex-1`}
              />
              <button
                type="submit"
                disabled={busy || !name.trim()}
                className="min-h-11 shrink-0 rounded-lg bg-accent px-4 text-sm font-semibold text-accent-text disabled:opacity-40"
              >
                {busy ? '発行中…' : 'トークンを発行'}
              </button>
            </div>
            <div role="radiogroup" aria-label="外部連携トークンの権限範囲" className="grid grid-cols-2 gap-2">
              {SCOPE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={scopePreset === option.value}
                  disabled={busy}
                  onClick={() => setScopePreset(option.value)}
                  className={`min-h-11 rounded-lg border text-sm font-medium ${
                    scopePreset === option.value
                      ? 'border-accent bg-accent text-accent-text'
                      : 'border-border bg-surface-2'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted">
              {scopePreset === 'read_write'
                ? '読み取りに加え、タスクの完了・配置・日時変更・未配置への差し戻しを許可します（削除や繰り返しルールの編集はできません）。'
                : '予定・未配置タスク・持ち越し候補の読み取りのみ許可します。サーバーには変換後のハッシュのみ保存します。'}
            </p>
          </form>

          {effectiveIssued && (
            <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-text">
                  発行したトークン（{effectiveIssued.name}・{formatScopes(effectiveIssued.scopes)}）
                </span>
                <button
                  type="button"
                  onClick={() => void copyToken()}
                  className="min-h-11 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-text"
                >
                  {copied ? 'コピーしました' : 'トークンをコピー'}
                </button>
              </div>
              <input
                type="text"
                readOnly
                aria-label="発行した外部連携トークン"
                value={effectiveIssued.token}
                onFocus={(event) => event.currentTarget.select()}
                className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 font-mono text-base text-text"
              />
              <p className="text-xs text-muted">
                安全のため、このトークンは画面を閉じると再表示されません。URL には含めず、Authorization ヘッダー（Bearer）で送信してください。
              </p>
              <p className="break-all font-mono text-xs text-muted">
                GET {overviewUrl}
              </p>
              {effectiveIssued.scopes.includes('write') && (
                <p className="break-all font-mono text-xs text-muted">
                  PATCH {taskPatchUrl}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold text-muted">発行済みトークン</h3>
            {loading ? (
              <p className="text-xs text-muted">確認中…</p>
            ) : effectiveTokens.length === 0 ? (
              <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">
                発行済みのトークンはありません。
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {effectiveTokens.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">{item.name}</p>
                      <p className="text-xs text-muted">
                        {formatScopes(item.scopes)} ・ {new Date(item.createdAt).toLocaleString('ja-JP')}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={revokingId !== null}
                      aria-label={`${item.name} を失効`}
                      onClick={() => void revokeToken(item)}
                      className="min-h-11 shrink-0 rounded-lg border border-red-500 px-3 text-sm text-red-500 disabled:opacity-40"
                    >
                      {revokingId === item.id ? '処理中…' : '失効'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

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
