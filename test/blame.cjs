const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { buildSync } = require('esbuild')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-blame-'))
after(() => fs.rmSync(scratch, { recursive: true, force: true }))
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete process.env[name]
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM = '1'
const outfile = path.join(scratch, 'annotate.cjs')
buildSync({
  entryPoints: [path.resolve(__dirname, '../src/annotate.ts')],
  platform: 'node', bundle: true, format: 'cjs', outfile,
})
const { readBlame, blameDiff, previousLine } = require(outfile)

const root = fs.mkdtempSync(path.join(scratch, 'repo-'))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd()
const oldPath = process.platform === 'win32' ? '旧 文件.txt' : '旧\t文件 "1".txt'
const file = '-搜索 [1].txt'
const source = { root, file }
const original = Array.from({ length: 40 }, (_, index) => 'original ' + (index + 1)).join('\n') + '\n'
const revised = 'prefix\n' + original.replace('original 27', 'new value')

git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Lin')
git('config', 'user.email', 'lin@example.invalid')
fs.writeFileSync(path.join(root, oldPath), original)
git('add', '--', oldPath)
git('commit', '-qm', '原始内容')
const base = git('rev-parse', 'HEAD')
git('mv', '--', oldPath, file)
fs.writeFileSync(path.join(root, file), revised)
git('commit', '-qam', '修正搜索')
const tip = git('rev-parse', 'HEAD')

test('逐行注解跟随重命名，当前行差异和上一版本定位使用对应路径及行号', async () => {
  const lines = await readBlame(source, 1, 100)
  assert.equal(lines.size, 41)
  const changed = lines.get(28)
  assert.equal(changed.subject, '修正搜索')
  assert.deepEqual(blameDiff(changed), { path: file, oldPath, status: 'R', before: base, after: tip })
  assert.equal(await previousLine(root, changed), 27)
  assert.equal(await previousLine(root, lines.get(1)), 1)
  assert.equal(lines.get(29).hash, base)
  assert.equal(lines.get(29).originalLine, 28)
  assert.equal(lines.get(29).subject, '原始内容')
  assert.equal(blameDiff(lines.get(29)).before, '')
  const earlier = await readBlame({ root, file: oldPath, revision: base }, 27, 27)
  assert.equal(earlier.size, 1)
  assert.equal(earlier.get(27).path, oldPath)
  assert.equal(earlier.get(27).hash, base)
})

test('应用未保存文本后仅把新行标为未提交，原有行的历史随行号移动', async () => {
  const unsaved = 'editor only\n' + revised
  const lines = await readBlame(source, 1, 40, unsaved)
  assert.equal(lines.get(1).hash, '')
  assert.equal(blameDiff(lines.get(1)).after, 'WORKTREE')
  assert.equal(blameDiff(lines.get(1)).before, tip)
  assert.equal(lines.get(29).hash, tip)
  assert.equal(lines.get(29).originalLine, 28)
  assert.equal(git('status', '--porcelain'), '')
  await assert.rejects(readBlame({ ...source, revision: '--contents' }, 1, 1), /无效/)
})
