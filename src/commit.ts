import { t } from './i18n'
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { runGit } from './git';
import { checkHunks, project, splitSelection } from './partial';
import type { Change, Changes, CommitRequest, Hunk } from './types';

const stale = t('分支、文件或暂存区已变化，请刷新并重新选择改动。', 'The branch, files or staging area have changed. Refresh and select your changes again.');
const diffOptions = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex');

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function fileStamp(filename: string) {
  try {
    const stat = await fs.lstat(filename, { bigint: true });
    return [stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  } catch (error) {
    if (isMissing(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return '-';
    throw error;
  }
}

interface Entry {
  base: string;
  oid: string;
  mode: string;
}

async function diffEntries(root: string, env?: NodeJS.ProcessEnv, from?: string, to?: string) {
  const args = ['diff', '--raw', '--no-abbrev', '-z', ...diffOptions];
  if (!to) args.push('--cached');
  if (from) args.push(from);
  if (to) args.push(to);
  const result = await runGit(root, [...args, '--'], { env });
  const fields = result.toString().split('\0');
  const entries = new Map<string, Entry>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode, base, oid] = fields[i].split(' ');
    entries.set(fields[i + 1], { mode, base, oid });
  }
  return entries;
}

// Use the same path accounting for the activity badge and the full Commit view.
export async function changedFiles(root: string): Promise<Change[]> {
  const status = await runGit(root, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=dirty']);
  const byPath = new Map<string, Change>();
  const items = status.toString().split('\0');
  for (let i = 0; i < items.length - 1; i++) {
    const item = items[i];
    const xy = item.slice(0, 2);
    const oldPath = /[RC]/.test(xy) ? items[++i] : undefined;
    const conflict = xy.includes('U') || xy === 'AA' || xy === 'DD';
    const name = item.slice(3);
    // A tracked path removed only from the index can also appear as untracked.
    const previous = byPath.get(name);
    if (previous && xy === '??') previous.worktree = '?';
    else byPath.set(name, { path: name, index: xy[0], worktree: xy[1], oldPath, conflict, token: '' });
  }
  return [...byPath.values()];
}

export async function getChanges(root: string): Promise<Changes> {
  const [ref, history, files, staged] = await Promise.all([
    runGit(root, ['symbolic-ref', '-q', '--short', 'HEAD'], { allow: [0, 1] }),
    runGit(root, ['log', '-1', '--no-show-signature', '--format=%H%x00%B', 'HEAD', '--'], { allow: [0, 128] }),
    changedFiles(root),
    diffEntries(root)
  ]);
  const branch = ref.toString().trim() || 'HEAD';
  const [head, message = ''] = history.toString().split('\0');
  for (let offset = 0; offset < files.length; offset += 64) {
    await Promise.all(files.slice(offset, offset + 64).map(async file => {
      const stamp = await fileStamp(path.join(root, file.path));
      file.token = fingerprint(JSON.stringify([head, branch, file, staged.get(file.path), stamp]));
    }));
  }
  return { repo: root, branch, head, lastMessage: message.trimEnd(), files };
}

export async function getHunks(root: string, file: Change): Promise<Hunk[]> {
  if (!/^( M|M |MM)$/.test(file.index + file.worktree) || file.conflict) return [];
  const bytes = await runGit(root, [
    '--literal-pathspecs', 'diff', ...diffOptions, '--src-prefix=a/', '--dst-prefix=b/',
    '--unified=0', '--inter-hunk-context=0', '--output-indicator-new=+', '--output-indicator-old=-',
    'HEAD', '--', file.path
  ]);
  const text = bytes.toString();
  if (!Buffer.from(text).equals(bytes) || text.includes('\0') || /^old mode /m.test(text)
      || !/^index [\da-f]+\.\.[\da-f]+ 100(?:644|755)$/m.test(text)) return [];
  return text.split(/(?=^@@ -\d)/m).slice(1).map(patch => {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(patch);
    if (!match) throw new Error(t('无法解析文件差异，请选择整个文件。', 'Cannot parse the diff. Select the entire file.'));
    const [, , removed = '1', line, added = '1'] = match;
    const title = t('第 {0} 行  +{1} −{2}', 'Line {0}  +{1} −{2}', Math.max(1, Number(line)), added, removed);
    return { id: fingerprint(file.token + patch), title, patch, fingerprint: fingerprint(patch.slice(patch.indexOf('\n')+1)) };
  });
}

// env is a private index initialized from the selected base commit.
export async function addHunks(root: string, env: NodeJS.ProcessEnv, file: Change, ids: string[], invert=false) {
  const chunks = splitSelection(await getHunks(root,file),ids);
  const entry = (await runGit(root, ['--literal-pathspecs','ls-files','--stage','-z','--',file.path], {env})).toString();
  const match = /^(100(?:644|755)) ([a-f0-9]+) 0\t/.exec(entry);
  if (!match || entry.slice(match[0].length)!==file.path+'\0') throw new Error(stale);
  const raw = await runGit(root, ['cat-file','blob',match[2]]);
  const base = raw.toString();
  if (!Buffer.from(base).equals(raw) || base.includes('\0')) throw new Error(t('仅支持按行选择 UTF-8 文本。', 'Line selection requires UTF-8 text.'));
  const input = project(base,chunks,invert);
  const hash = (await runGit(root,['hash-object','-w','--stdin'],{input})).toString().trim();
  await runGit(root,['update-index','-z','--index-info'],{env,input:match[1]+' '+hash+'\t'+file.path+'\0'});
  return checkHunks(chunks);
}

export async function validate(root: string, request: CommitRequest) {
  const current = await getChanges(root);
  if (request.head !== current.head || (request.branch && request.branch !== current.branch)) {
    throw new Error(stale);
  }
  if (current.files.some(file => file.conflict)) throw new Error(t('请先处理所有冲突。', 'Resolve all conflicts first.'));
  if (!request.files.length && !request.amend) throw new Error(t('请勾选需要提交的改动。', 'Select the changes to commit.'));
  if (!current.head && request.amend) throw new Error(t('当前分支没有可修正的提交。', 'No commit to amend on this branch.'));
  const byPath = new Map(current.files.map(file => [file.path, file]));
  return request.files.map(({ file, hunks }) => {
    const actual = byPath.get(file.path);
    if (!actual || file.token !== actual.token) throw new Error(stale);
    byPath.delete(file.path);
    return { file: actual, hunks };
  });
}

export async function prepare(root: string, request: CommitRequest, env: NodeJS.ProcessEnv,
  partial?: Map<string, Hunk[]>) {
  const files = await validate(root, request);
  await runGit(root, ['read-tree', request.head || '--empty'], { env });
  const full: string[] = [];
  const removed: string[] = [];
  for (const { file, hunks } of files) {
    if (hunks) {
      const selected = await addHunks(root, env, file, hunks);
      partial?.set(file.path, selected);
    } else if (file.worktree === 'D' || (file.index === 'D' && file.worktree === ' ')) {
      removed.push(file.path);
    } else {
      full.push(file.path);
    }
    if (file.oldPath && (file.index === 'R' || file.worktree === 'R')) removed.push(file.oldPath);
  }
  if (removed.length) {
    const input = removed.join('\0') + '\0';
    await runGit(root, ['update-index', '--force-remove', '-z', '--stdin'], { env, input });
  }
  if (full.length) {
    const input = full.join('\0') + '\0';
    await runGit(root, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input });
  }
  const entries = await diffEntries(root, env);
  const allowed = new Set([...removed, ...files.map(item => item.file.path)]);
  for (const name of entries.keys()) {
    if (!allowed.has(name)) throw new Error(t('所选文件涉及额外路径 {0}，请一起选择后重试。', 'Also select {0}. The selected files affect this path.', name));
  }
  for (const { file } of files) {
    if (!entries.has(file.path) && !(file.oldPath && entries.has(file.oldPath))) {
      throw new Error(t('{0} 相对 HEAD 没有净改动，请重新检查工作区与暂存区。', '{0} has no net changes relative to HEAD. Check the working tree and staging area.', file.path));
    }
  }
  return entries;
}

// Git's merge-file treats adjacent edits as overlapping. If neither side
// inserts or removes lines, we can safely resolve same-position replacements
// when each row agrees with the base or with the other side.
async function adjacentEdits(root:string, ids:string[], blobs:Buffer[]) {
  const [target,base,staged] = ids;
  const diffs = await Promise.all([target,staged].map(id=>
    runGit(root,['diff',...diffOptions,'--unified=0','--inter-hunk-context=0',base,id])));
  for (const diff of diffs) {
    const headers=[...diff.toString().matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)];
    if (!headers.length || headers.some(([,a,n='1',b,m='1'])=>a!==b || n!==m)) return;
  }
  if (blobs.some(raw=>raw.includes(0) || !Buffer.from(raw.toString()).equals(raw))) return;
  const [chosen,original,index] = blobs.map(raw=>raw.toString().match(/[^\n]*\n|[^\n]+$/g) ?? []);
  if (chosen.length!==original.length || chosen.length!==index.length) return;
  for (let i=0;i<original.length;i++) {
    if (index[i]===original[i]) index[i]=chosen[i];
    else if (chosen[i]!==original[i] && chosen[i]!==index[i]) return;
  }
  return Buffer.from(index.join(''));
}

