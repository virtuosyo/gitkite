import { t } from './i18n'
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { addHunks, getChanges, prepare, withIndex } from './commit';
import { git, runGit } from './git';
import { getRangeDiff } from './history';
import type { Change, RevisionFile } from './types';

export type SaveKind = 'shelf' | 'stash';
export interface SaveItem {
  id: string;
  hash: string;
  title: string;
  date: number;
  branch?: string;
}

interface SaveOptions {
  head: string;
  branch: string;
  title: string;
  includeUntracked: boolean;
  files: Change[];
  verify?: () => void;
}

const shelf = 'refs/branchdesk/shelves/';
const trash = 'refs/branchdesk/trash/';
const stale = t('记录或工作区已变化，请刷新后重试。', 'The entry or working tree has changed. Refresh and try again.');
const pathspec = ['--pathspec-from-file=-', '--pathspec-file-nul'];

function itemFromLine(line: string): SaveItem {
  const [id, hash, date, subject] = line.split('\0');
  const match = /^(?:On|WIP on) ([^:]+): (.*)$/.exec(subject);
  return { id, hash, date: Number(date) * 1000, title: match?.[2] || subject, branch: match?.[1] };
}

async function privateRefs(root: string, prefix: string) {
  const format = '%(refname)%00%(objectname)%00%(committerdate:unix)%00%(subject)';
  const output = await git(root, 'for-each-ref', '--sort=-committerdate', '--format=' + format, prefix);
  return output.split('\n').filter(Boolean).map(itemFromLine);
}

export async function listSaves(root: string, kind: SaveKind): Promise<SaveItem[]> {
  if (kind === 'shelf') return privateRefs(root, shelf);
  const output = await git(root, 'stash', 'list', '--no-show-signature', '--format=%gd%x00%H%x00%ct%x00%gs');
  return output.split('\n').filter(Boolean).map(itemFromLine);
}

export function listDeleted(root: string) {
  return privateRefs(root, trash);
}

async function currentItem(root: string, kind: SaveKind, item: SaveItem, deleted = false) {
  const items = await (deleted ? listDeleted(root) : listSaves(root, kind));
  const found = items.find(save => save.id === item.id && save.hash === item.hash);
  if (!found) throw new Error(stale);
  return found;
}

async function moveShelf(root: string, item: SaveItem, deleted: boolean) {
  const from = deleted ? trash : shelf;
  const to = deleted ? shelf : trash;
  const dest = to + item.id.slice(from.length);
  const input = `create ${dest} ${item.hash}\ndelete ${item.id} ${item.hash}\n`;
  await runGit(root, ['update-ref', '--no-deref', '--stdin'], { input });
}

export async function restoreDeleted(root: string, item: SaveItem) {
  return moveShelf(root, await currentItem(root, 'shelf', item, true), true);
}

async function snapshot(root: string, hash: string) {
  const raw = await git(root, 'log', '-1', '--no-show-signature', '--format=%T %P', hash, '--');
  const [tree, ...parents] = raw.split(' ');
  if (parents.length < 2) throw new Error(t('快照缺少基准版本。', 'The snapshot has no base revision.'));
  return { tree, parents };
}

const rollbackMarker = 'BranchDesk rollback target';

async function contents(root: string, hash: string, kind: SaveKind) {
  const { parents: [base, index, third, fourth] } = await snapshot(root, hash);
  // Rollback shelves keep the expected post-rollback index as a third parent.
  // Unlike a native untracked tree, it has HEAD as parent. Renames of the
  // shelf change only its title, leaving this marker and the undo data intact.
  const rollback = !!third && kind === 'shelf' &&
    await git(root, 'log', '-1', '--no-notes', '--no-show-signature', '--format=%P%x00%s', third, '--') ===
      base + '\0' + rollbackMarker;
  const untracked = rollback ? undefined : third;
  const expected = rollback ? third : base;
  // For a partial rollback the remaining edits differ from the preserved
  // index. Show only what was discarded and guard the exact remaining bytes.
  const remaining = rollback ? fourth : undefined;
  const [working, staged, extra] = await Promise.all([
    getRangeDiff(root, remaining || expected, hash),
    getRangeDiff(root, expected, index),
    untracked ? runGit(root, ['ls-tree', '-rz', '--name-only', untracked]) : undefined,
  ]);
  // Native stash stores untracked files only in the optional third parent.
  const added: RevisionFile[] = (extra?.toString().split('\0').filter(Boolean) ?? []).map(file => ({
    path: file, status: 'A', before: '', after: untracked ?? '',
  }));
  const shown = new Set(working.map(file => file.path));
  const files: RevisionFile[] = [...working, ...staged.filter(file => !shown.has(file.path)), ...added];
  return { files, staged, working, added, base, index, untracked, rollback, expected, remaining };
}

