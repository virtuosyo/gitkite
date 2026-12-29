import { t } from './i18n'
import { runGit } from './git';
import type { Commit, Details, LogPage, LogQuery, Ref, RefState, RevisionFile } from './types';

const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const logOptions = ['log', '--no-show-signature', '--no-color', '--no-notes', '--encoding=UTF-8', '-z'];
const branchPrefixes = ['refs/heads/', 'refs/remotes/'];

function shortName(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes|tags)\//, '');
}

function lines(data: Buffer): string[] {
  return data.toString().split('\n').filter(Boolean);
}

// NUL fields preserve whitespace, multiline commit messages, and paths containing tabs or newlines.
function fields(data: Buffer): string[] {
  if (!data.length) return [];
  return data.toString().slice(0, -1).split('\0');
}

function readRef(line: string): Ref {
  const [fullName, hash, target, timestamp, upstream, tracking] = line.split('\0');
  const kind = fullName.startsWith('refs/heads/') ? 'local'
    : fullName.startsWith('refs/remotes/') ? 'remote' : 'tag';
  const ref: Ref = {
    name: shortName(fullName),
    fullName,
    hash: target || hash,
    kind,
    date: Number(timestamp) * 1000,
  };
  if (upstream) {
    ref.upstream = shortName(upstream);
    if (tracking !== 'gone') {
      ref.ahead = Number(tracking.match(/ahead (\d+)/)?.[1] ?? 0);
      ref.behind = Number(tracking.match(/behind (\d+)/)?.[1] ?? 0);
    }
  }
  return ref;
}

export async function getRefs(root: string): Promise<RefState> {
  const format = '%(refname)%00%(objectname)%00%(*objectname)%00%(creatordate:unix)%00%(upstream)%00%(upstream:track,nobracket)%00%(symref)';
  const [head, branch, raw, remotes] = await Promise.all([
    runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allow: [1] }),
    runGit(root, ['symbolic-ref', '--quiet', 'HEAD'], { allow: [1] }),
    runGit(root, ['for-each-ref', '--sort=-creatordate', '--format=' + format, ...branchPrefixes, 'refs/tags/'],
      { env: { LC_ALL: 'C' } }),
    runGit(root, ['remote']),
  ]);
  // Ignore remote symbolic aliases such as origin/HEAD.
  const refs = lines(raw).filter(line => line.endsWith('\0')).map(readRef);
  return {
    head: head.toString().trim(),
    branch: shortName(branch.toString().trim()),
    refs,
    remotes: lines(remotes),
  };
}

/** Read the active worktree's own switch history, including terminal checkouts. */
export async function recentBranches(root: string, state: RefState): Promise<Ref[]> {
  if (!state.head) return [];
  const log = await runGit(root, ['reflog', 'show', '-n', '80', '--format=%gs', '-z',
    '--grep-reflog=^checkout: moving from ', 'HEAD', '--']).catch(() => Buffer.alloc(0));
  const available = new Map(state.refs.filter(r => r.kind === 'local' && r.name !== state.branch)
    .map(r => [r.name, r]));
  const recent: Ref[] = [];
  for (const row of fields(log)) {
    const match = /^checkout: moving from (\S+) to (\S+)$/.exec(row);
    if (!match) continue;
    const ref = available.get(match[1]);
    if (!ref) continue;
    recent.push(ref);
    available.delete(ref.name);
    if (recent.length === 6) break;
  }
  return recent;
}

