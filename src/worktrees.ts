import { t } from './i18n'
import * as vscode from 'vscode'
import * as path from 'node:path'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { git, runGit } from './git'
import { getRefs } from './history'
import { confirm, noDirtyEditors } from './actions'
import type { Ref } from './types'

export type Worktree = {
  path:string, head:string, branch:string, main:boolean, current:boolean, bare:boolean,
  locked:boolean, reason:string, prunable:boolean
}
export type WorktreeList = {items:Worktree[], head:string, refs:Ref[]}
export type WorktreeSource = {ref:string, hash:string}
export type CreateMode = 'existing' | 'new' | 'detach'
type Create = {action:'create', mode:CreateMode, source:WorktreeSource, name?:string}
export type WorktreeRequest = Create | {action:'prune'} |
  {action:'open'|'remove'|'lock'|'unlock', tree:Worktree}
export type WorktreeResult = {path?:string, message?:string} | undefined

const same = (a:string, b:string) => !path.relative(a,b)
const changed = () => new Error(t('工作树或分支已变化，请刷新后重试。', 'The worktree or branch has changed. Refresh and try again.'))
const short = (hash:string) => hash.slice(0,8)
const describe = (tree:Worktree) => (tree.branch || t('分离 HEAD', 'Detached HEAD')) + ' · ' + short(tree.head)

async function readTrees(root:string):Promise<Worktree[]> {
  const [here, data] = await Promise.all([
    realpath(root), runGit(root, ['worktree','list','--porcelain','-z','--expire=now'])
  ])
  const text = data.toString()
  if (!Buffer.from(text).equals(data)) throw new Error(t('工作树路径包含无法识别的字符。', 'The worktree path contains unrecognized characters.'))
  // The main worktree is always first. Both paths and lock reasons may contain newlines.
  const items = text.split('\0\0').filter(Boolean).map((entry,i) => {
    const fields = entry.split('\0')
    const value = (key:string) => fields.find(f => f.startsWith(key+' '))?.slice(key.length+1) || ''
    const flag = (key:string) => fields.some(f => f===key || f.startsWith(key+' '))
    const dir = value('worktree')
    if (!path.isAbsolute(dir)) throw new Error(t('未能识别工作树目录。', 'Could not identify the worktree directory.'))
    return {
      path:path.normalize(dir), head:value('HEAD'), branch:value('branch').replace(/^refs\/heads\//,''),
      main:i===0, current:same(dir,here), bare:flag('bare'),
      locked:flag('locked'), reason:value('locked'), prunable:flag('prunable')
    }
  })
  if (!items.some(t=>t.current)) throw new Error(t('找不到当前工作树，请检查仓库目录。', 'Current worktree not found. Check the repository directory.'))
  return items
}

export async function listWorktrees(root:string):Promise<WorktreeList> {
  const [items, {head,refs}] = await Promise.all([readTrees(root), getRefs(root)])
  return {items,head,refs}
}

async function statIfPresent(file:string) {
  try { return await lstat(file) }
  catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error }
}

async function destination(root:string, suffix:string) {
  const selected = await vscode.window.showOpenDialog({
    defaultUri:vscode.Uri.file(path.dirname(root)), title:t('选择工作树的父目录', 'Select the parent folder for the worktree'),
    canSelectFolders:true, canSelectFiles:false, canSelectMany:false, openLabel:t('选择父目录', 'Select Parent Folder')
  })
  if (!selected?.length) return
  const parent = await realpath(selected[0].fsPath)
  const validate = (name:string) => {
    if (!name.trim() || /[\/\\\0-\x1f]/.test(name) || ['.','..','.git'].includes(name.toLowerCase()) ||
        !same(path.dirname(path.resolve(parent,name)),parent)) return t('请输入一个文件夹名称', 'Enter a folder name')
  }
  const name = await vscode.window.showInputBox({
    title:t('创建工作树', 'Create Worktree'), prompt:t('在 {0} 中创建或使用空文件夹', 'Create or use an empty folder in {0}', parent),
    value:path.basename(root)+'-'+suffix.replace(/[/\\]/g,'-'), validateInput:validate
  })
  if (name===undefined) return
  const error = validate(name)
  if (error) throw new Error(error)
  const dir = path.join(parent,name)
  if (dir.split(path.sep).some(part=>part.toLowerCase()==='.git')) throw new Error(t('不能在 Git 元数据目录中创建工作树。', 'A worktree cannot be created inside Git’s metadata directory.'))
  const existing = await statIfPresent(dir)
  if (existing && (!existing.isDirectory() || (await readdir(dir)).length)) {
    throw new Error(t('目标已存在且不是空目录，请换一个文件夹名称。', 'The destination exists and is not an empty directory. Choose a different folder name.'))
  }
  return dir
}

