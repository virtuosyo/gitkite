import { t } from './i18n'
import * as vscode from 'vscode'
import { randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { getChanges, withIndex } from './commit'
import { git, runGit } from './git'
import { checkRollbackSelection, createSave, listSaves, manageSave, type SaveItem } from './saves'
import type { Change, Workspace } from './types'

interface Checkout {
  name: string
  branch: string
  hash: string
  args: string[]
  smart: boolean
  verify: () => void
  assertSource: () => Promise<void>
}

const showShelf = t('查看搁置', 'Show Shelf')
const stale = t('分支或工作区已变化，请刷新后重新签出。', 'The branch or working tree has changed. Refresh and retry checkout.')
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const paths = (file: Change) => file.oldPath ? [file.oldPath, file.path] : [file.path]
const describe = (files: Change[]) => [
  ...files.slice(0, 25).map(f => paths(f).map(p => JSON.stringify(p)).join(' → ')),
  ...(files.length > 25 ? [t('另有 {0} 个文件', 'Additional files: {0}', (files.length - 25))] : [])
].join('\n')

// Detect file/directory collisions and both sides of renames. The actual switch
// is always non-forcing, including for ignored paths absent from Git status.
async function overlapping(root: string, files: Change[], before: string, after: string) {
  if (before === after || !before || !files.length) return []
  const [diff, config] = await Promise.all([
    runGit(root, ['diff', '--no-renames', '--name-only', '--no-ext-diff', '-z', before, after, '--']),
    runGit(root, ['config', '--bool', 'core.ignoreCase'], { allow: [1] })
  ])
  const fold = config.toString().trim() === 'true'
  const key = (s: string) => fold ? s.normalize('NFC').toLowerCase() : s
  const changed = new Set(diff.toString().split('\0').filter(Boolean).map(key))
  const parents = new Set<string>()
  for (const p of changed) {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) parents.add(p.slice(0, i))
  }
  return files.filter(file => paths(file).some(raw => {
    const p = key(raw)
    if (parents.has(p) || changed.has(p)) return true
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) if (changed.has(p.slice(0, i))) return true
    return false
  }))
}

// A post-checkout hook can edit files or create an ignored file where a
// deleted tracked path is about to be restored. Do not apply over either.
async function ready(root: string, plan: Checkout, files: Change[], head: string, branch: string) {
  const [current, names, symbolic] = await Promise.all([
    getChanges(root), runGit(root, ['ls-files', '-v', '-z']),
    runGit(root, ['symbolic-ref', '-q', 'HEAD'], { allow: [1] })
  ])
  if (current.head !== head || symbolic.toString().trimEnd() !== (branch ? 'refs/heads/' + branch : '') ||
      current.files.some(f => f.index !== '?')) throw new Error(stale)
  const tracked = new Map(names.toString().split('\0').map(entry => [entry.slice(2),entry[0]]))
  for (const name of files.flatMap(paths)) {
    const flag = tracked.get(name)
    if (flag && flag !== 'H') throw new Error(t('请检查跳过跟踪或假定未修改的文件 {0}', 'Check the skip-worktree or assume-unchanged flag on {0}.', name))
    if (flag) continue
    let location = root
    for (const part of name.split('/')) {
      location = join(location, part)
      const stat = await lstat(location).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!stat) break
      if (!stat.isDirectory() || location === join(root, name)) {
        throw new Error(t('请先处理可能被覆盖的文件或目录 {0}', 'Resolve the file or directory that could be overwritten at {0} first.', name))
      }
    }
  }
  plan.verify()
}

async function recovery(root: string, plan: Checkout, item: SaveItem, error: unknown) {
  const conflicts = (await git(root, 'diff', '--name-only', '--diff-filter=U', '-z')).split('\0').filter(Boolean)
  const detail = [
    t('原始改动和暂存状态保存在「搁置 → {0}」。', 'Your original changes and staging state are saved in Shelf → {0}.', item.title),
    conflicts.length ? t('解决下列冲突并暂存后即可继续工作，无需再次应用搁置。\n{0}',
      'Resolve and stage the following conflicts to continue. You do not need to reapply the shelf.\n{0}',
      conflicts.slice(0, 20).map(name => JSON.stringify(name)).join('\n')) :
      t('请先核对工作区。可在原分支上恢复备份，已有本地修改时请先处理。', 'Check the working tree. You can restore the backup on the original branch after handling any local changes.'),
    message(error)
  ].join('\n\n')
  const choice = await vscode.window.showWarningMessage(
    conflicts.length ? t('恢复改动时有 {0} 个冲突', 'Conflicts while restoring changes: {0}', conflicts.length) : t('智能签出未完整恢复改动', 'Smart Checkout could not restore all changes'),
    {modal:true,detail}, ...(conflicts.length ? [t('解决冲突…', 'Resolve Conflicts…')] : []), showShelf)
  if (choice) {
    plan.verify()
    await vscode.commands.executeCommand(choice === showShelf ? 'branchdesk.showShelf' : 'branchdesk.resolveConflict')
  }
}