function validateRef(ref: string): void {
  if (ref === 'HEAD' || objectId.test(ref)) return;
  if (!/^refs\/(heads|remotes|tags)\/.+/.test(ref) || /[\s~^:?*\[\\]|\.\.|@\{/.test(ref)) {
    throw new Error(t('分支或标签无效，请刷新后重试。', 'Invalid branch or tag. Refresh and try again.'));
  }
}

async function resolveHash(root: string, search: string): Promise<string> {
  if (!/^[a-fA-F0-9]{4,64}$/.test(search)) return '';
  const hash = await runGit(root, ['rev-parse', '--quiet', '--verify', '--end-of-options', search + '^{commit}'],
    { allow: [1] });
  return hash.toString().trim();
}

async function contains(root: string, ref: string, hash: string): Promise<boolean> {
  const unique = await runGit(root, ['rev-list', '-1', '--end-of-options', hash, '^' + ref, '--']);
  return unique.length === 0;
}

function readLog(data: Buffer): Commit[] {
  const commits: Commit[] = [];
  const parts = fields(data);
  for (let offset = 0; offset < parts.length; offset += 7) {
    const [hash, parents, author, email, timestamp, subject, decorations] = parts.slice(offset, offset + 7);
    const refs = decorations.split(', ')
      .map(name => name.replace(/^(HEAD -> |tag: )/, ''))
      .filter(name => name && !name.endsWith('/HEAD'));
    commits.push({ hash, parents: parents ? parents.split(' ') : [], author, email, date: Number(timestamp) * 1000, subject, refs });
  }
  return commits;
}

type Key = 'author' | 'file' | 'message' | 'change';
type Search = Partial<Record<Key, string>> & {plain: string; mine: boolean};

// Only recognize complete, whitespace-separated operators. Ordinary subjects
// (including feat:, fix: and arbitrary regexes) keep their original text.
function parseSearch(input: string): Search {
  if (input.includes('\0')) throw new Error(t('搜索条件不能包含空字符。', 'Search filters cannot contain null characters.'));
  const tokens = /(?:^|\s)(@me(?=\s|$)|(author|file|message|change):)/g;
  const result: Search = {mine: false, plain: ''};
  const plain: string[] = [];
  let end = 0;
  let token;
  while ((token = tokens.exec(input))) {
    const prefix = input.slice(end, token.index).trim();
    if (prefix) plain.push(prefix);
    end = tokens.lastIndex;
    const key = token[2] as Key | undefined;
    if (!key) {
      if (result.mine) throw new Error(t('请只使用一次 @me。', 'Use @me only once.'));
      result.mine = true;
      continue;
    }
    if (result[key]) throw new Error(t('请只使用一次 {0} 条件。', 'Use the {0} filter only once.', key));
    let value = '';
    const quote = input[end];
    if (quote === '"' || quote === "'") {
      end++;
      while (end < input.length && input[end] !== quote) {
        if (input[end] === '\\' && (input[end + 1] === quote || input[end + 1] === '\\')) end++;
        value += input[end++];
      }
      if (end === input.length) throw new Error(t('{0} 的引号未闭合。', 'Missing closing quote for {0}.', key));
      end++;
      if (end < input.length && !/\s/.test(input[end])) throw new Error(t('请在搜索条件之间添加空格。', 'Separate search filters with spaces.'));
    } else {
      while (end < input.length && !/\s/.test(input[end])) value += input[end++];
    }
    if (!value.trim()) throw new Error(t('请在 {0} 的冒号后填写内容，含空格时使用引号。', 'Enter a value after {0}: and quote it if it contains spaces.', key));
    result[key] = value;
    tokens.lastIndex = end;
  }
  const suffix = input.slice(end).trim();
  if (suffix) plain.push(suffix);
  result.plain = plain.join(' ');
  if (result.file && (/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(result.file) || result.file.split('/').includes('..'))) {
    throw new Error(t('file 请填写仓库内的相对路径。', 'Use a repository-relative path for the file filter.'));
  }
  return result;
}

const escapePattern = (value: string) => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

async function searchAuthor(root: string, input: Search, query: LogQuery) {
  if (input.mine && (input.author || query.author)) {
    throw new Error(t('@me 与作者筛选不能同时使用，请清除其中一个。', 'Use either @me or the author filter. Clear one of them.'));
  }
  if (input.author && query.author && input.author !== query.author) {
    throw new Error(t('作者筛选与 author 条件冲突，请清除其中一个。', 'Clear either the author filter or the author: search term.'));
  }
  if (!input.mine) return input.author || query.author;
  const email = (await runGit(root, ['config', '--get', 'user.email'], {allow: [1]})).toString().trim();
  if (!email || /[<>\r\n]/.test(email)) throw new Error(t('当前仓库没有有效的 user.email，无法使用 @me。', 'Set a valid user.email in this repository to use @me.'));
  return '<' + (query.regex ? escapePattern(email) : email) + '>';
}

function searchPath(path?: string, file?: string) {
  if (!path || !file) return path || file;
  // Multiple Git pathspecs are a union, so select the narrower literal path.
  const a = path.replace(/\/+$/, '');
  const b = file.replace(/\/+$/, '');
  if (a === b || a.startsWith(b + '/')) return path;
  if (b.startsWith(a + '/')) return file;
  throw new Error(t('路径筛选与 file 条件冲突，请清除其中一个。', 'Clear either the path filter or the file: search term.'));
}

export async function getLog(root: string, query: LogQuery, signal?: AbortSignal): Promise<LogPage> {
  const skip = Math.max(0, Math.trunc(query.skip || 0));
  const limit = Math.min(500, Math.max(1, Math.trunc(query.limit || 100)));
  const { ref, exclude, since, until } = query;
  if (ref) validateRef(ref);
  if (exclude) validateRef(exclude);
  const search = parseSearch(query.search?.trim() ?? '');
  const author = await searchAuthor(root, search, query);
  const path = searchPath(query.path, search.file);
  if (ref === 'HEAD' || exclude === 'HEAD') {
    const head = await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allow: [1] });
    if (!head.length) return { commits: [], more: false };
  }
  const hash = query.regex ? '' : await resolveHash(root, search.plain);
  // Git applies --skip before its -G diff filter, which otherwise duplicates
  // results across pages. Count only matching commits in that case.
  const offset = search.change ? skip : 0;
  const args = [
    ...logOptions, '--decorate=short', '--decorate-refs-exclude=refs/branchdesk/*', '--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%s%x00%D',
    '--skip=' + (skip - offset), '--max-count=' + (offset + limit + 1),
    query.regex ? '--extended-regexp' : '--fixed-strings',
  ];
  if (!query.matchCase) args.push('--regexp-ignore-case');
  if (author) args.push('--author=' + author);
  if (search.message) args.push('--grep=' + search.message);
  if (!hash && search.plain) {
    if (search.message) args.push('--all-match');
    args.push('--grep=' + search.plain);
  }
  if (search.change) {
    args.push('--no-ext-diff', '--no-textconv', '-G' + (query.regex ? search.change : escapePattern(search.change)));
  }
  if (since) args.push('--since-as-filter=' + since + ' 00:00:00');
  if (until) args.push('--until=' + until + ' 23:59:59');
  if (hash) {
    // A direct lookup must still honor the branch and comparison selected in this tab.
    if (skip || (ref && !await contains(root, ref, hash)) || (exclude && await contains(root, exclude, hash))) {
      return { commits: [], more: false };
    }
    args.push('--no-walk', '--end-of-options', hash);
  } else {
    args.push('--date-order');
    if (!ref) args.push('--exclude=refs/stash', '--exclude=refs/branchdesk/*', '--all');
    args.push('--end-of-options');
    if (ref) args.push(ref);
    if (exclude) args.push('^' + exclude);
  }
  args.push('--');
  if (path) args.push(':(literal)' + path);
  const raw = await runGit(root, args, {signal}).catch(reason => {
    if (query.regex && /regular expression|invalid regex|(?:command line|header), /i.test(reason.message)) {
      throw new Error(t('正则表达式无效，请检查搜索条件。', 'Invalid regular expression. Check your search terms. ') + reason.message);
    }
    throw reason;
  });
  const commits = readLog(raw);
  return { commits: commits.slice(offset, offset + limit), more: commits.length > offset + limit };
}