async function sourceCommit(root:string, req:Create) {
  const {ref,hash} = req.source
  if (!['new','existing','detach'].includes(req.mode)) throw new Error(t('请选择工作树类型。', 'Select a worktree type.'))
  const {head, refs, items} = await listWorktrees(root)
  const found = refs.find(r=>r.fullName===ref)
  if (ref==='HEAD' && !head) throw new Error(t('当前分支尚未提交，请选择其他起点。', 'The current branch has no commits. Choose another starting point.'))
  if (ref==='HEAD' ? head!==hash : found ? found.hash!==hash : !/^[0-9a-f]{4,64}$/i.test(ref)) throw changed()
  const commit = (await runGit(root, ['rev-parse','--quiet','--verify','--end-of-options',ref+'^{commit}'],
    {allow:[1]})).toString().trim()
  if (!commit) throw new Error(t('找不到唯一的提交，请核对提交哈希。', 'Could not identify a unique commit. Check the commit hash.'))
  if (hash && commit!==hash) throw changed()
  if (req.mode==='existing') {
    if (found?.kind!=='local' || found.name.startsWith('-')) throw new Error(t('请选择已有的本地分支。', 'Select an existing local branch.'))
    const used = items.find(t=>t.branch===found.name)
    if (used) throw new Error(t('该分支已在 {0} 中签出。请选择其他分支或新建分支。', 'This branch is already checked out at {0}. Choose another branch or create one.', used.path))
  }
  if (req.mode==='new') {
    const name = req.name
    if (!name || name.startsWith('-') || name==='HEAD' || name.includes('\0')) {
      throw new Error(t('请输入有效的新分支名称。', 'Enter a valid new branch name.'))
    }
    try { await git(root,'check-ref-format','refs/heads/'+name) }
    catch { throw new Error(t('请输入有效的新分支名称。', 'Enter a valid new branch name.')) }
    if (refs.some(r=>r.fullName==='refs/heads/'+name)) throw new Error(t('已有同名分支，请选择已有分支或更换名称。', 'A branch with this name already exists. Select it or choose another name.'))
  }
  return {commit, branch:found?.name, items}
}

async function create(root:string, req:Create):Promise<WorktreeResult> {
  const from = await sourceCommit(root,req)
  const suffix = req.mode==='new' ? req.name! : req.mode==='existing' ? from.branch! : short(from.commit)
  const target = await destination(root,suffix)
  if (!target) return
  const {commit,branch,items} = await sourceCommit(root,req)
  if (commit!==from.commit) throw changed()
  if (items.some(t=>{
    const relative = path.relative(t.path,target)
    return !path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep)
  })) throw new Error(t('请选择现有工作树以外的目录。', 'Choose a directory outside all existing worktrees.'))
  const options = req.mode==='new' ? ['-b',req.name!] : req.mode==='detach' ? ['--detach'] : []
  await git(root,'worktree','add',...options,'--',target,req.mode==='existing' ? branch! : commit)
  return {path:target, message:t('已创建 {0}', 'Created {0}', target)}
}

async function currentTree(root:string, expected:Worktree) {
  const tree = (await readTrees(root)).find(t=>t.path===expected?.path)
  if (!tree || tree.head!==expected.head || tree.branch!==expected.branch || tree.locked!==expected.locked ||
      tree.reason!==expected.reason || tree.prunable!==expected.prunable) throw changed()
  return tree
}