async function restoreOnTarget(root: string, plan: Checkout, files: Change[], item: SaveItem) {
  const inspect = () => ready(root, plan, files, plan.hash, plan.branch)
  await inspect()
  try {
    await manageSave(root, 'shelf', item, 'apply')
  } catch (error) {
    // Git may reject the index patch before trying a three-way worktree merge.
    // Only offer a second attempt if the first left the target completely clean.
    if (!/conflicts? in index|patch (failed|does not apply)|already exists in index/i.test(message(error)) ||
        !files.some(file => file.index !== ' ')) throw error
    await inspect()
    const detail = [
      t('Git 无法在 {0} 上重建暂存区。可将这些改动合并到工作区，随后请重新检查并勾选需要提交的内容。', 'Git could not rebuild the index on {0}. You can merge these changes into the working tree, then review and select what to commit.', plan.name),
      t('原工作区和暂存状态保存在「搁置 → {0}」。取消会保留备份并停留在目标分支。', 'The original working tree and index are saved in Shelf → {0}. Canceling keeps the backup and leaves you on the target branch.', item.title),
      message(error)
    ].join('\n\n')
    const choice = await vscode.window.showWarningMessage(t('暂存改动无法直接恢复', 'Could not restore staged changes directly'), {modal:true,detail},
      t('合并到工作区', 'Merge into Working Tree'), showShelf)
    if (!choice) return
    plan.verify()
    if (choice === showShelf) {
      await vscode.commands.executeCommand('branchdesk.showShelf')
      return
    }
    await withIndex(root, false, async () => {
      if (!(await listSaves(root, 'shelf')).some(entry => entry.id === item.id && entry.hash === item.hash)) {
        throw new Error(t('搁置已变化，请重新核对。', 'The shelf has changed. Review it again.'))
      }
      await inspect()
      await git(root, '-c', 'stash.index=false', 'stash', 'apply', item.hash)
    })
    void vscode.window.showInformationMessage(t('改动已合并到 {0}。请核对暂存范围，备份保留在「搁置」。', 'Changes merged into {0}. Review the staged changes. The backup is in Shelf.', plan.name))
    return
  }
  void vscode.window.showInformationMessage(t('已签出 {0} 并恢复 {1} 个文件的改动，备份保留在「搁置」。', 'Checked out {0}. Files restored: {1}. The backup is in Shelf.', plan.name, files.length))
}

export async function checkoutWithChanges(root: string, state: Workspace, plan: Checkout) {
  const switchBranch = async () => {
    await plan.assertSource()
    plan.verify()
    await git(root, 'switch', '--no-overwrite-ignore', '--no-recurse-submodules', '--no-guess', ...plan.args)
  }
  plan.verify()
  if (state.conflicts.length) throw new Error(t('请先解决冲突再签出。', 'Resolve conflicts before checking out a branch.'))
  const initial = await getChanges(root)
  if (initial.head !== state.head || initial.files.some(file => file.conflict)) throw new Error(stale)
  const files = initial.files.filter(f => f.index !== '?')
  const hits = await overlapping(root, initial.files, state.head, plan.hash)
  const collisions = hits.filter(f => f.index === '?')
  if (collisions.length) throw new Error(t('请先移走与目标分支重名的未跟踪文件。\n{0}', 'Move these untracked files that conflict with paths on the target branch first.\n{0}', describe(collisions)))
  if (!files.length || (!hits.length && !plan.smart) || !state.head) return switchBranch()

  const source = state.branch || state.head.slice(0, 8)
  const title = t('智能签出 · {0} → {1} · {2}', 'Smart Checkout · {0} → {1} · {2}', source, plan.name, randomUUID().slice(0, 6))
  const detail = [
    hits.length ? t('下面 {0} 个文件与目标分支的改动重叠，恢复时可能需要合并。\n{1}', 'Changes to the following files ({0}) overlap with changes on the target branch and may require a merge during restore.\n{1}', hits.length, describe(hits)) :
      t('未检测到路径重叠。普通签出会直接带上本地改动。', 'No overlapping paths found. A regular checkout will carry your local changes over.'),
    t('智能签出会先搁置全部 {0} 个已跟踪文件的改动，再签出 {1} 并自动恢复工作区和暂存区。', 'Smart Checkout will shelve changes to all tracked files ({0}), check out {1}, and automatically restore the working tree and index.', files.length, plan.name),
    t('备份保留在「搁置」。未跟踪和忽略的文件保留原位。', 'The backup remains in Shelf. Untracked and ignored files stay in place.')
  ].join('\n\n')
  const smart = t('智能签出', 'Smart Checkout')
  const regular = t('普通签出', 'Regular Checkout')
  const answer = await vscode.window.showWarningMessage(
    t('带着本地改动从 {0} 切换到 {1}？', 'Switch from {0} to {1} with your local changes?', source, plan.name), {modal:true,detail},
    smart, ...(!hits.length ? [regular] : []))
  if (answer === regular) return switchBranch()
  if (answer !== smart) return

  await plan.assertSource()
  const latest = await getChanges(root)
  if (latest.files.length !== initial.files.length || latest.files.some((f, index) =>
      f.token !== initial.files[index].token)) throw new Error(stale)
  await checkRollbackSelection(root, files)
  plan.verify()
  const hash = await createSave(root, 'shelf', {
    title, branch:initial.branch, head:state.head, files, includeUntracked:false, verify:plan.verify
  })
  const item = (await listSaves(root, 'shelf')).find(saved => saved.hash === hash)
  if (!item) throw new Error(t('找不到刚创建的备份，请检查「搁置 → {0}」。', 'Could not find the new backup. Check Shelf → {0}.', title))
  try {
    await ready(root, plan, files, state.head, state.branch)
    await switchBranch()
  } catch (error) {
    // Only roll back a failed switch when still on exactly the original tip.
    // A failing post-checkout hook can report failure *after* updating HEAD.
    try {
      await ready(root, plan, files, state.head, state.branch)
      await manageSave(root, 'shelf', item, 'apply')
    } catch (restoreError) {
      return recovery(root, plan, item, message(error) + '\n' + message(restoreError))
    }
    throw new Error(t('签出未完成，已在原分支恢复改动。备份保留在「搁置」。\n{0}', 'Checkout did not complete. Your changes were restored on the original branch. The backup remains in Shelf.\n{0}', message(error)))
  }
  try {
    await restoreOnTarget(root, plan, files, item)
  } catch (error) {
    return recovery(root, plan, item, error)
  }
}
