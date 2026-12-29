const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildSync } = require('esbuild')

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'gitkite-avatars-'))
after(() => fs.rmSync(sandbox, { recursive: true, force: true }))
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete process.env[key]
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(sandbox, 'empty'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' })
const code = buildSync({
  entryPoints: [path.resolve(__dirname, '../src/avatars.ts')],
  platform: 'node', external: ['vscode'], bundle: true, write: false
}).outputFiles[0].text

function fixture(url, respond) {
  const calls = []
  const backend = {}
  const fetch = async (url, options) => {
    calls.push({ url, options })
    return respond(url)
  }
  new Function('module', 'require', 'fetch', code)(backend, id => id === 'vscode' ? {} : require(id), fetch)
  const root = fs.mkdtempSync(path.join(sandbox, 'repo-'))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Same Name')
  git('remote', 'add', 'origin', url)
  const commit = (user, pushed = true) => {
    git('-c', 'user.email=' + user + '@private.invalid', 'commit', '--allow-empty', '-qm', 'test')
    if (pushed) git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    return git('rev-parse', 'HEAD')
  }
  return { git, commit, calls, avatars: hashes => backend.exports.getAvatars(root, hashes) }
}

const image = (data, type = 'image/png') => new Response(data, { headers: { 'content-type': type } })
const github = id => ({ id, avatar_url: 'https://avatars.githubusercontent.com/u/' + id + '?v=4' })

test('same display name, distinct accounts, overlapping requests and unpublished commits', async () => {
  const { commit, calls, avatars } = fixture('https://token:secret@github.com/org/repo.git', url => {
    if (url.host === 'avatars.githubusercontent.com') return image(url.pathname)
    const sha = url.searchParams.get('sha')
    return Response.json([{ sha, author: github(sha === b ? 2 : 1) }])
  })
  const a = commit('first'), b = commit('second'), next = commit('first'), local = commit('first', false)
  const [rows, repeated] = await Promise.all([avatars([local, next, b]), avatars([a])])
  assert.match(rows[next], /^data:image\/png;base64,/)
  assert.match(rows[b], /^data:image\/png;base64,/)
  assert.notEqual(rows[b], rows[next])
  assert.equal(rows[next], repeated[a])
  assert.equal(rows[local], rows[next])
  assert.equal((await avatars([a]))[a], rows[next])
  assert.equal(calls.length, 4)
  for (const { url, options } of calls) {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.doesNotMatch(JSON.stringify({ url, options }), /private|secret|token|Same Name|Authorization/)
    assert.ok(!url.href.includes(local))
  }
})

test('GitLab uses only the containing subgroup project and its linked author avatar', async () => {
  const { git, commit, calls, avatars } = fixture('git@gitlab.com:team/sub/repo.git', url => {
    if (url.pathname !== '/api/graphql') return image('avatar')
    const { ref: sha } = JSON.parse(url.searchParams.get('variables'))
    const avatarUrl = sha === id ? '/uploads/-/system/user/avatar/12/avatar.png?v=1' : 'https://gravatar.com/avatar/0'
    const author = { id: 'gid://gitlab/User/12', avatarUrl }
    return Response.json({ data: { project: { repository: { commit: { sha, author } } } } })
  })
  git('remote', 'add', 'another', 'https://github.com/other/repo.git')
  git('update-ref', 'refs/remotes/another/main', commit('other'))
  const id = commit('gitlab')
  assert.equal((await avatars([id]))[id], 'data:image/png;base64,YXZhdGFy')
  assert.equal(calls.length, 2)
  const url = calls[0].url
  assert.equal(url.origin, 'https://gitlab.com')
  assert.deepEqual(JSON.parse(url.searchParams.get('variables')), { path: 'team/sub/repo', ref: id })
  assert.equal(calls[1].url.href, 'https://gitlab.com/uploads/-/system/user/avatar/12/avatar.png?width=48')
  assert.deepEqual(await avatars([commit('third-party')]), {})
  assert.equal(calls.length, 3)
})

test('no external lookup for unsupported hosts, invalid input or local-only hashes', async () => {
  const { git, commit, calls, avatars } = fixture('https://gitlab.private.invalid/team/repo.git')
  const id = commit('private')
  assert.deepEqual(await avatars([id]), {})
  git('remote', 'set-url', 'origin', 'https://github.com/public/repo.git')
  assert.deepEqual(await avatars([commit('local', false)]), {})
  assert.deepEqual(await avatars(Array(33).fill(id)), {})
  assert.deepEqual(await avatars(['--all']), {})
  assert.equal(calls.length, 0)
})

test('unlinked, mismatched, offline, third-party and unsafe images retain local fallback', async () => {
  const { commit, calls, avatars } = fixture('https://github.com/org/repo.git', url => {
    if (url.pathname === '/u/5') return image('<svg/>', 'image/svg+xml')
    if (url.pathname === '/u/6') return image(Buffer.alloc(65537))
    const sha = url.searchParams.get('sha')
    const n = ids.indexOf(sha)
    if (n === 0) throw new Error('offline')
    const author = n === 1 ? null : github(n)
    if (n === 3) author.avatar_url = 'https://other.invalid/u/3'
    if (n === 4) author.avatar_url = 'https://avatars.githubusercontent.com/u/999'
    return Response.json([{ sha: n === 2 ? 'wrong' : sha, author, committer: github(1) }])
  })
  const ids = Array.from({ length: 7 }, (_, i) => commit(i))
  assert.deepEqual(await avatars(ids), {})
  assert.deepEqual(await avatars(ids), {})
  assert.equal(calls.length, ids.length + 2)
  assert.ok(calls.every(({ url }) => ['api.github.com', 'avatars.githubusercontent.com'].includes(url.host)))
})

test('overlapping batches share the same limit on in-flight requests', async () => {
  let active = 0, peak = 0
  const { commit, calls, avatars } = fixture('https://github.com/org/repo.git', async () => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 40))
    active--
    return Response.json([])
  })
  const ids = Array.from({ length: 8 }, (_, i) => commit(i))
  await Promise.all([avatars(ids.slice(0, 4)), avatars(ids.slice(4))])
  assert.equal(calls.length, ids.length)
  assert.ok(peak <= 4)
})
