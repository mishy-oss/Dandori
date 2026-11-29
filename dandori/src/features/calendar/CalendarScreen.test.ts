// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { useDataStore } from '../../store/data'
import { DomView, seedUi, task } from '../../test/dom'
import { CalendarScreen } from './CalendarScreen'

describe('CalendarScreen', () => {
  let view: DomView | null = null

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  })

  afterEach(async () => {
    if (view) await view.dispose()
    view = null
    useDataStore.setState(useDataStore.getInitialState(), true)
    vi.unstubAllGlobals()
  })

  it('displays events in month cells, switches selected day, and opens timeline for that date', async () => {
    seedUi()
    const selectMonth = vi.fn(async (next: string) => {
      useDataStore.setState({ selectedMonth: next })
    })
    const toggleIssueDone = vi.fn(async () => undefined)
    useDataStore.setState({
      selectedMonth: '2027-01',
      selectMonth,
      toggleIssueDone,
      issues: [
        task('a', { title: '交通費申請', date: '2027-01-10', startMin: null, calendarAllDay: true }),
        task('b', { title: '朝会', date: '2027-01-10', startMin: 9 * 60, durationMin: 30 }),
        task('c', { title: 'レビュー', date: '2027-01-10', startMin: 14 * 60, durationMin: 60 }),
        task('d', { title: '定例会議', date: '2027-01-15', startMin: 11 * 60, durationMin: 60 }),
      ],
    })

    let selected = '2027-01-10'
    const opened: string[] = []
    view = new DomView()
    const renderScreen = () =>
      view!.render(
        createElement(CalendarScreen, {
          selectedDate: selected,
          onSelectDate: (date: string) => {
            selected = date
          },
          onOpenTimeline: (date: string) => {
            opened.push(date)
          },
        }),
      )

    await renderScreen()

    // 1月10日は3件あるため、セル内に2件と +1 が表示される。
    const jan10 = view.get<HTMLButtonElement>('button[aria-label="1月10日(日) 予定3件"]')
    expect(jan10.textContent).toContain('交通費申請')
    expect(jan10.textContent).toContain('朝会')
    expect(jan10.textContent).toContain('+1')

    // 選択日の詳細欄には全3件が表示される。
    const detail = view.get('section[aria-label="1月10日 (日)の予定"]')
    expect(detail.textContent).toContain('3件')
    expect(detail.textContent).toContain('終日')
    expect(detail.textContent).toContain('09:00–09:30')
    expect(detail.textContent).toContain('レビュー')

    // 1月15日を選ぶと選択日が切り替わり、予定タブへ移動できる。
    await view.click(view.get<HTMLButtonElement>('button[aria-label="1月15日(金) 予定1件"]'))
    await renderScreen()
    expect(selected).toBe('2027-01-15')
    expect(view.get('section[aria-label="1月15日 (金)の予定"]').textContent).toContain('定例会議')

    await view.click(view.button('予定タブで開く'))
    expect(opened).toEqual(['2027-01-15'])
  })

  it('shows empty state when selected day has no scheduled events', async () => {
    seedUi()
    useDataStore.setState({ selectedMonth: '2027-01', issues: [] })

    view = new DomView()
    await view.render(createElement(CalendarScreen, { selectedDate: '2027-01-12' }))

    expect(view.container.textContent).toContain('この日の予定はありません。右下の＋から作成できます。')
  })
})
