export interface ScriptableTemplateOptions {
  appOrigin: string
  token: string
  weekStartsOn: 0 | 1
}

export function buildScriptableWidgetCode({ appOrigin, token, weekStartsOn }: ScriptableTemplateOptions): string {
  const origin = appOrigin.replace(/\/+$/, '')
  return `// Dandori 4週間カレンダーウィジェット (Scriptable)
const APP_URL = ${JSON.stringify(origin)}
const WIDGET_TOKEN = ${JSON.stringify(token)}
const WEEK_STARTS_ON = ${weekStartsOn} // 0: 日曜始まり / 1: 月曜始まり

const CACHE_FILE = 'dandori-widget-calendar.json'
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

function todayDateString() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return \`\${y}-\${m}-\${day}\`
}

function dayOfWeek(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(y, m - 1, d).getDay()
}

function parseHexColor(hex, fallback = '#6f94af') {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : fallback
}

async function fetchCalendar() {
  const fm = FileManager.local()
  const cachePath = fm.joinPath(fm.cacheDirectory(), CACHE_FILE)
  const url = \`\${APP_URL}/api/widget/calendar?date=\${todayDateString()}&weekStartsOn=\${WEEK_STARTS_ON}\`
  try {
    const req = new Request(url)
    req.timeoutInterval = 15
    req.headers = { Authorization: \`Bearer \${WIDGET_TOKEN}\` }
    const data = await req.loadJSON()
    if (data && Array.isArray(data.days)) {
      fm.writeString(cachePath, JSON.stringify(data))
      return { data, offline: false, error: null }
    }
    const msg = (data && data.error) ? data.error : '予定を取得できませんでした'
    return { data: null, offline: false, error: msg }
  } catch (err) {
    if (fm.fileExists(cachePath)) {
      try {
        return { data: JSON.parse(fm.readString(cachePath)), offline: true, error: null }
      } catch {}
    }
    return { data: null, offline: true, error: 'オフラインのため予定を取得できませんでした' }
  }
}

function drawColorBar(hex) {
  const ctx = new DrawContext()
  ctx.size = new Size(6, 22)
  ctx.opaque = false
  ctx.respectScreenScale = true
  ctx.setFillColor(new Color(hex))
  const path = new Path()
  path.addRoundedRect(new Rect(0, 0, 6, 22), 3, 3)
  ctx.addPath(path)
  ctx.fillPath()
  return ctx.getImage()
}

function buildWidget(result) {
  const widget = new ListWidget()
  widget.url = APP_URL
  widget.backgroundColor = Color.dynamic(new Color('#ffffff'), new Color('#1e293b'))
  widget.setPadding(12, 10, 10, 10)

  const textColor = Color.dynamic(new Color('#24232a'), new Color('#f1f5f9'))
  const mutedColor = Color.dynamic(new Color('#8a8791'), new Color('#94a3b8'))
  const sunColor = Color.dynamic(new Color('#d9534f'), new Color('#f87171'))
  const satColor = Color.dynamic(new Color('#3b6fd8'), new Color('#60a5fa'))
  const todayBg = Color.dynamic(new Color('#f2f2f7'), new Color('#334155'))

  if (!result.data) {
    const title = widget.addText('Dandori')
    title.font = Font.boldSystemFont(16)
    title.textColor = textColor
    widget.addSpacer(6)
    const msg = widget.addText(result.error || '設定画面でコードを確認してください')
    msg.font = Font.systemFont(12)
    msg.textColor = mutedColor
    return widget
  }

  const { data, offline } = result
  const [year, month] = data.today.split('-').map(Number)
  const headerRow = widget.addStack()
  headerRow.layoutHorizontally()
  headerRow.centerAlignContent()
  const headerText = headerRow.addText(\`\${year}年\${month}月\`)
  headerText.font = Font.boldSystemFont(20)
  headerText.textColor = textColor
  if (offline) {
    headerRow.addSpacer()
    const badge = headerRow.addText('キャッシュ表示')
    badge.font = Font.systemFont(10)
    badge.textColor = mutedColor
  }
  widget.addSpacer(6)

  const weekStart = data.weekStartsOn === 1 ? 1 : 0
  const weekdayRow = widget.addStack()
  weekdayRow.layoutHorizontally()
  for (let col = 0; col < 7; col++) {
    const dow = (weekStart + col) % 7
    const cell = weekdayRow.addStack()
    cell.layoutVertically()
    cell.centerAlignContent()
    const spacerL = cell.addStack()
    spacerL.layoutHorizontally()
    spacerL.addSpacer()
    const label = spacerL.addText(WEEKDAYS[dow])
    label.font = Font.mediumSystemFont(10)
    label.textColor = dow === 0 ? sunColor : dow === 6 ? satColor : textColor
    spacerL.addSpacer()
  }
  widget.addSpacer(4)

  const family = config.widgetFamily || 'large'
  const maxEvents = family === 'large' ? 3 : family === 'medium' ? 1 : 1
  const barCache = {}

  for (let row = 0; row < 4; row++) {
    const rowStack = widget.addStack()
    rowStack.layoutHorizontally()
    rowStack.topAlignContent()
    rowStack.spacing = 2

    for (let col = 0; col < 7; col++) {
      const day = data.days[row * 7 + col]
      const cell = rowStack.addStack()
      cell.layoutVertically()
      cell.setPadding(3, 2, 3, 2)
      cell.cornerRadius = 8
      if (day.date === data.today) cell.backgroundColor = todayBg

      const dow = dayOfWeek(day.date)
      const dayNum = Number(day.date.split('-')[2])
      const numRow = cell.addStack()
      numRow.layoutHorizontally()
      numRow.addSpacer()
      const numText = numRow.addText(String(dayNum))
      numText.font = Font.mediumSystemFont(12)
      numText.textColor = dow === 0 ? sunColor : dow === 6 ? satColor : textColor
      numRow.addSpacer()

      const visible = day.events.slice(0, maxEvents)
      const extra = day.events.length - visible.length
      if (visible.length > 0) cell.addSpacer(2)

      for (const ev of visible) {
        const hex = parseHexColor(ev.color)
        if (!barCache[hex]) barCache[hex] = drawColorBar(hex)
        const chip = cell.addStack()
        chip.layoutHorizontally()
        chip.centerAlignContent()
        chip.cornerRadius = 4
        chip.backgroundColor = new Color(hex, ev.done ? 0.08 : 0.16)
        chip.setPadding(2, 2, 2, 2)
        chip.spacing = 2

        const barImg = chip.addImage(barCache[hex])
        barImg.imageSize = new Size(2.5, 10)
        const title = chip.addText(ev.title)
        title.font = Font.mediumSystemFont(9)
        title.lineLimit = 1
        title.minimumScaleFactor = 0.75
        title.textColor = ev.done ? mutedColor : textColor
        chip.addSpacer()
        cell.addSpacer(2)
      }

      if (extra > 0) {
        const more = cell.addText(\`+\${extra}\`)
        more.font = Font.systemFont(8)
        more.textColor = mutedColor
      }

      cell.addSpacer()
    }

    if (row < 3) widget.addSpacer(2)
  }

  return widget
}

const result = await fetchCalendar()
const widget = buildWidget(result)
if (config.runsInWidget) {
  Script.setWidget(widget)
} else {
  await widget.presentLarge()
}
Script.complete()
`
}
