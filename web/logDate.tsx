import { memo, useSyncExternalStore } from 'react'
import { t } from '../src/i18n'

const minute = 60_000
const pad = (n:number) => String(n).padStart(2, '0')

export function fullLogDate(date:number) {
  const d = new Date(date)
  if (!Number.isFinite(d.getTime())) return '—'
  const day = [String(d.getFullYear()).padStart(4, '0'), pad(d.getMonth()+1), pad(d.getDate())].join('-')
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(':')
  const offset = d.getTimezoneOffset()
  const zone = [Math.floor(Math.abs(offset)/60), Math.abs(offset)%60].map(pad).join(':')
  return day + ' ' + time + ' UTC' + (offset > 0 ? '-' : '+') + zone
}

// Compare calendar dates, even when the local day was 23 or 25 hours long.
const calendarDay = (d:Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000

export function relativeLogDate(date:number, now = Date.now()) {
  const then = new Date(date)
  const today = new Date(now)
  if (!Number.isFinite(then.getTime())) return '—'
  const days = calendarDay(today) - calendarDay(then)
  if (days < 0) return fullLogDate(date).slice(0,10)
  if (days === 0) {
    const minutes = Math.floor((now-date) / minute)
    if (minutes < 0) return fullLogDate(date).slice(11,16)
    if (!minutes) return t('刚刚', 'Just now')
    if (minutes < 60) return t('{0} 分钟前', minutes === 1 ? '1 minute ago' : '{0} minutes ago', minutes)
    const hours = Math.floor(minutes/60)
    return t('{0} 小时前', hours === 1 ? '1 hour ago' : '{0} hours ago', hours)
  }
  if (days === 1) return t('昨天', 'Yesterday')
  if (days === 2) return t('前天', '2 days ago')
  let months = (today.getFullYear()-then.getFullYear())*12 + today.getMonth()-then.getMonth()
  // A Jan 31 commit completes its first month on the last day of February.
  const last = new Date(today.getFullYear(), today.getMonth()+1, 0).getDate()
  if (today.getDate() < Math.min(then.getDate(), last)) months--
  if (!months) return t('{0} 天前', '{0} days ago', days)
  if (months < 12) return t('{0} 个月前', months === 1 ? '1 month ago' : '{0} months ago', months)
  const years = Math.floor(months/12)
  return t('{0} 年前', years === 1 ? '1 year ago' : '{0} years ago', years)
}

// Both sides of a comparison share one clock. Only changed labels re-render.
const listeners = new Set<() => void>()
let timer:number
function tick() {
  window.clearTimeout(timer)
  if (document.hidden) return
  listeners.forEach(update => update())
  timer = window.setTimeout(tick, minute - Date.now()%minute)
}

export function subscribeLogClock(update:() => void) {
  listeners.add(update)
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    tick()
  }
  return () => {
    listeners.delete(update)
    if (!listeners.size) {
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('focus', tick)
      window.clearTimeout(timer)
    }
  }
}

const noClock = () => () => {}
export const LogDate = memo(function LogDate({date, absolute}:{date:number, absolute:boolean}) {
  const full = fullLogDate(date)
  const read = () => absolute ? full.slice(0,16) : relativeLogDate(date)
  const label = useSyncExternalStore(absolute ? noClock : subscribeLogClock, read, read)
  return <>
    <time className={absolute ? 'log-date' : 'log-date relative'} title={full} aria-label={full}
      dateTime={full === '—' ? undefined : new Date(date).toISOString()}>{label}</time>
    <span className="log-date-focus" aria-hidden="true">{full}</span>
  </>
})
