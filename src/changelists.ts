import { t } from './i18n'
import * as vscode from 'vscode'
import {randomUUID} from 'node:crypto'
import {getChanges, getHunks} from './commit'
import type {Change, Changes, Hunk, ListView} from './types'

type Group = {id:string, name:string, renamed?:boolean}
type Owner = {home:string, parts?:[string,string][]}
type State = {revision:number, active:string, groups:Group[], owners:[string,Owner][]}
export type EditList = {
  branch:string, head:string, revision:number, action:'switch'|'create'|'rename'|'remove'|'move',
  id?:string, files?:Change[], block?:string
}
// Older versions stored the built-in name as Chinese text. Localize it on
// display only. User-defined names, including renamed default lists, are data.
function displayGroup(group: Group): Group {
  if (group.id === 'default' && !group.renamed && group.name === '默认更改') {
    return {...group, name: t('默认更改', 'Default Changes')}
  }
  return group
}
const initial=():State=>({revision:0,active:'default',groups:[{id:'default',name:'默认更改'}],owners:[]})
const changed=t('更改列表或文件已经更新，请刷新后重试。', 'The changelist or files have changed. Refresh and try again.')
const stateKey=(root:string,branch:string)=>'lists:'+JSON.stringify([root,branch])

// Only retain ownership metadata. Never persist source lines or patches in VS Code state.
function reconcile(owner:Owner, hunks:Hunk[]) {
  const ids=new Map(owner.parts)
  const counts=new Map<string,number>()
  for(const hunk of hunks)if(hunk.fingerprint)counts.set(hunk.fingerprint,(counts.get(hunk.fingerprint)||0)+1)
  const resolved=new Map<string,string>()
  const orphaned=Array.from(ids.keys()).some(id=>counts.get(id)!==1)
  for(const hunk of hunks){
    const key=hunk.fingerprint
    const match=key && counts.get(key)===1 && ids.get(key)
    resolved.set(hunk.id,match || owner.home)
  }
  return {resolved,orphaned}
}

export class ChangeLists {
  constructor(private store:vscode.Memento){}
  private read(root:string,branch:string) {
    const state=this.store.get<State>(stateKey(root,branch)) || initial()
    // Changes are published only after the user finishes every prompt.
    return {state,owners:new Map(state.owners)}
  }

  async view(root:string, persist=true):Promise<Changes> {
    const data=await getChanges(root)
    const {state,owners}=this.read(root,data.branch)
    const {active,revision}=state
    const lists:ListView={active,revision,visible:[],split:[],groups:state.groups.map(g=>({...displayGroup(g),count:0}))}
    const counts=new Map(lists.groups.map(g=>[g.id,g]))
    const valid=new Set(data.files.map(f=>f.path))
    let dirty=false
    for(const name of owners.keys())if(!valid.has(name)){owners.delete(name);dirty=true}
    const add=(id:string)=>{const g=counts.get(id);if(g)g.count++}
    for(const file of data.files){
      const prior=owners.get(file.path)
      const owner=prior || {home:active}
      if(!prior && state.groups.length>1){owners.set(file.path,owner);dirty=true}
      if(file.conflict){
        // A conflicting path must remain reachable from every list.
        lists.visible.push(file.path)
        add(active)
        continue
      }
      if(owner.parts?.length){
        const hunks=await getHunks(root,file)
        const {resolved,orphaned}=reconcile(owner,hunks)
        if(orphaned){
          lists.warning=t('部分改动块已变化或提交。无法匹配的改动归回原文件列表，请核对后再提交。', 'Some hunks changed or were committed. Unmatched changes are back in the original changelist. Review them before committing.')
          const parts=owner.parts.filter(([key,id])=>hunks.some(h=>h.fingerprint===key && resolved.get(h.id)===id))
          owners.set(file.path,{home:owner.home,parts})
          dirty=true
        }
        const groups=new Set(resolved.values())
        if(groups.size>0){
          for(const group of groups)add(group)
          if(groups.has(active)){
            lists.visible.push(file.path)
            if(groups.size>1)lists.split.push([file.path,hunks.filter(h=>resolved.get(h.id)===active)])
          }
          // If other blocks were committed, the surviving list owns the whole file.
          if(groups.size===1){
            owners.set(file.path,{home:groups.values().next().value!})
            dirty=true
          }
          continue
        }
      }
      add(owner.home)
      if(owner.home===active)lists.visible.push(file.path)
    }
    if(persist && dirty && this.read(root,data.branch).state.revision===revision) {
      await this.store.update(stateKey(root,data.branch),{...state,owners:[...owners]})
    }
    return {...data,lists}
  }

