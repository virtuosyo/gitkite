const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { buildSync } = require('esbuild')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-rewrite-'))
after(() => fs.rmSync(scratch, { recursive: true, force: true }))
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) {
  delete process.env[key]
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.GIT_ALLOW_PROTOCOL = 'file'
const outfile = path.join(scratch, 'rewrite.cjs')
buildSync({
  entryPoints: [path.resolve(__dirname, '../src/rewrite.ts')],
  platform: 'node', bundle: true, format: 'cjs', outfile,
})
const { planRewrite, applyRewrite, rebaseEditor, rebaseConfig, canAmendPaused, amendPaused } = require(outfile)

function repository() {
  const root = fs.mkdtempSync(path.join(scratch, "repo '中文 & "))
  const git = (...args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', env: { ...process.env, GIT_EDITOR: rebaseEditor },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd()
  const write = (file, data) => fs.writeFileSync(path.join(root, file), data)
  const read = file => fs.readFileSync(path.join(root, file), 'utf8')
  const head = () => git('rev-parse', 'HEAD')
  const commit = (name, file = name, data = name) => {
    write(file, data)
    git('add', '--', file)
    git('commit', '-qm', name)
    return head()
  }
  const plan = (mode, ids, ref) => planRewrite(root, { mode, ids, ref, head: head(), branch: 'main' })
  const history = () => git('log', '--reverse', '--format=%s').split('\n')
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  const first = commit('initial')
  return { root, git, write, read, head, commit, plan, history, first }
}

test('连续合并保留后继，默认消息、备份及已发布提示正确', async () => {
  const { root, git, first, commit, plan, history } = repository()
  const a = commit('A')
  const b = commit('B')
  const c = commit('C')
  git('update-ref', 'refs/remotes/origin/main', a)
  const task = await plan('squash', [b, a])
  assert.equal(task.published, true)
  assert.equal(task.target, first)
  assert.deepEqual(task.rows.map(row => row.action), ['pick', 'squash', 'pick'])
  const { backup } = await applyRewrite(root, task)
  assert.equal(git('rev-parse', backup), c)
  assert.equal(git('rev-parse', 'HEAD^{tree}'), git('rev-parse', c + '^{tree}'))
  assert.deepEqual(history(), ['initial', 'A', 'C'])
  assert.equal(git('log', '-1', '--format=%B', 'HEAD^'), 'A\n\nB')
})

test('根提交也能合并，自定义多行消息按文本处理', async () => {
  const { root, git, first, commit, plan } = repository()
  const a = commit('A')
  const task = await plan('squash', [first, a])
  task.rows[0].message = "标题 ' $(touch injected)\n\nexec touch injected2"
  task.rows[1].message = ''
  await applyRewrite(root, task)
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  assert.equal(git('log', '-1', '--format=%B'), task.rows[0].message)
  assert.equal(git('status', '--porcelain'), '')
})

test('交互式改写支持调序、改消息、fixup 与 drop', async () => {
  const { root, git, first, commit, plan, history } = repository()
  const a = commit('A')
  commit('B')
  commit('C')
  commit('D')
  const task = await plan('rebase', [a])
  const [A, B, C, D] = task.rows
  task.rows = [B, A, D, C]
  B.action = 'reword'
  B.message = '新 B'
  D.action = 'fixup'
  C.action = 'drop'
  await applyRewrite(root, task)
  assert.deepEqual(history(), ['initial', '新 B', 'A'])
  assert.equal(git('rev-parse', 'HEAD^^'), first)
  assert.equal(git('ls-files'), 'A\nB\nD\ninitial')
})

test('edit 暂停后可用原生 Git 继续，保留后续 reword 消息', async () => {
  const { root, git, commit, plan, history } = repository()
  const a = commit('A')
  commit('B')
  const task = await plan('rebase', [a])
  task.rows[0].action = 'edit'
  task.rows[1].action = 'reword'
  task.rows[1].message = '#233 更新 B'
  await applyRewrite(root, task)
  assert.deepEqual(history(), ['initial', 'A'])
  git('commit', '--amend', '-qm', '更新 A')
  git(...await rebaseConfig(root), 'rebase', '--continue')
  assert.deepEqual(history(), ['initial', '更新 A', '#233 更新 B'])
  assert.equal(fs.existsSync(path.join(root, '.git', 'rebase-merge')), false)
})

test('四种 reset 对工作区和暂存区的影响与 Git 一致', async () => {
  for (const mode of ['soft', 'mixed', 'keep', 'hard']) {
    const { root, git, read, first, head, commit, plan } = repository()
    const a = commit('A', 'initial')
    const task = await plan('reset', [first])
    const { backup } = await applyRewrite(root, task, mode)
    assert.equal(git('rev-parse', backup), a)
    assert.equal(head(), first)
    assert.equal(read('initial'), mode === 'soft' || mode === 'mixed' ? 'A' : 'initial')
    assert.equal(git('show', ':initial'), mode === 'soft' ? 'A' : 'initial')
  }
})

test('hard 防止本地修改丢失，mixed 和 keep 保护部分暂存，soft 保留两层内容', async () => {
  const { root, git, read, write, first, head, commit, plan } = repository()
  const a = commit('A', 'initial')
  write('initial', 'staged')
  git('add', 'initial')
  write('initial', 'worktree')
  const task = await plan('reset', [first])
  assert.equal(task.dirty, true)
  await assert.rejects(applyRewrite(root, task, 'hard'), /本地改动/)
  await assert.rejects(applyRewrite(root, task, 'mixed'), /暂存区/)
  await assert.rejects(applyRewrite(root, task, 'keep'), /暂存区/)
  assert.equal(head(), a)
  await applyRewrite(root, task, 'soft')
  assert.equal(git('show', ':initial'), 'staged')
  assert.equal(read('initial'), 'worktree')
})

test('hard 不覆盖未跟踪和被忽略的同名文件，可保留无关文件', async () => {
  const { root, git, write, read, first, head, commit, plan } = repository()
  git('switch', '-qc', 'target')
  const target = commit('tracked', 'local')
  git('switch', '-q', 'main')
  write('local', '仅在本地')
  const task = await plan('reset', [target])
  await assert.rejects(applyRewrite(root, task, 'hard'), /未跟踪/)
  write('.git/info/exclude', 'local\n')
  await assert.rejects(applyRewrite(root, task, 'hard'), /未跟踪/)
  assert.equal(head(), first)
  assert.equal(read('local'), '仅在本地')
  fs.renameSync(path.join(root, 'local'), path.join(root, 'other'))
  await applyRewrite(root, task, 'hard')
  assert.equal(read('local'), 'tracked')
  assert.equal(read('other'), '仅在本地')
})

test('onto 支持本地分支和远程跟踪分支，拒绝已移动的目标', async () => {
  const { root, git, first, commit, plan, history } = repository()
  git('switch', '-qc', 'base')
  const a = commit('A')
  git('switch', '-q', 'main')
  const task = await plan('onto', [], 'refs/heads/base')
  assert.deepEqual(task.rows, [])
  await applyRewrite(root, task)
  assert.deepEqual(history(), ['initial', 'A'])
  git('switch', '-q', 'base')
  const b = commit('B')
  git('switch', '-q', 'main')
  commit('C')
  git('update-ref', 'refs/remotes/origin/base', b)
  const onto = await plan('onto', [], 'refs/remotes/origin/base')
  assert.deepEqual(onto.rows.map(row => row.subject), ['C'])
  assert.equal(onto.target, b)
  git('update-ref', 'refs/remotes/origin/base', first)
  await assert.rejects(applyRewrite(root, onto), /已变化|已包含/)
  git('update-ref', 'refs/remotes/origin/base', b)
  await applyRewrite(root, onto)
  assert.deepEqual(history(), ['initial', 'A', 'B', 'C'])
  assert.equal(git('rev-parse', 'HEAD^^'), a)
})

test('onto 冲突后可中止，也可解决后继续，原提交有备份', async () => {
  const { root, git, write, read, head, commit, plan, history } = repository()
  git('switch', '-qc', 'base')
  commit('他人改动', 'initial')
  git('switch', '-q', 'main')
  const before = commit('我的改动', 'initial')
  const task = await plan('onto', [], 'refs/heads/base')
  await assert.rejects(applyRewrite(root, task), /refs\/branchdesk\/backups/)
  assert.equal(git('for-each-ref', '--format=%(objectname)', 'refs/branchdesk/backups'), before)
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), 'initial')
  git('rebase', '--abort')
  assert.equal(head(), before)
  assert.equal(read('initial'), '我的改动')
  await assert.rejects(applyRewrite(root, task), /refs\/branchdesk\/backups/)
  write('initial', '解决冲突')
  git('add', 'initial')
  git('rebase', '--continue')
  assert.deepEqual(history(), ['initial', '他人改动', '我的改动'])
  assert.equal(read('initial'), '解决冲突')
})