// For a partially selected file, carry over the user's existing staged changes
// on top of the new commit. A conflict aborts before any ref or real index changes.
async function preserveStaged(root: string, dir: string, file: string, target: Entry, staged: Entry) {
  if (staged.oid === target.oid) return target.oid;
  const paths = ['selected', 'base', 'staged'].map(name => path.join(dir, name));
  const ids = [target.oid, target.base, staged.oid];
  const blobs = await Promise.all(ids.map(id=>runGit(root,['cat-file','blob',id])));
  await Promise.all(paths.map((filename,i)=>fs.writeFile(filename,blobs[i])));
  const merged = await runGit(root, ['merge-file', '-p', ...paths]).catch(async () => {
    const resolved = await adjacentEdits(root,ids,blobs);
    if (resolved) return resolved;
    throw new Error(t('{0} 的已暂存改动与所选改动重叠，请先检查暂存区或改为整文件提交。', 'Staged changes in {0} overlap your selection. Review the staging area or commit the entire file.', file));
  });
  return (await runGit(root, ['hash-object', '-w', '--stdin'], { input: merged })).toString().trim();
}

async function updateIndex(root: string, dir: string, entries: Map<string, Entry>, whole: Set<string>, from?: string) {
  const env = { GIT_INDEX_FILE: path.join(dir, 'next') };
  const staged = await diffEntries(root, env, from);
  let input = '';
  for (const [file, entry] of entries) {
    const previous = staged.get(file);
    const partial = previous && !whole.has(file);
    // When every working change was already staged, the original index is
    // exactly the remaining staged edits on top of any selected subset.
    if (partial && !from && !(await runGit(root,['--literal-pathspecs','diff',...diffOptions,'--name-only','-z','--',file],{env})).length) continue;
    const oid = partial
      ? await preserveStaged(root, dir, file, entry, previous)
      : entry.oid;
    input += `${partial ? previous.mode : entry.mode} ${oid}\t${file}\0`;
  }
  if (input) await runGit(root, ['update-index', '-z', '--index-info'], { env, input });
}

