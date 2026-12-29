const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { buildSync } = require('esbuild');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-commit-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
  delete process.env[name];
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
const outfile = path.join(scratch, 'commit.cjs');
buildSync({
  entryPoints: [path.resolve(__dirname, '../src/commit.ts')],
  platform: 'node', bundle: true, format: 'cjs', outfile,
});
const { changedFiles, getChanges, getHunks, commit, preview } = require(outfile);

function repository() {
  const root = fs.mkdtempSync(path.join(scratch, 'repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const write = (file, data, mode) => fs.writeFileSync(path.join(root, file), data, { mode });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  return { root, git, write };
}

function request({ head, branch }, files, message = 'test commit') {
  return { head, branch, files, message, amend: false };
}

test('侧栏角标与提交列表一致，混合暂存和重命名各算一次，忽略文件不计入', async () => {
  const { root, git, write } = repository();
  write('tracked', 'initial');
  write('before', 'rename');
  write('.gitignore', '*.tmp\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  assert.equal((await changedFiles(root)).length, 0);
  write('tracked', 'staged');
  git('add', 'tracked');
  write('tracked', 'newer');
  git('mv', 'before', 'after');
  fs.mkdirSync(path.join(root, 'sub'));
  write('sub/new', 'new');
  write('sub/ignored.tmp', 'ignored');
  const paths = files => files.map(file => file.path).sort();
  assert.deepEqual(paths(await changedFiles(root)), ['after', 'sub/new', 'tracked']);
  assert.deepEqual(paths((await getChanges(root)).files), paths(await changedFiles(root)));
});

test('首次提交和仅修改提交说明都保留未选文件的暂存内容', async () => {
  const { root, git, write } = repository();
  write('待提交 [1]', 'selected');
  write('staged', 'unrelated');
  git('add', 'staged');
  const state = await getChanges(root);
  assert.equal(state.head, '');
  const selection = request(state, [{ file: state.files.find(item => item.path === '待提交 [1]') }]);
  assert.match(await preview(root, selection), /\+selected/);
  await commit(root, selection);
  assert.equal(git('show', 'HEAD:待提交 [1]'), 'selected');
  const next = await getChanges(root);
  await commit(root, { ...request(next, [], 'reworded'), amend: true });
  assert.equal(git('log', '-1', '--format=%s'), 'reworded\n');
  assert.equal(git('status', '--porcelain'), 'A  staged\n');
  assert.equal(git('show', ':staged'), 'unrelated');
});

test('同文件选择 A，B 留在工作区，C 保持已暂存，过期请求不可复用', async () => {
  const { root, git, write } = repository();
  const name = 'mixed.txt';
  const base = 'alpha\n1\n2\n3\n4\nbeta\n5\n6\n7\n8\ngamma\n';
  const selected = text => text.replace('beta', 'BETA');
  const staged = base.replace('gamma', 'GAMMA');
  const local = selected(staged.replace('alpha', 'one\ntwo\nthree'));
  write(name, base);
  git('add', name);
  git('commit', '-qm', 'base');
  write(name, staged);
  git('add', name);
  write(name, local);
  const state = await getChanges(root);
  const file = state.files[0];
  const hunks = await getHunks(root, file);
  assert.equal(hunks.length, 3);
  const selection = request(state, [{ file, hunks: [hunks[1].id] }]);
  const patch = await preview(root, selection);
  assert.match(patch, /\+BETA/);
  assert.doesNotMatch(patch, /\+GAMMA|\+one/);
  assert.equal(git('show', ':' + name), staged);
  await commit(root, selection);
  assert.equal(git('show', 'HEAD:' + name), selected(base));
  assert.equal(git('show', ':' + name), selected(staged));
  assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), local);
  await assert.rejects(commit(root, selection), /刷新/);
  const next = await getChanges(root);
  write(name, local + 'edited again\n');
  await assert.rejects(commit(root, request(next, [{ file: next.files[0] }])), /刷新/);
  assert.equal(git('show', ':' + name), selected(staged));
});

test('已有锁和拒绝提交的钩子不会损坏索引，格式化钩子可同步暂存区', async () => {
  const { root, git, write } = repository();
  write('file', 'original');
  git('add', 'file');
  git('commit', '-qm', 'base');
  write('file', 'modified');
  write('other', 'unrelated');
  git('add', 'other');
  const state = await getChanges(root);
  const selection = request(state, [{ file: state.files.find(item => item.path === 'file') }]);
  const lock = path.join(root, '.git/index.lock');
  write('.git/index.lock', 'busy');
  await assert.rejects(commit(root, selection), /占用/);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'busy');
  fs.unlinkSync(lock);
  write('.git/hooks/pre-commit', '#!/bin/sh\necho blocked >&2\nexit 1\n', 0o755);
  await assert.rejects(commit(root, selection), /blocked/);
  assert.equal(git('rev-parse', 'HEAD').trim(), state.head);
  assert.equal(git('show', ':file'), 'original');
  assert.equal(fs.existsSync(lock), false);
  write('.git/hooks/pre-commit', '#!/bin/sh\necho formatted > file\ngit add -- file\n');
  await commit(root, selection);
  assert.equal(git('show', 'HEAD:file'), 'formatted\n');
  assert.equal(git('show', ':file'), 'formatted\n');
  assert.equal(git('status', '--porcelain'), 'A  other\n');
});
