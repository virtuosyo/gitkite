import { t } from './i18n'
import * as vscode from 'vscode'
import { confirm, noDirtyEditors } from './actions'
import { getChanges } from './commit'
import { createSave, manageSave, restoreDeleted, type SaveItem, type SaveKind } from './saves'
import { git } from './git'
import type { Change } from './types'

interface CreateParams {
  kind: SaveKind
  head: string
  branch: string
  files: Change[]
}
interface ManageParams {
  kind: SaveKind
  item: SaveItem
  action: 'apply' | 'pop' | 'drop' | 'rename' | 'restore'
}

const label = (kind:SaveKind)=>kind==='shelf'?t('搁置', 'shelf'):t('储藏', 'stash')

async function nameOf(title:string, value:string, prompt:string) {
  return (await vscode.window.showInputBox({
    title, value, prompt,
    validateInput:text=>!text.trim() || /[\n\r\0]/.test(text) ? t('请填写单行名称', 'Enter a single-line name') : undefined
  }))?.trim()
}

export async function createFromSelection(root:string, params:CreateParams):Promise<boolean> {
  const {kind, head, branch, files} = params
  if (!files?.length) throw new Error(kind==='shelf'?t('请先勾选需要搁置的文件。', 'Select the files to shelve first.'):t('没有可储藏的改动。', 'No changes to stash.'))
  const isShelf = kind==='shelf'
  const untracked = files.filter(file=>file.index==='?').length
  let includeUntracked = isShelf
  if (!isShelf && untracked) {
    const options = [
      {label:t('包含 {0} 个未跟踪文件', 'Include untracked files ({0})', untracked), description:t('储藏整个工作区，忽略文件除外', 'Stash the entire working tree except ignored files'), include:true},
      ...(untracked<files.length?[{label:t('仅储藏已跟踪文件', 'Stash Tracked Files Only'),description:t('未跟踪文件留在工作区', 'Leave untracked files in the working tree'),include:false}]:[])
    ]
    const result = await vscode.window.showQuickPick(options,{title:t('储藏整个工作区 · {0}', 'Stash Entire Working Tree · {0}', branch)})
    if (!result) return false
    includeUntracked = result.include
  }
  const total = files.length - (includeUntracked ? 0 : untracked)
  const scope = isShelf
    ? t('勾选的 {0} 个文件', total === 1 ? '{0} selected file' : '{0} selected files', total)
    : t('工作区的 {0} 个文件', total === 1 ? '{0} working tree file' : '{0} working tree files', total)
  const title = await nameOf(isShelf ? t('搁置{0}', 'Shelve {0}', scope) : t('储藏{0}', 'Stash {0}', scope), branch+' · '+new Date().toLocaleString('sv-SE').slice(0,16),
    t('输入名称并按 Enter 保存，{0}的改动会从工作区移走。', 'Enter a name and press Enter to save. Changes to {0} will be removed from the working tree.', scope))
  if (!title) return false
  noDirtyEditors(root, isShelf ? files.flatMap(f=>f.oldPath?[f.path,f.oldPath]:[f.path]) : undefined)
  await createSave(root,kind,{head,branch,title,files,includeUntracked})
  return true
}

export async function manageSaved(root:string, {kind,item,action}:ManageParams):Promise<boolean> {
  if (action==='restore') {
    if (kind!=='shelf') throw new Error(t('只有搁置支持从最近删除还原。', 'Only shelves can be restored from Recently Deleted.'))
    await restoreDeleted(root,item)
    return true
  }
  let title:string|undefined
  if (action==='rename') {
    title=await nameOf(t('重命名搁置', 'Rename Shelf'),item.title,t('输入新的搁置名称', 'Enter a new shelf name'))
    if (!title || title===item.title) return false
  }
  if (action==='drop') {
    if (!await confirm(t('删除{0}「{1}」？', 'Delete {0} “{1}”?', label(kind), item.title),t('删除', 'Delete'),kind==='shelf'?
      t('仍可从「最近删除」还原。', 'You can restore it from Recently Deleted.'):t('将移除 {0}，储藏无法从最近删除还原。', 'This will remove {0}. Stashes cannot be recovered from Recently Deleted.', item.id))) return false
  }
  if (action==='apply'||action==='pop') {
    const {head,branch}=await getChanges(root)
    const description = action==='pop'?t('成功后移除这条记录，冲突时保留。', 'Remove this entry on success and keep it if there are conflicts.'):t('这条记录会保留。', 'This entry will be kept.')
    if (!await confirm(t('恢复「{0}」到 {1}？', 'Restore “{0}” to {1}?', item.title, branch),action==='pop'?t('恢复并移除', 'Restore and Remove'):t('恢复', 'Restore'),
      t('将更改工作区和暂存区。{0}', 'This changes the working tree and index. {0}', description))) return false
    noDirtyEditors(root)
    const [latest,name]=await Promise.all([
      git(root,'rev-parse','HEAD'),
      git(root,'symbolic-ref','--short','-q','HEAD').catch(()=> 'HEAD')
    ])
    if (latest!==head || name!==branch) throw new Error(t('分支已变化，请刷新后重试。', 'The branch has changed. Refresh and try again.'))
  }
  try {
    await manageSave(root,kind,item,action,title)
  } catch(e) {
    if ((action==='apply'||action==='pop') && (await getChanges(root)).files.some(f=>f.conflict)) {
      throw new Error(t('工作区存在冲突。请到「提交」中解决冲突，并核对剩余改动。{0}记录已保留。', 'Resolve conflicts in the Commit view and review the remaining changes. The {0} has been kept.', label(kind)))
    }
    throw e
  }
  return true
}
