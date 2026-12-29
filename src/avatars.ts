import { runGit } from './git'
import { containingRemotes, listHostedRemotes, type HostedRemote } from './remotes'

const cache = new Map<string, { expires: number, image: Promise<string | undefined> }>()
const pausedUntil = new Map<string, number>()

// Share four workers across overlapping scroll requests and tabs. Each batch
// has one deadline, so stale queued work expires along with active requests.
const workers: Promise<void>[] = Array(4).fill(Promise.resolve())
let nextWorker = 0
function enqueue(work: () => Promise<void>) {
  const slot = nextWorker++ % workers.length
  workers[slot] = workers[slot].then(work).catch(() => {})
  return workers[slot]
}

// Keep arbitrary URLs, redirects, SVG and large responses out of the webview.
async function read(url: URL, signal: AbortSignal, image = false) {
  if ((pausedUntil.get(url.origin) ?? 0) > Date.now()) return
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal,
    headers: { 'User-Agent': 'GitKite', Accept: image ? 'image/*' : 'application/json' }
  })
  if (response.status === 403 || response.status === 429) pausedUntil.set(url.origin, Date.now() + 60_000)
  const type = response.headers.get('content-type')?.split(';')[0].toLowerCase()
  const allowed = image ? /^image\/(png|jpeg|webp|gif)$/.test(type || '') : type === 'application/json'
  const limit = image ? 64 * 1024 : 128 * 1024
  if (!response.ok || !allowed || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    return
  }
  const reader = response.body?.getReader()
  if (!reader) return
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return
    }
    chunks.push(value)
  }
  if (!size) return
  const data = Buffer.concat(chunks)
  return image ? `data:${type};base64,${data.toString('base64')}` : data.toString()
}

async function load(remote: HostedRemote, hash: string, signal: AbortSignal) {
  let avatar: URL
  if (remote.provider === 'github') {
    // A one-item list omits the potentially large patch of the single-commit endpoint.
    const path = remote.path.split('/').map(encodeURIComponent).join('/')
    const url = new URL(`https://api.github.com/repos/${path}/commits?sha=${hash}&per_page=1`)
    const commit = JSON.parse(await read(url, signal) || 'null')?.[0]
    const author = commit?.author
    if (commit?.sha !== hash || !Number.isSafeInteger(author?.id) || typeof author.avatar_url !== 'string') return
    avatar = new URL(author.avatar_url)
    if (avatar.origin !== 'https://avatars.githubusercontent.com' || avatar.pathname !== '/u/' + author.id) return
    avatar.search = '?s=48'
  } else {
    // GitLab's REST author_name/author_email do not establish an account link.
    const url = new URL('https://gitlab.com/api/graphql')
    url.searchParams.set('query', 'query($path: ID!, $ref: String!) {project(fullPath: $path) {repository {commit(ref: $ref) {sha author {id avatarUrl}}}}}')
    url.searchParams.set('variables', JSON.stringify({ path: remote.path, ref: hash }))
    const commit = JSON.parse(await read(url, signal) || 'null')?.data?.project?.repository?.commit
    const author = commit?.author
    const id = /^gid:\/\/gitlab\/User\/(\d+)$/.exec(author?.id)?.[1]
    if (commit?.sha !== hash || !id || typeof author.avatarUrl !== 'string') return
    avatar = new URL(author.avatarUrl, url.origin)
    if (avatar.origin !== url.origin || !avatar.pathname.startsWith('/uploads/-/system/user/avatar/' + id + '/')) return
    avatar.search = '?width=48'
  }
  if (avatar.username || avatar.password) return
  return read(avatar, signal, true)
}

function cached(remote: HostedRemote, email: string, hash: string | undefined, signal: AbortSignal) {
  const key = JSON.stringify([remote.origin, remote.path, email])
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.image
  if (!hash) return
  // Store the promise as well as the result, so overlapping views share the request.
  const image = load(remote, hash, signal).catch(() => undefined)
  const entry = { image, expires: Date.now() + 60_000 }
  cache.delete(key)
  cache.set(key, entry)
  if (cache.size > 192) cache.delete(cache.keys().next().value!)
  void image.then(data => { if (data) entry.expires = Date.now() + 30 * 60_000 })
  return image
}

export async function getAvatars(root: string, hashes: string[]): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  if (!Array.isArray(hashes) || !hashes.length || hashes.length > 32 ||
    hashes.some(hash => typeof hash !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash))) return result
  const signal = AbortSignal.timeout(5000)
  try {
    const remotes = await listHostedRemotes(root, signal)
    const hosted = remotes.filter(r => r.origin === 'https://github.com' || r.origin === 'https://gitlab.com')
    if (!hosted.length) return result

    // Read only the requested commits. The email never leaves the extension host
    // in a network request and a display name is never used for a match.
    const raw = await runGit(root, [
      '--no-replace-objects', 'log', '--no-walk=unsorted', '--no-show-signature', '--no-notes',
      '-z', '--format=%H%x00%ae', '--end-of-options', ...new Set(hashes), '--'
    ], { signal, env: { GIT_NO_LAZY_FETCH: '1' } })
    const fields = raw.toString().split('\0')
    const byAuthor = new Map<string, string[]>()
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const email = fields[i + 1]
      if (!email || email.length > 320 || !hashes.includes(fields[i])) continue
      const ids = byAuthor.get(email) || []
      ids.push(fields[i])
      byAuthor.set(email, ids)
    }
    await Promise.all([...byAuthor].map(([email, ids]) => enqueue(async () => {
      if (signal.aborted) return
      // With a single provider, a cache hit needs no history traversal.
      let image = hosted.length === 1 ? cached(hosted[0], email, undefined, signal) : undefined
      for (const hash of ids) {
        if (image || signal.aborted) break
        // Never send unpublished hashes or probe unrelated remotes.
        const matches = await containingRemotes(root, hash, remotes, signal)
        const candidates = matches.filter(r => hosted.includes(r))
        const remote = candidates.find(r => r.name === 'origin') || candidates[0]
        if (remote) image = cached(remote, email, hash, signal)
      }
      const data = await image
      if (data) for (const id of ids) result[id] = data
    })))
  } catch { /* Avatars are optional. A missing repo or timeout leaves the local fallback in place. */ }
  return result
}