export async function saveFiles(root: string, kind: SaveKind, item: SaveItem): Promise<RevisionFile[]> {
  const checked = await currentItem(root, kind, item, kind === 'shelf' && item.id.startsWith(trash));
  return (await contents(root, checked.hash, kind)).files;
}

function titleOf(input: string) {
  const title = input.trim();
  if (!title || /[\r\n\0]/.test(title)) throw new Error(t('请输入单行名称。', 'Enter a single-line name.'));
  return title;
}

async function requireVacant(root: string, name: string) {
  const exists = await fs.lstat(path.join(root, name)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (exists) throw new Error(t('路径 {0} 已存在，请先移走该文件。', 'The path {0} already exists. Move the file first.', name));
}

async function commitTree(root: string, tree: string, parents: string[], message: string, date?: number) {
  const env = date ? { GIT_COMMITTER_DATE: '@' + Math.floor(date / 1000) + ' +0000' } : {};
  const args = ['commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-F', '-'];
  return (await runGit(root, args, { env, input: message + '\n' })).toString().trim();
}

async function checkChanges(root: string, opts: SaveOptions, kind: SaveKind) {
  const state = await getChanges(root);
  if (!state.head) throw new Error(t('请先创建首次提交。', 'Create an initial commit first.'));
  if (state.head !== opts.head || state.branch !== (opts.branch || 'HEAD')) throw new Error(stale);
  if (state.files.some(file => file.conflict)) throw new Error(t('请先处理所有冲突。', 'Resolve all conflicts first.'));
  const paths = new Map(state.files.map(file => [file.path, file]));
  const selection = opts.files.map(item => {
    const file = paths.get(item.path);
    if (!file || item.token !== file.token) throw new Error(stale);
    paths.delete(item.path);
    if ('hunks' in item && item.hunks) throw new Error(t('搁置需要选择整个文件。', 'Select whole files to shelve.'));
    return file;
  });
  if (kind === 'shelf' && !selection.length) throw new Error(t('请先选择要搁置的文件。', 'Select the files to shelve first.'));
  if (kind === 'stash') {
    if (selection.length && selection.length !== state.files.length) throw new Error(stale);
    if (!state.files.some(file => opts.includeUntracked || file.index !== '?')) {
      throw new Error(t('没有可储藏的改动。', 'No changes to stash.'));
    }
  }
  const files = kind === 'shelf' ? selection : state.files;
  await checkVacancies(root, files);
  return files;
}

async function checkVacancies(root: string, files: Change[]) {
  // A staged deletion might leave behind a newly ignored file at the same path.
  // It is invisible to status, so check the filesystem before restoring HEAD.
  for (const file of files) {
    if (file.index === 'D' || file.worktree === 'D') await requireVacant(root, file.path);
    if (file.index === 'R' && file.oldPath) await requireVacant(root, file.oldPath);
    if (file.index === ' ' && file.worktree === 'A') {
      throw new Error(t('请先完成 {0} 的暂存或取消意向添加。', 'Finish staging {0} or remove its intent-to-add flag first.', file.path));
    }
  }
}

async function restorePaths(root: string, env: NodeJS.ProcessEnv, tree: string, names: string[],
  target: 'index' | 'worktree' | 'both' = 'index') {
  if (!names.length) return;
  const args = ['--literal-pathspecs', 'restore', '--source=' + tree, ...pathspec];
  if (target !== 'worktree') args.push('--staged');
  if (target !== 'index') args.push('--worktree');
  await runGit(root, args, { env, input: names.join('\0') + '\0' });
}

async function shelve(root: string, opts: SaveOptions, title: string, dir: string, index: string) {
  const files = await checkChanges(root, opts, 'shelf');
  const env = { GIT_INDEX_FILE: path.join(dir, 'selection') };
  const local = { GIT_INDEX_FILE: path.join(dir, 'local') };
  const filtered = { GIT_INDEX_FILE: path.join(dir, 'filtered') };
  const writeTree = async (env: NodeJS.ProcessEnv) =>
    (await runGit(root, ['write-tree'], { env })).toString().trim();

  const staged = files.filter(file => file.index !== '?' && file.index !== ' ')
    .flatMap(file => file.index === 'R' && file.oldPath ? [file.oldPath, file.path] : [file.path]);
  const untracked = files.filter(file => file.index === '?').map(file => file.path);
  const entries = await prepare(root, {
    ...opts, files: files.map(file => ({ file })), message: title, amend: false,
  }, env);
  if ([...entries.values()].some(entry => entry.mode === '160000')) {
    throw new Error(t('请在子模块仓库中单独搁置改动。', 'Shelve changes separately in the submodule repository.'));
  }
  const full = await writeTree(env);
  if (opts.verify) {
    await verifyBackup(root, dir, env, files);
    opts.verify();
  }
  await fs.copyFile(index, local.GIT_INDEX_FILE);
  // Build a stash-compatible commit without touching refs/stash. The second
  // parent holds only the selected staged changes, not the entire real index.
  await runGit(root, ['read-tree', opts.head], { env: filtered });
  if (staged.length) {
    await restorePaths(root, filtered, await writeTree(local), staged);
    await restorePaths(root, local, opts.head, staged);
  }
  const parents = [opts.head, await commitTree(root, await writeTree(filtered), [opts.head], 'Index')];
  if (untracked.length) {
    await runGit(root, ['read-tree', '--empty'], { env: filtered });
    await restorePaths(root, filtered, full, untracked);
    parents.push(await commitTree(root, await writeTree(filtered), [], 'Untracked'));
    await restorePaths(root, env, opts.head, untracked);
  }
  const hash = await commitTree(root, await writeTree(env), parents, `On ${opts.branch || 'HEAD'}: ${title}`);
  // Restore from the complete selection, so only the validated new paths are removed.
  await runGit(root, ['read-tree', full], { env });
  await checkChanges(root, opts, 'shelf');
  await git(root, 'update-ref', '--no-deref', shelf + randomUUID(), hash, '');
  try {
    await checkChanges(root, opts, 'shelf');
    opts.verify?.();
    await restorePaths(root, env, opts.head, [...entries.keys()], 'both');
    if (staged.length) await fs.rename(local.GIT_INDEX_FILE, index);
  } catch (error) {
    throw new Error(t('搁置已保存，但清理工作区未完成，请检查文件和暂存区。{0}', 'The shelf was saved, but working tree cleanup was incomplete. Check the files and index. {0}', error));
  }
  return hash;
}

// Refuse links, submodules, assume-unchanged and sparse entries. Check both
// index and HEAD modes, since a staged deletion is no longer in the index.
async function checkRollbackPaths(root: string, names: Set<string>) {
  const [entries, changes] = await Promise.all([
    runGit(root, ['ls-files', '--stage', '-v', '-z']),
    runGit(root, ['diff', '--cached', '--raw', '--no-renames', '--no-abbrev', '--ignore-submodules=none', '-z', 'HEAD', '--']),
  ]);
  const unsupported = (name: string) => new Error(t('回滚仅支持普通文件，请检查文件类型和索引标记 {0}', 'Rollback supports regular files only. Check the file type and index flags for {0}.', name));
  for (const entry of entries.toString().split('\0')) {
    const name = entry.slice(entry.indexOf('\t') + 1);
    if (names.has(name) && !/^H 100(?:644|755) [a-f0-9]+ 0\t/.test(entry)) throw unsupported(name);
  }
  const fields = changes.toString().split('\0');
  for (let i = 0; i < fields.length - 1; i += 2) {
    if (names.has(fields[i + 1]) && !/^:(?:000000|100644|100755) /.test(fields[i])) throw unsupported(fields[i + 1]);
  }
  const seen = new Set<string>();
  for (const name of names) {
    const parts = name.split('/');
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      if (seen.has(current)) continue;
      const stat = await fs.lstat(current).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!stat) break;
      if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) throw unsupported(name);
      seen.add(current);
    }
  }
}

