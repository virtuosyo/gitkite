import { t } from './i18n'
import * as vscode from 'vscode'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { confirm, noDirtyEditors } from './actions'
import { git, runGit } from './git'
import { applyRewrite, planRewrite, protectFiles, type RewritePlan } from './rewrite'
import type { Workspace } from './types'

const stale = t('当前仓库、分支或上游已变化，请重新确认更新。', 'The repository, branch, or upstream has changed. Confirm the update again.')

// Use Git's own refspec mapping. An upstream need not have the local branch name.
async function inspect(root: string, state: Workspace, stillCurrent: () => boolean) {
  if (!stillCurrent() || state.repo !== root) throw new Error(stale)
  if (!state.head || !state.branch) throw new Error(t('请先签出一个已有提交的本地分支。', 'Check out a local branch with at least one commit first.'))
  const local = 'refs/heads/' + state.branch
  const format = '%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)'
  const [branch, rows, dir, dirty] = await Promise.all([
    runGit(root, ['symbolic-ref', '--quiet', 'HEAD'], {allow:[1]}),
    git(root, 'for-each-ref', '--format=' + format, local),
    git(root, 'rev-parse', '--absolute-git-dir'),
    runGit(root, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uno', '--ignore-submodules=none'])
  ])
  const [name, hash, remote, source, ref] = rows.split('\n')[0].split('\0')
  if (branch.toString().trimEnd() !== local || name !== local || hash !== state.head) throw new Error(stale)
  const markers = ['MERGE_HEAD','REVERT_HEAD','CHERRY_PICK_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_LOG','index.lock']
  if (markers.some(marker => existsSync(join(dir, marker)))) throw new Error(t('请先完成进行中的 Git 操作。', 'Finish the current Git operation first.'))
  if (dirty.length) throw new Error(t('请先提交、搁置或储藏已跟踪文件的改动，再更新当前分支。', 'Commit, shelve, or stash changes to tracked files before updating the current branch.'))
  if (!state.remotes.includes(remote) || !source?.startsWith('refs/heads/') || !ref?.startsWith('refs/remotes/')) {
    throw new Error(t('当前分支还没有跟踪远程分支，请先设置上游。', 'The current branch has no upstream. Set a remote branch to track first.'))
  }
  const [symbolic, tip, url] = await Promise.all([
    runGit(root, ['symbolic-ref', '--quiet', ref], {allow:[1]}),
    runGit(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref], {allow:[1]}),
    git(root, 'remote', 'get-url', '--', remote)
  ])
  if (symbolic.length) throw new Error(t('请指定实际的上游分支。', 'Specify a direct upstream branch.'))
  if (!stillCurrent()) throw new Error(stale)
  noDirtyEditors(root)
  return {remote, source, ref, tip:tip.toString().trim(), key:JSON.stringify([remote, source, ref, url])}
}

export async function updateBranch(root: string, state: Workspace, stillCurrent: () => boolean):
  Promise<{before:string, after:string} | undefined> {
  const {branch, head:before} = state
  const upstream = await inspect(root, state, stillCurrent)
  const {remote, source, ref} = upstream
  const label = remote + '/' + source.slice('refs/heads/'.length)
  const detail = [basename(root) + ' · ' + branch + '  ' + before.slice(0, 8) + ' ← ' + label,
    t('仅提取此上游分支。可以快进时直接更新，分叉时再选择合并或变基。不会推送本地提交。', 'Fetch only this upstream branch. Git will fast-forward if possible. If the branches have diverged, choose merge or rebase. Local commits will not be pushed.')]
  if (!await confirm(t('从 {0} 更新 {1}？', 'Update {1} from {0}?', label, branch), t('提取并更新', 'Fetch and Update'), detail.join('\n\n'))) return
  async function verify(expected?: string) {
    const next = await inspect(root, state, stillCurrent)
    if (next.key !== upstream.key || (expected !== undefined && expected !== next.tip)) throw new Error(stale)
    return next.tip
  }
  await verify(upstream.tip)
  await git(root, 'fetch', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head',
    '--refmap=', '--', remote, '+' + source + ':' + ref)
  const target = await verify()
  if (!target) throw new Error(t('没有提取到上游分支，请检查跟踪设置。', 'No upstream branch was fetched. Check the tracking configuration.'))
  const [ahead, behind] = (await git(root, 'rev-list', '--left-right', '--count', before + '...' + target, '--'))
    .split(/\s+/).map(Number)
  if (!behind) {
    void vscode.window.showInformationMessage(t('{0} 已包含上游的全部提交。{1}', '{0} already contains all upstream commits.{1}', branch, (ahead ? t('本地领先 {0} 条。', ' Local commits ahead: {0}.', ahead) : '')))
    return
  }
  const request = {mode:'onto' as const, ids:[], head:before, branch, ref}
  let rebase: RewritePlan | undefined
  if (ahead) {
    let reason = ''
    try {
      const plan = await planRewrite(root, request)
      if (plan.target !== target || !plan.rows.length || plan.dirty) throw new Error(stale)
      // A force-push can remove the only current evidence of publication.
      const previous = upstream.tip && await git(root, 'merge-base', '--all', plan.rows[0].hash, upstream.tip)
      if (plan.published || previous === plan.rows[0].hash) reason = t('检测到已发布的本地提交，只允许合并。', 'Some local commits have been published. Only merging is available.')
      else rebase = plan
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
    }
    const summary = [t('{0}  {1} · 本地独有 {2} 条', '{0}  {1} · Local commits only: {2}', branch, before.slice(0,8), ahead),
      t('{0}  {1} · 上游独有 {2} 条', '{0}  {1} · Upstream commits only: {2}', label, target.slice(0,8), behind),
      '', t('合并会保留双方历史并创建合并提交。', 'Merging keeps both histories and creates a merge commit.'), rebase
        ? t('变基会在上游之后重放本地提交，生成新哈希。发布状态依据本地远程跟踪记录，操作前会备份原分支。',
          'Rebasing replays local commits on top of the upstream branch with new hashes. Published status is based on local remote-tracking refs. The original branch will be backed up first.')
        : t('变基不可用。{0}', 'Rebase unavailable. {0}', reason), t('取消后保留提取结果，当前分支不变。', 'Canceling keeps the fetched data and leaves the current branch unchanged.')]
    const mergeLabel = t('合并', 'Merge')
    const rebaseLabel = t('变基', 'Rebase')
    const choice = await vscode.window.showWarningMessage(t('分支已分叉，如何更新 {0}？', 'The branches have diverged. How do you want to update {0}?', branch),
      {modal:true, detail:summary.join('\n')}, mergeLabel, ...(rebase ? [rebaseLabel] : []))
    if (choice === mergeLabel) rebase = undefined
    else if (choice !== rebaseLabel || !rebase) return
  }
  if (rebase) {
    await verify(target)
    await applyRewrite(root, rebase)
  } else {
    await protectFiles(root, {...request, target, rows:[], dirty:false, published:false})
    await verify(target)
    await git(root, 'merge', '--no-edit', '--no-autostash', '--no-overwrite-ignore', '--no-squash', '--commit',
      ahead ? '--no-ff' : '--ff-only', '--', target)
  }
  const after = await git(root, 'rev-parse', '--verify', 'refs/heads/' + branch)
  return {before, after}
}
