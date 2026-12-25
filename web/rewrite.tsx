import {t, locale} from '../src/i18n'
import {BranchIcon} from './branchIcon'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowUp, CircleAlert, Cloud, GitCommitHorizontal,
  GitMerge, GripVertical, LoaderCircle, RotateCcw, ShieldCheck, X
} from 'lucide-react'
import { call } from './client'
import type { RewritePlan, RewriteRequest, PlanRow } from '../src/rewrite'
import './rewrite.css'

type Plan = RewritePlan & {impact?:{removed:number,added:number,subject:string,diff:string}}
type Reset = 'soft'|'mixed'|'keep'|'hard'
const choices:Record<Reset,string> = {
  soft:t('保留工作区和暂存区，仅移动分支指针。', 'Move the branch pointer only. Keep the working tree and index.'),
  mixed:t('保留工作区，按目标版本重建暂存区。', 'Keep the working tree and reset the index to the target.'),
  keep:t('更新工作区，保留不冲突的本地更改。', 'Update the working tree and keep non-conflicting local changes.'),
  hard:t('按目标版本重建暂存区和已跟踪文件。', 'Reset the index and all tracked files to the target.')
}
const operations:Record<PlanRow['action'],[string,string]> = {
  pick:[t('保留', 'Pick'),t('应用此提交。', 'Apply this commit.')],
  reword:[t('改写消息', 'Reword'),t('在右侧编辑此提交的消息。', 'Edit the commit message on the right.')],
  edit:[t('暂停编辑', 'Edit'),t('应用后暂停，可在编辑器修改代码并修正提交，再返回日志继续。', 'Pause after applying this commit. Edit the code, amend the commit, then return to the log to continue.')],
  squash:[t('合并', 'Squash'),t('合入前一条保留的提交，并追加此条消息。', 'Combine with the previous retained commit and append this message.')],
  fixup:[t('融合', 'Fixup'),t('合入前一条保留的提交，舍弃此条消息。', 'Combine with the previous retained commit and discard this message.')],
  drop:[t('丢弃', 'Drop'),t('从重放序列中移除此提交。', 'Skip this commit when replaying the sequence.')]
}
const names={rebase:t('交互式变基', 'Interactive Rebase'),squash:t('压缩提交', 'Squash Commits'),reset:t('重置当前分支', 'Reset Current Branch'),onto:t('分支变基', 'Rebase Branch')}
const short=(hash:string)=>hash.slice(0,8)
const explain=(e:unknown)=>e instanceof Error ? e.message : String(e)
const modes=Object.keys(choices) as Reset[]
const actions=Object.keys(operations) as PlanRow['action'][]
export function Rewrite({repo,request,onClose,stale,paused}:{
  repo:string,request:RewriteRequest,onClose:()=>void,stale:boolean,paused:boolean
}) {
  const mode=request.mode
  const [initial,setInitial]=useState<Plan>()
  const [rows,setRows]=useState<PlanRow[]>([])
  const [selected,setSelected]=useState(0)
  const [message,setMessage]=useState('')
  const [reset,setReset]=useState<Reset>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [hover,setHover]=useState(-1)
  const origin=useRef(-1)
  const list=useRef<HTMLDivElement>(null)
  const interactive=mode==='rebase'
  const squash=mode==='squash'
  const row=rows[selected]
  const resetPlan=(plan:Plan)=>{
    setRows(plan.rows)
    setMessage(plan.rows.slice(0,request.ids.length).map(r=>r.message).join('\n\n'))
    setSelected(0)
    setError('')
    setReset(undefined)
  }
  useEffect(()=>{
    let live=true
    call<Plan>('planRewrite',{repo,request}).then(plan=>{
      if (live) { setInitial(plan); resetPlan(plan) }
    }).catch(e=>{if(live)setError(explain(e))})
    return ()=>{live=false}
  },[repo,request])
  function update(index:number,patch:Partial<PlanRow>) {
    setRows(rows.map((r,i)=>i===index?{...r,...patch}:r))
    setSelected(index)
  }
  function move(from:number,to:number) {
    if (!interactive || busy || from<0 || to<0 || to>=rows.length || from===to) return
    const next=rows.slice()
    next.splice(to,0,next.splice(from,1)[0])
    setRows(next)
    setSelected(to)
    list.current?.children[to]?.scrollIntoView({block:'nearest'})
  }
  const first=rows.find(r=>r.action!=='drop')
  const changed=initial && rows.some((r,i)=>r.hash!==initial.rows[i].hash || r.action!=='pick' || r.message!==initial.rows[i].message)
  const invalid=paused?t('请返回日志处理进行中的 Git 操作。', 'Return to the log to finish the current Git operation.'):stale?t('当前分支已更新，请返回日志重新选择。', 'The current branch changed. Return to the log and select again.')
    :initial?.dirty && (mode!=='reset'||reset==='hard')?t('请先提交、搁置或储藏本地改动。', 'Commit, shelve or stash local changes first.')
    :interactive && (!first || ['squash','fixup'].includes(first.action))?t('首个保留项须为保留、改写消息或暂停编辑。', 'Choose Pick, Reword or Edit for the first commit you keep.')
    :squash && !message.trim() || interactive && rows.some(r=>r.action==='reword' && !r.message.trim())?t('提交消息不能为空。', 'Enter a commit message.')
    :''
  async function apply() {
    if(!initial || busy || invalid) return
    setBusy(true)
    setError('')
    const updated=squash?rows.map((r,i)=>i<request.ids.length?{...r,message:i===0?message:''}:r):rows
    try {
      const result=await call<false|{backup:string}>('applyRewrite',{repo,plan:{...initial,rows:updated},resetMode:reset})
      if(result!==false)onClose()
    } catch(e){setError(explain(e))}
    finally{setBusy(false)}
  }
  const editable=interactive && row && (row.action==='pick'||row.action==='reword')
  return <div className="rewrite">
    <div className="bar rewrite-title">
      <button title={t('返回 Git 日志', 'Back to Git Log')} disabled={busy} onClick={onClose}><ArrowLeft/></button>
      {mode==='reset'?<RotateCcw/>:<GitMerge/>}<strong>{names[mode]}</strong>
      <span className="rw-branch clip"><BranchIcon/>{request.branch}</span>
      <code>{short(request.head)}</code>
      {initial && <span className="clip">{mode==='reset'?'→':t('基底', 'Base')} {request.ref?.replace(/^refs\/(heads|remotes)\//,'') || short(initial.target) || t('根提交', 'Root commit')}</span>}
      <div className="grow"/>
      {initial?.published && <span className="rw-warn" title={t('远程跟踪分支已包含相关提交，改写后可能产生分叉。', 'A remote-tracking branch already contains these commits. Rewriting them may cause the branches to diverge.')}><Cloud/>{t('已发布', 'Published')}</span>}
      {initial?.dirty && <span className="rw-warn"><CircleAlert/>{t('有本地改动', 'Local changes')}</span>}
      <button title={t('关闭', 'Close')} disabled={busy} onClick={onClose}><X/></button>
    </div>
    {error && <div className="notice" role="alert"><span className="grow">{error}</span></div>}
    {!initial ? <div className="empty">{error?<button onClick={onClose}>{t('返回日志', 'Back to Log')}</button>:<><LoaderCircle className="spin"/>{t('正在检查分支和提交范围…', 'Checking the branch and commit range…')}</>}</div> :
    <>
      {initial.impact ? <div className="rw-reset scroll">
        <div className="rw-options">
          {modes.map(m=><label key={m} className={reset===m?'chosen':''}>
            <input type="radio" name="reset" disabled={busy} checked={reset===m} onChange={()=>setReset(m)}/>
            <code>{m}</code><span>{choices[m]}</span>
          </label>)}
        </div>
        <div className="rw-impact">
          <strong><GitCommitHorizontal/> {short(initial.target)} · {initial.impact.subject}</strong>
          <div>{t('分支历史将减少 {0} 条提交，新增 {1} 条提交。', 'Changes to branch history: {0} removed, {1} added.', initial.impact.removed, initial.impact.added)}</div>
          <small>{initial.impact.diff || t('两个版本的文件内容相同', 'Both revisions have the same file contents')}</small>
          {initial.dirty && <div className="rw-warn">{t('暂存区有改动时仅允许 soft。', 'Only soft reset is available with staged changes.')}</div>}
        </div>
      </div> : <div className="rw-body">
        <section className="rw-steps">
          <div className="bar">
            <strong>{squash?t('{0} 条合为 1 条', 'Squash {0} into 1', request.ids.length) : t('{0} 条提交', rows.length === 1 ? '{0} commit' : '{0} commits', rows.length)}</strong>
            <small className="clip">{t('从旧到新', 'Oldest first')} {interactive?t('· 拖动或 Alt + ↑ ↓ 排序', '· Drag or press Alt + ↑ / ↓ to reorder'):''}</small>
            <div className="grow"/>
            {interactive && <>
              <button title={t('上移', 'Move Up')} disabled={busy||!selected} onClick={()=>move(selected,selected-1)}><ArrowUp/></button>
              <button title={t('下移', 'Move Down')} disabled={busy||selected===rows.length-1} onClick={()=>move(selected,selected+1)}><ArrowDown/></button>
              <button title={t('还原初始计划', 'Restore Original Plan')} disabled={busy||!changed} onClick={()=>resetPlan(initial)}><RotateCcw/></button>
            </>}
          </div>
          <div className="scroll" ref={list}>
            {!rows.length && <p className="muted">{t('没有需要重放的提交，将快进到目标分支。', 'No commits to replay. Git will fast-forward to the target branch.')}</p>}
            {rows.map((r,i)=><div key={r.hash} tabIndex={0} title={r.subject} onFocus={()=>setSelected(i)}
              className={'rw-step '+r.action+(i===selected?' chosen':'')+(i===hover?' over':'')}
              draggable={interactive&&!busy} onClick={()=>setSelected(i)}
              onDragStart={e=>{origin.current=i;e.dataTransfer.setData('text/plain',r.hash);e.dataTransfer.effectAllowed='move'}}
              onDragOver={e=>{if(origin.current>=0){e.preventDefault();setHover(i)}}}
              onDrop={e=>{e.preventDefault();move(origin.current,i);setHover(-1);origin.current=-1}}
              onDragEnd={()=>{origin.current=-1;setHover(-1)}}
              onKeyDown={e=>{
                if(!interactive || !e.altKey || !['ArrowDown','ArrowUp'].includes(e.key))return
                e.preventDefault()
                move(i,i+(e.key==='ArrowDown'?1:-1))
              }}>
              {interactive?<><GripVertical/><select aria-label={t('操作 {0}', 'Action for {0}', short(r.hash))} value={r.action} disabled={busy}
                onChange={e=>update(i,{action:e.target.value as PlanRow['action'],message:initial.rows.find(v=>v.hash===r.hash)!.message})}>
                {actions.map(a=><option key={a} value={a}>{operations[a][0]}{locale === 'zh-CN' && ' · ' + a}</option>)}
              </select></>:<small>{squash&&i<request.ids.length?t('压缩', 'Squash'):t('重放', 'Replay')}</small>}
              <code>{short(r.hash)}</code><span className="clip grow">{r.action==='reword'?r.message.split('\n')[0]:r.subject}</span>
              <small className="clip rw-author">{r.author}</small>
            </div>)}
          </div>
        </section>
        <aside className="rw-details">
          <div className="bar"><strong>{squash?t('压缩后的提交消息', 'Squashed commit message'):editable?t('编辑提交消息', 'Edit commit message'):t('提交消息', 'Commit message')}</strong>
            {!squash && row && <small className="clip">{short(row.hash)} · {row.author}</small>}
          </div>
          {row && <textarea aria-label={squash?t('压缩后的提交消息', 'Squashed commit message'):t('变基提交消息', 'Rebase commit message')} readOnly={!squash&&!editable || busy} spellCheck={false}
            value={squash?message:row.message} onChange={e=>squash?setMessage(e.target.value):update(selected,{action:'reword',message:e.target.value})}/>}
          <div className="rw-help">{squash?t('后续未选中的提交将按原顺序重放。', 'Later unselected commits will be replayed in their original order.'):row?operations[row.action][1]:t('无需改写提交。', 'No commits to rewrite.')}</div>
        </aside>
      </div>}
      <div className="bar rw-footer">
        {invalid?<span className="rw-warn clip" title={invalid}><CircleAlert/>{invalid}</span>:
          <small className="clip"><ShieldCheck/>{t('执行前自动备份原分支顶端 · 仅本地', 'The branch tip will be backed up locally before proceeding.')}</small>}
        <div className="grow"/>
        <button onClick={onClose} disabled={busy}>{paused?t('返回日志', 'Back to Log'):t('取消', 'Cancel')}</button>
        <button className="rw-primary" onClick={apply} disabled={busy||!!invalid||mode==='reset'&&!reset||interactive&&!changed}>
          {busy&&<LoaderCircle className="spin"/>}{mode==='reset'?t('重置…', 'Reset…'):squash?t('压缩提交…', 'Squash Commits…'):t('开始变基…', 'Start Rebase…')}
        </button>
      </div>
    </>}
  </div>
}