export async function checkRollbackSelection(root: string, files: Change[]) {
  await checkRollbackPaths(root, new Set(files.flatMap(f => f.oldPath ? [f.oldPath, f.path] : [f.path])));
  await checkVacancies(root, files);
}

// A clean filter or line-ending rule may discard bytes while staging a
// snapshot. Check what a checkout would actually give back before rollback.
async function verifyBackup(root: string, dir: string, env: NodeJS.ProcessEnv, files: Change[]) {
  const names = files.filter(file => file.index !== 'D' && file.worktree !== 'D').map(file => file.path);
  if (!names.length) return;
  const mismatch = await compareCheckout(root, dir, env, names);
  if (mismatch) throw new Error(t('Git 无法无损备份 {0}，请先检查过滤器或换行符设置。', 'Git cannot create an exact backup of {0}. Check filters and line ending settings.', mismatch));
}

async function compareCheckout(root:string, dir:string, env:NodeJS.ProcessEnv, names:string[]) {
  const preview = path.join(dir, 'preview');
  const prefix = preview.split(path.sep).join('/') + '/';
  await runGit(root, ['checkout-index', '--prefix=' + prefix, '-z', '--stdin'], {env, input: names.join('\0') + '\0'});
  for (let i = 0; i < names.length; i += 32) {
    const batch = names.slice(i, i + 32);
    const paths = batch.flatMap(name => [name, path.join(preview, name)]);
    const hashes = (await git(root, 'hash-object', '--no-filters', '--', ...paths)).split('\n');
    const mismatch = batch.find((_, j) => !hashes[2 * j] || hashes[2 * j] !== hashes[2 * j + 1]);
    if (mismatch) return mismatch;
  }
}

