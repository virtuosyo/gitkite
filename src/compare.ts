import { t } from './i18n'
import * as vscode from 'vscode'
import type {VersionPoint,VersionPair} from './types'
import {git,runGit} from './git'
import {getRefs,getRangeDiff} from './history'

export async function commitId(root:string,input:string) {
  if(!/^[0-9a-f]{4,64}$/i.test(input))throw new Error(t('请输入至少四位的提交哈希。', 'Enter at least four characters of a commit hash.'))
  const revision=await git(root,'rev-parse','--verify','--end-of-options',input+'^{commit}').catch(()=>'')
  if(!revision || !revision.startsWith(input.toLowerCase()))throw new Error(t('提交不存在或短哈希不唯一，请核对。', 'The commit does not exist or the abbreviated hash is ambiguous.'))
  return revision
}
export async function verifyPoint(root:string,p:VersionPoint):Promise<VersionPoint> {
  const hash=await commitId(root,p.hash)
  return {hash,name:p.name||hash.slice(0,8),ref:p.ref}
}
export async function pickPoint(root:string,title:string,suggested?:VersionPoint):Promise<VersionPoint|undefined> {
  const ws=await getRefs(root)
  const items:{label:string,description?:string,point?:VersionPoint}[]=[]
  if(suggested)items.push({label:'$(pin) '+suggested.name,description:t('已固定 · ', 'Pinned · ')+suggested.hash.slice(0,8),point:suggested})
  if(ws.head)items.push({label:'$(target) HEAD',description:(ws.branch||t('当前提交', 'Current commit'))+' · '+ws.head.slice(0,8),
    point:{name:ws.branch||'HEAD',hash:ws.head,ref:'HEAD'}})
  items.push({label:t('$(git-commit) 输入提交哈希…', '$(git-commit) Enter Commit Hash…')})
  for(const r of ws.refs){
    const [icon,type]=r.kind==='local'?['git-branch',t('本地', 'Local')]:r.kind==='remote'?['cloud',t('远程', 'Remote')]:['tag',t('标签', 'Tag')]
    items.push({label:'$('+icon+') '+r.name,description:type+' · '+r.hash.slice(0,8),point:{name:r.name,ref:r.fullName,hash:r.hash}})
  }
  const selected=await vscode.window.showQuickPick(items,{title,placeHolder:t('筛选分支或标签，也可以选择输入哈希', 'Filter branches or tags, or choose to enter a hash'),matchOnDescription:true})
  if(!selected)return
  if(selected.point)return verifyPoint(root,selected.point)
  const input=await vscode.window.showInputBox({title,placeHolder:t('输入完整或缩写的提交哈希', 'Enter a full or abbreviated commit hash'),validateInput:s=>/^[a-f0-9]{4,64}$/i.test(s.trim())?undefined:t('至少输入四位十六进制字符', 'Enter at least four hexadecimal characters')})
  if(!input)return
  const hash=await commitId(root,input.trim())
  return {name:hash.slice(0,8),hash}
}

export async function pickPair(root:string,input:Partial<VersionPair>,pin?:VersionPoint):Promise<VersionPair|undefined>{
  const base=input.base?await verifyPoint(root,input.base):await pickPoint(root,t('选择比较基准 · 左侧旧版本', 'Select Base · Older revision on the left'),pin)
  if(!base)return
  const target=input.target?await verifyPoint(root,input.target):await pickPoint(root,t('与 {0} 比较 · 右侧新版本', 'Compare with {0} · Newer revision on the right', base.name))
  if(!target)return
  if(base.hash===target.hash)throw new Error(t('两端指向同一次提交 {0}，没有差异。', 'Both revisions point to commit {0}. There are no differences.', base.hash.slice(0,8)))
  return {base,target,fromAncestor:!!input.fromAncestor}
}

export async function compareFiles(root:string,pair:VersionPair){
  const [base,target]=await Promise.all([verifyPoint(root,pair.base),verifyPoint(root,pair.target)])
  let before=base.hash
  if(pair.fromAncestor){
    const common=(await runGit(root,['merge-base',base.hash,target.hash],{allow:[1]})).toString().trim()
    if(!common)throw new Error(t('两端没有可用的共同祖先，可切回两端比较。', 'No common ancestor found. Switch to comparing the two revisions directly.'))
    before=common
  }
  return {before,after:target.hash,files:await getRangeDiff(root,before,target.hash)}
}
