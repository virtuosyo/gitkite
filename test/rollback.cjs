const {test, after} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {execFileSync} = require('node:child_process')
const {buildSync} = require('esbuild')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-rollback-'))
after(() => fs.rmSync(scratch, {recursive: true, force: true}))
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) {
  delete process.env[key]
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.GIT_ALLOW_PROTOCOL = 'file'
const moduleDir = path.join(scratch, 'node_modules', 'vscode')
fs.mkdirSync(moduleDir, {recursive: true})
fs.writeFileSync(path.join(moduleDir, 'index.js'), 'module.exports = {window: {}, workspace: {}}')
const vscode = require(moduleDir)
const outfile = path.join(scratch, 'rollback.cjs')
buildSync({
  stdin: {
    contents: "export * from './rollback'; export * from './saves'; export {getChanges} from './commit';",
    resolveDir: path.resolve(__dirname, '../src'),
  },
  platform: 'node', bundle: true, format: 'cjs', external: ['vscode'], outfile,
})
const {rollback, getChanges, listSaves, manageSave, saveFiles} = require(outfile)

function repository() {
  const root = fs.mkdtempSync(path.join(scratch, 'repo-'))
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'}).trimEnd()
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data)
  const read = file => fs.readFileSync(path.join(root, file), 'utf8')
  const exists = file => fs.existsSync(path.join(root, file))
  const remove = file => fs.unlinkSync(path.join(root, file))
  const ui = {choice: 0, questions: [], current: true}
  vscode.workspace.textDocuments = []
  vscode.window.showWarningMessage = async (title, {modal, detail}, ...options) => {
    assert.equal(modal, true)
    ui.questions.push({title, detail, options})
    ui.onPrompt?.()
    return options[ui.choice]
  }
  const select = async (...names) => {
    const {head, branch, files} = await getChanges(root)
    return {head, branch, files: files.filter(file => names.includes(file.path))}
  }
  const run = async (...names) => rollback(root, await select(...names), () => ui.current)
  const list = () => listSaves(root, 'shelf')
  const undo = async (action = 'apply') => manageSave(root, 'shelf', (await list())[0], action)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  for (const file of ['one', 'two', 'three', 'four']) write(file, 'base ' + file)
  git('add', '-A')
  git('commit', '-qm', 'initial')
  return {root, git, ui, write, read, remove, exists, select, run, list, undo}
}

test('批量默认只撤混合文件的未暂存版本，纯暂存回 HEAD，备份恢复两层且不碰未选文件', async () => {
  const {root, git, ui, write, read, run, list, undo} = repository()
  write('one', 'stage one')
  write('two', 'stage two')
  write('four', 'stage four')
  git('add', 'one', 'two', 'four')
  write('one', 'work one')
  write('three', 'work three')
  write('four', 'work four')
  const result = await run('one', 'two', 'three')
  assert.equal(result.count, 3)
  assert.match(ui.questions[0].detail, /"three"[\s\S]*"two"[\s\S]*"one"/)
  assert.equal(ui.questions[0].options.length, 2)
  assert.equal(read('one'), 'stage one')
  assert.equal(git('show', ':one'), 'stage one')
  assert.equal(read('two'), 'base two')
  assert.equal(git('show', ':two'), 'base two')
  assert.equal(read('three'), 'base three')
  assert.equal(read('four'), 'work four')
  assert.equal(git('show', ':four'), 'stage four')
  const [backup] = await list()
  assert.equal(backup.title, result.backup)
  const preview = await saveFiles(root, 'shelf', backup)
  assert.deepEqual(preview.map(f => f.path).sort(), ['one','three','two'])
  const one = preview.find(f => f.path === 'one')
  assert.equal(git('show', one.before + ':one'), 'stage one')
  assert.equal(git('show', one.after + ':one'), 'work one')
  assert.equal(git('show', backup.hash + ':four'), 'base four')
  assert.equal(git('stash', 'list'), '')
  await manageSave(root, 'shelf', backup, 'rename', '重命名备份')
  git('add', 'four')
  await undo('pop')
  assert.equal(read('one'), 'work one')
  assert.equal(git('show', ':one'), 'stage one')
  assert.equal(read('two'), 'stage two')
  assert.equal(git('show', ':two'), 'stage two')
  assert.equal(read('three'), 'work three')
  assert.equal(git('show', ':three'), 'base three')
  assert.equal(git('show', ':four'), 'work four')
  assert.deepEqual(await list(), [])
})