test('交互式 reword 遇到冲突后继续或跳过不会误改上条提交', async () => {
  for (const method of ['--continue', '--skip']) {
    const { root, git, write, first, commit, plan, history } = repository()
    const a = commit('A', 'initial')
    commit('B', 'initial')
    commit('C')
    const task = await plan('rebase', [a])
    task.rows[0].action = 'drop'
    task.rows[1].action = 'reword'
    task.rows[1].message = '新 B'
    await assert.rejects(applyRewrite(root, task), /refs\/branchdesk\/backups/)
    if (method === '--continue') {
      write('initial', '解决冲突')
      git('add', 'initial')
    }
    git('rebase', method)
    assert.deepEqual(history(), method === '--continue' ? ['initial', '新 B', 'C'] : ['initial', 'C'])
    assert.equal(git('rev-list', '--max-parents=0', 'HEAD'), first)
  }
})

test('拒绝过期、伪造、缺行和不连续的改写选择', async () => {
  const { root, git, first, commit, plan, write } = repository()
  const a = commit('A')
  const b = commit('B')
  const task = await plan('rebase', [a])
  await assert.rejects(plan('squash', [first, b]), /连续/)
  await assert.rejects(applyRewrite(root, { ...task, rows: task.rows.slice(1) }), /已变化/)
  await assert.rejects(applyRewrite(root, { ...task, rows: [task.rows[0], task.rows[0]] }), /重复/)
  task.rows[0].action = 'exec touch injected'
  await assert.rejects(applyRewrite(root, task), /无效/)
  task.rows[0].action = 'fixup'
  await assert.rejects(applyRewrite(root, task), /首个保留/)
  task.rows[0].action = 'pick'
  write('A', '新内容')
  await assert.rejects(applyRewrite(root, task), /已变化/)
  git('add', 'A')
  git('commit', '-qm', 'C')
  await assert.rejects(applyRewrite(root, task), /已变化/)
  assert.equal(git('for-each-ref', 'refs/branchdesk/backups'), '')
})

