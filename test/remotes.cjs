const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildSync } = require('esbuild')

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'gitkite-remotes-'))
after(() => fs.rmSync(sandbox, { recursive: true, force: true }))
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete process.env[key]
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(sandbox, 'empty'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' })
const code = buildSync({
  stdin: { contents: "export * from './remotes'; export {setHostLanguage} from './i18n'", resolveDir: path.resolve(__dirname, '../src') },
  platform: 'node', external: ['vscode'], bundle: true, write: false
}).outputFiles[0].text
const vscode = { window: {}, env: {}, Uri: { parse: text => new URL(text) } }
const backend = {}
new Function('module', 'require', code)(backend, id => id === 'vscode' ? vscode : require(id))
const { parseHostedRemote, listHostedRemotes, openRemoteCommit, setHostLanguage } = backend.exports

function fixture(language = 'en', format = 'sha1') {
  setHostLanguage(language)
  const root = fs.mkdtempSync(path.join(sandbox, 'repo-'))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd()
  git('init', '-q', '-b', 'main', '--object-format=' + format)
  git('config', 'user.name', 'Dev')
  git('config', 'user.email', 'test@example.invalid')
  const commit = message => {
    git('commit', '--allow-empty', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  const opened = []
  vscode.env.openExternal = async uri => { opened.push(uri.href); return true }
  vscode.window.showInformationMessage = vscode.window.showWarningMessage = vscode.window.showQuickPick = assert.fail
  return { root, git, commit, opened, open: (hash, current = () => true) => openRemoteCommit(root, hash, current) }
}

test('HTTPS, SSH and scp remotes retain repository paths but drop credentials, queries and SSH ports', () => {
  const github = { name: 'origin', provider: 'github', host: 'github.com', origin: 'https://github.com', path: 'Org/Repo' }
  for (const url of [
    'https://name:token@GitHub.com/Org/Repo.git/?private=secret#anchor', 'git@github.com:Org/Repo.git',
    'github.com:Org/Repo', 'ssh://git@ssh.github.com:443/Org/Repo.git', 'ssh://git@github.com:22/Org/Repo'
  ]) assert.deepEqual(parseHostedRemote(url, 'origin'), github)
  for (const url of [
    'git@gitlab.com:team/sub/group/project.git', 'ssh://git@altssh.gitlab.com:443/team/sub/group/project',
    'https://token@gitlab.com/team/sub/group/project.git'
  ]) assert.deepEqual(parseHostedRemote(url), {
    name: '', provider: 'gitlab', host: 'gitlab.com', origin: 'https://gitlab.com', path: 'team/sub/group/project'
  })
  assert.equal(parseHostedRemote('https://gitlab.company.test:8443/a/b/c.git').origin, 'https://gitlab.company.test:8443')
  assert.equal(parseHostedRemote('ssh://git@github.company.test:2222/a/b.git').origin, 'https://github.company.test')
  for (const invalid of [
    'file:///tmp/repo.git', 'git@bitbucket.org:a/b.git', 'http://github.com/a/b', 'https://github.com@evil.example/a/b',
    'https://github.com.evil.example/a/b', 'ssh://git@gitlab.com:99999/a/b', 'https://github.com/a/sub/b',
    'https://gitlab.com/a/%2e%2e/b', 'https://github.com/a/b%2Fother', 'git@gitlab.com:path.git',
    'https://gitlab.com/a//b', 'https://github.com/a/%ab', 'https://gitlab.com/a/b/-/commit/id'
  ]) assert.equal(parseHostedRemote(invalid), undefined, invalid)
})

test('open the requested older commit in the selected fork, including GitLab subgroups', async () => {
  const { root, git, commit, open, opened } = fixture()
  const base = commit('base')
  const next = commit('next')
  commit('local HEAD')
  git('remote', 'add', 'fork', 'https://token:secret@github.com/dev/repo.git')
  git('remote', 'add', 'forks/team', 'git@gitlab.com:group/sub/repo.git')
  git('remote', 'set-url', '--push', 'fork', 'git@github.com:push/other.git')
  git('remote', 'add', 'local', '../other')
  git('update-ref', 'refs/remotes/fork/main', base)
  git('update-ref', 'refs/remotes/forks/team/topic', next)
  git('symbolic-ref', 'refs/remotes/fork/HEAD', 'refs/remotes/forks/team/topic')
  assert.deepEqual((await listHostedRemotes(root)).map(item => item.name), ['fork', 'forks/team'])
  await open(next)
  assert.deepEqual(opened, ['https://gitlab.com/group/sub/repo/-/commit/' + next])
  vscode.window.showQuickPick = async rows => {
    assert.deepEqual(rows.map(row => [row.label, row.description]), [
      ['fork', 'github.com/dev/repo'], ['forks/team', 'gitlab.com/group/sub/repo']
    ])
    assert.doesNotMatch(JSON.stringify(rows), /secret|token/)
    return rows[0]
  }
  await open(base)
  assert.equal(opened[1], 'https://github.com/dev/repo/commit/' + base)
  vscode.window.showQuickPick = async () => undefined
  await open(base)
  let current = true
  vscode.window.showQuickPick = async rows => { current = false; return rows[0] }
  await open(base, () => current)
  assert.equal(opened.length, 2)
})

test('unsupported remotes, local-only commits, stale refs and canceling never open a browser without consent', async () => {
  const { git, commit, open, opened } = fixture('zh-CN')
  const head = commit('local')
  git('remote', 'add', 'local', '../other')
  vscode.window.showInformationMessage = message => assert.match(message, /没有.*GitHub.*GitLab/)
  await open(head)
  git('config', 'url.ssh://git@gitlab.com/.insteadOf', 'alias:')
  git('remote', 'add', 'origin', 'alias:group/sub/repo.git')
  git('update-ref', 'refs/remotes/local/main', head)
  vscode.window.showWarningMessage = async (message, options) => {
    assert.match(message, /未推送到 origin/)
    assert.match(options.detail, /未更新/)
  }
  await open(head)
  assert.deepEqual(opened, [])
  vscode.window.showWarningMessage = async (_message, _options, choice) => choice
  await open(head)
  assert.deepEqual(opened, ['https://gitlab.com/group/sub/repo/-/commit/' + head])
})

test('require an existing full commit ID and surface a browser launch failure', async () => {
  const { git, commit, open, opened } = fixture('en', 'sha256')
  const hash = commit('sha256')
  git('remote', 'add', 'origin', 'git@github.com:user/repo.git')
  git('update-ref', 'refs/remotes/origin/main', hash)
  for (const input of ['HEAD', hash.slice(0, 8), hash.slice(0, 40), 'f'.repeat(64), git('rev-parse', 'HEAD^{tree}'), [hash]]) {
    await assert.rejects(open(input), /Invalid commit hash|Commit not found/)
  }
  assert.deepEqual(opened, [])
  await open(hash)
  assert.deepEqual(opened, ['https://github.com/user/repo/commit/' + hash])
  vscode.env.openExternal = async () => false
  await assert.rejects(open(hash), /default browser/)
})
