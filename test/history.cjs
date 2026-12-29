const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { buildSync } = require('esbuild');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-history-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
  delete process.env[name];
}
process.env.GIT_CONFIG_GLOBAL = path.join(scratch, 'empty.gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
const outfile = path.join(scratch, 'history.cjs');
buildSync({
  entryPoints: [path.resolve(__dirname, '../src/history.ts')],
  platform: 'node', bundle: true, format: 'cjs', outfile,
});
const { getRefs, getLog, getDetails, getTreeDiff, getRangeDiff, recentBranches } = require(outfile);

const root = fs.mkdtempSync(path.join(scratch, 'repo-'));
const env = { ...process.env, GIT_AUTHOR_NAME: 'Lin', GIT_AUTHOR_EMAIL: 'lin@example.invalid' };
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env }).trimEnd();
const write = (name, content) => fs.writeFileSync(path.join(root, name), content);
function commit(day, message) {
  const date = '2025-01-' + day + 'T12:00:00';
  env.GIT_AUTHOR_DATE = date;
  env.GIT_COMMITTER_DATE = date;
  git('add', '-A');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}

const original = '旧 文件.txt';
const renamed = process.platform === 'win32' ? '-新 [1].txt' : '-新 [1]\t文件\n.txt';
const main = 'refs/heads/main';
const feature = 'refs/heads/feature/search';
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
write(original, 'original content\n');
const base = commit('01', 'initial');
git('branch', 'feature/search');
git('mv', '--', original, renamed);
const moved = commit('02', 'rename');
write('middle.txt', 'middle\n');
const middle = commit('03', 'feat: middle');
write('middle.txt', 'updated\n');
const tip = commit('04', 'fix: Name [1]\n\n说明');
git('switch', '-q', 'feature/search');
env.GIT_AUTHOR_NAME = 'Lee';
write('other.txt', 'feature\n');
const other = commit('05', 'feat: search');
git('switch', '-q', 'main');
write(renamed, 'worktree\n');

async function hashes(query) {
  return (await getLog(root, query)).commits.map(item => item.hash);
}

test('日志列表只返回作者名和作者时间，详情保留作者邮箱和提交时间', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'identity-'));
  const dates = { ...env, GIT_AUTHOR_DATE: '2023-12-31T23:59:00+08:00',
    GIT_COMMITTER_DATE: '2024-01-02T01:04:00+08:00', GIT_COMMITTER_NAME: 'Pat',
    GIT_COMMITTER_EMAIL: 'pat@example.invalid' };
  const run = (...args) => execFileSync('git', args, { cwd: dir, env: dates });
  run('init', '-q', '-b', 'main');
  run('commit', '--allow-empty', '-qm', 'First');
  dates.GIT_AUTHOR_EMAIL = 'other@example.invalid';
  run('commit', '--allow-empty', '-qm', 'Second');
  const {commits} = await getLog(dir, {});
  assert.equal(commits[0].author, commits[1].author);
  assert.ok(commits.every(row => !('email' in row)));
  assert.equal(commits[0].date, Date.parse(dates.GIT_AUTHOR_DATE));
  const details = await getDetails(dir, [commits[0].hash]);
  assert.equal(details.items[0].email, dates.GIT_AUTHOR_EMAIL);
  assert.equal(details.items[0].committed, Date.parse(dates.GIT_COMMITTER_DATE));
});

test('从当前工作树签出记录找上一分支，保留分支名和最新哈希', async () => {
  const branches = await recentBranches(root, await getRefs(root));
  assert.deepEqual(branches.map(r => [r.fullName,r.hash]), [[feature,other]]);
  assert.equal(git('branch','--show-current'), 'main');
});

test('最近分支跳过已删除、重复及分离状态，未提交的仓库返回空列表', async () => {
  const cwd = fs.mkdtempSync(path.join(scratch, 'recent-'));
  const run = (...args) => execFileSync('git',args,{cwd,env,encoding:'utf8'}).trimEnd();
  const names = async () => (await recentBranches(cwd,await getRefs(cwd))).map(r => r.name);
  run('init','-q','-b','main');
  assert.deepEqual(await names(), []);
  run('config','user.email','tester@example.invalid');
  run('config','user.name','Tester');
  run('commit','--allow-empty','-qm','start');
  for (const b of ['任务/一','old','next']) run('switch','-qc',b);
  run('switch','-q','任务/一');
  run('switch','-q','--detach');
  run('switch','-q','main');
  run('branch','-d','old');
  assert.deepEqual(await names(), ['任务/一','next']);
});

test('比较两个方向的独有提交，哈希搜索遵守分支范围', async () => {
  assert.deepEqual(await hashes({ ref: main, exclude: feature }), [tip, middle, moved]);
  assert.deepEqual(await hashes({ ref: feature, exclude: main }), [other]);
  assert.deepEqual(await hashes({ ref: main, search: other }), []);
  assert.deepEqual(await hashes({ ref: main, search: tip.slice(0, 9) }), [tip]);
  assert.equal((await getRefs(root)).branch, 'main');
  assert.deepEqual((await getDetails(root, [base])).items[0].branches, ['feature/search', 'main']);
});

