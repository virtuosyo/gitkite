const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { buildSync } = require('esbuild');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-saves-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) {
  delete process.env[name];
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_ALLOW_PROTOCOL = 'file';
const outfile = path.join(scratch, 'saves.cjs');
buildSync({
  stdin: {
    contents: "export * from './saves'; export { getChanges } from './commit';",
    resolveDir: path.resolve(__dirname, '../src'),
  },
  platform: 'node', bundle: true, format: 'cjs', outfile,
});
const { getChanges, createSave, listSaves, saveFiles, manageSave, listDeleted, restoreDeleted } = require(outfile);

function repository() {
  const root = fs.mkdtempSync(path.join(scratch, 'repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data);
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  write('one', 'original');
  write('two', 'base');
  write('three', 'base');
  git('add', '-A');
  git('commit', '-qm', 'initial');
  async function options(names, includeUntracked = true) {
    const { head, branch, files } = await getChanges(root);
    return { head, branch, files: names ? files.filter(f => names.includes(f.path)) : files,
      title: '搜索模块改动', includeUntracked };
  }
  return { root, git, write, read, options };
}

test('整文件搁置保留混合暂存、独立路径和二进制新文件，恢复后可重复应用', async () => {
  const { root, git, write, read, options } = repository();
  const special = process.platform === 'win32' ? '文 件[0]' : '文 件[0]\t\n';
  const binary = Buffer.from([0, 1, 255, 2]);
  write('one', 'staged');
  write('two', 'keep staged');
  git('add', 'one', 'two');
  write('one', 'local');
  write('two', 'keep local');
  write('three', 'unselected');
  write(special, binary);
  await createSave(root, 'shelf', await options(['one', special]));
  assert.equal(read('one'), 'original');
  assert.equal(git('show', ':one'), 'original');
  assert.equal(read('two'), 'keep local');
  assert.equal(git('show', ':two'), 'keep staged');
  assert.equal(read('three'), 'unselected');
  assert.equal(fs.existsSync(path.join(root, special)), false);
  assert.equal(git('stash', 'list'), '');
  const [item] = await listSaves(root, 'shelf');
  assert.equal(item.title, '搜索模块改动');
  assert.equal(item.branch, 'main');
  const files = await saveFiles(root, 'shelf', item);
  assert.deepEqual(files.map(f => f.path).sort(), ['one', special].sort());
  const extra = files.find(f => f.path === special);
  assert.equal(extra.before, '');
  assert.deepEqual(execFileSync('git', ['show', extra.after + ':' + special], { cwd: root }), binary);
  await manageSave(root, 'shelf', item, 'apply');
  assert.equal(read('one'), 'local');
  assert.equal(git('show', ':one'), 'staged');
  assert.equal(read('two'), 'keep local');
  assert.equal(git('show', ':two'), 'keep staged');
  assert.deepEqual(fs.readFileSync(path.join(root, special)), binary);
  assert.equal((await listSaves(root, 'shelf')).length, 1);
  await assert.rejects(manageSave(root, 'shelf', item, 'pop'), /本地改动/);
  assert.equal((await listSaves(root, 'shelf')).length, 1);
  git('restore', '--source=HEAD', '--staged', '--worktree', 'one');
  fs.unlinkSync(path.join(root, special));
  await manageSave(root, 'shelf', item, 'pop');
  assert.equal(read('one'), 'local');
  assert.equal((await listSaves(root, 'shelf')).length, 0);
});

test('同名搁置互相独立，重命名使旧操作失效，最近删除可查看和还原', async () => {
  const { root, git, write, options } = repository();
  write('one', 'changed');
  await createSave(root, 'shelf', await options());
  const [item] = await listSaves(root, 'shelf');
  write('two', 'changed');
  await createSave(root, 'shelf', await options());
  assert.equal((await listSaves(root, 'shelf')).length, 2);
  await manageSave(root, 'shelf', item, 'rename', '改名后的记录');
  await assert.rejects(manageSave(root, 'shelf', item, 'drop'), /刷新/);
  const renamed = (await listSaves(root, 'shelf')).find(f => f.id === item.id);
  assert.equal(renamed.title, '改名后的记录');
  assert.equal(renamed.date, item.date);
  await manageSave(root, 'shelf', renamed, 'drop');
  assert.equal((await listSaves(root, 'shelf')).length, 1);
  const [deleted] = await listDeleted(root);
  assert.equal(deleted.hash, renamed.hash);
  assert.equal((await saveFiles(root, 'shelf', deleted))[0].path, 'one');
  await restoreDeleted(root, deleted);
  assert.equal((await listDeleted(root)).length, 0);
  assert.equal((await listSaves(root, 'shelf')).length, 2);
  assert.equal(git('status', '--porcelain'), '');
});

test('搁置重命名、删除、新增文件，旧选择和部分选择会被拒绝', async () => {
  const { root, git, write, options } = repository();
  git('mv', 'one', 'renamed');
  fs.unlinkSync(path.join(root, 'two'));
  write('added', 'tracked');
  git('add', 'added');
  const opts = await options();
  const original = git('status', '--porcelain');
  await assert.rejects(createSave(root, 'shelf', { ...opts, files: [{ ...opts.files[0], hunks: ['x'] }] }), /整个文件/);
  write('added', 'updated');
  await assert.rejects(createSave(root, 'shelf', opts), /刷新/);
  assert.deepEqual(await listSaves(root, 'shelf'), []);
  git('restore', 'added');
  await createSave(root, 'shelf', await options());
  assert.equal(git('status', '--porcelain'), '');
  const [item] = await listSaves(root, 'shelf');
  await manageSave(root, 'shelf', item, 'pop');
  assert.equal(git('status', '--porcelain'), original);
});

test('原生储藏区支持可选未跟踪文件，编号变化后拒绝旧的删除请求', async () => {
  const { root, git, write, options, read } = repository();
  write('one', 'staged');
  git('add', 'one');
  write('one', 'working');
  write('new', 'untracked');
  await createSave(root, 'stash', await options(undefined, false));
  assert.equal(read('new'), 'untracked');
  assert.equal(read('one'), 'original');
  const [first] = await listSaves(root, 'stash');
  assert.equal(first.title, '搜索模块改动');
  assert.equal(first.id, 'stash@{0}');
  assert.equal((await saveFiles(root, 'stash', first))[0].path, 'one');
  await createSave(root, 'stash', await options());
  assert.equal(git('status', '--porcelain'), '');
  await assert.rejects(manageSave(root, 'stash', first, 'drop'), /刷新/);
  const [second, earlier] = await listSaves(root, 'stash');
  assert.equal(first.hash, earlier.hash);
  assert.equal((await saveFiles(root, 'stash', second))[0].path, 'new');
  await manageSave(root, 'stash', second, 'pop');
  assert.equal(read('new'), 'untracked');
  await manageSave(root, 'stash', first, 'apply');
  assert.equal(read('one'), 'working');
  assert.equal(git('show', ':one'), 'staged');
  await manageSave(root, 'stash', first, 'drop');
  assert.equal(git('stash', 'list'), '');
});

test('只搁置新文件，在恢复和清理时保护被忽略的同名本地文件', async () => {
  const { root, git, write, read, options } = repository();
  write('new', 'from shelf');
  await createSave(root, 'shelf', await options());
  const [item] = await listSaves(root, 'shelf');
  assert.equal(git('status', '--porcelain'), '');
  write('.git/info/exclude', 'new\none\n');
  write('new', 'ignored replacement');
  await assert.rejects(manageSave(root, 'shelf', item, 'pop'), /已存在/);
  assert.equal(read('new'), 'ignored replacement');
  fs.unlinkSync(path.join(root, 'new'));
  await manageSave(root, 'shelf', item, 'pop');
  assert.equal(read('new'), 'from shelf');
  git('rm', '--cached', 'one');
  write('one', 'ignored local content');
  await assert.rejects(createSave(root, 'shelf', await options()), /已存在/);
  assert.equal(read('one'), 'ignored local content');
  assert.deepEqual(await listSaves(root, 'shelf'), []);
});

for (const kind of ['shelf', 'stash']) {
  test(kind + ' 弹出遇到跨分支冲突时保留原始记录', async () => {
    const { root, git, write, options } = repository();
    write('one', 'saved\n');
    await createSave(root, kind, await options());
    const [item] = await listSaves(root, kind);
    git('switch', '-qc', 'new');
    write('one', 'elsewhere\n');
    git('commit', '-qam', 'diverge');
    await assert.rejects(manageSave(root, kind, item, 'pop'));
    assert.equal((await listSaves(root, kind))[0].hash, item.hash);
    assert.equal(git('diff', '--name-only', '--diff-filter=U'), 'one');
  });
}
