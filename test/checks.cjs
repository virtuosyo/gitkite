const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {buildSync} = require('esbuild');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-checks-'));
after(() => fs.rmSync(scratch, {recursive: true, force: true}));
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
  delete process.env[name];
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
const vscodePath = path.join(scratch, 'node_modules', 'vscode');
fs.mkdirSync(vscodePath, {recursive: true});
fs.writeFileSync(path.join(vscodePath, 'index.js'), `
  module.exports = {
    Uri: {file: fsPath => ({fsPath})}, DiagnosticSeverity: {Error: 0, Warning: 1},
    window: {}, commands: {}, languages: {getDiagnostics: () => []}
  };`);
const vscode = require(vscodePath);
buildSync({
  entryPoints: ['commit', 'checks'].map(name => path.resolve(__dirname, '../src/' + name + '.ts')),
  platform: 'node', bundle: true, format: 'cjs', external: ['vscode'], outdir: scratch,
});
const {beforeCommit, formatSelection, listHooks, runChecks} = require(path.join(scratch, 'checks.js'));
const {commit, getChanges, getHunks} = require(path.join(scratch, 'commit.js'));

function repository() {
  const root = fs.mkdtempSync(path.join(scratch, 'repo-'));
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'});
  const write = (file, data, mode) => fs.writeFileSync(path.join(root, file), data, {mode});
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const request = async (select, options) => {
    const {head, branch, files} = await getChanges(root);
    return {repo: root, head, branch, files: files.filter(select).map(file => ({file})),
      message: 'fix(search): 修复空结果', amend: false, options};
  };
  vscode.languages.getDiagnostics = () => [];
  return {root, git, write, request};
}

