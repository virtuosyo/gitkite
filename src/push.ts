import { t } from './i18n'
import * as vscode from 'vscode'
import { git, runGit } from './git'
import { getDetails, getLog, getRangeDiff, getRefs } from './history'
import type { Snapshots } from './diff'
import type { RefState, RevisionFile } from './types'

type Viewer = Pick<Snapshots, 'open'>
type Row = vscode.QuickPickItem & { action:'confirm'|'files'|'commit'|'prev'|'next', hash?:string }
const changed = t('当前分支、仓库或推送目标已变化，请重新预览。', 'The current branch, repository, or push target has changed. Review the push preview again.')
const pageSize = 100
const clean = (text:string) => text.replace(/[\r\n\t]/g, ' ').replace(/\$\(/g, '\\$(')

async function config(root:string, key:string) {
  return (await runGit(root, ['config','--get',key], {allow:[1]})).toString().trimEnd()
}

async function destination(root:string, state:RefState, remote:string) {
  const key = 'branch.' + state.branch
  const branch = state.refs.find(ref=>ref.fullName==='refs/heads/'+state.branch)
  const [configured, merge, urls] = await Promise.all([
    config(root,key+'.remote'), config(root,key+'.merge'), git(root,'remote','get-url','--push','--all','--',remote)
  ])
  if (!branch || !state.remotes.includes(remote)) throw new Error(changed)
  if (!urls || urls.includes('\n')) throw new Error(t('该远程仓库有多个推送地址，请在终端核对目标后推送。', 'This remote has multiple push URLs. Verify the target and push from the terminal.'))
  const tracked = !!branch.upstream && remote===configured
  const dest = tracked ? merge : branch.fullName
  if (!dest.startsWith('refs/heads/')) throw new Error(t('请先设置要跟踪的远程分支。', 'Set the remote branch to track first.'))
  await git(root,'check-ref-format',dest)
  const target = remote+'/'+dest.slice('refs/heads/'.length)
  const upstream = state.refs.find(r=>r.fullName==='refs/remotes/'+target)?.hash
  // Keep URLs out of both the confirmation text and the diff editor.
  return {target, upstream, dest, tracked, stamp:JSON.stringify([state.branch,state.head,remote,configured,merge,urls,dest,upstream,tracked])}
}

async function browseFiles(root:string, viewer:Viewer, title:string, files:RevisionFile[]) {
  const rows = files.map(file=>({
    label:'$(diff) '+clean(file.path),
    description:file.status+(file.oldPath ? '  ←  '+clean(file.oldPath) : ''), file
  }))
  for (;;) {
    const choice = await vscode.window.showQuickPick([
      {label:t('$(arrow-left) 返回推送预览', '$(arrow-left) Back to Push Preview'), file:undefined}, ...rows
    ], {title:t('{0} · {1} 个文件', '{0} · Files: {1}', title, files.length),
      placeHolder:t('按路径筛选，选择文件查看差异，Esc 取消推送', 'Filter by path, select a file to view its diff, or press Esc to cancel the push'),matchOnDescription:true})
    if (!choice) return false
    if (!choice.file) return true
    await viewer.open(root,choice.file,undefined,false,false)
  }
}

export async function push(root:string, expectedHash?:string, snapshots?:Viewer, stillCurrent:()=>boolean=()=>true) {
  const state = await getRefs(root)
  const {branch,head,remotes} = state
  if (!branch || !head || (expectedHash && head!==expectedHash)) throw new Error(t('请确认当前分支和待推送提交。', 'Verify the current branch and the commit to push.'))
  if (!remotes.length) throw new Error(t('仓库还没有远程地址，请先添加远程仓库。', 'Add a remote to this repository first.'))
  const configured = await config(root,'branch.'+branch+'.remote')
  const tracked = state.refs.find(ref=>ref.fullName==='refs/heads/'+branch)?.upstream
  const remote = tracked && remotes.includes(configured) ? configured :
    await vscode.window.showQuickPick(remotes,{title:t('选择要发布到的远程仓库', 'Select a remote to publish to')})
  if (!remote) return
  const {target,upstream,dest,stamp} = await destination(root,state,remote)
  const range = [head,...(upstream ? ['^'+upstream] : [])]
  const [count,base,files] = await Promise.all([
    git(root,'rev-list','--count',...range,'--'),
    upstream ? runGit(root,['merge-base',upstream,head],{allow:[1]}) : undefined,
    upstream ? getRangeDiff(root,upstream,head) :
      runGit(root,['ls-tree','-rz','--name-only',head,'--']).then(raw=>raw.toString().split('\0').filter(Boolean)
        .map(path=>({path,status:'A',before:'',after:head})))
  ])
  const behind = upstream && base?.toString().trim()!==upstream
  const summary = upstream ? t('待推送 {0} 条提交 · 本地跟踪记录 {1}', 'Outgoing commits: {0} · Remote-tracking tip {1}', count, upstream.slice(0,8)) :
    t('无远程跟踪记录，按新分支显示全部 {0} 条提交', 'No remote-tracking ref. Showing all commits for a new branch ({0}).', count)
  const pair = branch+' → '+target
  let skip = 0
  let sample = ''
  for (;;) {
    if (!stillCurrent()) throw new Error(changed)
    const page = await getLog(root,{ref:head,exclude:upstream,skip,limit:pageSize})
    if (!skip) sample = page.commits.slice(0,3).map(item=>item.hash.slice(0,8)+'  '+item.subject.slice(0,100)).join('\n')
    const rows:Row[] = [
      {label:behind?t('$(warning) 远端有其他提交，请先更新', '$(warning) The remote has other commits. Update first.'):t('$(cloud-upload) 继续确认推送…', '$(cloud-upload) Confirm Push…'),description:summary,action:'confirm'},
      {label:'$(files) '+(upstream?t('文件净差异', 'Net Changes'):t('新分支文件', 'New Branch Files')), description:t('{0} 个文件', 'Files: {0}', files.length),action:'files'}
    ]
    if (skip) rows.push({label:t('$(arrow-up) 上一页', '$(arrow-up) Previous Page'),action:'prev'})
    for (const item of page.commits) {
      rows.push({label:'$(git-commit) '+clean(item.subject || t('无标题', 'Untitled')),description:item.hash.slice(0,8)+'  '+clean(item.author),
        action:'commit',hash:item.hash})
    }
    if (page.more) rows.push({label:t('$(arrow-down) 下一页', '$(arrow-down) Next Page'),action:'next'})
    const position = Number(count)>pageSize ? ' · '+(skip+1)+'–'+(skip+page.commits.length)+' / '+count : ''
    const choice = await vscode.window.showQuickPick(rows,{
      title:t('推送预览 · {0}{1}', 'Push Preview · {0}{1}', pair, position), matchOnDescription:true,
      placeHolder:t('选择提交查看文件，输入作者、消息或哈希筛选本页，Esc 取消', 'Select a commit for details. Filter by author, message, or hash. Esc cancels.')
    })
    if (!choice) return
    if (choice.action==='confirm') break
    if (choice.action==='next' || choice.action==='prev') {
      skip += choice.action==='next' ? pageSize : -pageSize
      continue
    }
    if (!snapshots) throw new Error(t('请从 GitKite 打开推送预览。', 'Open Push Preview from GitKite.'))
    const hash = choice.hash
    const entries = hash ? (await getDetails(root,[hash])).files : files
    if (!await browseFiles(root,snapshots,hash ? t('提交 {0}', 'Commit {0}', hash.slice(0,8)) : pair,entries)) return
  }
  if (behind) throw new Error(t('本地跟踪记录显示远程分支还有其他提交，请先更新当前分支。', 'The remote-tracking branch has additional commits. Update the current branch first.'))
  const detail = [t('{0} · {1} 个文件', '{0} · Files: {1}', summary, files.length),sample,Number(count)>3?t('另有 {0} 条提交', 'Additional commits: {0}', (Number(count)-3)):'',
    t('将推送到 {0}，仅包含截至 {1} 的已提交内容。', 'Only committed changes through {1} will be pushed to {0}.', target, head.slice(0,8))].filter(Boolean).join('\n\n')
  const pushLabel = t('推送', 'Push')
  const answer = await vscode.window.showWarningMessage(t('推送 {0}？', 'Push {0}?', pair),{modal:true,detail},pushLabel)
  if (answer!==pushLabel) return
  const fresh = await getRefs(root)
  if (fresh.branch!==branch || fresh.head!==head || !fresh.remotes.includes(remote) ||
      (await destination(root,fresh,remote)).stamp!==stamp || !stillCurrent()) throw new Error(changed)
  // Pin the source object so an external commit cannot slip into the reviewed range.
  await git(root,'push','--no-follow-tags','--no-mirror','--recurse-submodules=no','--',remote,head+':'+dest)
  if (!tracked || configured!==remote) {
    try { await git(root,'branch','--set-upstream-to=refs/remotes/'+target,'--',branch) }
    catch {
      void vscode.window.showWarningMessage(t('已推送到 {0}，未能自动配置上游分支。', 'Pushed to {0}, but Git could not set the upstream automatically.', target))
      return
    }
  }
  void vscode.window.showInformationMessage(t('已推送到 {0}', 'Pushed to {0}', target))
}