async function ensurePresent(root:string, tree:Worktree) {
  if (tree.bare || tree.prunable || !(await statIfPresent(tree.path))?.isDirectory()) {
    throw new Error(t('工作树目录不可用，请检查目录位置或挂载状态。', 'The worktree directory is unavailable. Check its location or mount status.'))
  }
  const resolve = async (dir:string, flag:string) => {
    const result = await runGit(dir, ['rev-parse','--path-format=absolute',flag])
    return realpath(result.toString().replace(/\r?\n$/,''))
  }
  const [common, other, top] = await Promise.all([
    resolve(root,'--git-common-dir'), resolve(tree.path,'--git-common-dir'), resolve(tree.path,'--show-toplevel')
  ])
  if (!same(common,other) || !same(top,tree.path)) throw changed()
}

async function protectDetached(root:string, tree:Worktree) {
  if (tree.branch || !tree.head) return
  const ref = await git(root,'for-each-ref','--count=1','--contains='+tree.head,'--format=%(refname)',
    'refs/heads/','refs/tags/','refs/remotes/')
  if (!ref) throw new Error(t('分离 HEAD 的提交未被其他分支或标签保留，请先为 {0} 创建分支。', 'No other branch or tag retains the detached HEAD commit. Create a branch for {0} first.', short(tree.head)))
}

async function removable(root:string, expected:Worktree) {
  const tree = await currentTree(root,expected)
  if (tree.main || tree.current) throw new Error(t('不能删除主工作树或当前工作树。', 'The main or current worktree cannot be removed.'))
  if (tree.locked) throw new Error(t('该工作树已锁定，请先解锁。', 'Unlock this worktree first.'))
  await ensurePresent(root,tree)
  await protectDetached(root,tree)
  noDirtyEditors(tree.path)
  const dir = (await runGit(tree.path,['rev-parse','--absolute-git-dir'])).toString().replace(/\r?\n$/,'')
  const files = await readdir(dir)
  if (['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_START']
    .some(file=>files.includes(file))) throw new Error(t('请先完成该工作树中进行的 Git 操作。', 'Finish the current Git operation in that worktree first.'))
  // A normal worktree removal can discard ignored files. Also guard index flags
  // that make tracked changes invisible to status, including sparse checkout.
  let warning = ''
  const status = await runGit(tree.path,['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false',
    'status','--porcelain=v1','-z','--ignored','--untracked-files=all','--ignore-submodules=none'],
    {stderr:text=>{warning=text}})
  if (warning.trim()) throw new Error(t('Git 无法完整检查该目录，已停止删除。\n{0}', 'Git could not inspect the entire directory. Removal stopped.\n{0}', warning.trim()))
  if (status.length) throw new Error(t('工作树包含本地更改、未跟踪或已忽略的文件，请先移走或保存这些文件。', 'Save or move local changes, untracked files, and ignored files in this worktree first.'))
  const index = await runGit(tree.path,['ls-files','-v','-z'])
  if (index.toString().split('\0').some(f=>f && !f.startsWith('H '))) {
    throw new Error(t('存在跳过检查的文件，无法确认工作树干净。请先检查索引标记或稀疏检出设置。', 'Some files were skipped, so GitKite cannot confirm that the worktree is clean. Check index flags and sparse checkout settings.'))
  }
  noDirtyEditors(tree.path)
  return tree
}

async function previewPrune(root:string) {
  const trees = (await readTrees(root)).filter(tree=>tree.prunable)
  for (const tree of trees) {
    if (tree.current || tree.main || tree.locked || await statIfPresent(tree.path)) {
      throw new Error(t('无法确认工作树已失效，请先检查目录并修复关联。', 'Could not confirm that the worktree is stale. Check its directory and repair the link first.'))
    }
    await protectDetached(root,tree)
  }
  let diagnostics = ''
  const output = await runGit(root,['worktree','prune','--dry-run','--verbose','--expire=now'],
    {stderr:text=>{ diagnostics=text }})
  const preview = (output.toString()+diagnostics).trim()
  if (preview.split('\n').filter(Boolean).length!==trees.length) {
    throw new Error(t('清理预览与工作树列表不一致，已停止。请刷新或检查 Git 工作树关联。', 'Pruning stopped because the preview and worktree list differ. Refresh or check Git’s worktree links.'))
  }
  return {trees,preview}
}