test('混合文件可明确选择连暂存回滚，工作区恰好等于 HEAD 也能还原', async () => {
  const {git, ui, write, read, run, undo} = repository()
  write('one', 'stage')
  write('two', 'stage2')
  git('add', 'one', 'two')
  write('one', 'work')
  write('two', 'base two')
  ui.choice = 1
  await run('one', 'two')
  assert.equal(git('status', '--porcelain'), '')
  await undo()
  assert.equal(read('one'), 'work')
  assert.equal(git('show', ':one'), 'stage')
  assert.equal(read('two'), 'base two')
  assert.equal(git('show', ':two'), 'stage2')
})

test('已删除、混合删除和二进制文件回滚后能原样恢复', async () => {
  const {root, git, write, read, remove, exists, run, undo} = repository()
  const buf = Buffer.from([0, 255, 1, 27, 0])
  write('one', buf)
  remove('two')
  git('rm', '-q', 'three')
  write('four', 'kept in index')
  git('add', 'four')
  remove('four')
  await run('one', 'two', 'three', 'four')
  assert.equal(read('one'), 'base one')
  assert.equal(read('two'), 'base two')
  assert.equal(read('three'), 'base three')
  assert.equal(read('four'), 'kept in index')
  await undo()
  assert.deepEqual(fs.readFileSync(path.join(root, 'one')), buf)
  for (const name of ['two', 'three', 'four']) assert.equal(exists(name), false)
  assert.equal(git('show', ':two'), 'base two')
  assert.equal(git('ls-files', 'three'), '')
  assert.equal(git('show', ':four'), 'kept in index')
})

test('纯新增和未跟踪文件不会移除，新增后继续修改或删除仅撤未暂存部分', async () => {
  const {git, ui, write, read, remove, exists, run, list, undo} = repository()
  write('new', 'added')
  write('other', 'second')
  await assert.rejects(run('new'), /未跟踪/)
  git('add', 'new', 'other')
  await assert.rejects(run('new'), /新增/)
  assert.equal(ui.questions.length, 0)
  assert.deepEqual(await list(), [])
  write('new', 'modified')
  remove('other')
  await run('new', 'other')
  assert.equal(ui.questions[0].options.length, 1)
  assert.equal(read('new'), 'added')
  assert.equal(read('other'), 'second')
  await undo()
  assert.equal(read('new'), 'modified')
  assert.equal(exists('other'), false)
  assert.equal(git('show', ':new'), 'added')
  assert.equal(git('show', ':other'), 'second')
})

test('回滚重命名确认新旧路径，旧名或恢复目标有忽略文件时停止', async () => {
  const {git, ui, write, read, remove, exists, run, list, undo} = repository()
  git('mv', 'one', 'renamed')
  write('.git/info/exclude', 'one\nrenamed\n')
  write('one', 'local')
  await assert.rejects(run('renamed'), /已存在/)
  assert.deepEqual(await list(), [])
  assert.equal(read('one'), 'local')
  remove('one')
  await run('renamed')
  assert.match(ui.questions.at(-1).detail, /"one" → "renamed"/)
  assert.equal(exists('renamed'), false)
  assert.equal(read('one'), 'base one')
  write('renamed', 'other')
  await assert.rejects(undo(), /已存在/)
  assert.equal(read('renamed'), 'other')
  remove('renamed')
  await undo()
  assert.equal(exists('one'), false)
  assert.equal(read('renamed'), 'base one')
  assert.equal(git('show', ':renamed'), 'base one')
})

test('取消、切换仓库、未保存、选择过期、同路径暂存变化与并发修改均停止', async () => {
  const {root, git, ui, write, read, select, run, list} = repository()
  const dirty = () => {
    vscode.workspace.textDocuments = [{isDirty: true, fileName:'one', uri: {scheme: 'file', fsPath: path.join(root, 'one')}}]
  }
  write('one', 'work')
  const selected = await select('one')
  ui.choice = -1
  assert.equal(await run('one'), false)
  ui.choice = 0
  ui.onPrompt = () => { ui.current = false }
  await assert.rejects(run('one'), /仓库已切换/)
  ui.current = true
  ui.onPrompt = dirty
  await assert.rejects(run('one'), /请先保存/)
  await assert.rejects(run('one'), /请先保存/)
  vscode.workspace.textDocuments = []
  ui.onPrompt = () => write('one', 'updated')
  await assert.rejects(run('one'), /已变化/)
  await assert.rejects(rollback(root, selected, () => true), /已变化/)
  assert.equal(read('one'), 'updated')
  ui.onPrompt = () => git('add', 'one')
  await assert.rejects(run('one'), /已变化/)
  assert.equal(git('show', ':one'), 'updated')
  ui.onPrompt = () => git('switch','-qc','other')
  await assert.rejects(run('one'), /已变化/)
  assert.deepEqual(await list(), [])
})

