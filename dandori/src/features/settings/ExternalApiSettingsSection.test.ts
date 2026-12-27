// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { useAccountStore } from '../account/accountStore'
import { DomView } from '../../test/dom'
import { ExternalApiSettingsSection } from './ExternalApiSettingsSection'

describe('ExternalApiSettingsSection', () => {
  let view: DomView | null = null

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    useAccountStore.setState({
      ...useAccountStore.getInitialState(),
      enabled: true,
      authenticated: false,
    }, true)
  })

  afterEach(async () => {
    if (view) await view.dispose()
    view = null
    useAccountStore.setState(useAccountStore.getInitialState(), true)
    vi.unstubAllGlobals()
  })

  it('asks the user to sign in when Google sync is not active', async () => {
    view = new DomView()
    await view.render(createElement(ExternalApiSettingsSection))
    expect(view.container.textContent).toContain('先に上の「Googleアカウントと同期」からログインしてください')
  })

  it('lists, issues, displays once, and revokes external API tokens', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/account/external-tokens' && (!init?.method || init.method === 'GET')) {
        return Response.json({ tokens: [] })
      }
      if (url === '/api/account/external-tokens' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string; scopes: string[] }
        return Response.json({
          id: 'tok-1',
          name: body.name,
          scopes: body.scopes,
          createdAt: 1_700_000_000_000,
          token: `dandori_pat_${'B'.repeat(43)}`,
        })
      }
      if (url === '/api/account/external-tokens/tok-1' && init?.method === 'DELETE') {
        return Response.json({ revoked: true, id: 'tok-1' })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    useAccountStore.setState({
      ...useAccountStore.getInitialState(),
      enabled: true,
      authenticated: true,
      user: { id: 'alice', email: 'alice@example.com', name: 'Alice' },
    }, true)

    view = new DomView()
    await view.render(createElement(ExternalApiSettingsSection))
    expect(view.container.textContent).toContain('発行済みのトークンはありません')

    const nameInput = view.get<HTMLInputElement>('#external-token-name')
    await view.input(nameInput, 'Muse 朝のボード')
    await view.click(view.button('読み取り・操作'))
    await view.submit()

    const tokenInput = view.get<HTMLInputElement>('input[aria-label="発行した外部連携トークン"]')
    expect(tokenInput.value).toBe(`dandori_pat_${'B'.repeat(43)}`)
    expect(view.container.textContent).toContain('Muse 朝のボード')
    expect(view.container.textContent).toContain('読み取り・操作')
    expect(view.container.textContent).toContain('/api/external/tasks/{id}')

    await view.click(view.get<HTMLButtonElement>('button[aria-label="Muse 朝のボード を失効"]'))
    expect(view.container.querySelector('input[aria-label="発行した外部連携トークン"]')).toBeNull()
    expect(view.container.textContent).toContain('「Muse 朝のボード」を失効しました')
    expect(view.container.textContent).toContain('発行済みのトークンはありません')
  })
})