interface Range { before: string; after: string }

// Group only adjacent first-parent commits. Two unrelated selections must not
// silently include all intervening commits in the displayed diff.
function selectedRanges(parents: Map<string, string>): Range[] {
  const bases = new Set(parents.values());
  const ranges: Range[] = [];
  for (const [after, firstParent] of parents) {
    if (bases.has(after)) continue;
    let before = firstParent;
    while (parents.has(before)) before = parents.get(before)!;
    ranges.push({ before, after });
  }
  return ranges;
}

async function changedFiles(root: string, { before, after }: Range): Promise<RevisionFile[]> {
  if (!before) {
    const names = await runGit(root, ['ls-tree', '-rz', '--name-only', after, '--']);
    return fields(names).map(path => ({ path, status: 'A', before: '', after }));
  }
  const revisions = after === 'WORKTREE' ? [before] : [before, after];
  const raw = await runGit(root, [
    'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none',
    '-z', '--name-status', '--find-renames', ...revisions, '--',
  ]);
  const parts = fields(raw);
  const files: RevisionFile[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++][0];
    const oldPath = status === 'R' || status === 'C' ? parts[i++] : undefined;
    files.push({
      path: parts[i++],
      oldPath,
      status,
      before: status === 'A' ? '' : before,
      after: status === 'D' ? '' : after,
    });
  }
  return files;
}