test('合并拓扑及另一分支的提交不得隐式扁平化', async () => {
  const { git, commit, plan } = repository()
  git('switch', '-qc', 'side')
  const a = commit('A')
  git('switch', '-q', 'main')
  const b = commit('B')
  await assert.rejects(plan('rebase', [a]), /主线/)
  git('merge', '--no-ff', 'side', '-m', 'merge')
  await assert.rejects(plan('rebase', [b]), /合并提交/)
})

test('reword 支持井号开头的工单标题', async () => {
  const { root, git, first, plan } = repository()
  const task = await plan('rebase', [first])
  task.rows[0].action = 'reword'
  task.rows[0].message = '#233 搜索\n\n#关联需求'
  await applyRewrite(root, task)
  assert.equal(git('log', '-1', '--format=%B'), task.rows[0].message)
})

test('同一目录其他未跟踪文件可以保留，隐藏的已跟踪修改不会被覆盖', async () => {
  const { root, git, read, write, first, head, commit, plan } = repository()
  git('switch', '-qc', 'target')
  fs.mkdirSync(path.join(root, 'dir'))
  const target = commit('tracked', 'dir/new')
  git('switch', '-q', 'main')
  fs.mkdirSync(path.join(root, 'dir'), { recursive: true })
  write('dir/sibling', '保留')
  const task = await plan('reset', [target])
  git('update-index', '--assume-unchanged', 'initial')
  write('initial', '隐藏修改')
  await assert.rejects(applyRewrite(root, task, 'hard'), /假定未修改/)
  assert.equal(head(), first)
  assert.equal(read('initial'), '隐藏修改')
  write('initial', 'initial')
  git('update-index', '--no-assume-unchanged', 'initial')
  await applyRewrite(root, task, 'hard')
  assert.equal(read('dir/new'), 'tracked')
  assert.equal(read('dir/sibling'), '保留')
})