test('分页与作者、日期、路径、大小写和正则筛选', async () => {
  const first = await getLog(root, { ref: main, limit: 2 });
  assert.equal(first.more, true);
  assert.deepEqual(await hashes({ ref: main, limit: 2, skip: 2 }), [moved, base]);
  assert.deepEqual(await hashes({ author: 'Lee' }), [other]);
  assert.deepEqual(await hashes({ since: '2025-01-02', until: '2025-01-03' }), [middle, moved]);
  assert.deepEqual(await hashes({ path: renamed }), [moved]);
  assert.deepEqual(await hashes({ search: 'name [1]' }), [tip]);
  assert.deepEqual(await hashes({ search: 'name [1]', matchCase: true }), []);
  assert.deepEqual(await hashes({ search: '^feat: s', regex: true }), [other]);
});

test('多选合并连续提交，跳选排除中间改动，特殊路径保留重命名两端', async () => {
  const combined = await getDetails(root, [tip, middle]);
  assert.equal(combined.items[0].message, 'fix: Name [1]\n\n说明');
  assert.deepEqual(combined.files, await getRangeDiff(root, moved, tip));
  assert.equal(combined.files[0].before, '');
  const skipped = await getDetails(root, [tip, moved]);
  assert.equal(skipped.files.length, 2);
  assert.equal(skipped.files.find(item => item.path === 'middle.txt').before, middle);
  assert.deepEqual(skipped.files.find(item => item.status === 'R'), {
    path: renamed, oldPath: original, status: 'R', before: base, after: moved,
  });
  const [local] = await getTreeDiff(root, main);
  assert.deepEqual([local.path, local.before, local.after], [renamed, tip, 'WORKTREE']);
});

const { getFileHistory, getFilePreview } = require(outfile);
test('独立文件历史追溯重命名，并用当时的路径查看差异', async () => {
  const first = await getFileHistory(root, renamed, 'HEAD', 1);
  assert.equal(first.more, true);
  assert.equal(first.commits[0].hash, moved);
  const { commits } = await getFileHistory(root, renamed);
  assert.deepEqual(commits.map(item=>item.hash), [moved, base]);
  assert.equal(commits[0].file.oldPath, original);
  assert.equal(commits[1].file.path, original);
  assert.match((await getFilePreview(root, commits[0].file)).note, /文件名/);
  assert.match((await getFilePreview(root, commits[1].file)).patch, /\+original content/);
  const [changed] = (await getFileHistory(root, 'middle.txt', tip)).commits;
  const { patch } = await getFilePreview(root, changed.file);
  assert.match(patch, /^@@ -1 \+1 @@/);
  assert.match(patch, /-middle\n\+updated/);
  await assert.rejects(getFileHistory(root, '../x'));
  await assert.rejects(getFilePreview(root, {...changed.file, before:'--help'}));
});

test('已删除文件仍可查看，二进制不误读为代码，私有搁置不进入普通日志', async () => {
  write(renamed, 'original content\n');
  git('rm', '-q', 'middle.txt');
  write('image.bin', Buffer.from([0, 2, 3]));
  const deleted = commit('06', 'delete and add');
  const files = (await getDetails(root, [deleted])).files;
  assert.equal(files.length, 2);
  const [d] = (await getFileHistory(root, 'middle.txt')).commits;
  assert.equal(d.file.status, 'D');
  assert.equal(d.file.after, '');
  assert.match((await getFilePreview(root, d.file)).patch, /-updated/);
  const [added] = (await getFileHistory(root, 'image.bin')).commits;
  assert.match((await getFilePreview(root, added.file)).note, /二进制/);
  const hidden = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'private shelf');
  git('update-ref', 'refs/branchdesk/shelves/test', hidden);
  assert.ok(!(await hashes({})).includes(hidden));
});

test('并排预览按改动块对齐不同长度的替换，单列保留增删顺序',()=>{
  const file = path.join(scratch,'patch.cjs');
  buildSync({entryPoints:[path.resolve(__dirname,'../web/patch.ts')],platform:'node',bundle:true,format:'cjs',outfile:file});
  const {patchRows} = require(file);
  const patch = '@@ -1,3 +1,4 @@\n start\n-old\n+new\n+more\n end\n@@ -22 +23 @@\n-z\n+zz\n';
  const {rows,added,removed} = patchRows(patch,false);
  assert.equal(added,3);
  assert.equal(removed,2);
  assert.equal(rows[2].left.text,'old');
  assert.equal(rows[2].right.text,'new');
  assert.equal(rows[3].left,undefined);
  assert.equal(rows[4].left.number,3);
  assert.equal(rows[4].right.number,4);
  assert.equal(rows.at(-1).right.number,23);
  const single = patchRows(patch,true).rows;
  assert.equal(single[2].left.text,'old');
  assert.equal(single[3].right.text,'new');
});