// A rollback needs two independent snapshots: the selected index (including
// work that remains staged) and the exact working versions being removed.
// A third tree records the state required to apply the backup safely.
export async function rollbackShelf(root: string, opts: SaveOptions, keep: Set<string>, verify: () => void, partial?: string[]) {
  return withIndex(root, true, async (dir, index) => {
    const files = await checkChanges(root, opts, 'shelf');
    const stagedNames = (file: Change) => file.index === 'R' && file.oldPath ? [file.oldPath, file.path] : [file.path];
    const staged = files.filter(f => f.index !== ' ').flatMap(stagedNames);
    const reset = files.filter(f => f.index !== ' ' && !keep.has(f.path)).flatMap(stagedNames);
    const work = files.filter(f => f.worktree !== ' ').map(f => f.path);
    const affected = new Set([...reset, ...work]);
    if (partial) {
      if (files.length!==1 || reset.length || !/^( M|M |MM)$/.test(files[0].index + files[0].worktree)) {
        throw new Error(t('请选择一个已修改的文本文件进行局部回滚。', 'Select a modified text file for partial rollback.'));
      }
      affected.add(files[0].path);
    }
    const check = async () => {
      await checkRollbackPaths(root, new Set([...staged, ...work]));
      await checkChanges(root, opts, 'shelf');
      verify();
    };
    await check();
    const local = { GIT_INDEX_FILE: path.join(dir, 'local') };
    const selected = { GIT_INDEX_FILE: path.join(dir, 'selected') };
    const working = { GIT_INDEX_FILE: path.join(dir, 'working') };
    const writeTree = async (env: NodeJS.ProcessEnv) => (await runGit(root, ['write-tree'], { env })).toString().trim();

    await fs.copyFile(index, local.GIT_INDEX_FILE);
    await runGit(root, ['read-tree', opts.head], { env: selected });
    if (staged.length) await restorePaths(root, selected, await writeTree(local), staged);
    const stagedTree = await writeTree(selected);
    // Start at the selected index, not HEAD. This also covers an AM, an AD,
    // and a file whose staged edits were reverted in the working tree.
    await fs.copyFile(selected.GIT_INDEX_FILE, working.GIT_INDEX_FILE);
    if (work.length) {
      await runGit(root, ['--literal-pathspecs', 'add', '-u', ...pathspec], {
        env: working, input: work.join('\0') + '\0',
      });
    }
    const workingTree = await writeTree(working);
    await verifyBackup(root, dir, working, files);
    if (reset.length) {
      await restorePaths(root, selected, opts.head, reset);
      await restorePaths(root, local, opts.head, reset);
    }
    const [original, expected] = await Promise.all([
      commitTree(root, stagedTree, [opts.head], 'Index'),
      commitTree(root, await writeTree(selected), [opts.head], rollbackMarker),
    ]);
    const parents = [opts.head, original, expected];
    let destination = expected;
    if (partial) {
      const kept = {GIT_INDEX_FILE:path.join(dir,'kept')};
      await runGit(root,['read-tree',opts.head],{env:kept});
      await addHunks(root,kept,files[0],partial,true);
      const tree = await writeTree(kept);
      if (tree===workingTree) throw new Error(t('所选范围没有可回滚的改动。', 'No changes to roll back in the selected range.'));
      destination = await commitTree(root, tree, [opts.head], 'BranchDesk partial rollback target');
      parents.push(destination);
    }
    const hash = await commitTree(root, workingTree, parents,
      'On ' + opts.branch + ': ' + titleOf(opts.title));
    const ref = shelf + randomUUID();
    await check();
    await git(root, 'update-ref', '--no-deref', ref, hash, '');
    try {
      await runGit(root, ['read-tree', stagedTree], {env: working});
      if (await git(root, 'rev-parse', '--verify', ref) !== hash) throw new Error(stale);
      await check();
      await restorePaths(root, working, destination, [...affected], 'worktree');
      if (reset.length) await fs.rename(local.GIT_INDEX_FILE, index);
    } catch (error) {
      throw new Error(t('已保存搁置「{0}」，回滚未完成。请核对工作区和暂存区。{1}', 'Saved shelf “{0}”, but rollback was incomplete. Check the working tree and index. {1}', opts.title, error));
    }
  });
}

