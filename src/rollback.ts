import { t } from './i18n'
import * as vscode from 'vscode'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { noDirtyEditors } from './actions'
import { getHunks, validate } from './commit'
import { splitSelection } from './partial'
import { checkRollbackSelection, rollbackShelf } from './saves'
import type { Change } from './types'

type RollbackParams = { head: string; branch: string; files: Change[] }

export async function rollback(root: string, params: RollbackParams, stillCurrent: () => boolean):
  Promise<false | {count: number; backup: string}> {
  const {head, branch} = params
  if (!head || !branch) throw new Error(t('回滚并保存备份需要已有首次提交。', 'Create an initial commit before rolling back with a backup.'))
  if (!Array.isArray(params.files) || !params.files.length) throw new Error(t('请选择需要回滚的整个文件。', 'Select whole files to roll back.'))
  if (params.files.some(f => 'hunks' in f && f.hunks)) throw new Error(t('回滚仅支持整个文件。', 'This rollback only supports whole files.'))
  const files = (await validate(root, {
    head, branch, files: params.files.map(file => ({file})), message: '', amend: false,
  })).map(item => item.file)
  const names = files.flatMap(file => file.oldPath ? [file.path, file.oldPath] : [file.path])
  const verify = () => {
    if (!stillCurrent()) throw new Error(t('仓库已切换，请重新选择回滚文件。', 'The active repository has changed. Select the files to roll back again.'))
    noDirtyEditors(root, names)
  }
  verify()
  const unstaged: string[] = []
  const staged: string[] = []
  const mixed: string[] = []
  const additions: string[] = []
  const keep = new Set<string>()
  for (const file of files) {
    const status = file.index + file.worktree
    const name = file.index === 'R' && file.oldPath
      ? JSON.stringify(file.oldPath) + ' → ' + JSON.stringify(file.path) : JSON.stringify(file.path)
    if (status.includes('?')) throw new Error(t('请先移走或处理未跟踪文件 {0}', 'Move or resolve the untracked file {0} first.', name))
    if (status === 'A ' || status === 'C ') throw new Error(t('新增或复制的文件不会被自动移除，请使用搁置。{0}', 'New or copied files cannot be removed automatically. Shelve {0} instead.', name))
    if (/^ [MD]$/.test(status)) unstaged.push(name)
    else if (/^[MDR] $/.test(status)) staged.push(name)
    else if (/^[MR][MD]$/.test(status)) mixed.push(name)
    else if (/^[AC][MD]$/.test(status)) {
      keep.add(file.path)
      additions.push(name)
    } else throw new Error(t('不支持回滚此文件类型或状态 {0}', 'Rollback does not support the file type or status of {0}.', name))
  }
  await checkRollbackSelection(root, files)
  const backup = t('回滚备份 · {0} · {1}', 'Rollback Backup · {0} · {1}', new Date().toLocaleString('sv-SE'), randomUUID().slice(0, 6))
  const detail = [path.basename(root) + ' · ' + branch + ' @ ' + head.slice(0, 8),
    t('执行前会自动保存到「搁置」中的「{0}」。', 'GitKite will first save a backup named “{0}” in Shelf.', backup)]
  if (unstaged.length) detail.push(t('仅回滚未暂存改动，恢复到暂存区版本', 'Roll back unstaged changes only, restoring the staged version'), ...unstaged)
  if (staged.length) detail.push(t('回滚已暂存改动，恢复到 HEAD', 'Roll back staged changes to HEAD'), ...staged)
  if (mixed.length) detail.push(t('同时有暂存和未暂存改动，默认保留暂存，也可一起回滚到 HEAD', 'Files with staged and unstaged changes. Keep staged changes by default or roll both back to HEAD.'), ...mixed)
  if (additions.length) detail.push(t('新增或复制的文件仅回滚未暂存改动，保留暂存版本', 'New or copied files. Roll back only unstaged changes and keep the staged version.'), ...additions)
  if (files.some(f => f.index === 'R')) detail.push(t('回滚已暂存的重命名会移除新路径并恢复旧路径。', 'Rolling back a staged rename removes the new path and restores the original path.'))
  const primary = !mixed.length ? t('回滚', 'Roll Back') : staged.length ? t('保留混合文件的暂存', 'Keep Staged Changes in Mixed Files') : t('仅回滚未暂存', 'Roll Back Unstaged Only')
  const secondary = additions.length ? t('含暂存（新增和复制除外）', 'Include Staged Except New and Copied Files') : t('连同暂存一起回滚', 'Include Staged Changes')
  const answer = await vscode.window.showWarningMessage(
    t('回滚 {0} 个文件的改动？', files.length === 1 ? 'Roll back changes to {0} file?' : 'Roll back changes to {0} files?', files.length), {modal: true, detail: detail.join('\n')},
    primary, ...(mixed.length ? [secondary] : []))
  if (answer !== primary && (!mixed.length || answer !== secondary)) return false
  if (answer === primary) {
    for (const file of files) if (/^[MR][MD]$/.test(file.index + file.worktree)) keep.add(file.path)
  }
  verify()
  await rollbackShelf(root, {head, branch, title: backup, files, includeUntracked: false}, keep, verify)
  return {count: files.length, backup}
}

