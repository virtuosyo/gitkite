import './base.css'
import './palenight.css'
import './actionIcons.css'

declare function acquireVsCodeApi(): {
  getState(): any
  setState(state: any): void
  postMessage(message: unknown): void
}

export const ui = acquireVsCodeApi()
let next = 0
const pending = new Map<number, { resolve: (data: any) => void, reject: (reason: Error) => void }>()
const subscribers = new Set<() => void>()

export function call<T = void>(method: string, params?: unknown): Promise<T> {
  const id = ++next
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ui.postMessage({ id, method, params })
  })
}

export function onRefresh(callback: () => void) {
  subscribers.add(callback)
  return () => { subscribers.delete(callback) }
}

window.addEventListener('message', ({ data }) => {
  if (data.event === 'panelTheme') {
    document.documentElement.dataset.branchdeskTheme = data.theme
    return
  }
  if (data.event === 'refresh') {
    subscribers.forEach(callback => callback())
    return
  }
  const task = pending.get(data.id)
  if (!task) return
  pending.delete(data.id)
  if (data.error) task.reject(new Error(data.error))
  else task.resolve(data.result)
})
