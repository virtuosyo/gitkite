import { t } from './i18n'
import * as vscode from 'vscode'
import * as path from 'node:path'
import { existsSync, lstatSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { git, runGit } from './git'
import { getRefs } from './history'
import { canAmendPaused, protectFiles, rebaseConfig, rebaseEditor } from './rewrite'
import { checkoutWithChanges } from './smartCheckout'
import { updateBranch } from './update'
import type { Ref, RefState, Workspace } from './types'

export const confirm = async (title: string, label: string, detail: string) =>
  await vscode.window.showWarningMessage(title, { modal: true, detail }, label) === label

export async function getWorkspace(root: string, repos: string[]): Promise<Workspace> {
  const [state, dir] = await Promise.all([getRefs(root), git(root, 'rev-parse', '--absolute-git-dir')])
  const has = (name: string) => existsSync(path.join(dir, name))
  let operation: Workspace['operation']
  if (has('rebase-merge') || has('rebase-apply/rebasing')) operation = 'rebase'
  else if (has('MERGE_HEAD')) operation = 'merge'
  else if (has('REVERT_HEAD')) operation = 'revert'
  else if (has('CHERRY_PICK_HEAD') || has('sequencer/todo')) operation = 'cherry-pick'
  // A stash application can conflict without creating a MERGE_HEAD.
  const conflicts = (await git(root, 'diff', '--name-only', '--diff-filter=U', '-z')).split('\0').filter(Boolean)
  const pausedForEdit = operation==='rebase' && !conflicts.length && await canAmendPaused(root)
  return { ...state, operation, conflicts, repo: root, repos, pausedForEdit }
}

export function noDirtyEditors(root: string, paths?: string[]) {
  const targets = paths && new Set(paths.map(file => path.resolve(root, file)))
  const dirty = vscode.workspace.textDocuments.find(doc => {
    if (doc.uri.scheme !== 'file' || !doc.isDirty) return false
    if (targets) return targets.has(doc.uri.fsPath)
    const rel = path.relative(root, doc.uri.fsPath)
    return !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
  })
  if (dirty) throw new Error(t('请先保存 {0}，再执行此操作。', 'Save {0} before continuing.', path.basename(dirty.fileName)))
}

async function assertCurrent(root: string, state: RefState, ref?: Ref) {
  const fresh = await getRefs(root)
  if (state.head !== fresh.head || state.branch !== fresh.branch ||
      (ref && !fresh.refs.some(item => item.fullName === ref.fullName && item.hash === ref.hash))) {
    throw new Error(t('分支已更新，请刷新后重试。', 'The branch has changed. Refresh and try again.'))
  }
}

export { push } from './push'

async function nameInput(root: string, title: string, value = '') {
  return vscode.window.showInputBox({
    title, value, prompt: t('输入本地分支名', 'Enter a local branch name'),
    validateInput: async text => {
      if (!text || text.startsWith('-') || text === 'HEAD') return t('请输入有效的分支名', 'Enter a valid branch name')
      try { await git(root, 'check-ref-format', 'refs/heads/' + text) }
      catch { return t('分支名称无效', 'Invalid branch name') }
    }
  })
}

export async function branchAction(root: string, action: string, ref: Ref | undefined, state: Workspace,
  stillCurrent: () => boolean = () => true) {
  const current = state.branch || 'HEAD'
  const base = ref?.fullName ?? 'HEAD'
  const name = ref?.name ?? current
  const verify = () => {
    if (!stillCurrent()) throw new Error(t('当前仓库已切换，请刷新后重试。', 'The active repository has changed. Refresh and try again.'))
    noDirtyEditors(root)
  }
  const run = async (...args: string[]) => {
    await assertCurrent(root, state, ref)
    verify()
    await git(root, ...args)
  }
  const checkout = (branch: string, ...args: string[]) => checkoutWithChanges(root, state, {
    branch, name: branch || name, hash: ref?.hash || state.head, args, smart: action === 'smartCheckout',
    verify, assertSource: () => assertCurrent(root, state, ref)
  })
  if (action === 'fetch') {
    if (!state.remotes.length) throw new Error(t('当前仓库没有远程地址。', 'This repository has no remotes.'))
    await git(root, 'fetch', '--all')
    return
  }
  if (state.operation) throw new Error(t('请先完成进行中的 {0}。', 'Finish the current {0} first.', state.operation))
  if (action === 'create') {
    const branch = await nameInput(root, t('从 {0} 新建并切换分支', 'Create and check out a new branch from {0}', name))
    if (branch) await checkout(branch, '-c', branch, base)
    return
  }
  if (action === 'pull') return updateBranch(root, state, stillCurrent)
  if (!ref) throw new Error(t('未找到该分支，请刷新后重试。', 'Branch not found. Refresh and try again.'))
  if (action === 'checkout' || action === 'smartCheckout') {
    if (ref.kind === 'local') {
      await checkout(name, '--', name)
    } else if (ref.kind === 'remote') {
      const local = await nameInput(root, t('签出并跟踪 {0}', 'Check out and track {0}', name), name.slice(name.indexOf('/') + 1))
      if (local) await checkout(local, '--track', '-c', local, base)
    } else if (await confirm(t('签出标签 {0}？', 'Check out tag {0}?', name), t('签出', 'Check Out'), t('Git 将进入分离 HEAD 状态。', 'Git will enter detached HEAD state.'))) {
      await checkout('', '--detach', base)
    }
  } else if (action === 'merge') {
    if (!state.branch) throw new Error(t('请先签出一个本地分支。', 'Check out a local branch first.'))
    if (await confirm(t('将 {0} 合并到 {1}？', 'Merge {0} into {1}?', name, current), t('合并', 'Merge'),
      t('目标分支 {0} · {1}\n来源 {2} · {3}', 'Target branch {0} · {1}\nSource {2} · {3}', current, state.head.slice(0,8), base, ref.hash.slice(0,8)))) {
      await run('merge', '--no-edit', '--', base)
    }
  } else if (ref.kind === 'local' && action === 'rename') {
    const next = await nameInput(root, t('重命名 {0}', 'Rename {0}', name), name)
    if (next && name !== next) await run('branch', '-m', '--', name, next)
  } else if (ref.kind === 'local' && action === 'delete' && name !== current) {
    if (await confirm(t('删除本地分支 {0}？', 'Delete local branch {0}?', name), t('删除', 'Delete'), t('使用 git branch -d 检查分支合并状态。', 'Git will use git branch -d to check whether the branch has been merged.'))) {
      await run('branch', '-d', '--', name)
    }
  }
}

export async function cherryPick(root: string, state: Workspace, hashes: string[]) {
  if (!state.branch || state.operation) throw new Error(t('请先完成当前操作并签出本地分支。', 'Finish the current operation and check out a local branch first.'))
  if (!hashes.length || hashes.some(hash => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash))) throw new Error(t('请选择提交。', 'Select a commit.'))
  const ids = [...new Set(hashes)].reverse()
  const entries = await git(root, 'log', '--no-walk=unsorted', '--format=%h  %s', ...ids, '--')
  const merge = await git(root, 'rev-list', '--no-walk', '--merges', ...ids, '--')
  if (merge) throw new Error(t('选区含合并提交，需要手动指定主线父提交。', 'The selection includes a merge commit. Specify its mainline parent manually.'))
  if (!await confirm(t('优选 {0} 个提交到 {1}？', ids.length === 1 ? 'Cherry-pick {0} commit onto {1}?' : 'Cherry-pick {0} commits onto {1}?', ids.length, state.branch), t('优选', 'Cherry-Pick'), entries)) return
  await assertCurrent(root, state)
  noDirtyEditors(root)
  await git(root, 'cherry-pick', ...ids)
}

