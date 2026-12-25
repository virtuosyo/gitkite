import { t } from './i18n'
import * as vscode from 'vscode'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { confirm, noDirtyEditors } from './actions'
import { withIndex } from './commit'
import { git, runGit } from './git'
import { getRangeDiff } from './history'
import { protectFiles } from './rewrite'
import type { RevisionFile } from './types'

type Current = {head:string, branch:string}
type Revert = Current & {hash:string, paths?:string[]}
type Result = false | {backup:string, head:string, message:string}

const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const stale = t('当前仓库或分支已变化，请重新确认。', 'The current repository or branch has changed. Confirm again.')
const newBackup = () => 'refs/branchdesk/backups/' + Date.now() + '-' + randomUUID()
const short = (hash:string) => hash.slice(0,8)

async function inspect(root:string, expected:Current, stillCurrent:()=>boolean) {
  if (!stillCurrent()) throw new Error(stale)
  if (!oid.test(expected.head) || !expected.branch) throw new Error(t('请先切换到已有提交的本地分支。', 'Switch to a local branch with at least one commit first.'))
  noDirtyEditors(root)
  const [tip, branch, dir, unmerged] = await Promise.all([
    git(root,'rev-parse','--verify','HEAD'),
    runGit(root,['symbolic-ref','-q','HEAD'],{allow:[1]}),
    git(root,'rev-parse','--absolute-git-dir'),
    runGit(root,['ls-files','--unmerged','-z'])
  ])
  if (branch.toString().trimEnd() !== 'refs/heads/'+expected.branch || tip !== expected.head || !stillCurrent()) {
    throw new Error(stale)
  }
  const markers = ['MERGE_HEAD','REVERT_HEAD','CHERRY_PICK_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_LOG','index.lock']
  if (unmerged.length || markers.some(name=>existsSync(join(dir,name)))) {
    throw new Error(t('Git 正忙或存在未完成的操作，请先处理冲突并结束当前操作。', 'Git is busy or an operation is unfinished. Resolve conflicts and finish the current operation first.'))
  }
  noDirtyEditors(root)
}

async function info(root:string, hash:string) {
  if (typeof hash!=='string' || !oid.test(hash) || await git(root,'cat-file','-t',hash)!=='commit') {
    throw new Error(t('请选择一条有效提交。', 'Select a valid commit.'))
  }
  const data = await runGit(root,['log','-1','--no-show-signature','--no-notes','--encoding=UTF-8',
    '--format=%H%x00%P%x00%s%x00%B',hash,'--'])
  const [id, parents, subject, message] = data.toString().split('\0')
  if (id !== hash) throw new Error(t('无法读取提交，请刷新后重试。', 'Could not read the commit. Refresh and try again.'))
  if (!parents && (await git(root,'rev-parse','--is-shallow-repository'))==='true') {
    throw new Error(t('浅克隆缺少父版本，请补全历史后重试。', 'This shallow clone lacks a parent commit. Fetch the missing history and try again.'))
  }
  return {hash, subject, message:message.trimEnd(), parents:parents ? parents.split(' ') : []}
}

function preview(files:RevisionFile[]) {
  const rows = files.slice(0,24).map(file => file.status+'  '+
    (file.oldPath ? JSON.stringify(file.oldPath)+' → ' : '')+JSON.stringify(file.path))
  if (files.length > rows.length) rows.push(t('… 另有 {0} 个文件', '… Additional files: {0}', (files.length-rows.length)))
  return [t('原提交中的更改 · {0} 个文件', 'Changes in Original Commit · Files: {0}', files.length),...rows].join('\n')
}

async function unpublished(root:string, head:string) {
  const remote = await git(root,'for-each-ref','--count=1','--contains='+head,'--format=%(refname:short)','refs/remotes/')
  if (remote) throw new Error(t('远程跟踪分支 {0} 已包含该提交。请使用「反做提交」保留已发布的历史。', 'Remote-tracking branch {0} already contains this commit. Use Revert Commit to preserve published history.', remote))
}