export async function getTreeDiff(root: string, ref: string): Promise<RevisionFile[]> {
  validateRef(ref);
  const resolved = await runGit(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']);
  return changedFiles(root, { before: resolved.toString().trim(), after: 'WORKTREE' });
}

export async function getRangeDiff(root: string, before: string, after: string): Promise<RevisionFile[]> {
  if (!objectId.test(before) || !objectId.test(after)) throw new Error(t('无效的提交哈希。', 'Invalid commit hash.'));
  return changedFiles(root, { before, after });
}

async function containingBranches(root: string, hash: string): Promise<string[]> {
  const raw = await runGit(root, [
    'for-each-ref', '--contains=' + hash, '--format=%(refname)%00%(symref)', ...branchPrefixes,
  ]);
  return lines(raw).filter(line => line.endsWith('\0')).map(line => shortName(line.slice(0, -1)));
}

// Keep a large multi-selection from starting a Git process per row at once.
async function inBatches<T, U>(items: T[], map: (item: T) => Promise<U>): Promise<U[]> {
  const results: U[] = [];
  for (let i = 0; i < items.length; i += 4) {
    results.push(...await Promise.all(items.slice(i, i + 4).map(map)));
  }
  return results;
}

export async function getDetails(root: string, ids: string[]): Promise<Details> {
  if (!ids.length) return { items: [], files: [] };
  if (ids.some(id => !objectId.test(id))) throw new Error(t('无效的提交哈希。', 'Invalid commit hash.'));
  const raw = await runGit(root, [
    ...logOptions, '--no-walk=unsorted', '--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%B',
    '--end-of-options', ...new Set(ids), '--',
  ]);
  const parts = fields(raw);
  const parents = new Map<string, string>();
  const items: Details['items'] = [];
  for (let offset = 0; offset < parts.length; offset += 7) {
    const [hash, parentList, author, email, date, committed, message] = parts.slice(offset, offset + 7);
    parents.set(hash, parentList.split(' ')[0]);
    items.push({
      hash, author, email, date: Number(date) * 1000, committed: Number(committed) * 1000,
      message: message.trimEnd(), branches: [],
    });
  }
  const [fileGroups] = await Promise.all([
    inBatches(selectedRanges(parents), range => changedFiles(root, range)),
    inBatches(items, async item => { item.branches = await containingBranches(root, item.hash); }),
  ]);
  return { items, files: fileGroups.flat() };
}

// With --follow the name recorded on each revision can change. Keep it paired
// with its own parent so a preview never uses today's name for an old blob.
export async function getFileHistory(root: string, path: string, ref = 'HEAD', count = 100): Promise<import('./types').FilePage> {
  validateRef(ref);
  if (!path || path.includes('\0') || path.startsWith('/') || path.split('/').includes('..')) {
    throw new Error(t('请选择仓库中的一个文件。', 'Select a file in the repository.'));
  }
  const limit = Math.min(5000, Math.max(1, Math.floor(count)));
  if (ref === 'HEAD' && !(await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], {allow:[1]})).length) {
    return {commits: [], more: false};
  }
  // Do not skip the beginning of a history walk. It can contain the rename
  // that Git needs in order to find the previous filename on the next page.
  const raw = await runGit(root, ['--literal-pathspecs', ...logOptions, '--follow', '--find-renames',
    '--diff-merges=first-parent', '--name-status', '--format=%H%x00%P%x00%at%x00%an%x00%s',
    '--max-count=' + (limit + 1), '--end-of-options', ref, '--', path]);
  const parts = fields(raw);
  const commits: import('./types').FileRevision[] = [];
  for (let i = 0; i < parts.length;) {
    const [hash, parents, time, author, subject] = parts.slice(i, i + 5);
    if (!objectId.test(hash) || subject === undefined) throw new Error(t('无法读取该文件的历史记录。', 'Cannot read the history for this file.'));
    i += 5;
    const files: RevisionFile[] = [];
    while (i < parts.length && !objectId.test(parts[i])) {
      const status = parts[i++].trim()[0];
      if (!status) continue;
      const oldPath = status === 'R' || status === 'C' ? parts[i++] : undefined;
      const filename = parts[i++];
      if (!filename) throw new Error(t('Git 返回的文件记录不完整。', 'Git returned an incomplete file record.'));
      files.push({path: filename, oldPath, status,
        before: status === 'A' ? '' : parents.split(' ')[0],
        after: status === 'D' ? '' : hash});
    }
    if (files.length > 1) throw new Error(t('请选择单个文件，目录历史请使用日志的路径筛选。', 'Select a single file. For directory history, use the path filter in Git Log.'));
    if (files.length) commits.push({hash, date: Number(time) * 1000, author, subject, file: files[0]});
  }
  return { commits: commits.slice(0, limit), more: commits.length > limit };
}

