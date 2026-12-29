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

test('Mixed author dates keep local hours and minutes when switching to a full date', () => {
  const zh = panel('zh-cn')
  const en = panel('en-GB')
  const now = Date.parse('2027-01-01T08:00:00')
  for (const [local, chinese, english] of [
    ['2027-01-02T00:00:01', '2027/01/02 00:00', '2027/01/02 00:00'],
    ['2027-01-01T08:01:00', '08:01', '08:01'],
    ['2027-01-01T08:00:00', '刚刚', 'Just now'],
    ['2027-01-01T07:59:01', '刚刚', 'Just now'],
    ['2027-01-01T07:59:00', '1 分钟前', '1 minute ago'],
    ['2027-01-01T07:01:00', '59 分钟前', '59 minutes ago'],
    ['2027-01-01T07:00:00', '1 小时前', '1 hour ago'],
    ['2027-01-01T00:00:00', '8 小时前', '8 hours ago'],
    ['2026-12-31T23:59:59', '昨天 23:59', 'Yesterday 23:59'],
    ['2026-12-30T00:01:59', '前天 00:01', '2 days ago 00:01'],
    ['2026-12-29T09:05:00', '3 天前 09:05', '3 days ago 09:05'],
    ['2026-12-26T00:00:00', '6 天前 00:00', '6 days ago 00:00'],
    ['2026-12-25T23:59:59', '2026/12/25 23:59', '2026/12/25 23:59'],
    ['2024-02-29T12:00:00', '2024/02/29 12:00', '2024/02/29 12:00']
  ]) {
    assert.equal(zh.relativeLogDate(Date.parse(local), now), chinese)
    assert.equal(en.relativeLogDate(Date.parse(local), now), english)
  }
  const relative = (then, now) => en.relativeLogDate(Date.parse(then), Date.parse(now))
  assert.equal(relative('2025-03-08T23:59', '2025-03-10T00:01'), '2 days ago 23:59')
  assert.equal(relative('2025-03-08T23:59', '2025-03-15T00:00'), '2025/03/08 23:59')
  assert.equal(relative('2025-11-02T00:01', '2025-11-02T23:59'), '24 hours ago')
})

test('Both modes expose the complete local timestamp with the offset at author time', t => {
  t.mock.method(Date, 'now', () => Date.parse('2027-01-01T00:00:00'))
  const { LogDate, fullLogDate } = panel('en')
  const date = Date.parse('2027-01-01T04:59:58Z')
  assert.equal(fullLogDate(date), '2026-12-31 23:59:58 UTC-05:00')
  assert.equal(fullLogDate(Date.parse('2026-07-01T04:59:58Z')), '2026-07-01 00:59:58 UTC-04:00')
  for (const absolute of [false, true]) {
    const html = renderToStaticMarkup(createElement(LogDate, {date, absolute}))
    assert.match(html, /title="2026-12-31 23:59:58 UTC-05:00"/)
    assert.match(html, /aria-label="2026-12-31 23:59:58 UTC-05:00"/)
    assert.match(html, /dateTime="2027-01-01T04:59:58.000Z"/i)
    assert.ok(html.includes(absolute ? '>2026-12-31 23:59</time>' : '>Yesterday 23:59</time>'))
    assert.match(html, /class="log-date-focus"[^>]*>2026-12-31 23:59:58 UTC-05:00</)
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
  const stop = [date, Date.parse('2026-12-26T09:07')].map((timestamp,i) =>
    subscribeLogClock(() => { labels[i] = relativeLogDate(timestamp) }))
  assert.equal(timers.size, 1)
  const timer = timers.get(id)
  assert.equal(timer.delay, 2000)
  now += timer.delay
  timer.fn()
  assert.deepEqual(labels, ['昨天 23:59', '6 天前 09:07'])
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(timers.size, 0)
  now += 86_400_000
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  assert.deepEqual(labels, ['前天 23:59', '2026/12/26 09:07'])
  stop[0]()
  assert.equal(timers.size, 1)
  stop[1]()
  window.dispatchEvent(new Event('focus'))
  assert.equal(timers.size, 0)
})
