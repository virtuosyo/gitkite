const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { buildSync } = require('esbuild');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-actions-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) {
  delete process.env[name];
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_ALLOW_PROTOCOL = 'file';
process.env.GIT_TERMINAL_PROMPT = '0';

// Keep the actual Git command runner. Only VS Code's prompt and editor APIs are simulated.
const vscodePath = path.join(scratch, 'node_modules', 'vscode');
fs.mkdirSync(vscodePath, { recursive: true });
fs.writeFileSync(path.join(vscodePath, 'index.js'), 'module.exports = { window: {}, workspace: {} };');
const vscode = require(vscodePath);
const outfile = path.join(scratch, 'actions.cjs');
buildSync({
  entryPoints: [path.resolve(__dirname, '../src/actions.ts')],
  platform: 'node', bundle: true, format: 'cjs', external: ['vscode'], outfile,
});
const actions = require(outfile);

function prompts() {
  const ui = { confirm: true, questions: [] };
  vscode.workspace.textDocuments = [];
  Object.assign(vscode.window, {
    async showWarningMessage(title, { modal, detail }, label) {
      assert.equal(modal, true);
      ui.questions.push({ title, detail });
      ui.onPrompt?.();
      return ui.confirm ? label : undefined;
    },
    async showInformationMessage() {},
    async showQuickPick(items) { return items[0]; },
    async showInputBox({ value, validateInput }) {
      const answer = ui.input ?? value;
      assert.equal(await validateInput(answer), undefined);
      return answer;
    },
  });
  return ui;
}

function repository() {
  const root = fs.mkdtempSync(path.join(scratch, 'repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
  const write = (file, data) => fs.writeFileSync(path.join(root, file), data + '\n');
  function commit(file, data) {
    write(file, data);
    git('add', '--', file);
    git('commit', '-qm', data);
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const base = commit('base', 'base');
  const ui = prompts();
  const state = () => actions.getWorkspace(root, [root]);
  async function run(action, name, input) {
    const before = await state();
    const ref = before.refs.find(item => item.name === name);
    if (name) assert.ok(ref, name);
    ui.input = input;
    await actions.branchAction(root, action, ref, before);
    return state();
  }
  const pick = async ids => actions.cherryPick(root, await state(), ids);
  const finish = async abort => actions.finishOperation(root, await state(), abort);
  return { root, git, write, commit, base, ui, state, run, pick, finish };
}

test('创建与重命名分支、取消和确认合并、删除已合并分支、签出标签', async () => {
  const { git, run, commit, ui, state } = repository();
  assert.equal((await run('create', undefined, 'feat/test')).branch, 'feat/test');
  const topic = commit('a', 'feature');
  assert.equal((await run('rename', 'feat/test', 'topic/a')).branch, 'topic/a');
  assert.equal((await run('checkout', 'main')).branch, 'main');
  await run('rename', 'topic/a', 'topic/a-new');
  const main = commit('b', 'main');
  ui.confirm = false;
  assert.equal((await run('merge', 'topic/a-new')).head, main);
  ui.confirm = true;
  assert.equal((await run('merge', 'topic/a-new')).branch, 'main');
  assert.equal(git('rev-parse', 'HEAD^1'), main);
  assert.equal(git('rev-parse', 'HEAD^2'), topic);
  assert.match(ui.questions.at(-1).title, /topic\/a-new.*main/);
  await run('delete', 'topic/a-new');
  assert.deepEqual((await state()).refs.map(ref => ref.name), ['main']);
  git('tag', '-a', 'v1', '-m', 'v1', topic);
  const detached = await run('checkout', 'v1');
  assert.equal(detached.head, topic);
  assert.equal(detached.branch, '');
});

test('使用本地裸仓库验证推送预览、首次发布、异名跟踪、提取与快进更新', async () => {
  const { root, git, base, ui, run, commit } = repository();
  const remote = path.join(scratch, 'origin.git');
  const remoteGit = (...args) => git('--git-dir=' + remote, ...args);
  git('init', '-q', '--bare', '-b', 'main', remote);
  git('remote', 'add', 'origin', remote);
  ui.confirm = false;
  await actions.push(root, base);
  assert.equal(remoteGit('branch'), '');
  ui.confirm = true;
  await actions.push(root, base);
  assert.equal(remoteGit('rev-parse', 'main'), base);
  assert.match(ui.questions.at(-1).title, /main.*origin\/main/);
  assert.match(ui.questions.at(-1).detail, /base/);
  assert.equal(git('rev-parse', '--abbrev-ref', '@{u}'), 'origin/main');
  const second = commit('new', 'next');
  await assert.rejects(actions.push(root, base), /当前分支/);
  await actions.push(root, second);
  assert.equal(remoteGit('rev-parse', 'main'), second);
  assert.match(ui.questions.at(-1).detail, /next/);
  assert.doesNotMatch(ui.questions.at(-1).detail, /base/);
  const local = await run('checkout', 'origin/main', 'mirror');
  assert.equal(local.branch, 'mirror');
  assert.equal(git('rev-parse', '--abbrev-ref', '@{u}'), 'origin/main');
  const third = commit('third', 'third');
  await actions.push(root, third);
  assert.equal(remoteGit('rev-parse', 'main'), third);
  assert.match(ui.questions.at(-1).title, /mirror.*origin\/main/);
  await run('checkout', 'main');
  await run('fetch');
  assert.equal((await run('pull')).head, third);
});

test('多选优选时去重并按提交先后执行，合并提交需要指定主线', async () => {
  const { run, git, commit, pick, ui } = repository();
  await run('create', 'main', 'topic');
  const first = commit('topic', 'first');
  const second = commit('topic', 'second');
  await run('checkout', 'main');
  commit('a', 'another');
  await pick([second, first, second]);
  assert.equal(git('show', 'HEAD:topic'), 'second');
  assert.equal(git('log', '-2', '--format=%s'), 'second\nfirst');
  assert.match(ui.questions.at(-1).title, /2 个/);
  assert.match(ui.questions.at(-1).detail, /first[\s\S]*second/);
  const merge = await run('merge', 'topic');
  await assert.rejects(pick([merge.head]), /主线/);
});

for (const operation of ['merge', 'cherry-pick']) {
  test(operation + ' 检测冲突、中止恢复、解决并暂存后继续', async () => {
    const { run, git, commit, write, pick, state, finish } = repository();
    await run('create', 'main', 'topic');
    const theirs = commit('base', 'theirs');
    await run('checkout', 'main');
    const ours = commit('base', 'ours');
    const conflict = () => operation === 'merge' ? run('merge', 'topic') : pick([theirs]);
    await assert.rejects(conflict());
    const conflicted = await state();
    assert.equal(conflicted.operation, operation);
    assert.deepEqual(conflicted.conflicts, ['base']);
    await assert.rejects(finish(false), /冲突/);
    await assert.rejects(run('checkout', 'topic'), /进行中/);
    await finish(true);
    assert.equal((await state()).operation, undefined);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('rev-parse', 'HEAD'), ours);

    await assert.rejects(conflict());
    write('base', 'resolved');
    git('add', 'base');
    assert.deepEqual((await state()).conflicts, []);
    await finish(false);
    assert.equal((await state()).operation, undefined);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('show', 'HEAD:base'), 'resolved');
  });
}

test('存在未保存的编辑或确认期间分支已更新时阻止操作', async () => {
  const { root, run, commit, ui, state } = repository();
  await run('create', 'main', 'topic');
  commit('x', 'x');
  await run('checkout', 'main');
  const fileName = path.join(root, 'base');
  vscode.workspace.textDocuments = [{ isDirty: true, fileName, uri: { scheme: 'file', fsPath: fileName } }];
  await assert.rejects(run('checkout', 'topic'), /请先保存/);
  vscode.workspace.textDocuments = [];
  ui.onPrompt = () => commit('other', 'other');
  await assert.rejects(run('merge', 'topic'), /已更新/);
  assert.equal((await state()).branch, 'main');
});

for (const op of ['rebase','revert']) {
  test(op + ' 既有操作可中止、暂存后能继续', async () => {
    const {git,commit,write,run,state,finish} = repository();
    const first = commit('base','first');
    await run('create','main','topic');
    commit('base','topic');
    await run('checkout','main');
    const original = commit('base','main');
    const conflict = () => op==='rebase' ? git('rebase','topic') : git('revert','--no-edit',first);
    assert.throws(conflict);
    assert.equal((await state()).operation, op);
    await assert.rejects(finish(false), /冲突/);
    await finish(true);
    assert.equal(git('rev-parse','HEAD'),original);
    assert.throws(conflict);
    write('base','resolved');
    git('add','base');
    await finish(false);
    assert.equal((await state()).operation, undefined);
    assert.equal(git('show','HEAD:base'),'resolved');
  });
}

test('恢复储藏的冲突没有 MERGE_HEAD，也要出现在工作台',async()=>{
  const {git,commit,write,state,finish} = repository();
  write('base','stash');
  git('stash','push','-m','change');
  commit('base','ours');
  assert.throws(()=>git('stash','apply'));
  const pending=await state();
  assert.equal(pending.operation,undefined);
  assert.deepEqual(pending.conflicts,['base']);
  await assert.rejects(finish(true), /没有可继续/);
  assert.match(git('stash','list'),/change/);
});

function pausedRebase() {
  const fixture = repository();
  const {git, commit} = fixture;
  commit('unrelated', 'base note');
  git('switch', '-qc', 'upstream');
  commit('base', 'upstream change');
  git('switch', '-q', 'main');
  commit('base', 'my change');
  assert.throws(() => git('rebase', 'upstream'));
  return fixture;
}

for (const skip of [false, true]) {
  const label = skip ? '跳过' : '中止';
  test('变基' + label + '阻止额外未暂存改动，列出将丢弃的暂存路径并在确认后重新校验', async () => {
    const {root, git, state, write, ui} = pausedRebase();
    const finish = async () => actions.finishOperation(root, await state(), !skip, skip);
    const content = () => fs.readFileSync(path.join(root, 'unrelated'), 'utf8');
    git('update-index', '--assume-unchanged', 'unrelated');
    write('unrelated', 'important local changes');
    await assert.rejects(finish(), /假定未修改/);
    git('update-index', '--no-assume-unchanged', 'unrelated');
    git('rm', '--cached', 'unrelated');
    write('.git/info/exclude', 'unrelated');
    await assert.rejects(finish(), /未暂存.*unrelated/);
    git('restore', '--staged', 'unrelated');
    await assert.rejects(finish(), /未暂存.*unrelated/);
    assert.equal(content(), 'important local changes\n');
    assert.equal(ui.questions.length, 0);
    git('add', 'unrelated');
    ui.confirm = false;
    await finish();
    assert.match(ui.questions.at(-1).detail, /暂存改动也将丢失[\s\S]*unrelated/);
    assert.equal(git('show', ':unrelated'), 'important local changes');
    ui.confirm = true;
    ui.onPrompt = () => {
      write('unrelated', 'new staged content');
      git('add', 'unrelated');
    };
    await assert.rejects(finish(), /暂存区已变化/);
    assert.equal(git('show', ':unrelated'), 'new staged content');
    ui.onPrompt = () => write('unrelated', 'new local content');
    await assert.rejects(finish(), /未暂存/);
    assert.equal(content(), 'new local content\n');
    git('add', 'unrelated');
    ui.onPrompt = () => write('base', 'new conflict resolution');
    await assert.rejects(finish(), /工作区.*已变化/);
    assert.equal((await state()).operation, 'rebase');
    ui.onPrompt = undefined;
    await finish();
    assert.equal((await state()).operation, undefined);
    assert.equal(content(), 'base note\n');
    assert.equal(git('show', 'HEAD:base'), skip ? 'upstream change' : 'my change');
  });
}

test('外部交互式变基后续有 reword 时引导终端，不自动接受原提交消息', async () => {
  const {root, git, commit, state, finish, ui} = repository();
  const first = commit('one', 'first');
  commit('two', 'second');
  const last = commit('three', 'third');
  const editor = "sh -c 'sed -e \"1s/^pick/edit/\" -e \"2s/^pick/reword/\" \"$1\" > \"$1.b\" && cp \"$1.b\" \"$1\"' todo";
  git('-c', 'sequence.editor=' + editor, 'rebase', '-i', 'HEAD~3');
  await assert.rejects(finish(false), /终端.*git rebase --continue/);
  assert.equal(ui.questions.length, 0);
  assert.equal(git('rev-parse', 'HEAD'), first);
  assert.equal((await state()).operation, 'rebase');
  assert.match(fs.readFileSync(path.join(root, '.git/rebase-merge/git-rebase-todo'), 'utf8'), /^reword /);
  await finish(true);
  assert.equal(git('rev-parse', 'HEAD'), last);
});

test('由插件发起的变基暂停后仍会应用计划中的 reword', async () => {
  const {root, git, commit, state, finish} = repository();
  const first = commit('one', 'first');
  const last = commit('two', 'second');
  const bundle = path.join(scratch, 'rewrite.cjs');
  buildSync({entryPoints:[path.resolve(__dirname, '../src/rewrite.ts')], platform:'node', bundle:true, format:'cjs', outfile:bundle});
  const {planRewrite, applyRewrite} = require(bundle);
  const plan = await planRewrite(root, {mode:'rebase', branch:'main', head:last, ids:[first]});
  plan.rows[0].action = 'edit';
  plan.rows[1].action = 'reword';
  plan.rows[1].message = '#42 revised';
  await applyRewrite(root, plan);
  assert.equal((await state()).operation, 'rebase');
  await finish(false);
  assert.equal(git('log', '-1', '--format=%s'), '#42 revised');
  assert.equal((await state()).operation, undefined);
});

for (const step of ['abort', 'continue', 'skip']) {
  test('变基 --' + step + ' 在确认前后保护暂停期间新建的未跟踪和忽略文件', async () => {
    const {root, git, commit, write, ui, state} = repository();
    const paused = commit('one', 'first');
    const original = commit('future', 'original');
    const editor = "sh -c 'sed \"1s/^pick/edit/\" \"$1\" > \"$1.b\" && cp \"$1.b\" \"$1\"' todo";
    git('-c', 'sequence.editor=' + editor, 'rebase', '-i', 'HEAD~2');
    const finish = async () => actions.finishOperation(root, await state(), step === 'abort', step === 'skip');
    const file = path.join(root, 'future');
    assert.equal(git('rev-parse', 'HEAD'), paused);
    assert.equal(fs.existsSync(file), false);
    write('future', 'valuable');
    await assert.rejects(finish(), /未跟踪.*future/);
    write('.git/info/exclude', 'future');
    assert.equal(git('status', '--porcelain'), '');
    await assert.rejects(finish(), /忽略.*future/);
    assert.equal(ui.questions.length, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), 'valuable\n');
    fs.renameSync(file, path.join(root, 'saved'));
    ui.onPrompt = () => write('future', 'created during confirmation');
    await assert.rejects(finish(), /忽略.*future/);
    assert.equal(ui.questions.length, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), 'created during confirmation\n');
    assert.equal((await state()).operation, 'rebase');
    fs.renameSync(file, path.join(root, 'other'));
    ui.onPrompt = undefined;
    await finish();
    assert.equal((await state()).operation, undefined);
    if (step === 'abort') assert.equal(git('rev-parse', 'HEAD'), original);
    assert.equal(fs.readFileSync(file, 'utf8'), 'original\n');
    assert.equal(fs.readFileSync(path.join(root, 'saved'), 'utf8'), 'valuable\n');
    assert.equal(fs.readFileSync(path.join(root, 'other'), 'utf8'), 'created during confirmation\n');
  });
}