export async function undoCommit(root:string, params:Current, stillCurrent:()=>boolean):Promise<Result> {
  const {head,branch}=params
  await inspect(root,params,stillCurrent)
  await unpublished(root,head)
  const {subject,message,parents}=await info(root,head)
  if (!parents.length) throw new Error(t('首次提交没有父版本，无法撤销。可在提交面板修正上次提交。', 'The initial commit has no parent and cannot be undone. You can amend it in the Commit view.'))
  if (parents.length>1) throw new Error(t('不能直接撤销合并提交。请选择「反做提交」并指定主线父版本。', 'To undo a merge commit, choose Revert Commit and specify a mainline parent.'))
  const target=parents[0]
  const files=await getRangeDiff(root,target,head)
  const detail=[
    basename(root)+' · '+branch+'   '+short(head)+' → '+short(target),
    short(head)+'  '+subject,
    t('回退当前分支一个提交，保留暂存区和工作区。撤销的内容会与已有暂存内容一起显示。原提交可从「历史操作备份」找回。',
      'Move the current branch back one commit, preserving the index and working tree. The undone changes will appear alongside existing staged changes. The original commit will be available in History Backups.'),
    t('发布状态依据本地的远程跟踪记录。如果已推送，请取消并使用「反做提交」。', 'Published status is based on local remote-tracking refs. If you already pushed, cancel and use Revert Commit.'),
    preview(files)
  ]
  if (!await confirm(t('撤销 {0} 的最近一次提交？', 'Undo the last commit on {0}?', branch),t('撤销并保留修改', 'Undo and Keep Changes'),detail.join('\n\n'))) return false
  await unpublished(root,head)
  await inspect(root,params,stillCurrent)
  const backup=newBackup()
  // Move only the confirmed branch, with an old-value check. Backup and move
  // share a single transaction. No index or working-tree writes are needed.
  await runGit(root,['update-ref','-m','BranchDesk undo '+short(head),'--stdin','-z'], {
    input:['create '+backup,head,'update refs/heads/'+branch,target,head,''].join('\0')
  })
  void vscode.window.showInformationMessage(t('已撤销 {0}，保留暂存区和工作区。原提交可在「历史操作备份」中查看。', 'Undid {0} and preserved the index and working tree. View the original commit in History Backups.', short(head)))
  return {backup,head:target,message}
}

async function mainline(root:string, parents:string[], partial:boolean) {
  // The changed files pane is always based on the first parent.
  if (parents.length<2 || partial) return 0
  const labels=await Promise.all(parents.map(async (hash,i)=>({
    index:i, label:t('父版本 {0}   {1}', 'Parent {0}   {1}', (i+1), short(hash)),
    description:await git(root,'log','-1','--no-show-signature','--no-notes','--format=%s',hash,'--')
  })))
  return (await vscode.window.showQuickPick(labels,{
    title:t('反做合并提交 · 选择要保留的主线', 'Revert Merge Commit · Select the mainline to keep'),
    placeHolder:t('将反做合并提交相对于这个父版本引入的改动', 'Revert the changes introduced by the merge relative to this parent')
  }))?.index
}

async function reversePatch(root:string, hash:string, parent:string, files:RevisionFile[]) {
  const paths = [...new Set(files.flatMap(file=>file.oldPath?[file.path,file.oldPath]:[file.path]))]
  const diff = ['--literal-pathspecs','diff','--no-renames','--no-ext-diff','--no-textconv','--ignore-submodules=none']
  // A literal path can still select a directory in the other tree. Never
  // reverse its unrelated children or apply a partial directory/file transition.
  const raw = (await runGit(root,[...diff,'--raw','-z',hash,parent,'--',...paths])).toString().split('\0')
  const remaining = new Set(paths)
  for (let i=0;i<raw.length-1;i+=2) {
    if (!remaining.delete(raw[i+1]) || !/^:(?:000000|100644|100755) (?:000000|100644|100755) /.test(raw[i])) {
      throw new Error(t('按文件反做仅支持普通文件，不能同时更改目录、特殊文件或选择外路径。', 'Only regular files can be reverted individually. Directories, special files, and paths outside the selection cannot be changed.'))
    }
  }
  if (remaining.size) throw new Error(t('文件范围发生变化，请刷新后重试。', 'The file selection has changed. Refresh and try again.'))
  const patch = await runGit(root,[...diff,'--binary','--full-index','--src-prefix=a/','--dst-prefix=b/',hash,parent,'--',...paths])
  if (!patch.length) throw new Error(t('没有可反做的文件差异。', 'No file changes to revert.'))
  return {paths,patch}
}