async function prepareRealIndex(root: string, dir: string, index: string, entries: Map<string, Entry>, request: CommitRequest) {
  const next = path.join(dir, 'next');
  try {
    await fs.copyFile(index, next);
  } catch (error) {
    if (!isMissing(error)) throw error;
    await runGit(root, ['read-tree', '--empty'], { env: { GIT_INDEX_FILE: next } });
  }
  const partial = new Set(request.files.filter(item => item.hunks).map(item => item.file.path));
  const whole = new Set([...entries.keys()].filter(name => !partial.has(name)));
  await updateIndex(root, dir, entries, whole);
  return next;
}

export async function withIndex<T>(root: string, write: boolean, action: (dir: string, index: string) => Promise<T>) {
  const gitDir = (await runGit(root, ['rev-parse', '--absolute-git-dir'])).toString().replace(/\n$/, '');
  const index = path.join(gitDir, 'index');
  const lock = index + '.lock';
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']) {
    if (await fileStamp(path.join(gitDir, marker)) !== '-') throw new Error(t('请先完成或中止正在进行的 Git 操作。', 'Finish or abort the current Git operation first.'));
  }
  const dir = await fs.mkdtemp(path.join(gitDir, 'branchdesk-'));
  let locked = false;
  try {
    if (write) {
      const handle = await fs.open(lock, 'wx').catch(error => {
        if (error.code === 'EEXIST') throw new Error(t('Git 暂存区正在被占用，请稍后再试。', 'The Git index is locked. Try again later.'));
        throw error;
      });
      locked = true;
      await handle.close();
    }
    return await action(dir, index);
  } finally {
    if (locked) await fs.rm(lock, { force: true });
    await fs.rm(dir, { force: true, recursive: true });
  }
}