test('有冲突或仅从暂存区删除而仍有同名本地文件时拒绝，忽略文件也受保护', async () => {
  const {git, ui, write, read, run, list} = repository()
  git('rm','--cached','one')
  await assert.rejects(run('one'), /未跟踪/)
  write('.git/info/exclude', 'one\n')
  await assert.rejects(run('one'), /已存在/)
  assert.equal(read('one'), 'base one')
  git('restore', '--staged', 'one')
  git('switch','-qc','topic')
  write('two', 'theirs')
  git('commit','-qam','theirs')
  git('switch','-q','main')
  write('two', 'ours')
  git('commit','-qam','ours')
  assert.throws(() => git('merge', 'topic'))
  write('three', 'work')
  await assert.rejects(run('three'), /冲突/)
  assert.equal(read('three'), 'work')
  assert.equal(ui.questions.length, 0)
  assert.deepEqual(await list(), [])
})

test('混合回滚的备份拒绝覆盖新工作、已改变暂存版本或新 HEAD', async () => {
  const {git, write, read, run, list, undo} = repository()
  write('one', 'original stage')
  git('add', 'one')
  write('one', 'original work')
  await run('one')
  write('one', 'updated')
  await assert.rejects(undo('pop'), /本地改动/)
  git('add', 'one')
  await assert.rejects(undo('pop'), /暂存区与回滚时不同/)
  assert.equal(read('one'), 'updated')
  assert.equal(git('show', ':one'), 'updated')
  git('commit', '-qm', 'moved')
  await assert.rejects(undo('pop'), /基准提交/)
  assert.equal((await list()).length, 1)
})

test('混合重命名可选保留或撤回暂存，撤回后再次恢复时保留文件内容', async () => {
  for (const choice of [0, 1]) {
    const {git, ui, write, read, exists, run, undo} = repository()
    const to = process.platform === 'win32' ? '新 [0] 名' : '新 [0]\t\n名'
    git('mv', 'one', to)
    write(to, 'changed after move')
    ui.choice = choice
    await run(to)
    assert.equal(exists('one'), !!choice)
    assert.equal(exists(to), !choice)
    assert.equal(read(choice ? 'one' : to), 'base one')
    await undo()
    assert.equal(exists('one'), false)
    assert.equal(read(to), 'changed after move')
    assert.equal(git('show', ':' + to), 'base one')
  }
})

test('禁止整批覆盖特殊文件，包括暂存删除的符号链接', {skip: process.platform === 'win32'}, async () => {
  const {root, git, write, read, run, list} = repository()
  fs.symlinkSync('one', path.join(root, 'shortcut'))
  git('add', 'shortcut')
  git('commit', '-qm', 'symlink')
  git('rm', '-q', 'shortcut')
  write('one', 'work')
  await assert.rejects(run('one', 'shortcut'), /普通文件/)
  assert.equal(read('one'), 'work')
  assert.deepEqual(await list(), [])
})

test('索引锁占用时停止，备份创建后文件被 Git 钩子改写也不会覆盖', async () => {
  const {root, write, read, remove, run, list} = repository()
  write('one', 'work')
  write('.git/index.lock', 'other process')
  await assert.rejects(run('one'), /占用/)
  assert.equal(read('.git/index.lock'), 'other process')
  remove('.git/index.lock')
  write('.git/hooks/reference-transaction', '#!/bin/sh\nif test "$1" = committed; then printf external > one; fi\n')
  fs.chmodSync(path.join(root, '.git/hooks/reference-transaction'), 0o755)
  await assert.rejects(run('one'), /已保存搁置/)
  assert.equal(read('one'), 'external')
  assert.equal((await list()).length, 1)
})

test('Git 清理过滤器无法还原工作区原文时，整批回滚停止', async () => {
  const {git, write, read, run, list} = repository()
  git('config', 'filter.dropx.clean', 'tr -d X')
  write('.gitattributes', 'one filter=dropx\n')
  write('one', 'keep X here')
  write('two', 'also keep')
  await assert.rejects(run('one', 'two'), /无法无损备份/)
  assert.equal(read('one'), 'keep X here')
  assert.equal(read('two'), 'also keep')
  assert.deepEqual(await list(), [])
})