async function applyFiles(root:string, state:Current, current:()=>boolean, selection:{paths:string[],patch:Buffer}, write:boolean) {
  const {paths,patch}=selection
  const args=['--literal-pathspecs','--no-optional-locks','status','--porcelain=v1','--ignored','--no-renames',
    '-z','-uall','--ignore-submodules=none','--',...paths]
  // --index checks that the live file matches its staged copy before writing.
  // Run it on a private copy so the real index, including unrelated edits,
  // stays intact. Git checks the whole patch and rejects conflicting hunks.
  await withIndex(root,write,async(dir,index)=>{
    const env={GIT_INDEX_FILE:join(dir,'revert-index')}
    await copyFile(index,env.GIT_INDEX_FILE)
    const [changes,entries]=await Promise.all([
      runGit(root,args,{env}),
      runGit(root,['--literal-pathspecs','ls-files','-v','-z','--',...paths],{env})
    ])
    if (changes.length) throw new Error(t('所选路径存在本地修改、暂存、未跟踪或忽略的文件，请先处理。', 'Resolve local, staged, untracked, or ignored files at the selected paths first.'))
    if (entries.toString().split('\0').some(record=>record && !record.startsWith('H '))) {
      throw new Error(t('所选文件含跳过检查或假定未修改的索引标记，请先恢复文件跟踪。', 'Clear the skip-worktree or assume-unchanged flags on the selected files first.'))
    }
    const options=['apply','--index','--whitespace=nowarn']
    try {
      await runGit(root,[...options,'--check'],{env,input:patch})
    } catch(error) {
      throw new Error(t('当前版本无法安全应用反向补丁。请检查后续提交和所选路径。\n{0}', 'The reverse patch cannot be applied safely to this revision. Check later commits and the selected paths.\n{0}', String(error)))
    }
    if (!write) return
    const [branch,head]=await Promise.all([git(root,'symbolic-ref','HEAD'),git(root,'rev-parse','HEAD')])
    if (!current() || branch!=='refs/heads/'+state.branch || head!==state.head) throw new Error(stale)
    noDirtyEditors(root)
    await runGit(root,options,{env,input:patch})
  })
}

