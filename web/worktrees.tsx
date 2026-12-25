import {t} from '../src/i18n'
import {BranchIcon} from './branchIcon'
import { useEffect, useState } from 'react'
import {
  ArrowLeft, CircleDot, Copy, ExternalLink, FolderOpen, GitCommitHorizontal,
  Lock, LockOpen, Plus, RefreshCw, Search, Trash2, X
} from 'lucide-react'
import type { CreateMode, Worktree, WorktreeList, WorktreeRequest, WorktreeResult, WorktreeSource } from '../src/worktrees'
import { call } from './client'
import './worktrees.css'

type Props = {repo:string, epoch:number, start?:WorktreeSource, onClose:()=>void}
type Run = (action:WorktreeRequest)=>void
const message = (e:unknown) => e instanceof Error ? e.message : String(e)
const short = (hash:string) => hash.slice(0,8)
const occupied = (data:WorktreeList, name:string) => data.items.some(t=>t.branch===name)
const custom = 'commit'

function CreateTree({data,start,busy,run,cancel}:{
  data:WorktreeList, start?:WorktreeSource, busy:boolean, run:Run, cancel:()=>void
}) {
  const from = data.refs.find(r=>r.fullName===start?.ref)
  const hash = start && /^[a-f0-9]{40,64}$/.test(start.ref) ? start.hash : ''
  const [mode,setMode] = useState<CreateMode>(from?.kind==='local' && !occupied(data,from.name) ? 'existing' : 'new')
  const [source,setSource] = useState<WorktreeSource>(hash ? {ref:custom,hash:''} : start || {ref:'HEAD',hash:data.head})
  const [id,setId] = useState(hash)
  const [name,setName] = useState('')
  const local = data.refs.filter(r=>r.kind==='local')
  const available = local.find(r=>!occupied(data,r.name))
  const selected = data.refs.find(r=>r.fullName===source.ref)
  const current = source.ref==='HEAD' ? data.head : selected?.hash
  const manual = source.ref===custom
  const stale = !manual && current!==source.hash
  const valid = (manual ? /^[0-9a-f]{4,64}$/i.test(id.trim()) : !!current && !stale) &&
    (mode!=='new' || !!name.trim()) &&
    (mode!=='existing' || (selected?.kind==='local' && !occupied(data,selected.name)))
  function choose(ref:string) {
    setSource({ref,hash:ref==='HEAD' ? data.head : data.refs.find(r=>r.fullName===ref)?.hash || ''})
  }
  function changeMode(next:CreateMode) {
    if (next==='existing' && (!selected || selected.kind!=='local' || occupied(data,selected.name))) {
      choose(available?.fullName || '')
    }
    setMode(next)
  }
  return <form className="wt-create" onSubmit={e=>{
    e.preventDefault()
    if (!valid || busy) return
    run({action:'create',mode,name:name.trim(),source:manual ? {ref:id.trim(),hash:''} : source})
  }}>
    <label>{t('签出方式', 'Checkout')}
      <select value={mode} onChange={e=>changeMode(e.target.value as CreateMode)} disabled={busy}>
        <option value="new">{t('新建分支', 'New branch')}</option>
        <option value="existing" disabled={!available}>{t('已有本地分支', 'Existing local branch')}{!available?t('（均已签出）', ' (all checked out)'):''}</option>
        <option value="detach">{t('分离 HEAD', 'Detached HEAD')}</option>
      </select>
    </label>
    <label>{mode==='existing'?t('分支', 'Branch'):t('起点', 'Start from')}
      <select className="wt-ref" value={source.ref} onChange={e=>choose(e.target.value)} disabled={busy}>
        {mode!=='existing' && <>
          <option value="HEAD" disabled={!data.head}>HEAD · {short(data.head)||t('尚无提交', 'No commits yet')}</option>
          <option value={custom}>{t('指定提交…', 'Specify Commit…')}</option>
        </>}
        {stale && !selected && source.ref!=='HEAD' && <option value={source.ref} disabled>{t('已失效', 'Unavailable')}</option>}
        {(['local','remote','tag'] as const).map(kind=>{
          if (mode==='existing' && kind!=='local') return null
          const refs = data.refs.filter(r=>r.kind===kind)
          if (!refs.length) return null
          return <optgroup key={kind} label={{local:t('本地分支', 'Local Branches'),remote:t('远程分支', 'Remote Branches'),tag:t('标签', 'Tags')}[kind]}>
            {refs.map(r=>{
              const used = mode==='existing' && occupied(data,r.name)
              return <option key={r.fullName} value={r.fullName} disabled={used}>
                {r.name} · {short(r.hash)}{used?t('（已签出）', ' (checked out)'):''}
              </option>
            })}
          </optgroup>
        })}
      </select>
    </label>
    {manual && <input aria-label={t('提交哈希', 'Commit hash')} placeholder={t('提交哈希', 'Commit hash')} value={id} disabled={busy} onChange={e=>setId(e.target.value)}/>}
    {mode==='new' && <input aria-label={t('新分支名称', 'New branch name')} placeholder={t('新分支名称', 'New branch name')} value={name} disabled={busy}
      onChange={e=>setName(e.target.value)}/>}
    <span className="wt-actions">
      <button type="submit" className="wt-primary" disabled={busy || !valid}><FolderOpen/>{t('选择位置并创建…', 'Choose Location and Create…')}</button>
      <button type="button" onClick={cancel} disabled={busy}>{t('取消', 'Cancel')}</button>
    </span>
    {stale && <button type="button" className="wt-warning" onClick={()=>choose(current ? source.ref : 'HEAD')}>
      {t('起点已变化，点击更新', 'The starting point changed. Click to refresh.')}</button>}
    {mode==='detach' && <small>{t('分离状态下的新提交需另建分支保留', 'Create a branch to keep commits made with a detached HEAD.')}</small>}
  </form>
}