export async function createSave(root: string, kind: SaveKind, opts: SaveOptions) {
  const title = titleOf(opts.title);
  return withIndex(root, kind === 'shelf', async (dir, index) => {
    if (kind === 'shelf') return shelve(root, opts, title, dir, index);
    await checkChanges(root, opts, 'stash');
    const args = ['stash', 'push', '--message', title];
    if (opts.includeUntracked) args.push('--include-untracked');
    return git(root, ...args);
  });
}

async function remove(root: string, kind: SaveKind, item: SaveItem) {
  if (kind === 'shelf') return git(root, 'update-ref', '--no-deref', '-d', item.id, item.hash);
  // Stash indices move whenever a stash is added or removed in a terminal.
  const current = await currentItem(root, kind, item);
  return git(root, 'stash', 'drop', current.id);
}

function paths(files: RevisionFile[]) {
  return files.flatMap(file => file.oldPath ? [file.oldPath, file.path] : [file.path]);
}

async function restoreShelf(root: string, dir: string, index: string, hash: string,
  data: Awaited<ReturnType<typeof contents>>) {
  // Git's stash merge can reject unrelated partially staged files. On the
  // original base we can restore just the selected paths and their exact index.
  const env = { GIT_INDEX_FILE: path.join(dir, 'restored') };
  await fs.copyFile(index, env.GIT_INDEX_FILE);
  await restorePaths(root, env, hash, paths(data.working), 'worktree');
  if (data.untracked) await restorePaths(root, env, data.untracked, paths(data.added), 'worktree');
  if (data.staged.length) {
    await restorePaths(root, env, data.index, paths(data.staged));
    await fs.rename(env.GIT_INDEX_FILE, index);
  }
}