  async edit(root:string,params:EditList,current:()=>boolean) {
    const {branch,head,revision,action}=params
    const {state,owners}=this.read(root,branch)
    const check=async()=>{
      const data=await getChanges(root)
      if(!current() || data.branch!==branch || data.head!==head ||
        revision!==this.read(root,branch).state.revision)throw new Error(changed)
      for(const file of params.files||[])if(!data.files.some(f=>f.path===file.path && !f.conflict && f.token===file.token))throw new Error(changed)
      return data
    }
    const data=await check()
    let groups=state.groups.map(g=>({...g}))
    let active=state.active
    const group=groups.find(g=>g.id===active)!
    const names=new Set(data.files.map(f=>f.path))
    for(const key of owners.keys())if(!names.has(key)) owners.delete(key)
    for(const file of data.files)if(!owners.has(file.path))owners.set(file.path,{home:active})
    const nameInput=async(rename=false)=>{
      const name=await vscode.window.showInputBox({
        title:rename?t('重命名更改列表', 'Rename Changelist'):t('新建更改列表', 'New Changelist'),value:rename?displayGroup(group).name:'',
        placeHolder:t('例如 修复搜索、版本发布', 'For example, Fix search or Prepare release'),
        validateInput:text=>!text.trim()?t('请输入列表名', 'Enter a changelist name'):text.trim().length>80?t('名称最多 80 个字符', 'Use at most 80 characters'):
          groups.some(g=>displayGroup(g).name===text.trim()&&(!rename||g.id!==active))?t('已存在同名列表', 'A changelist with this name already exists'):undefined
      })
      return name?.trim()
    }
    const create=async()=>{
      const name=await nameInput()
      if(!name)return
      const id=randomUUID()
      groups.push({id,name})
      return id
    }
    if(action==='switch'){
      if(!groups.some(g=>g.id===params.id))throw new Error(changed)
      active=params.id!
    } else if(action==='create'){
      const id=await create()
      if(!id)return false
      active=id
    } else if(action==='rename'){
      const name=await nameInput(true)
      if(!name)return false
      group.name=name
      if (group.id === 'default') group.renamed=true
    } else if(action==='remove' && active!=='default'){
      const remove = t('移动并删除', 'Move and Delete')
      if(await vscode.window.showWarningMessage(t('删除更改列表「{0}」？', 'Delete changelist “{0}”?', group.name),
        {modal:true,detail:t('文件和改动块将移入「{0}」。磁盘上的文件和暂存区保持原样。', 'Files and hunks will move to “{0}”. Files on disk and the staging area will stay unchanged.', displayGroup(groups[0]).name)},remove)!==remove)return false
      groups=groups.filter(g=>g.id!==active)
      const fallback=(id:string)=>id===active?'default':id
      for(const [key,owner] of owners){
        const home=fallback(owner.home)
        const parts=owner.parts?.map(([k,id]):[string,string]=>[k,fallback(id)]).filter(([,id])=>id!==home)
        owners.set(key,{home,parts})
      }
      active='default'
    } else if(action==='move' && params.files?.length) {
      const files=params.files
      const selected=await vscode.window.showQuickPick([
        ...groups.filter(g=>g.id!==active).map(g=>({label:'$(list-tree) '+displayGroup(g).name,id:g.id})),
        {label:t('$(add) 新建更改列表…', '$(add) New Changelist…'),id:''}
      ],{title:params.block?t('将改动块移动到…', 'Move Hunk To…'):t('将所选 {0} 个文件在当前列表中的改动移到…', files.length === 1 ? 'Move changes from the selected file to…' : 'Move changes from {0} selected files to…', files.length)})
      if(!selected)return false
      const id=selected.id||await create()
      if(!id)return false
      for(const file of files){
        const owner=owners.get(file.path)!
        if(!params.block && !owner.parts?.length) {
          if(owner.home!==active)throw new Error(changed)
          owners.set(file.path,{home:id})
          continue
        }
        const blocks=await getHunks(root,file)
        const {resolved,orphaned}=reconcile(owner,blocks)
        if(orphaned || !blocks.length)throw new Error(changed)
        const moved=blocks.filter(h=>resolved.get(h.id)===active && (!params.block||params.block===h.id))
        if(!moved.length)throw new Error(changed)
        for(const h of moved) resolved.set(h.id,id)
        if(new Set(resolved.values()).size===1){owners.set(file.path,{home:id});continue}
        const home=!params.block && owner.home===active?id:owner.home
        const parts:[string,string][]=[]
        const seen=new Set<string>()
        for(const h of blocks) {
          if(!h.fingerprint || seen.has(h.fingerprint))throw new Error(t('文件有内容相同的改动块，无法可靠区分。请移动整个文件。', 'The file has identical hunks that cannot be distinguished. Move the entire file.'))
          seen.add(h.fingerprint)
          if(resolved.get(h.id)!==home)parts.push([h.fingerprint,resolved.get(h.id)!])
        }
        owners.set(file.path,{home,parts})
      }
      active=id
    } else throw new Error(t('此更改列表操作不可用。', 'This changelist action is unavailable.'))
    await check()
    await this.store.update(stateKey(root,branch),{revision:revision+1,groups,active,owners:groups.length>1?[...owners]:[]})
    return true
  }
}