test('只检查勾选的新增行，跳过未选、既有、删除、二进制和纯重命名内容', async () => {
  const {root, git, write, request} = repository();
  write('before', 'TODO  \n');
  write('delete', 'TODO  \n');
  write('changed', 'TODO old  \nkeep\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('mv', 'before', 'after');
  git('rm', '-q', 'delete');
  write('changed', 'TODO old  \nkeep\n// FIXME\n');
  write('unselected', 'TODO\n');
  git('add', 'unselected');
  const name = '中文 [1]\tname.txt';
  write(name, 'added  \nnormal\n');
  write('binary', Buffer.from('a\0TODO\n'));
  const req = await request(f => f.path !== 'unselected', {message: true});
  const report = await runChecks(root, req);
  assert.equal(report.lines, 3);
  assert.equal(report.count, 2);
  assert.ok(report.issues.some(i => i.path === 'changed' && i.line === 3 && /FIXME/.test(i.message)));
  assert.ok(report.issues.some(i => i.path === name && i.line === 1 && /空白/.test(i.message)));
  assert.equal(git('show', ':unselected'), 'TODO\n');
  await commit(root, req);
  assert.equal(git('show', ':unselected'), 'TODO\n');
  const amend = await request(() => false, {message: true});
  assert.deepEqual(await runChecks(root, {...amend, amend: true}), {lines: 0, issues: [], count: 0});
});

test('文件类型变化不会错配后续文件的行号', {skip: process.platform === 'win32'}, async () => {
  const {root, git, write, request} = repository();
  fs.symlinkSync('link-target', path.join(root, 'one'));
  git('add', 'one');
  git('commit', '-qm', 'base');
  fs.unlinkSync(path.join(root, 'one'));
  write('one', 'TODO new\n');
  write('two', 'clean\nextra \n');
  const report = await runChecks(root, await request(() => true));
  assert.deepEqual(report.issues.map(i => [i.path, i.line]), [['one', 1], ['two', 2]]);
});

test('勾选改动块后，按工作区的行号读取诊断，未选中的暂存与新增行不参与预检', async () => {
  const {root, git, write, request} = repository();
  const file = 'part.ts';
  const base = 'head\n1\n2\n3\n4\nbeta\n5\n6\n7\n8\nend\n';
  write(file, base);
  git('add', file);
  git('commit', '-qm', 'base');
  const staged = base.replace('end', 'TODO staged  ');
  write(file, staged);
  git('add', file);
  write(file, staged.replace('head', 'TODO  \nnext\nextra').replace('beta', 'TODO selected'));
  write('other', 'normal\n');
  const req = await request(() => true);
  const part = req.files.find(item => item.file.path === file);
  const hunks = await getHunks(root, part.file);
  part.hunks = [hunks[1].id];
  vscode.languages.getDiagnostics = ({fsPath}) => fsPath.endsWith(file)
    ? [1, 6, 8, 13].map(n => ({range: {start: {line: n - 1}}, severity: 0, source: 'ts', message: 'line ' + n}))
    : [];
  const report = await runChecks(root, req);
  assert.equal(report.lines, 2);
  assert.equal(report.count, 2);
  assert.ok(report.issues.every(i => i.path === file && i.line === 8));
  assert.ok(report.issues.some(i => i.message.includes('ts 错误 · line 8')));
  assert.equal(git('show', ':' + file), staged);
  write(file, 'fresh\n');
  await assert.rejects(runChecks(root, req), /刷新/);
});

test('可选标题格式、空白和 TODO 检查，出现问题时必须确认，取消不创建提交', async () => {
  const {root, write, request, git} = repository();
  write('a', 'TODO added  \n');
  const req = await request(() => true, {message: true, whitespace: false, todo: false});
  await beforeCommit(root, req);
  req.message = '没有类型';
  const report = await runChecks(root, req);
  assert.equal(report.count, 1);
  assert.match(report.issues[0].message, /提交标题/);
  vscode.window.showWarningMessage = async (title, {modal, detail}) => {
    assert.ok(modal);
    assert.match(title, /1 个问题/);
    assert.match(detail, /提交标题/);
  };
  await assert.rejects(beforeCommit(root, req), /已取消提交/);
  assert.equal(git('status', '--porcelain'), '?? a\n');
  vscode.window.showWarningMessage = async (_title, _opts, label) => label;
  await beforeCommit(root, req);
  await assert.rejects(beforeCommit(root, {...req, message: ' '}), /填写提交消息/);
});

test('当前提交指定作者与 Sign-off，列出并运行自定义目录的 Hooks，预检不执行提交钩子', async () => {
  const {root, write, git, request} = repository();
  fs.mkdirSync(path.join(root, 'hooks'));
  git('config', 'core.hooksPath', 'hooks');
  write('hooks/pre-commit', '#!/bin/sh\necho checked > .git/ran\n', 0o755);
  write('hooks/commit-msg', '#!/bin/sh\necho forced >> "$1"\n', 0o755);
  write('hooks/post-commit', '#!/bin/sh\nexit 1\n', 0o644);
  assert.deepEqual(await listHooks(root), ['pre-commit', 'commit-msg']);
  write('new', 'new\n');
  const req = await request(f => f.path === 'new', {author: '作者 <author@example.invalid>', signoff: true});
  await assert.rejects(commit(root, {...req, options: {author: 'wrong'}}), /姓名/);
  await beforeCommit(root, req);
  assert.ok(!fs.existsSync(path.join(root, '.git/ran')));
  await commit(root, req);
  assert.ok(fs.existsSync(path.join(root, '.git/ran')));
  const log = git('log', '-1', '--format=%an <%ae>%n%B');
  assert.match(log, /作者 <author@example.invalid>/);
  assert.match(log, /Signed-off-by: Test <test@example.invalid>/);
  assert.match(log, /forced/);
  assert.equal(git('config', 'user.name').trim(), 'Test');
  assert.equal(git('config', 'core.hooksPath').trim(), 'hooks');
});

test('手动格式化只操作明确选中的整文件，取消和焦点变化均不触发编辑', async () => {
  const {root, write, request, git} = repository();
  write('one', 'a\n');
  write('two', 'b\n');
  const req = await request(() => true);
  req.files[1].hunks = ['partial'];
  let calls = [];
  vscode.commands.executeCommand = async id => calls.push(id);
  vscode.window.showQuickPick = async () => undefined;
  await formatSelection(root, req);
  vscode.window.showQuickPick = async items => {
    assert.equal(items.length, 2);
    assert.ok(items.every(item => item.description === 'one'));
    return items[0];
  };
  vscode.window.showTextDocument = async () => ({document: {isDirty: false}});
  await assert.rejects(formatSelection(root, req), /编辑器已切换/);
  assert.deepEqual(calls, []);
  vscode.window.showTextDocument = async () => (vscode.window.activeTextEditor = {document: {isDirty: false}});
  await formatSelection(root, req);
  assert.deepEqual(calls, ['editor.action.formatDocument']);
  assert.equal(git('status', '--porcelain'), '?? one\n?? two\n');
});