export async function manageSave(root: string, kind: SaveKind, item: SaveItem,
  action: 'apply' | 'pop' | 'drop' | 'rename', title?: string) {
  const selected = await currentItem(root, kind, item);
  if (action === 'drop') {
    return kind === 'shelf' ? moveShelf(root, selected, false) : remove(root, kind, selected);
  }
  if (action === 'rename' && kind === 'shelf') {
    const { tree, parents } = await snapshot(root, selected.hash);
    const subject = `On ${selected.branch || 'HEAD'}: ${titleOf(title ?? '')}`;
    const hash = await commitTree(root, tree, parents, subject, selected.date);
    return git(root, 'update-ref', '--no-deref', selected.id, hash, selected.hash);
  }
  if (action !== 'apply' && action !== 'pop') throw new Error(t('不支持的操作。', 'Unsupported operation.'));
  const data = await contents(root, selected.hash, kind);
  const exact = kind === 'shelf' && await git(root, 'rev-parse', 'HEAD') === data.base;
  if (data.rollback && !exact) throw new Error(t('请切回回滚时的基准提交 {0} 再恢复备份。', 'Return to the original base commit {0} before restoring the backup.', data.base.slice(0, 8)));
  return withIndex(root, exact, async (dir, index) => {
    const affected = new Set(paths([...data.files, ...data.staged]));
    if (data.rollback) {
      for (const name of paths(await getRangeDiff(root, data.base, data.expected))) affected.add(name);
      await checkRollbackPaths(root, affected);
      // Compare selected paths to the exact index we left behind. Staged
      // changes on other paths remain untouched and do not prevent undo.
      const diff = await runGit(root, ['diff', '--cached', '--name-only', '--no-renames',
        '--ignore-submodules=none', '-z', data.expected, '--']);
      const mismatch = diff.toString().split('\0').find(name => affected.has(name));
      if (mismatch) throw new Error(t('暂存区与回滚时不同，请先检查 {0}', 'The index has changed since rollback. Check {0} first.', mismatch));
    }
    const state = await getChanges(root);
    if (exact && state.head !== data.base) throw new Error(stale);
    const overlap = state.files.find(file => file.conflict || (!data.remaining && (!data.rollback || file.worktree !== ' ') &&
      (affected.has(file.path) || (file.oldPath && affected.has(file.oldPath)))));
    if (overlap) throw new Error(t('请先处理本地改动 {0}，再恢复快照。', 'Resolve local changes to {0} before restoring the snapshot.', overlap.path));
    // An ignored file is absent from status but must never be overwritten by a saved addition.
    for (const file of data.files) {
      if (file.status === 'A' || file.oldPath) await requireVacant(root, file.path);
    }
    await currentItem(root, kind, selected);
    if (data.remaining) {
      if (affected.size!==1 || data.staged.length || data.working.length!==1 || data.working[0].status!=='M') {
        throw new Error(t('局部备份的文件清单无效，请先核对差异。', 'The partial backup has an invalid file list. Review the diff first.'));
      }
      const env = {GIT_INDEX_FILE:path.join(dir,'remaining')};
      await runGit(root,['read-tree',data.remaining],{env});
      const changed = t('文件在局部回滚后已变化，不能覆盖后续修改，请先核对差异。', 'The file changed after partial rollback. Review the diff to avoid overwriting later edits.');
      const file = data.working[0].path;
      // The index check above is independent of these worktree checks. The
      // first catches modes/deletion, the second catches raw bytes hidden by filters.
      await runGit(root,['--literal-pathspecs','diff','--quiet','--no-ext-diff','--no-textconv','--',file],{env})
        .catch(()=>{throw new Error(changed)});
      if (await compareCheckout(root,dir,env,[file])) throw new Error(changed);
      await checkRollbackPaths(root, affected);
      if (await git(root,'rev-parse','HEAD')!==data.base) throw new Error(stale);
    }
    // Use the immutable hash even if native stash indices are reordered mid-apply.
    if (exact) await restoreShelf(root, dir, index, selected.hash, data);
    else await git(root, 'stash', 'apply', '--index', selected.hash);
    if (action === 'pop') {
      try {
        await remove(root, kind, selected);
      } catch {
        throw new Error(t('已恢复改动，但记录列表发生变化。请刷新后核对，避免重复恢复。', 'Changes were restored, but the entry list has changed. Refresh and review it before attempting another restore.'));
      }
    }
    return selected.hash;
  });
}
