import { t } from './i18n'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { git } from './git'
import { confirm, getWorkspace, noDirtyEditors } from './actions'
import { applyRewrite, planRewrite, type RewritePlan, type RewriteRequest } from './rewrite'

export async function previewRewrite(root:string,request:RewriteRequest) {
  const plan=await planRewrite(root,request)
  if(plan.mode!=='reset') return plan
  const [subject, counts, diff]=await Promise.all([
    git(root,'log','-1','--no-show-signature','--format=%s',plan.target,'--'),
    git(root,'rev-list','--left-right','--count',plan.head+'...'+plan.target,'--'),
    git(root,'diff','--shortstat','--no-ext-diff','--no-textconv',plan.head,plan.target,'--')
  ])
  const [removed,added]=counts.split(/\s+/).map(Number)
  const files = Number(/(\d+) files? changed/.exec(diff)?.[1] || 0)
  const insertions = Number(/(\d+) insertions?/.exec(diff)?.[1] || 0)
  const deletions = Number(/(\d+) deletions?/.exec(diff)?.[1] || 0)
  const stats = files ? t('{0} 个文件有差异  ·  +{1}  −{2}', 'Files changed: {0}  ·  +{1}  −{2}', files, insertions, deletions) : ''
  return {...plan, impact:{subject,removed,added,diff:stats}}
}

const resetNotes={
  soft:t('保留暂存区和工作区。', 'Keep the index and working tree intact.'),
  mixed:t('用目标版本重建暂存区，保留工作区文件。', 'Reset the index to the target revision and keep working tree files intact.'),
  keep:t('切换到目标版本，遇到与本地改动重叠的文件将停止。', 'Switch to the target revision. Stop if any files overlap with local changes.'),
  hard:t('用目标版本替换暂存区和已跟踪文件。仅允许在已跟踪文件干净时执行。', 'Replace the index and tracked files with the target revision. Tracked files must be clean.')
}

export async function confirmRewrite(root:string, plan:RewritePlan, resetMode:keyof typeof resetNotes, stillCurrent:()=>boolean) {
  noDirtyEditors(root)
  const fresh=await previewRewrite(root,plan)
  if(fresh.target!==plan.target || fresh.dirty!==plan.dirty || fresh.published!==plan.published) throw new Error(t('历史已更新，请重新打开预览。', 'History has changed. Reopen the preview.'))
  let action = t('开始变基', 'Start Rebase')
  const detail=[path.basename(root)+' · '+fresh.branch+' @ '+fresh.head.slice(0,8)]
  if ('impact' in fresh) {
    if(!Object.hasOwn(resetNotes,resetMode)) throw new Error(t('请选择重置方式。', 'Select a reset mode.'))
    action=t('重置 · {0}', 'Reset · {0}', resetMode)
    detail.push(t('目标 {0}  {1}', 'Target {0}  {1}', fresh.target.slice(0,8), fresh.impact.subject),
      t('分支历史将减少 {0} 条提交，新增 {1} 条提交。{2}', 'Commits removed from branch history: {0}. Commits added: {1}. {2}', fresh.impact.removed, fresh.impact.added, resetNotes[resetMode]))
  } else {
    if (fresh.mode==='squash') action=t('压缩提交', 'Squash Commits')
    const dropped = plan.rows.filter(row=>row.action==='drop')
    detail.push(t('基底 {0} · 处理 {1} 条提交', 'Base {0} · Commits to process: {1}', (fresh.ref || fresh.target.slice(0,8) || t('根提交', 'root commit')), fresh.rows.length))
    if(dropped.length) detail.push(t('将丢弃 {0} 条提交  {1}', 'Commits to drop ({0})  {1}', dropped.length, dropped.slice(0,8).map(r=>r.hash.slice(0,8)).join(t('、', ', '))))
  }
  if (fresh.published) detail.push(t('远程跟踪分支已包含相关提交。改写后本地与远端可能分叉。', 'A remote-tracking branch already contains some of these commits. Rewriting history may cause the local and remote branches to diverge.'))
  detail.push(t('先备份原分支顶端。只操作本地仓库，不会自动推送。', 'GitKite will back up the original branch tip first. This only changes the local repository. Nothing will be pushed automatically.'))
  if (!await confirm(t('对 {0} 执行「{1}」？', 'Run “{1}” on {0}?', fresh.branch, action),action,detail.join('\n\n'))) return false
  if(!stillCurrent()) throw new Error(t('仓库已切换，请重新确认。', 'The active repository has changed. Confirm again.'))
  noDirtyEditors(root)
  const result=await applyRewrite(root,plan,resetMode)
  const paused=(await getWorkspace(root,[root])).operation==='rebase'
  void vscode.window.showInformationMessage(paused?t('变基暂停。修改并修正提交后，在 Git 日志中继续。', 'Rebase paused. Make your changes, amend the commit, then continue from Git Log.'):
    t('已更新 {0}。可从「历史操作备份」查看原提交 {1}。', 'Updated {0}. Find the original commit {1} in History Backups.', fresh.branch, fresh.head.slice(0,8)))
  return result
}

export async function chooseBackup(root:string) {
  const data=await git(root,'for-each-ref','--sort=-refname','--format=%(refname:short)%00%(objectname)%00%(subject)','refs/branchdesk/backups/')
  if(!data) {
    void vscode.window.showInformationMessage(t('当前仓库没有 GitKite 历史操作备份。', 'This repository has no GitKite history backups.'))
    return
  }
  const rows=data.split('\n').map(line=>{
    const [ref,hash,detail]=line.split('\0')
    const date=Number(ref.split('/').pop()?.split('-')[0])
    return {label:'$(history) '+(date?new Date(date).toLocaleString():ref),description:hash.slice(0,8),detail,hash}
  })
  const selected=await vscode.window.showQuickPick(rows,{title:t('历史操作备份 · {0}', 'History Backups · {0}', path.basename(root)),
    placeHolder:t('选择后仅查看原历史，可在日志中右键选择重置目标', 'Select a backup to view its history. Right-click a commit in the log to choose a reset target.'),matchOnDescription:true,matchOnDetail:true})
  return selected?.hash
}