async function prune(root:string):Promise<WorktreeResult> {
  const stale = await previewPrune(root)
  if (!stale.trees.length) return {message:t('没有可清理的失效项。', 'No stale worktree entries to prune.')}
  const paths = stale.trees.map(tree=>describe(tree)+'\n'+tree.path).join('\n\n')
  if (!await confirm(t('清理 {0} 个失效的工作树记录？', stale.trees.length === 1 ? 'Prune {0} stale worktree entry?' : 'Prune {0} stale worktree entries?', stale.trees.length),t('清理记录', 'Prune Entries'),
    t('{0}\n\n{1}\n\n只清理 Git 关联记录，保留分支。若目录已移动或磁盘暂时离线，请取消并先修复关联。',
      '{0}\n\n{1}\n\nOnly Git’s worktree links will be pruned. Branches will be kept. If a folder was moved or a drive is temporarily offline, cancel and repair the link first.', paths, stale.preview))) return
  if (JSON.stringify(await previewPrune(root))!==JSON.stringify(stale)) throw changed()
  await git(root,'worktree','prune','--expire=now')
  return {message:t('已清理 {0} 个失效记录。', 'Stale worktree entries pruned: {0}.', stale.trees.length)}
}

export async function worktreeAction(root:string, req:WorktreeRequest):Promise<WorktreeResult> {
  if (req.action==='create') return create(root,req)
  if (req.action==='prune') return prune(root)
  if (req.action==='remove') {
    const tree = await removable(root,req.tree)
    if (!await confirm(t('永久删除此工作树目录？', 'Permanently delete this worktree directory?'),t('删除整个工作树', 'Delete Entire Worktree'),
      t('{0}\n{1}\n\n目录及其中的文件会被永久删除，分支和提交保留。', '{0}\n{1}\n\nThe directory and its files will be permanently deleted. Branches and commits will be kept.', tree.path, describe(tree)))) return
    await removable(root,tree)
    await git(root,'worktree','remove','--',tree.path)
    return {message:t('已移除 {0}', 'Removed {0}', tree.path)}
  }
  const tree = await currentTree(root,req.tree)
  if (req.action==='open') {
    await ensurePresent(root,tree)
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(tree.path), true)
    return {path:tree.path}
  }
  if (tree.main || tree.prunable) throw new Error(t('不能更改主工作树或失效工作树的锁定状态。', 'You cannot change the lock state of the main worktree or a stale worktree.'))
  if (req.action==='lock' && !tree.locked) {
    const reason = await vscode.window.showInputBox({title:t('锁定 {0}', 'Lock {0}', describe(tree)),
      prompt:t('锁定可防止工作树被移动、删除或清理。可填写锁定原因。', 'Locking prevents moving, removing, or pruning this worktree. Enter an optional reason.')})
    if (reason===undefined) return
    await currentTree(root,tree)
    await git(root,'worktree','lock',...(reason.trim()?['--reason',reason.trim()]:[]),'--',tree.path)
    return {path:tree.path,message:t('已锁定 {0}', 'Locked {0}', tree.path)}
  }
  if (req.action==='unlock' && tree.locked) {
    if (!await confirm(t('解除工作树锁定？', 'Unlock this worktree?'),t('解锁', 'Unlock'),tree.path+(tree.reason?'\n'+tree.reason:''))) return
    await currentTree(root,tree)
    await git(root,'worktree','unlock','--',tree.path)
    return {path:tree.path,message:t('已解锁 {0}', 'Unlocked {0}', tree.path)}
  }
  throw changed()
}
