import {useEffect, useMemo, useReducer} from 'react'
import type {Commit} from '../src/types'
import {call} from './client'
import {authorKey} from './graph'

const empty = new Map<string, string>()
type Entry = {image?: string, retryAfter: number}

// Only resolve the current viewport. The host caches images across pages and tabs.
export function useVisibleAvatars(repo: string, rows: Commit[], first: number, count: number, enabled: boolean) {
  const cache = useMemo(() => new Map<string, Entry>(), [repo, enabled])
  const [revision, update] = useReducer(value => value + 1, 0)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    async function load() {
      const authors = new Map<string, string[]>()
      for (const row of rows.slice(first, first + count)) {
        if (!row.email) continue
        const key = authorKey(row)
        if ((cache.get(key)?.retryAfter ?? 0) > Date.now()) continue
        const hashes = authors.get(key)
        // A second candidate may already be pushed when the latest commit is local.
        if (!hashes) authors.set(key, [row.hash])
        else if (hashes.length < 2) hashes.push(row.hash)
      }
      const entries = [...authors]
      for (let i = 0; i < entries.length; i += 8) {
        const batch = entries.slice(i, i + 8)
        const found = await call<Record<string, string>>('avatars', {
          repo, hashes: batch.flatMap(([, hashes]) => hashes)
        })
        for (const [key, hashes] of batch) {
          const hash = hashes.find(id => found[id])
          if (!hash && (cache.get(key)?.retryAfter ?? 0) > Date.now()) continue
          cache.delete(key)
          cache.set(key, {image:hash && found[hash], retryAfter:Date.now() + (hash ? 1_800_000 : 30_000)})
          if (cache.size > 96) cache.delete(cache.keys().next().value!)
        }
        update()
        if (cancelled) return
      }
    }
    const timer = window.setTimeout(() => { void load().catch(() => {}) }, 140)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [repo, rows, first, count, enabled, cache])
  return useMemo(() => {
    if (!enabled) return empty
    const images = new Map<string, string>()
    for (const [key, entry] of cache) if (entry.image) images.set(key, entry.image)
    return images
  }, [cache, enabled, revision])
}