export async function withSelection<T>(root: string, request: CommitRequest,
  inspect: (env: NodeJS.ProcessEnv, partial: Map<string, Hunk[]>) => Promise<T>) {
  return withIndex(root, false, async (dir, index) => {
    const env = { GIT_INDEX_FILE: path.join(dir, 'selection') };
    const partial = new Map<string, Hunk[]>();
    const entries = await prepare(root, request, env, partial);
    await prepareRealIndex(root, dir, index, entries, request);
    return inspect(env, partial);
  });
}

export async function preview(root: string, request: CommitRequest): Promise<string> {
  return withSelection(root, request, async env => {
    const diff = await runGit(root, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv'], { env });
    return diff.toString();
  });
}

export function authorOf(request: CommitRequest) {
  const author = request.options?.author?.trim() || '';
  if (author && !/^[^<>\x00-\x1f]+ <[^@<>\s\x00-\x1f]+@[^@<>\s\x00-\x1f]+>$/.test(author)) {
    throw new Error(t('请按「姓名 <邮箱地址>」填写作者。', 'Enter the author as Name <email>.'));
  }
  return author;
}

export async function commit(root: string, request: CommitRequest): Promise<string> {
  if (!request.message.trim()) throw new Error(t('请填写提交消息。', 'Enter a commit message.'));
  const author = authorOf(request);
  return withIndex(root, true, async (dir, index) => {
    const env = { GIT_INDEX_FILE: path.join(dir, 'selection') };
    const entries = await prepare(root, request, env);
    const next = await prepareRealIndex(root, dir, index, entries, request);
    const selected = (await runGit(root, ['write-tree'], { env })).toString().trim();
    await validate(root, request);
    const args = ['commit', '--file=-'];
    if (author) args.push('--author=' + author);
    if (request.options?.signoff) args.push('--signoff');
    if (request.amend) args.push('--amend');
    await runGit(root, args, { env, input: request.message });
    try {
      // A pre-commit hook may stage a formatter's edits in the private index.
      // Mirror those edits without discarding previously staged work.
      const [head, tree] = (await runGit(root, ['rev-parse', 'HEAD', 'HEAD^{tree}'])).toString().trim().split('\n');
      if (tree !== selected) {
        const changes = await diffEntries(root, undefined, selected, tree);
        await updateIndex(root, dir, changes, new Set(), selected);
      }
      return head;
    } catch {
      throw new Error(t('提交已创建，Git 钩子的额外改动需要手动检查暂存状态。请勿重复提交。', 'Commit created. Git hooks made additional changes. Review the staging area and do not commit again.'));
    } finally {
      await fs.rename(next, index).catch(() => {
        throw new Error(t('提交已创建，但更新暂存区失败。请检查 Git 状态，避免重复提交。', 'Commit created, but the index update failed. Check Git status before committing again.'));
      });
    }
  });
}