export async function getFilePreview(root: string, file: RevisionFile): Promise<import('./types').FilePreview> {
  const {before, after, oldPath, path} = file;
  if (!before && !after || before && !objectId.test(before) || after && !objectId.test(after)) {
    throw new Error(t('请选择历史版本。', 'Select a revision.'));
  }
  const specs = [before && before + ':' + (oldPath || path), after && after + ':' + path].filter(Boolean);
  const large = {patch:'', note:t('改动较大，请在编辑器中打开完整差异。', 'This diff is large. Open the full diff in the editor.')};
  const binary = {patch:'', note:t('二进制文件或其他编码，请在编辑器中打开。', 'This file is binary or uses a different encoding. Open it in the editor.')};
  const sizes = await Promise.all(specs.map(async spec => Number((await runGit(root, ['cat-file', '-s', spec])).toString())));
  if (sizes.some(size => size > 2 * 1024 * 1024)) return large;
  let patch: string;
  if (specs.length === 2) {
    const raw = await runGit(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=4', ...specs, '--']);
    if (raw.length > 512 * 1024) return large;
    const text = raw.toString('utf8');
    if (!Buffer.from(text).equals(raw) || /^Binary files /m.test(text)) return binary;
    const start = text.search(/^@@ -/m);
    if (start < 0) return {patch:'', note: file.status === 'R' ? t('仅更改了文件名，内容相同。', 'Only the filename changed.') : t('这两个版本的文本内容相同。', 'The text is identical in both revisions.')};
    patch = text.slice(start);
  } else {
    if (sizes[0] > 512 * 1024) return large;
    const raw = await runGit(root, ['cat-file', 'blob', specs[0]]);
    const text = raw.toString('utf8');
    if (text.includes('\0') || !Buffer.from(text).equals(raw)) return binary;
    if (!text) return {patch:'', note: before ? t('删除空文件', 'Deleted empty file') : t('新增空文件', 'Added empty file')};
    const lines = text.replace(/\n$/, '').split('\n');
    if (lines.length > 3000) return large;
    const span = '1,' + lines.length;
    patch = '@@ -' + (before ? span : '0,0') + ' +' + (after ? span : '0,0') + ' @@\n' +
      lines.map(line => (before ? '-' : '+') + line).join('\n');
  }
  if (patch.split('\n').length > 3000) return large;
  return {patch};
}