async function inspectRebaseStep(root: string, abort: boolean, skip: boolean) {
  const dir = await git(root, 'rev-parse', '--absolute-git-dir')
  const folder = path.join(dir, existsSync(path.join(dir, 'rebase-merge')) ? 'rebase-merge' : 'rebase-apply')
  const read = (name: string) => readFile(path.join(folder, name), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  const [todo, done, original, ...step] = await Promise.all([
    'git-rebase-todo', 'done', 'orig-head', 'head-name', 'onto', 'stopped-sha', 'next'
  ].map(read))
  const managed = existsSync(path.join(folder, 'branchdesk-todo'))
  if (!abort && !managed) {
    // Git also creates an "interactive" marker for regular merge-backend rebases.
    // Inspect the actual steps rather than blocking ordinary conflict resolution.
    const current = skip ? '' : done.trimEnd().split('\n').at(-1) || ''
    const needsEditor = /^[ \t]*(?:r(?:eword)?|s(?:quash)?|f(?:ixup)?[ \t]+-c|m(?:erge)?(?![ \t]+-C\b))(?=\s|$)/m
    if (needsEditor.test(current + '\n' + todo)) {
      throw new Error(t('外部变基包含需要编辑提交消息的步骤，请在终端执行 git rebase {0}。', 'This external rebase requires editing a commit message. Run git rebase {0} in the terminal.', (skip ? '--skip' : '--continue')))
    }
  }

  // Both --skip and --abort can discard unrelated edits made while a rebase
  // was paused. Porcelain v2 includes object IDs, so a restaged file with the
  // same path and status also invalidates the confirmation.
  const status = (await runGit(root, ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '-uno',
    '--no-renames', '--ignore-submodules=none'])).toString()
  const staged: string[] = []
  const stamps: string[] = []
  await protectFiles(root, {mode: 'rebase-step', abort, skip, original: original.trim(), todo})
  if (abort || skip) {
    for (const record of status.split('\0')) {
      if (!record) continue
      const ordinary = /^1 (..) (?:\S+ ){6}([\s\S]+)$/.exec(record)
      if (ordinary) {
        const [, xy, name] = ordinary
        // An ignored file recreated after a staged deletion has no Y status.
        if (xy[1] !== '.' || (xy[0] === 'D' && lstatSync(path.join(root, name), {throwIfNoEntry: false}))) {
          throw new Error(t('变基会丢失未暂存的本地改动，请先保存到其他位置并处理文件 {0}', 'Rebasing would discard unstaged changes. Back them up elsewhere and resolve the changes to {0} first.', name))
        }
        staged.push(name)
      } else {
        const conflict = /^u .. (?:\S+ ){8}([\s\S]+)$/.exec(record)
        if (!conflict) throw new Error(t('无法确认工作区状态，已停止变基操作。', 'GitKite could not verify the working tree and stopped the rebase.'))
        const stat = lstatSync(path.join(root, conflict[1]), {bigint: true, throwIfNoEntry: false})
        stamps.push(stat ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') : '-')
      }
    }
  }
  return {staged, snapshot: JSON.stringify([folder, managed, todo, done, original, step, status, stamps])}
}

export async function finishOperation(root: string, state: Workspace, abort: boolean, skip = false) {
  const op = state.operation
  if (!op) throw new Error(t('没有可继续或中止的 Git 操作。', 'There is no Git operation to continue or abort.'))
  if (skip && (op !== 'rebase' || abort)) throw new Error(t('仅支持跳过变基步骤。', 'Only rebase steps can be skipped.'))
  if (!abort && !skip && state.conflicts.length) throw new Error(t('请先解决冲突并暂存已解决的文件。', 'Resolve conflicts and stage the resolved files first.'))
  const label = abort ? t('中止', 'Abort') : skip ? t('跳过', 'Skip') : t('继续', 'Continue')
  const rebase = op === 'rebase' ? await inspectRebaseStep(root, abort, skip) : undefined
  let detail = abort
    ? t('将撤销此次操作的改动和冲突解决结果。', 'This will discard the changes and conflict resolutions from this operation.')
    : skip ? t('将丢弃当前变基步骤的更改和冲突解决结果，继续下一项。', 'This will discard changes and conflict resolutions from the current rebase step and continue to the next step.')
    : t('Git 将使用暂存区完成此次操作。', 'Git will use the staged changes to complete this operation.')
  if (rebase?.staged.length) {
    detail += t('\n\n以下 {0} 个文件的暂存改动也将丢失，包括与此次变基无关的更改。\n{1}',
      '\n\nStaged changes in the files below ({0}) will also be lost, including changes unrelated to this rebase.\n{1}',
      rebase.staged.length, rebase.staged.map(name => JSON.stringify(name)).join('\n'))
  }
  if (!await confirm(t('{0} {1}？', '{0} {1}?', label, op), label, detail)) return
  const fresh = await getWorkspace(root,[root])
  if (fresh.operation !== op || (!abort && !skip && fresh.conflicts.length)) throw new Error(t('操作状态已更新，请刷新后重试。', 'The operation status has changed. Refresh and try again.'))
  await assertCurrent(root, state)
  const config = op==='rebase' ? await rebaseConfig(root) : []
  if (rebase && rebase.snapshot !== (await inspectRebaseStep(root, abort, skip)).snapshot) {
    throw new Error(t('变基步骤、工作区或暂存区已变化，请重新确认。', 'The rebase step, working tree, or index has changed. Confirm again.'))
  }
  noDirtyEditors(root)
  await runGit(root, [...config, op, abort ? '--abort' : skip ? '--skip' : '--continue'], { env: { GIT_EDITOR: op==='rebase' ? rebaseEditor : 'true' } })
}