test('结构化搜索按仓库邮箱筛选，支持引号、组合、作者、时间、相对路径和正则', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'filters-'));
  const user = 'lin+dev@example.invalid';
  const vars = {...process.env, GIT_AUTHOR_EMAIL: user, GIT_AUTHOR_NAME: 'Lin Chen'};
  const command = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8', env: vars}).trimEnd();
  command('init', '-q', '-b', 'main');
  command('config', 'user.name', 'Lin Chen');
  command('config', 'user.email', user);
  fs.mkdirSync(path.join(dir, 'src'));
  const filename = 'src/a [1].ts';
  const save = (day, subject, text, name = filename) => {
    vars.GIT_COMMITTER_DATE = vars.GIT_AUTHOR_DATE = '2025-01-0' + day + 'T12:00:00';
    fs.writeFileSync(path.join(dir, name), text + '\n');
    command('add', '-A');
    command('commit', '-qm', subject);
    return command('rev-parse', 'HEAD');
  };
  const a = save(1, 'feat: search', 'findUser("A")');
  const b = save(2, 'fix: search results\n\n处理空值', 'findUser("B")');
  vars.GIT_AUTHOR_EMAIL = 'other-' + user;
  vars.GIT_AUTHOR_NAME = 'Sam';
  const c = save(3, 'fix: search uppercase', 'FINDUSER("C")');
  const d = save(4, 'refactor: remove helper', 'done');
  const e = save(5, 'feat: sample author:Lin', 'findUserX', 'src/dummy.ts');
  const results = async (search, filters) =>
    (await getLog(dir, {search, ...filters})).commits.map(c => c.hash);
  assert.deepEqual(await results('@me'), [b, a]);
  assert.deepEqual(await results('@me', {regex: true}), [b, a]);
  assert.deepEqual(await results('@me file:"src/a [1].ts" message:"fix: search" change:findUser('), [b]);
  assert.deepEqual(await results("author:'Lin Chen' file:\"src/a [1].ts\" search", {path: 'src'}), [b, a]);
  assert.deepEqual(await results('message:"fix: search" 空值'), [b]);
  assert.deepEqual(await results('author:Sam', {since: '2025-01-04', until: '2025-01-04'}), [d]);
  assert.deepEqual(await results('author:^Sam message:"^fix: .+upper" change:"FINDUSER\\("',
    {regex: true, matchCase: true}), [c]);
  assert.deepEqual(await results('message:"author:Lin"'), [e]);
  assert.deepEqual(await results('feat:'), [e, a]);
  assert.deepEqual(await results('change:findUser('), [d, c, b, a]);
  assert.deepEqual(await results('change:findUser(', {matchCase: true}), [c, b, a]);
  assert.deepEqual(await results('change:\'findUser("A")\''), [b, a]);
  assert.deepEqual(await results('change:"findUser(\\"B\\")"'), [c, b]);
  assert.deepEqual(await results('change:findUser.('), []);
  assert.deepEqual(await results('change:^findUser.\\(', {regex: true}), []);
  const page = await getLog(dir, {search: 'change:findUser(', limit: 2});
  assert.equal(page.more, true);
  assert.deepEqual(page.commits.map(item => item.hash), [d, c]);
  assert.deepEqual(await results('change:findUser(', {skip: 2, limit: 2}), [b, a]);
  assert.deepEqual(await results('@me ' + b.slice(0, 10)), [b]);
  assert.deepEqual(await results('@me ' + e.slice(0, 10)), []);
  assert.deepEqual(await results('message:' + a.slice(0, 10)), []);
  command('config', '--unset', 'user.email');
  await assert.rejects(results('@me'), /user.email/);
});

test('无效的搜索条件用中文提示，保留普通消息与不带操作符的正则', async () => {
  for (const search of ['author:', 'message:""', 'file:../file.ts', 'file:/tmp/x',
    'change:"abc', "file:'xyz'next", 'file:a file:b', 'author:A @me', '@me @me', 'change:']) {
    await assert.rejects(getLog(root, {search}), /[\u4e00-\u9fff]/);
  }
  await assert.rejects(getLog(root, {search: 'author:One', author: 'Two'}), /冲突/);
  await assert.rejects(getLog(root, {search: 'file:one', path: 'other'}), /冲突/);
  for (const search of ['author:[', 'message:[', 'change:[', '[']) {
    await assert.rejects(getLog(root, {search, regex: true}), /正则表达式无效/);
  }
  assert.deepEqual(await hashes({search: 'fix: name [1]'}), [tip]);
  assert.deepEqual(await hashes({search: '^feat: (middle|search)$', regex: true}), [other, middle]);
});

