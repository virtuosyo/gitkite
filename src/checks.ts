import { t } from './i18n'
import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {confirm} from './actions';
import {authorOf, validate, withSelection} from './commit';
import {workFile} from './diff';
import {git, runGit} from './git';
import type {CommitRequest} from './types';

export type CheckIssue = {message: string; path?: string; line?: number};
export type CheckReport = {issues: CheckIssue[]; count: number; lines: number};

const events = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-rewrite',
  'reference-transaction', 'post-index-change'];

export async function listHooks(root: string): Promise<string[]> {
  // Newer Git also supports named, config-based hooks. Listing never runs one.
  const installed = (name: string) => runGit(root, ['hook', 'list', '-z', name], {allow: [0, 1]})
    .then(output => output.length > 0);
  try {
    const first = await installed(events[0]);
    const rest = await Promise.all(events.slice(1).map(installed));
    return events.filter((_, index) => index === 0 ? first : rest[index - 1]);
  } catch {
    const dir = path.resolve(root, await git(root, 'rev-parse', '--git-path', 'hooks'));
    const found = await Promise.all(events.map(async name => {
      const file = path.join(dir, name);
      try {
        await fs.access(file, fs.constants.X_OK);
        return (await fs.stat(file)).isFile();
      } catch { return false; }
    }));
    return events.filter((_, index) => found[index]);
  }
}

// Use the same synthetic index as preview/commit. Raw NUL-delimited names keep
// tabs, quotes and non-ASCII paths intact without parsing git's quoted headers.
async function selectedPatches(root: string, request: CommitRequest) {
  return withSelection(root, request, async (env, partial) => {
    const patches = new Map<string, string>();
    // Use original worktree coordinates: dropped hunks can shift later lines.
    for (const [file, hunks] of partial) patches.set(file, hunks.map(h => h.patch).join(''));
    if (partial.size === request.files.length) return patches;
    const diff = (await runGit(root, ['diff', '--cached', '--raw', '-z', '--patch', '--unified=0',
      '--inter-hunk-context=0', '--no-ext-diff', '--no-color', '--no-textconv', '--find-renames',
      '--diff-filter=ACMRT', '--submodule=short', '--'], {env})).toString();
    if (!diff) return patches;
    const separator = diff.indexOf('\0\0');
    const fields = diff.slice(0, separator).split('\0');
    const parts = diff.slice(separator + 2).split(/^diff --git /m).slice(1);
    let i = 0;
    let j = 0;
    while (i < fields.length) {
      const meta = fields[i++];
      if (/ [RC]\d+$/.test(meta)) i++;
      const filename = fields[i++];
      // A file type change (e.g. symlink to text) yields two patches for one raw record.
      if (meta.endsWith(' T')) j++;
      const part = parts[j++];
      if (!filename || !part) throw new Error(t('无法定位提交差异对应的文件，请刷新后重试。', 'Cannot match the commit diff to a file. Refresh and try again.'));
      if (!partial.has(filename) && meta.split(' ')[1]?.startsWith('100')) patches.set(filename, part);
    }
    if (separator < 0 || j !== parts.length) throw new Error(t('无法读取提交差异，请刷新后重试。', 'Cannot read the commit diff. Refresh and try again.'));
    return patches;
  });
}