function Panel({repo,epoch,start,onClose}:Props) {
  const [data,setData] = useState<WorktreeList>()
  const [loading,setLoading] = useState(true)
  const [refresh,setRefresh] = useState(0)
  const [creating,setCreating] = useState(!!start)
  const [filter,setFilter] = useState('')
  const [busy,setBusy] = useState(false)
  const [notice,setNotice] = useState('')
  const [error,setError] = useState('')
  const [highlight,setHighlight] = useState('')
  useEffect(()=>{
    let active = true
    setLoading(true)
    call<WorktreeList>('worktrees',{repo}).then(list=>{ if (active) setData(list) })
      .catch(e=>{ if (active) setError(message(e)) })
      .finally(()=>{ if (active) setLoading(false) })
    return ()=>{ active=false }
  },[repo,epoch,refresh])
  function reload() { setRefresh(n=>n+1) }
  async function run(action:WorktreeRequest) {
    if (busy) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const result = await call<WorktreeResult>('worktreeAction',{repo,...action})
      if (!result) return
      if (action.action==='create') {
        setCreating(false)
        setFilter('')
      }
      setHighlight(result.path || '')
      setNotice(result.message || '')
    } catch (e) { setError(message(e)) }
    finally { setBusy(false); reload() }
  }
  const q = filter.trim().toLowerCase()
  const rows = data?.items.filter(t=>(t.path+' '+t.branch+' '+t.head).toLowerCase().includes(q)) || []
  const stale = data?.items.filter(t=>t.prunable).length || 0
  function row(tree:Worktree) {
    const removeReason = tree.main ? t('不能删除主工作树', 'Cannot remove the main worktree') : tree.current ? t('不能删除当前工作树', 'Cannot remove the current worktree') :
      tree.locked ? t('请先解锁', 'Unlock the worktree first') : tree.prunable ? t('请使用清理失效项', 'Use Prune Worktrees instead') : ''
    const status = [tree.current && t('当前', 'Current'),tree.main && t('主工作树', 'Main worktree'),tree.locked && t('已锁定', 'Locked'),
      tree.prunable && t('失效', 'Prunable')].filter(Boolean).join(' · ')
    return <div className={'wt-grid wt-row'+(highlight===tree.path?' wt-selected':'')} key={tree.path}>
      <div className="wt-label" title={tree.branch || t('分离 HEAD', 'Detached HEAD')}>
        {tree.current?<CircleDot className="wt-current"/>:tree.branch?<BranchIcon/>:<GitCommitHorizontal/>}
        <bdi className="clip" dir="ltr">{tree.bare?t('裸仓库', 'Bare repository'):tree.branch || t('分离 HEAD', 'Detached HEAD')}</bdi>
      </div>
      <div className="wt-location">
        <span className="clip grow" title={tree.path}><bdi dir="ltr">{tree.path}</bdi></span>
        <button title={t('复制工作树路径', 'Copy worktree path')} onClick={()=>call('copy',{text:tree.path}).catch(e=>setError(message(e)))}><Copy/></button>
      </div>
      <code title={tree.head}>{/^0+$/.test(tree.head)?t('无提交', 'No commits'):short(tree.head)}</code>
      <span className={'clip '+(tree.prunable?'wt-warning':tree.current?'wt-current':'')} title={tree.reason || status}>
        {status}{tree.reason?' · '+tree.reason:''}
      </span>
      <div className="wt-actions">
        <button title={t('在新 VS Code 窗口打开', 'Open in a new VS Code window')} disabled={busy || tree.bare || tree.prunable}
          onClick={()=>run({action:'open',tree})}><ExternalLink/>{t('新窗口', 'Open')}</button>
        <button title={tree.locked?t('解除锁定', 'Unlock Worktree'):t('锁定工作树', 'Lock Worktree')} disabled={busy || tree.main || tree.prunable}
          onClick={()=>run({action:tree.locked?'unlock':'lock',tree})}>{tree.locked?<Lock/>:<LockOpen/>}</button>
        <button title={removeReason || t('删除工作树…', 'Remove Worktree…')} className="wt-remove" disabled={busy || !!removeReason}
          onClick={()=>run({action:'remove',tree})}><Trash2/></button>
      </div>
    </div>
  }
  return <section className="wt-panel" aria-label={t('工作树管理', 'Manage Worktrees')}>
    <div className="toolbar">
      <button title={t('返回日志', 'Back to Log')} onClick={onClose}><ArrowLeft/>{t('日志', 'Log')}</button>
      <strong>{t('工作树', 'Worktrees')}</strong><small>{data?.items.length}</small>
      <button aria-pressed={creating} disabled={busy || !data} onClick={()=>setCreating(!creating)}><Plus/>{t('新建工作树', 'New Worktree')}</button>
      <button title={t('先预览将清理的失效工作树记录', 'Preview stale worktree entries before pruning them')} disabled={busy || !data} onClick={()=>run({action:'prune'})}>
        <Trash2/>{t('清理失效项', 'Prune Worktrees')}{stale?' ('+stale+')':''}…</button>
      <span className="grow"/>
      <div className="field wt-search"><Search/><input aria-label={t('筛选工作树', 'Filter worktrees')} placeholder={t('分支、路径或哈希', 'Branch, path or hash')}
        value={filter} onChange={e=>setFilter(e.target.value)} onKeyDown={e=>{if(e.key==='Escape') setFilter('')}}/>
        {filter && <button title={t('清空筛选', 'Clear Filter')} onClick={()=>setFilter('')}><X/></button>}</div>
      <button title={t('刷新工作树', 'Refresh Worktrees')} disabled={loading || busy} onClick={()=>{setError('');setNotice('');reload()}}><RefreshCw/></button>
      <button title={t('关闭工作树', 'Close Worktrees')} onClick={onClose}><X/></button>
    </div>
    <div className="scroll grow">
      {creating && data && <CreateTree start={start} data={data} busy={busy} run={run} cancel={()=>setCreating(false)}/>}
      {(error || busy || notice) && <div className={'wt-message '+(error?'wt-error':'')} role={error?'alert':'status'}>
        <span>{error || (busy?t('正在处理工作树…', 'Updating worktrees…'):notice)}</span>
        {!busy && <button title={t('关闭消息', 'Dismiss message')} onClick={()=>{setError('');setNotice('')}}><X/></button>}
      </div>}
      <div className="wt-table">
        <div className="wt-grid wt-columns"><span>{t('分支', 'Branch')}</span><span>{t('目录', 'Directory')}</span><span>{t('提交', 'Commit')}</span><span>{t('状态', 'Status')}</span><span>{t('操作', 'Actions')}</span></div>
        {rows.map(row)}
      </div>
      {!data && loading && <div className="empty">{t('正在读取工作树…', 'Loading worktrees…')}</div>}
      {data && !rows.length && <div className="empty">{t('没有匹配的工作树', 'No matching worktrees')}</div>}
    </div>
  </section>
}

export function Worktrees(props:Props) {
  return <Panel key={JSON.stringify([props.repo,props.start])} {...props}/>
}