type PartialParams = {head:string, branch:string, file:Change, hunks:string[]}

export async function rollbackPartial(root:string, params:PartialParams, stillCurrent:()=>boolean):
  Promise<false | {count:number, backup:string}> {
  const {head,branch,hunks}=params
  if (!head || !branch || !params.file) throw new Error(t('请先选择一个已修改的文件。', 'Select a modified file first.'))
  const [{file}] = await validate(root, {
    head,branch,files:[{file:params.file,hunks}],message:'',amend:false
  })
  const verify = ()=>{
    if (!stillCurrent()) throw new Error(t('仓库已切换，请重新选择回滚范围。', 'The active repository has changed. Select the rollback range again.'))
    noDirtyEditors(root,[file.path])
  }
  verify()
  await checkRollbackSelection(root,[file])
  const selected = splitSelection(await getHunks(root,file),hunks)
  const sample:string[]=[]
  let count=0
  const preview = (line:string)=>JSON.stringify(line.replace(/\r?\n$/,'').slice(0,80))
  for (const {old,next,before,after,selected:flags} of selected) {
    for (let i=0;i<flags.length;i++) {
      if (!flags[i]) continue
      count++
      if (sample.length>=7) continue
      sample.push(i>=next.length ? t('恢复原第 {0} 行  {1}', 'Restore original line {0}  {1}', (before+i+1), preview(old[i]))
        : i>=old.length ? t('移除第 {0} 行  {1}', 'Remove line {0}  {1}', (after+i+1), preview(next[i]))
        : t('第 {0} 行  {1} → {2}', 'Line {0}  {1} → {2}', (after+i+1), preview(next[i]), preview(old[i])))
    }
  }
  if (count>sample.length) sample.push(t('另有 {0} 行', 'Additional lines: {0}', (count-sample.length)))
  const backup=t('局部回滚备份 · {0} · {1}', 'Partial Rollback Backup · {0} · {1}', new Date().toLocaleString('sv-SE'), randomUUID().slice(0,6))
  const detail=[
    path.basename(root)+' · '+branch+' @ '+head.slice(0,8),JSON.stringify(file.path),
    t('只将工作区的所选行恢复到 HEAD，保留其余改动和整个暂存区。', 'Restore only the selected lines in the working tree to HEAD. Keep other changes and the entire index intact.'),
    ...(file.index==='M'?[t('此文件已有暂存内容。若所选行也已暂存，回滚后它仍会保留在暂存区。', 'This file has staged changes. Selected lines that are already staged will remain staged after rollback.')]:[]),
    t('可在「搁置」中恢复「{0}」。', 'Restore “{0}” from Shelf.', backup),'',...sample
  ].join('\n')
  const label=t('回滚所选行', 'Roll Back Selected Lines')
  if (await vscode.window.showWarningMessage(t('回滚这 {0} 行改动？', count === 1 ? 'Roll back changes to {0} line?' : 'Roll back changes to {0} lines?', count),{modal:true,detail},label)!==label) return false
  verify()
  await rollbackShelf(root,{head,branch,title:backup,files:[file],includeUntracked:false},
    new Set([file.path]),verify,hunks)
  return {count:1,backup}
}