export async function runChecks(root: string, request: CommitRequest): Promise<CheckReport> {
  const report: CheckReport = {issues: [], count: 0, lines: 0};
  function add(message: string, file?: string, line?: number) {
    if (++report.count <= 50) report.issues.push({path: file, line, message: message.slice(0, 500)});
  }
  authorOf(request);
  const {message, whitespace = true, todo = true, diagnostics = true} = request.options ?? {};
  if (!request.message.trim()) add(t('请填写提交消息。', 'Enter a commit message.'));
  else if (message && !/^[a-z][\w-]*(?:\([^()\r\n]+\))?!?: \S/.test(request.message)) {
    add(t('提交标题应包含类型和说明，例如「fix(search): 修复空结果」。', 'Include a type and description in the commit title, e.g. “fix(search): handle empty results”.'));
  }
  const patches = await selectedPatches(root, request);
  for (const [file, patch] of patches) {
    const problems = new Map<number, vscode.Diagnostic[]>();
    if (diagnostics) {
      for (const issue of vscode.languages.getDiagnostics(workFile(root, file))) {
        if (issue.severity > vscode.DiagnosticSeverity.Warning) continue;
        const line = issue.range.start.line + 1;
        const group = problems.get(line) ?? [];
        group.push(issue);
        problems.set(line, group);
      }
    }
    let line = 0;
    for (const row of patch.split('\n')) {
      if (row.startsWith('@@ ')) {
        line = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row)?.[1]);
        continue;
      }
      if (!line) continue;
      if (row.startsWith(' ')) { line++; continue; }
      if (!row.startsWith('+')) continue;
      const text = row.slice(1).replace(/\r$/, '');
      report.lines++;
      if (whitespace && /[ \t]$/.test(text)) add(t('行尾存在多余空白', 'Trailing whitespace'), file, line);
      if (todo && /\b(TODO|FIXME)\b/i.test(text)) add(t('新增 TODO 或 FIXME', 'New TODO or FIXME'), file, line);
      for (const issue of problems.get(line) ?? []) {
        const level = issue.severity === vscode.DiagnosticSeverity.Error ? t('错误', 'Error') : t('警告', 'Warning');
        add((issue.source || 'VS Code') + ' ' + level + ' · ' + issue.message, file, line);
      }
      line++;
    }
  }
  return report;
}

export async function beforeCommit(root: string, request: CommitRequest) {
  if (!request.message.trim()) throw new Error(t('请填写提交消息。', 'Enter a commit message.'));
  const {issues, count} = await runChecks(root, request);
  if (!count) return;
  const detail = issues.slice(0, 5).map(issue =>
    (issue.path ? issue.path + ':' + issue.line + '  ' : '') + issue.message).join('\n');
  const tail = count > 5 ? t('\n其余问题可在「提交选项」中运行检查查看。', '\nRun checks in Commit Options to see the remaining issues.') : '';
  if (!await confirm(t('提交检查发现 {0} 个问题，仍要继续？', count === 1 ? 'Commit checks found one issue. Continue?' : 'Commit checks found {0} issues. Continue?', count), t('仍然提交', 'Commit Anyway'), detail + tail)) {
    throw new Error(t('已取消提交，可在「提交选项」中查看检查结果。', 'Commit canceled. See the check results in Commit Options.'));
  }
}

// Keep editor commands separate from committing. Only an explicitly chosen,
// whole file may be modified. Never save, stage or commit the edits here.
export async function formatSelection(root: string, request: CommitRequest): Promise<void> {
  const selected = await validate(root, request);
  const choices = [];
  for (const {file, hunks} of selected) {
    if (hunks || file.worktree === 'D' || (file.index === 'D' && file.worktree === ' ')) continue;
    const uri = workFile(root, file.path);
    if (!(await fs.lstat(uri.fsPath)).isFile()) continue;
    choices.push(
      {label: t('格式化文档', 'Format Document'), description: file.path, uri, command: 'editor.action.formatDocument'},
      {label: t('整理导入', 'Organize Imports'), description: file.path, uri, command: 'editor.action.organizeImports'}
    );
  }
  if (!choices.length) throw new Error(t('请先勾选一个完整的文本文件。', 'Select an entire text file first.'));
  const choice = await vscode.window.showQuickPick(choices, {
    title: t('仅修改所选文件，提交前请核对并保存', 'Only the selected file will change. Review and save it before committing.'), placeHolder: t('选择文件和操作', 'Select a file and an action'), matchOnDescription: true,
  });
  if (!choice) return;
  await validate(root, request);
  const editor = await vscode.window.showTextDocument(choice.uri, {preview: false});
  if (editor.document.isDirty || editor !== vscode.window.activeTextEditor) {
    throw new Error(t('编辑器已切换或存在未保存的改动，请检查后重试。', 'The active editor changed or there are unsaved changes. Check the file and try again.'));
  }
  await vscode.commands.executeCommand(choice.command);
}