test('中间提交曾写入的忽略文件也必须保护', async () => {
  const { root, git, read, write, commit, plan } = repository()
  const a = commit('新增', 'temp')
  git('rm', '-q', 'temp')
  git('commit', '-qm', '移除')
  write('.git/info/exclude', 'temp\n')
  write('temp', '不应覆盖')
  const task = await plan('rebase', [a])
  task.rows[0].action = 'reword'
  task.rows[0].message = '请不要变更工作区'
  await assert.rejects(applyRewrite(root, task), /未跟踪/)
  assert.equal(read('temp'), '不应覆盖')
})

test('edit 暂停只修正经确认的暂存内容，保留工作区及原消息', async () => {
  const { root, git, plan, commit, write, read, head, history } = repository()
  const a = commit('A')
  commit('B')
  commit('C')
  assert.equal(await canAmendPaused(root), false)
  const task = await plan('rebase', [a])
  task.rows[0].action = 'reword'
  task.rows[0].message = '改 A'
  task.rows[1].action = 'edit'
  await applyRewrite(root, task)
  const paused = head()
  assert.equal(await canAmendPaused(root), true)
  await assert.rejects(amendPaused(root, paused, async () => true), /先暂存/)
  write('B', '已暂存')
  git('add', 'B')
  write('B', '尚未暂存')
  await assert.rejects(amendPaused(root, a, async () => true), /确认变基/)
  assert.equal(await amendPaused(root, paused, async () => false), false)
  assert.equal(head(), paused)
  const amended = await amendPaused(root, paused, async detail => {
    assert.match(detail, /M  "B"/)
    assert.ok(detail.includes(paused.slice(0, 8)))
    return true
  })
  assert.equal(amended, head())
  assert.notEqual(amended, paused)
  assert.equal(git('show', 'HEAD:B'), '已暂存')
  assert.equal(git('show', ':B'), '已暂存')
  assert.equal(read('B'), '尚未暂存')
  assert.equal(await canAmendPaused(root), false)
  await assert.rejects(amendPaused(root, amended, async () => true), /确认变基/)
  write('B', '已暂存')
  git(...await rebaseConfig(root), 'rebase', '--continue')
  assert.deepEqual(history(), ['initial', '改 A', 'B', 'C'])
  assert.equal(git('show', 'HEAD:B'), '已暂存')
})

test('edit 修正拒绝确认期间同路径内容变更、锁占用和提交钩子失败', async () => {
  const { root, git, plan, commit, write, read, head } = repository()
  const a = commit('A')
  const task = await plan('rebase', [a])
  task.rows[0].action = 'edit'
  await applyRewrite(root, task)
  const paused = head()
  write('A', '第一版')
  git('add', 'A')
  await assert.rejects(amendPaused(root, paused, async () => {
    write('A', '第二版')
    git('add', 'A')
    return true
  }), /已变化/)
  assert.equal(head(), paused)
  assert.equal(git('show', ':A'), '第二版')
  write('.git/index.lock', '其他程序')
  await assert.rejects(amendPaused(root, paused, async () => true), /占用/)
  assert.equal(read('.git/index.lock'), '其他程序')
  fs.unlinkSync(path.join(root, '.git/index.lock'))
  write('.git/hooks/pre-commit', '#!/bin/sh\necho rejected >&2\nexit 1\n')
  fs.chmodSync(path.join(root, '.git/hooks/pre-commit'), 0o755)
  await assert.rejects(amendPaused(root, paused, async () => true), /rejected/)
  assert.equal(head(), paused)
  assert.equal(git('show', ':A'), '第二版')
  assert.equal(fs.existsSync(path.join(root, '.git/index.lock')), false)
})