export async function revertCommit(root:string, params:Revert, stillCurrent:()=>boolean):Promise<Result> {
  const {hash,head,branch,paths}=params
  const partial=paths!==undefined
  if (partial && (!Array.isArray(paths)||!paths.length||paths.some(p=>typeof p!=='string'||!p||p.includes('\0')))) {
    throw new Error(t('请选择要反做的文件。', 'Select files to revert.'))
  }
  await inspect(root,params,stillCurrent)
  const {subject,parents}=await info(root,hash)
  const index=await mainline(root,parents,partial)
  if (index===undefined) return false
  const target=parents[index] || (await runGit(root,['mktree'],{input:''})).toString().trim()
  let files=await getRangeDiff(root,target,hash)
  if (paths) {
    const selected=new Set(paths)
    files=files.filter(file=>selected.has(file.path))
    if (files.length!==selected.size) throw new Error(t('选择包含该提交未修改的文件，请重新选择。', 'Some selected files were not changed in this commit. Select the files again.'))
  }
  if (!files.length) throw new Error(t('此提交没有可反做的更改。', 'This commit has no changes to revert.'))
  const selection=partial ? await reversePatch(root,hash,target,files) : undefined
  const check=async()=>{
    await inspect(root,params,stillCurrent)
    if (selection) {
      await applyFiles(root,params,stillCurrent,selection,false)
    } else {
      const status=await runGit(root,['--no-optional-locks','status','--porcelain=v1','-z','-uno','--ignore-submodules=none'])
      if (status.length) throw new Error(t('反做整次提交前，请先提交、搁置或储藏本地改动。', 'Commit, shelve, or stash local changes before reverting an entire commit.'))
      // Include ignored files and skip-worktree paths that status omits.
      await protectFiles(root,{mode:'reset',head,branch,target,ids:[target],rows:[],published:false,dirty:false})
    }
    if (!stillCurrent()) throw new Error(stale)
    noDirtyEditors(root)
  }
  await check()
  const detail = [basename(root)+' · '+branch+' @ '+short(head),short(hash)+'  '+subject]
  if (parents.length>1) detail.push(t('主线为第 {0} 个父版本 {1}。只反做相对于此版本的更改。', 'Parent {0} ({1}) is the mainline. Only changes relative to this parent will be reverted.', (index+1), short(target)))
  const contains=await git(root,'for-each-ref','--contains='+hash,'--format=%(refname)','refs/heads/'+branch)
  if (!contains.split('\n').includes('refs/heads/'+branch)) {
    detail.push(t('所选提交不在当前分支历史中，反向改动仍将应用到 {0}。', 'The selected commit is outside the current branch’s history. The reverse changes will still be applied to {0}.', branch))
  }
  detail.push(selection
    ? t('仅将所选文件的反向补丁写入工作区。保留暂存区，不自动提交。原提交新增的文件会被删除，删除的文件会被恢复，重命名会恢复旧名。',
      'Apply the reverse patch only to selected files in the working tree. The index stays intact and no commit is created. Files added by the original commit will be removed, deleted files restored, and renamed files returned to their original names.')
    : t('Git 将在 {0} 上新建一条反向提交，原提交保留。冲突时可在 Git 日志中继续或中止。不会自动推送。',
      'Git will create a revert commit on {0} and keep the original commit. If conflicts occur, continue or abort from Git Log. Nothing will be pushed automatically.', branch),preview(files))
  if (!await confirm(selection?t('反做选中的 {0} 个文件？', files.length === 1 ? 'Revert {0} selected file?' : 'Revert {0} selected files?', files.length):t('在 {0} 上反做 {1}？', 'Revert {1} on {0}?', branch, short(hash)),
    selection?t('反做到工作区', 'Revert in Working Tree'):t('创建反向提交', 'Create Revert Commit'),detail.join('\n\n'))) return false
  await check()
  const backup=newBackup()
  await runGit(root,['update-ref','--stdin','-z'],{input:['verify refs/heads/'+branch,head,'create '+backup,head,''].join('\0')})
  try {
    if (selection) {
      await inspect(root,params,stillCurrent)
      await applyFiles(root,params,stillCurrent,selection,true)
      void vscode.window.showInformationMessage(t('已反做 {0} 个文件到工作区。请核对更改后提交。', 'Files reverted in the working tree: {0}. Review the changes before committing.', files.length))
      return {backup,head,message:t('反做部分更改 · {0}\n\n原提交 {1}', 'Revert selected changes · {0}\n\nOriginal commit {1}', subject, hash)}
    }
    await check()
    await inspect(root,params,stillCurrent)
    await git(root,'revert','--no-edit',...(parents.length>1?['-m',String(index+1)]:[]),hash)
    const next=await git(root,'rev-parse','HEAD')
    void vscode.window.showInformationMessage(t('已在 {0} 上创建反向提交 {1}，原提交保留。', 'Created revert commit {1} on {0}. The original commit was kept.', branch, short(next)))
    return {backup,head:next,message:''}
  } catch(error) {
    const dir=await git(root,'rev-parse','--absolute-git-dir')
    const next=existsSync(join(dir,'REVERT_HEAD')) ? t('反做已暂停，请在 Git 日志中解决冲突后继续或中止。\n', 'Revert paused. Resolve conflicts in Git Log, then continue or abort.\n') : ''
    throw new Error(t('{0}{1}\n原分支备份 {2}', '{0}{1}\nOriginal branch backup: {2}', next, String(error), backup))
  }
}
