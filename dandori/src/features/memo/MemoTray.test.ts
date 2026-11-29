// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { Memo } from '../../db/types'
import { useDataStore } from '../../store/data'
import { DomView, seedUi } from '../../test/dom'
import { MemoTray } from './MemoTray'

describe('MemoTray', () => {
  let view: DomView | null = null

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    seedUi()
  })

  afterEach(async () => {
    if (view) await view.dispose()
    view = null
    useDataStore.setState(useDataStore.getInitialState(), true)
    vi.unstubAllGlobals()
  })

  it('adds, toggles, deletes, clears done memos, and promotes a memo to an issue', async () => {
    const createMemo = vi.fn(async (title: string): Promise<Memo> => {
      const next: Memo = { id: 'm-new', title, done: false, rank: 'a2', createdAt: 1, updatedAt: 1, deletedAt: null }
      useDataStore.setState({ memos: [...useDataStore.getState().memos, next] })
      return next
    })
    const toggleMemoDone = vi.fn(async (id: string) => {
      useDataStore.setState({
        memos: useDataStore.getState().memos.map((m) => (m.id === id ? { ...m, done: !m.done } : m)),
      })
    })
    const deleteMemo = vi.fn(async (id: string) => {
      useDataStore.setState({ memos: useDataStore.getState().memos.filter((m) => m.id !== id) })
    })
    const clearDoneMemos = vi.fn(async () => {
      useDataStore.setState({ memos: useDataStore.getState().memos.filter((m) => !m.done) })
    })
    const existing: Memo = { id: 'm-1', title: '洗剤を買う', done: false, rank: 'a0', createdAt: 1, updatedAt: 1, deletedAt: null }
    useDataStore.setState({
      memos: [existing],
      createMemo,
      toggleMemoDone,
      deleteMemo,
      clearDoneMemos,
    })

    const promoted: Memo[] = []
    view = new DomView()
    await view.render(createElement(MemoTray, { onPromoteToIssue: (memo: Memo) => promoted.push(memo) }))

    expect(view.container.textContent).toContain('未完了 1件')

    await view.input(view.get<HTMLInputElement>('input[aria-label="メモを追加"]'), '切手を買う')
    await view.submit()
    expect(createMemo).toHaveBeenCalledWith('切手を買う')
    expect(view.container.textContent).toContain('切手を買う')

    await view.click(view.get<HTMLButtonElement>('button[aria-label="完了にする"]'))
    expect(toggleMemoDone).toHaveBeenCalledWith('m-1')
    expect(view.container.textContent).toContain('完了済みを整理（1件）')

    await view.click(view.button('完了済みを整理（1件）'))
    expect(clearDoneMemos).toHaveBeenCalled()

    await view.click(view.button('予定へ'))
    expect(promoted.map((m) => m.title)).toEqual(['切手を買う'])

    await view.click(view.get<HTMLButtonElement>('button[aria-label="切手を買うを削除"]'))
    expect(deleteMemo).toHaveBeenCalledWith('m-new')
  })
})
