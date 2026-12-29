const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

process.env.TZ = 'America/New_York'
const code = buildSync({
  entryPoints: [require.resolve('../web/logDate.tsx')],
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external'
}).outputFiles[0].text
function panel(lang) {
  const api = {}
  const document = Object.assign(new EventTarget(), {documentElement:{lang}})
  const window = new EventTarget()
  new Function('module', 'require', 'document', 'window', code)(api, require, document, window)
  return { ...api.exports, document, window }
}

test('Relative author dates follow VS Code language, local midnight and completed calendar months', () => {
  const zh = panel('zh-cn')
  const en = panel('en-GB')
  const now = Date.parse('2027-01-01T08:00:00')
  for (const [local, chinese, english] of [
    ['2027-01-01T07:59:01', '刚刚', 'Just now'],
    ['2027-01-01T07:59:00', '1 分钟前', '1 minute ago'],
    ['2027-01-01T07:01:00', '59 分钟前', '59 minutes ago'],
    ['2027-01-01T07:00:00', '1 小时前', '1 hour ago'],
    ['2027-01-01T00:00:00', '8 小时前', '8 hours ago'],
    ['2026-12-31T23:59:59', '昨天', 'Yesterday'],
    ['2026-12-30T12:00:00', '前天', '2 days ago'],
    ['2026-12-02T12:00:00', '30 天前', '30 days ago'],
    ['2026-12-01T12:00:00', '1 个月前', '1 month ago'],
    ['2026-08-01T12:00:00', '5 个月前', '5 months ago'],
    ['2026-01-02T12:00:00', '11 个月前', '11 months ago'],
    ['2026-01-01T12:00:00', '1 年前', '1 year ago']
  ]) {
    assert.equal(zh.relativeLogDate(Date.parse(local), now), chinese)
    assert.equal(en.relativeLogDate(Date.parse(local), now), english)
  }
  const relative = (then, now) => en.relativeLogDate(Date.parse(then), Date.parse(now))
  assert.equal(relative('2024-02-29T10:00', '2025-02-28T00:00'), '1 year ago')
  assert.equal(relative('2025-01-31T10:00', '2025-02-28T00:00'), '1 month ago')
  assert.equal(relative('2025-03-08T23:59', '2025-03-10T00:01'), '2 days ago')
  assert.equal(relative('2025-11-02T00:01', '2025-11-02T23:59'), '24 hours ago')
})

test('Both modes expose the complete local timestamp with the offset at author time', () => {
  const { LogDate, fullLogDate } = panel('en')
  const date = Date.parse('2027-01-01T04:59:58Z')
  assert.equal(fullLogDate(date), '2026-12-31 23:59:58 UTC-05:00')
  assert.equal(fullLogDate(Date.parse('2026-07-01T04:59:58Z')), '2026-07-01 00:59:58 UTC-04:00')
  for (const absolute of [false, true]) {
    const html = renderToStaticMarkup(createElement(LogDate, {date, absolute}))
    assert.match(html, /title="2026-12-31 23:59:58 UTC-05:00"/)
    assert.match(html, /aria-label="2026-12-31 23:59:58 UTC-05:00"/)
    assert.match(html, /dateTime="2027-01-01T04:59:58.000Z"/i)
    if (absolute) assert.ok(html.includes('>2026-12-31 23:59</time>'))
  }
})

test('Two mounted rows share one clock, cross midnight and resume after a hidden night', t => {
  const { subscribeLogClock, relativeLogDate, document, window } = panel('zh')
  const date = Date.parse('2026-12-31T23:59:58')
  let now = date
  t.mock.method(Date, 'now', () => now)
  const timers = new Map()
  let id = 0
  window.setTimeout = (fn, delay) => { timers.set(++id, {fn, delay}); return id }
  window.clearTimeout = number => timers.delete(number)
  const labels = []
  const stop = [0, 1].map(i => subscribeLogClock(() => { labels[i] = relativeLogDate(date) }))
  assert.equal(timers.size, 1)
  const timer = timers.get(id)
  assert.equal(timer.delay, 2000)
  now += timer.delay
  timer.fn()
  assert.deepEqual(labels, ['昨天', '昨天'])
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(timers.size, 0)
  now += 86_400_000
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(labels, ['前天', '前天'])
  stop[0]()
  assert.equal(timers.size, 1)
  stop[1]()
  window.dispatchEvent(new Event('focus'))
  assert.equal(timers.size, 0)
})
