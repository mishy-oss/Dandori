// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { useAccountStore } from '../account/accountStore'
import { DomView } from '../../test/dom'
import { WidgetSettingsSection } from './WidgetSettingsSection'

describe('WidgetSettingsSection', () => {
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
    await view.render(createElement(WidgetSettingsSection))
    expect(view.container.textContent).toContain('先に上の「Googleアカウントと同期」からログインしてください')
  })

  it('issues a widget token, builds Scriptable code, switches week start day, and revokes', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/account/widget-token' && (!init?.method || init.method === 'GET')) {
        return Response.json({ active: false, createdAt: null })
      }
      if (url === '/api/account/widget-token' && init?.method === 'POST') {
        return Response.json({ token: 'A'.repeat(43), createdAt: 1_700_000_000_000 })
      }
      if (url === '/api/account/widget-token' && init?.method === 'DELETE') {
        return Response.json({ revoked: true })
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
    await view.render(createElement(WidgetSettingsSection))
    await view.click(view.button('ウィジェット用コードを発行'))

    const textarea = view.get<HTMLTextAreaElement>('textarea[aria-label="Scriptable 用コード"]')
    expect(textarea.value).toContain(`const WIDGET_TOKEN = "${'A'.repeat(43)}"`)
    expect(textarea.value).toContain('const WEEK_STARTS_ON = 0')

    await view.click(view.button('月曜始まり'))
    expect(textarea.value).toContain('const WEEK_STARTS_ON = 1')

    await view.click(view.button('無効化'))
    expect(view.container.querySelector('textarea[aria-label="Scriptable 用コード"]')).toBeNull()
    expect(view.container.textContent).toContain('ウィジェット用コードを無効化しました')
  })
})
