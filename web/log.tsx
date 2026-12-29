import { t } from '../src/i18n'
import {BranchIcon, BranchIconProvider} from './branchIcon'
import { FileIcon, FileIconProvider } from './fileIcon'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Undo2, ArrowDown, ArrowLeft, ArrowLeftRight, BookOpen, Cherry, ChevronDown, ChevronRight,
  GitMerge, Keyboard, History, RotateCcw, CloudDownload, Copy, Ellipsis, File, FileCode2, FileDiff, Folder, FolderGit2, FolderOpen,
  GitCommitHorizontal, GitCompare, GitPullRequest, ListFilter, LoaderCircle,
  FolderTree, PanelLeft, PanelRight, Plus, RefreshCw, Regex, Search, Check, Upload, X, ExternalLink
} from 'lucide-react'
import { call, onRefresh, ui } from './client'
import { graphRows, rowHeight, useGraphHover } from './graph'
import { LogDate, fullLogDate } from './logDate'
import { CommitRefs, indexCommitRefs } from './commitRefs'
import { action, placement, Popup, type MenuState, type ShowMenu } from './menu'
import {CompareTools, PairBar, pinMenu} from './compare'
import type {VersionPoint,VersionPair} from '../src/types'
import { BranchList } from './branches'
import { FileHistory } from './fileHistory'
import { Worktrees } from './worktrees'
import { Rewrite } from './rewrite'
import type { RewriteRequest } from '../src/rewrite'
import type { Commit, Details, LogPage, LogQuery, Ref, RevisionFile, Workspace } from '../src/types'
import './log.css'
import './logDate.css'

export type Tab = { id: number, pair?:VersionPair, inspect?:boolean, ref?: string, compare?: string, tree?: string, path?: string, directory?:string, search?:string, lines?:{start:number,end:number} }
type Tool = {kind:'worktrees',start?:{ref:string,hash:string}} | {kind:'rewrite',request:RewriteRequest}
type Target = Partial<Tab> & {repo?:string,tool?:Tool}
export type Actions = {
  workspace: Workspace
  pin:(point?:VersionPoint)=>Promise<void>
  pair:(pair:Partial<VersionPair>,replace?:boolean)=>Promise<void>
  undo:()=>void
  revert:(hash:string,paths?:string[])=>void
  branch: (action: string, ref?: Ref) => void
  menu: ShowMenu
  open: (target: Partial<Tab>) => void
  fail: (e: unknown) => void
  pick: (ids: string[]) => void
  tool: (value:Tool) => void
}
const short = (ref?: string) => ref?.replace(/^refs\/(heads|remotes|tags)\//, '') || ''
const basename = (name: string) => name.split(/[\\/]/).pop()
const fmt = (date: number) => new Date(date).toLocaleString('sv-SE').slice(0,16)
const describe = (e: unknown) => e instanceof Error ? e.message : String(e)

const cache = ui.getState() || {}
const save = (patch: object) => ui.setState(Object.assign(cache, patch))
const tabName = (tab: Tab) => tab.pair ? tab.pair.base.name+' → '+tab.pair.target.name : tab.compare ? short(tab.compare) + ' ↔ HEAD' : tab.tree ? short(tab.tree) + t(' ↔ 工作区', ' ↔ Working Tree')
  : tab.lines ? basename(tab.path!)+' · L'+tab.lines.start+(tab.lines.end===tab.lines.start?'':'–'+tab.lines.end)
  : tab.search ? t('代码搜索 · ', 'Code Search · ')+(short(tab.ref)||t('全部分支', 'All Branches'))
  : tab.path || tab.directory ? basename(tab.path || tab.directory!) : tab.ref?.match(/^[a-f0-9]{40,64}$/) ? t('日志 · ', 'Log · ')+tab.ref.slice(0,8) : short(tab.ref) || t('全部提交', 'All Commits')

function Resize({side}: {side:'left'|'right'|'top'}) {
  const property = '--' + side
  function setSize(sash: HTMLElement, value?: string) {
    const layout = sash.closest<HTMLElement>('.workbench')!
    if (value) layout.style.setProperty(property, value)
    else layout.style.removeProperty(property)
    save({ [side]: value })
  }
  return <div role="separator" className={'sash ' + side}
    aria-orientation={side === 'top' ? 'horizontal' : 'vertical'}
    title={t('双击恢复默认尺寸', 'Double-click to reset size')}
    onDoubleClick={e => setSize(e.currentTarget)}
    onPointerDown={e => {
      if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
      const box = e.currentTarget.closest('aside')!.getBoundingClientRect()
      if (side === 'top') {
        const percent = (e.clientY - box.top) / box.height * 100
        setSize(e.currentTarget, Math.min(90, Math.max(18, percent)) + '%')
      } else {
        const width = side === 'left' ? e.clientX - box.left : box.right - e.clientX
        setSize(e.currentTarget, Math.min(640, Math.max(126, width)) + 'px')
      }
    }}/>
}

type Selection = {ids:string[], source:string, range?:boolean}
type LogPreferences = {absolute:boolean}
type ListProps = {
  actions: Actions, tab:Tab, direction?: 'incoming'|'outgoing',
  selection:Selection, select:(selection:Selection)=>void, epoch:number, preferences:LogPreferences
}

function CopyHash({hash,fail}:{hash:string,fail:Actions['fail']}) {
  const [copied,setCopied]=useState(false)
  useEffect(()=>{
    if(!copied)return
    const timer=window.setTimeout(()=>setCopied(false),1200)
    return ()=>window.clearTimeout(timer)
  },[copied])
  return <button className="hash" tabIndex={-1} title={copied?t('已复制', 'Copied'):t('复制完整哈希 {0}', 'Copy Full Hash {0}', hash)}
    aria-label={t('复制完整哈希 {0}', 'Copy Full Hash {0}', hash)} onMouseDown={e=>e.preventDefault()} onClick={e=>{
      e.stopPropagation()
      void call('copy',{text:hash}).then(()=>setCopied(true)).catch(fail)
    }}>
    {copied?<Check/>:<><code>{hash.slice(0,7)}</code><Copy/></>}
  </button>
}

function CommitList({actions,tab,direction,selection,select,epoch,preferences}:ListProps) {
  const {workspace:ws, menu, pick, fail} = actions
  const base=tab.pair?.base.hash||'HEAD'
  const other=tab.pair?.target.hash||tab.compare
  const target=direction==='outgoing'?base:other||tab.ref
  const exclude=direction==='outgoing'?other:other&&base
  const baseLabel=tab.pair?.base.name||ws.branch||'HEAD'
  const otherLabel=tab.pair?.target.name||short(tab.compare)
  const source = tab.id + (direction || '')
  const [query, setQuery] = useState<LogQuery>(cache.queries?.[source] || {path:tab.directory,search:tab.search})
  const [extra, setExtra] = useState(!!(query.path||query.author||query.since||query.until))
  const [rows, setRows] = useState<Commit[]>([])
  const [more, setMore] = useState(false)
  const [busy,setBusy] = useState(true)
  const [error,setError] = useState('')
  const request = useRef(0)
  const canAppend = useRef(false)
  const anchor = useRef(0)
  const active = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [offset,setOffset] = useState(0)
  const [height,setHeight] = useState(0)
  const graph = useMemo(()=>graphRows(rows,more,ws.head),[rows,more,ws.head])
  const refsByHash = useMemo(()=>indexCommitRefs(ws.refs),[ws.refs])
  useGraphHover(scroller,graph)
  const current = selection.source === source ? selection.ids : []
  const chosen = useRef(selection)
  chosen.current = selection
  const ids = useMemo(()=>new Set(current),[current])
  const signature = JSON.stringify([ws.repo,target,exclude,query])
  const previous = useRef('')
  const previousScope = useRef('')
  const scope = JSON.stringify([ws.repo,target,exclude])
  const change = (patch:LogQuery) => {
    const next = {...query,...patch}
    setQuery(next)
    save({queries:{...cache.queries,[source]:next}})
  }

  useEffect(()=>{
    const el = scroller.current!
    const observer = new ResizeObserver(()=>setHeight(el.clientHeight))
    observer.observe(el)
    return ()=>observer.disconnect()
  },[])

  async function load(append = false) {
    if (append && !canAppend.current) return
    canAppend.current = false
    const id = ++request.current
    const reset = previous.current !== signature
    setBusy(true)
    setError('')
    try {
      const data = append ? [...rows] : []
      // Refresh all loaded pages on ref changes, respecting the host's 500-row limit.
      const wanted = append ? rows.length + 150 : reset ? 150 : Math.max(150, rows.length)
      let hasMore = false
      do {
        const page = await call<LogPage>('log',{repo:ws.repo,source,query:{
          ...query,ref:target,exclude,skip:data.length,limit:Math.min(500,wanted-data.length)
        }})
        if (request.current !== id) return
        data.push(...page.commits)
        hasMore = page.more && page.commits.length > 0
      } while (hasMore && data.length < wanted)
      previous.current = signature
      previousScope.current = scope
      canAppend.current = hasMore
      setRows(data)
      setMore(hasMore)
      if (append) return
      if (reset) {
        scroller.current?.scrollTo(0,0)
        setOffset(0)
      }
      const keep = chosen.current
      const own = keep.source===source
      if (own || (!keep.source && direction!=='outgoing')) {
        const available = new Set(data.map(c=>c.hash))
        const retained = keep.ids.filter(hash=>available.has(hash))
        const selected = retained.length ? retained : data.slice(0,1).map(c=>c.hash)
        if (selected.join()!==keep.ids.join() || !own) select({source,ids:selected})
        active.current = anchor.current = Math.max(0,data.findIndex(c=>c.hash === selected[0]))
      }
    } catch(e) {
      if (id === request.current) {
        setError(describe(e))
        if (append) {
          canAppend.current = true
          return
        }
        setRows([])
        setMore(false)
        if (chosen.current.source===source) select({source,ids:[]})
      }
    } finally { if(request.current===id) setBusy(false) }
  }
  useEffect(()=>{
    // Only debounce typed filters. A branch click should load its history immediately.
    const timer = setTimeout(()=>void load(),previousScope.current===scope && previous.current!==signature ? 235 : 0)
    // Do not append to stale results while the next search is debounced.
    return ()=>{ clearTimeout(timer); request.current++; canAppend.current = false }
  },[signature,epoch])

  // Start four rows early so wheel and keyboard navigation can continue smoothly.
  const nearEnd = height > 0 && offset + height >= (rows.length - 4) * rowHeight
  useEffect(()=>{
    if (nearEnd && more && !busy && !error) void load(true)
  },[nearEnd,more,busy,error,rows.length])

  function choose(index:number,extend=false,toggle=false) {
    const row = rows[index]
    if(!row) return
    active.current = index
    if (!extend) anchor.current=index
    let selected=[row.hash]
    if (extend) selected=rows.slice(Math.min(anchor.current,index), Math.max(anchor.current,index)+1).map(c=>c.hash)
    else if (toggle) {
      const set = new Set(ids)
      if(set.has(row.hash)) set.delete(row.hash)
      else set.add(row.hash)
      selected=rows.filter(c=>set.has(c.hash)).map(c=>c.hash)
    }
    select({source,ids:selected})
    const el=scroller.current!
    const top = index * rowHeight
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight
  }
  function rowMenu(e:React.MouseEvent, index:number) {
    const row=rows[index]
    const selected=ids.has(row.hash)?current:[row.hash]
    if(!ids.has(row.hash)) choose(index)
    const ref = {name:row.hash.slice(0,8),fullName:row.hash,hash:row.hash,kind:'local' as const,date:row.date}
    const rewrite=(mode:RewriteRequest['mode'])=>actions.tool({kind:'rewrite',request:{mode,head:ws.head,branch:ws.branch,ids:selected}})
    menu(e,[
      action(t('优选 {0} 个提交到 {1}…', selected.length===1?'Cherry-Pick 1 Commit onto {1}…':'Cherry-Pick {0} Commits onto {1}…', selected.length, ws.branch || 'HEAD'),()=>pick(selected),Cherry),
      ...(selected.length===2 ? [action(t('比较两个版本', 'Compare Revisions'),()=>select({source,ids:selected,range:true}),GitCompare)] : []),
      ...(selected.length>1?[action(t('压缩所选提交…', 'Squash Selected Commits…'),()=>rewrite('squash'),GitMerge)]:[
        ...(row.hash===ws.head && ws.branch?[action(t('撤销最近提交并保留修改…', 'Undo Last Commit and Keep Changes…'),actions.undo,Undo2)]:[]),
        action(t('反做此提交…', 'Revert Commit…'),()=>actions.revert(row.hash),RotateCcw),
        ...pinMenu(actions,{name:ref.name,hash:row.hash}),
        action(t('从此处交互式变基…', 'Interactive Rebase from Here…'),()=>rewrite('rebase'),GitPullRequest,{separator:true}),
        action(t('将当前分支重置到此处…', 'Reset Current Branch to Here…'),()=>rewrite('reset'),RotateCcw),
        action(t('从此处新建工作树…', 'New Worktree from Here…'),()=>actions.tool({kind:'worktrees',start:{ref:row.hash,hash:row.hash}}),FolderTree)
      ]),
      action(t('复制提交哈希', 'Copy Commit Hash'),()=>call('copy',{text:selected.join('\n')}),Copy,{separator:true}),
      action(t('复制提交说明', 'Copy Commit Message'),()=>call('copy',{text:rows.filter(c=>selected.includes(c.hash)).map(c=>c.subject).join('\n')}),File),
      action(t('在新标签中查看历史', 'Open History in New Tab'),()=>actions.open({ref:ref.hash}),History),
      action(t('在浏览器中打开远程提交', 'Open Remote Commit in Browser'),
        ()=>call('openRemoteCommit',{repo:ws.repo,hash:row.hash}),ExternalLink)
    ])
  }

  const firstVisible = Math.floor(offset / rowHeight)
  const visibleCount = Math.ceil(height / rowHeight)
  const start = Math.max(0, firstVisible - 8)
  const end = Math.min(rows.length, start + visibleCount + 16)
  const hasFilters = !!(query.author||query.since||query.until||query.path)
  return <section className="history" data-wide-graph={graph.width > 100 || undefined}>
    {direction && <div className="compare-heading"><GitCompare/><strong>{direction==='incoming'?otherLabel:baseLabel}</strong>
      <span className="clip">{t('独有 · {0} 中没有', '· commits not in {0}', direction==='incoming'?baseLabel:otherLabel)}</span>
    </div>}
    <div className="bar log-search">
      <div className="field grow">
        <Search aria-hidden/><input data-log-search ref={searchInput} aria-label={t('搜索提交', 'Search commits')} placeholder={t('搜索提交消息、哈希、@me、file: 或 change:', 'Message, hash, @me, file: or change:')} title={t('组合查询，例如 @me file:src change:"getUser(" 或 author:Lee message:fix', 'Combine filters, e.g. @me file:src change:"getUser(" or author:Lee message:fix')}
          value={query.search || ''} onChange={e=>change({search:e.target.value})}
          onKeyDown={e=>{ if(e.key==='Escape' && !e.nativeEvent.isComposing)change({search:''}) }}/>
        {!!query.search && <button title={t('清空搜索', 'Clear Search')} aria-label={t('清空搜索', 'Clear Search')} onClick={()=>{change({search:''});searchInput.current?.focus()}}><X/></button>}
        <button className="match-case" title={t('区分大小写', 'Match Case')} aria-label={t('区分大小写', 'Match Case')} aria-pressed={!!query.matchCase}
          onClick={e=>{change({matchCase:!query.matchCase});if(e.detail)searchInput.current?.focus()}}>Aa</button>
        <button title={t('正则表达式', 'Use Regular Expression')} aria-label={t('正则表达式', 'Use Regular Expression')} aria-pressed={!!query.regex}
          onClick={e=>{change({regex:!query.regex});if(e.detail)searchInput.current?.focus()}}><Regex aria-hidden/></button>
      </div>
      <button title={t('按作者、时间或路径筛选', 'Filter by author, date, or path')} aria-pressed={extra || hasFilters} onClick={()=>setExtra(!extra)}><ListFilter/><span className="wide">{t('筛选', 'Filter')}</span></button>
      <button title={t('优选选中的提交到当前分支', 'Cherry-pick selected commits onto the current branch')} aria-label={t('优选选中的提交到当前分支', 'Cherry-pick selected commits onto the current branch')} disabled={!current.length} onClick={()=>pick(current)}><Cherry aria-hidden/><span className="wide">{t('优选', 'Cherry-Pick')}</span></button>
    </div>
    {extra && <div className="bar filters">
      <input placeholder={t('作者', 'Author')} aria-label={t('作者', 'Author')} value={query.author || ''} onChange={e=>change({author:e.target.value})}/>
      <input type="date" title={t('起始日期', 'Start date')} aria-label={t('起始日期', 'Start date')} value={query.since || ''} onChange={e=>change({since:e.target.value})}/>
      <span>–</span>
      <input type="date" title={t('截止日期', 'End date')} aria-label={t('截止日期', 'End date')} value={query.until || ''} onChange={e=>change({until:e.target.value})}/>
      <input placeholder={t('仓库相对路径', 'Repo-relative path')} aria-label={t('路径', 'Path')} value={query.path || ''} onChange={e=>change({path:e.target.value})}/>
      <button title={t('重置筛选', 'Reset Filters')} onClick={()=>{change({author:'',since:'',until:'',path:''});setExtra(false)}}><X/></button>
    </div>}
    <div className="commits scroll" tabIndex={0} ref={scroller} aria-label={t('提交历史', 'Commit History')} aria-busy={busy} onScroll={e=>setOffset(e.currentTarget.scrollTop)}
      onKeyDown={e=>{
        if(e.key==='ArrowDown' || e.key==='ArrowUp'){
          e.preventDefault()
          choose(active.current+(e.key==='ArrowDown'?1:-1),e.shiftKey)
        }
        if((e.metaKey||e.ctrlKey)&&e.key==='c' && current.length){
          e.preventDefault()
          void call('copy',{text:current.join('\n')}).catch(fail)
        }
      }}>
      {error && !more && <p className="error" role="alert">{error}</p>}
      {!rows.length && !busy && !error && <p className="muted">{t('没有符合条件的提交', 'No matching commits')}</p>}
      <div style={{height:rows.length*rowHeight, position:'relative'}}>
        {rows.slice(start,end).map((row,i)=>{
          const index=start+i
          return <div key={row.hash} data-commit={row.hash} className={'commit-row ' + (ids.has(row.hash)?'active ':'') + (row.hash===ws.head?'head':'')}
            style={{top:index*rowHeight, height:rowHeight}} onClick={e=>choose(index,e.shiftKey,e.metaKey||e.ctrlKey)}
            data-current={index === active.current && ids.has(row.hash)}
            onContextMenu={e=>rowMenu(e,index)} title={row.subject+'\n'+row.author+' · '+fullLogDate(row.date)+' · '+row.hash}>
            <LogDate date={row.date} absolute={preferences.absolute}/>
            <span className="author clip" title={row.author}>{row.author}</span>
            <div className="graph" style={{width:graph.width}}>{graph.rows[index]}</div>
            <span className="subject clip">{row.subject || t('(无提交说明)', '(No commit message)')}</span>
            {!!row.refs.length && <CommitRefs names={row.refs} refs={refsByHash.get(row.hash)}/>}
            <CopyHash hash={row.hash} fail={fail}/>
          </div>
        })}
      </div>
      {busy && <div className="busy"><LoaderCircle/></div>}
    </div>
    {error && more && <div className="notice" role="alert">
      <span className="grow">{error}</span>
      <button className="load" onClick={()=>{
        scroller.current?.focus({preventScroll:true})
        void load(true)
      }}>{t('重试', 'Retry')}</button>
    </div>}
  </section>
}

function Files({files,actions,commit}:{files:RevisionFile[],actions:Actions,commit?:string}) {
  const {workspace:ws,fail,menu} = actions
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [selected,setSelected] = useState(-1)
  const byFolder = useMemo(()=>{
    const groups=new Map<string,number[]>()
    files.forEach((file,index)=>{
      const folder=file.path.slice(0, Math.max(0,file.path.lastIndexOf('/')))
      if (!groups.has(folder)) groups.set(folder,[])
      groups.get(folder)!.push(index)
    })
    return Array.from(groups.entries()).sort(([a],[b])=>a.localeCompare(b))
  },[files])
  function diff(index:number,pin=false) {
    setSelected(index)
    void call('diff',{repo:ws.repo,file:files[index],pin,preserveFocus:!pin}).catch(fail)
  }
  return <div className="files scroll" onKeyDown={e=>{
    if (e.key!=='ArrowDown' && e.key!=='ArrowUp') return
    const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-file]'))
    const index=items.indexOf(e.target as HTMLButtonElement)
    if(index<0) return
    e.preventDefault()
    const next=items[index+(e.key==='ArrowDown'?1:-1)]
    if(next) { next.focus(); diff(Number(next.dataset.file)) }
  }}>
    {byFolder.map(([folder,indices])=>{
      const closed = collapsed.includes(folder)
      return <section key={folder}>
        {folder && <button className="folder" title={folder} onClick={()=>setCollapsed(closed?collapsed.filter(f=>f!==folder):[...collapsed,folder])}>
          {closed?<ChevronRight/>:<ChevronDown/>}{closed?<Folder/>:<FolderOpen/>}
          <span className="clip path" dir="rtl">{folder}</span><small>{indices.length}</small>
        </button>}
        {!closed && indices.map(index=>{
          const f=files[index]
          const name=basename(f.path)
          return <button key={index} data-file={index} className={'file status-'+ f.status + (selected===index?' active':'')}
            title={(f.oldPath ? f.oldPath+' → ' : '') + f.path+'\n'+shortRev(f.before)+' ↔ '+shortRev(f.after)}
            onClick={e=>{ if(e.detail<2)diff(index) }} onDoubleClick={()=>diff(index,true)}
            onKeyDown={e=>{ if(e.key==='Enter'){ e.preventDefault();diff(index,true) } }}
            onContextMenu={e=>menu(e,[
              action(t('打开差异', 'Open Diff'),()=>diff(index,true),FileDiff),
              action(t('打开工作区文件', 'Open Working Tree File'),()=>call('openFile',{repo:ws.repo,path:f.path}),FileCode2),
              action(t('查看文件历史', 'Show File History'),()=>actions.open({path:f.path,ref:f.after && f.after!=='WORKTREE'?f.after:f.before || 'HEAD'}),History),
              ...(commit?[action(t('反做此文件的更改到工作区…', 'Revert File Changes in Working Tree…'),()=>actions.revert(commit,[f.path]),RotateCcw,{separator:true})]:[]),
              action(t('复制相对路径', 'Copy Relative Path'),()=>call('copy',{text:f.path}),Copy,{separator:true})
            ])}>
            <FileIcon path={f.path}/><span className="clip">{f.oldPath?basename(f.oldPath)+' → ':''}{name}</span>
            <span className="status">{f.status}</span>
          </button>
        })}
      </section>
    })}
    {!files.length && <p className="muted">{t('没有文件差异', 'No file differences')}</p>}
  </div>
}
function shortRev(ref:string) { return ref==='WORKTREE'?t('工作区', 'Working Tree'):ref.slice(0,8)||t('空', 'Empty') }

function Inspector({actions,selection,tree,pair,epoch,resetRange}:{
  actions:Actions,selection:Selection,tree?:string,pair?:VersionPair,epoch:number,resetRange:()=>void
}) {
  const [data,setData]=useState<Details>()
  const [comparisonStart,setStart]=useState('')
  const [error,setError]=useState('')
  const repo=actions.workspace.repo
  const key=pair?JSON.stringify(pair):selection.ids.join(',')+'|'+tree+'|'+selection.range
  useEffect(()=>{
    let live=true
    if(!pair && !tree && !selection.ids.length) { setData(undefined);return }
    if(selection.ids.length>200 && !tree && !pair) {
      setData(undefined)
      setError(t('请将单次选择缩小到 200 条提交以内。', 'Select up to 200 commits at a time.'))
      return
    }
    const timer=setTimeout(async()=>{
      setError('')
      try {
        let result:Details
        if(pair){
          const net=await call<{before:string,files:RevisionFile[]}>('pairFiles',{repo,pair})
          if(live)setStart(net.before)
          result={items:[],files:net.files}
        }else if(tree || selection.range) {
          const [after,before]=selection.ids
          const files=tree ? await call<RevisionFile[]>('treeDiff',{repo,ref:tree})
            : await call<RevisionFile[]>('rangeDiff',{repo,before,after})
          result={items:[],files}
        } else result=await call<Details>('details',{repo,ids:selection.ids})
        if(live)setData(result)
      }catch(e){if(live)setError(describe(e))}
    },50)
    return ()=>{live=false;clearTimeout(timer)}
  },[repo,key,epoch])
  const comparison=tree || pair || selection.range
  return <aside className={'inspector '+(comparison?'expanded':'')}>
    <Resize side="right"/>
    <div className="file-group">
      <div className="bar file-bar">
        <FileDiff/><strong className="clip">{comparison?t('文件差异', 'File Diff'):t('更改', 'Changes')}</strong>
        {data && <small>{t('{0} 个文件', data.files.length===1?'1 file':'{0} files', data.files.length)}</small>}
        <div className="grow"/>
        {selection.ids.length===2 && !tree && !pair && <button title={t('在提交汇总和两个版本之间的差异间切换', 'Switch between the commit summary and the diff between revisions')} onClick={resetRange}><ArrowLeftRight/><span>{selection.range?t('汇总', 'Summary'):t('比较', 'Compare')}</span></button>}
      </div>
      {comparison && <div className="range clip">{pair?(pair.fromAncestor?t('共同祖先 ', 'Merge base '):'')+(comparisonStart?shortRev(comparisonStart):'…')+' → '+shortRev(pair.target.hash):tree?short(tree)+t(' ↔ 工作区', ' ↔ Working Tree'):selection.ids.slice().reverse().map(shortRev).join(' ↔ ')}</div>}
      {error?<p className="error">{error}</p>:data?<Files files={data.files} actions={actions} commit={!comparison&&selection.ids.length===1?selection.ids[0]:undefined}/>:<p className="muted">{tree||pair||selection.ids.length?t('正在读取…', 'Loading…'):t('选择提交查看更改', 'Select a commit to view changes')}</p>}
      {!comparison && <Resize side="top"/>}
    </div>
    {!comparison && <div className="scroll descriptions">
      {data?.items.map(item=><article key={item.hash}>
        <div className="message">{item.message}</div>
        <div className="metadata">
          <button title={t('复制完整哈希', 'Copy Full Hash')} onClick={()=>call('copy',{text:item.hash}).catch(actions.fail)}><code>{shortRev(item.hash)}</code><Copy/></button>
          <span title={item.email} className="clip">{item.author}</span><time title={t('提交于 {0}', 'Committed {0}', fmt(item.committed))}>{fmt(item.date)}</time>
        </div>
        {!!item.branches.length && <details>
          <summary title={item.branches.join(', ')}>{t('包含在 {0} 个分支中', item.branches.length===1?'In 1 branch':'In {0} branches', item.branches.length)}</summary>
          {item.branches.map(name=><div className="clip" key={name}>{name}</div>)}
        </details>}
      </article>)}
    </div>}
  </aside>
}

function Log() {
  const [ws,setWorkspace] = useState<Workspace>()
  const [epoch,setEpoch] = useState(0)
  const [historyEpoch,setHistoryEpoch] = useState(0)
  const historyKey = useRef('')
  const [preferences,setPreferences] = useState<LogPreferences>({absolute:false})
  const [busy,setBusy] = useState(false)
  const [problem,setProblem] = useState('')
  const [startupError,setStartupError] = useState('')
  const [popup,setPopup] = useState<MenuState>()
  const [tabs,setTabs] = useState<Tab[]>(cache.tabs || [{id:0}])
  const [active,setActive] = useState<number>(cache.active || 0)
  const [selection,setCurrentSelection] = useState<Selection>(cache.selections?.[active] || {ids:[],source:''})
  const pendingTarget = useRef<Target>()
  const [tool,setTool] = useState<Tool>()
  function setSelection(next:Selection) {
    save({selections:{...cache.selections,[active]:next}})
    setCurrentSelection(next)
  }
  const [left,setLeft] = useState(cache.showLeft!==false)
  const [right,setRight] = useState(cache.showRight!==false)
  const request = useRef(0)
  const tab = tabs.find(t=>t.id===active) || tabs[0]
  const fail = (err:unknown) => setProblem(describe(err))
  function switchTab(list:Tab[],id:number) {
    setTabs(list)
    setActive(id)
    setProblem('')
    const selections = {...cache.selections}
    for (const key of Object.keys(selections)) {
      if (!list.some(t=>t.id===Number(key))) delete selections[key]
    }
    setCurrentSelection(selections[id] || {ids:[],source:''})
    const histories = {...cache.histories}
    for (const key of Object.keys(histories)) if(!list.some(t=>t.id===Number(key))) delete histories[key]
    const queries={...cache.queries}
    for(const key of Object.keys(queries)) if(!list.some(t=>t.id===parseInt(key,10))) delete queries[key]
    save({tabs:list,active:id,selections,histories,queries})
  }
  function open(target:Partial<Tab>) {
    const next={...target,id:Date.now()}
    switchTab([...(cache.tabs || [{id:0}]),next],next.id)
    if (target.tree || target.pair) { setRight(true);save({showRight:true}) }
  }
  async function refresh(target?:Target, forceHistory=false) {
    if(target) pendingTarget.current=target
    const seq=++request.current
    try {
      const next=await call<Workspace>('workspace')
      if(seq!==request.current)return
      if(cache.repo!==next.repo) {
        const sessions={...cache.sessions}
        const {tabs,active,queries,selections,histories}=cache
        if(cache.repo) sessions[cache.repo]={tabs,active,queries,selections,histories}
        const restored=sessions[next.repo] || {}
        delete sessions[next.repo]
        setTool(undefined)
        setPopup(undefined)
        save({repo:next.repo,sessions,queries:restored.queries||{},selections:restored.selections||{},histories:restored.histories||{}})
        switchTab(restored.tabs||[{id:0}],restored.active||0)
      }
      setStartupError('')
      setWorkspace(next)
      setEpoch(n=>n+1)
      // File saves update live worktree comparisons, not the commit graph.
      const key = JSON.stringify([next.repo,next.head,next.branch,next.refs.map(ref=>[ref.fullName,ref.hash])])
      if (forceHistory || key !== historyKey.current) {
        historyKey.current = key
        setHistoryEpoch(n=>n+1)
      }
      if(pendingTarget.current && next.repo===pendingTarget.current.repo) {
        const {tool,repo,...targetTab}=pendingTarget.current
        setTool(tool)
        if(!tool)open(targetTab)
      }
      pendingTarget.current=undefined
    }catch(e){if(seq===request.current){setWorkspace(undefined);setStartupError(describe(e))}}
  }
  useEffect(()=>{
    const onTarget=(event:MessageEvent)=>{
      if(event.data.event==='target')void refresh(event.data.target)
      if(event.data.event==='panelTheme' && event.data.log)setPreferences(event.data.log)
    }
    const close=()=>setPopup(undefined)
    const keyboard=(e:KeyboardEvent)=>{
      if(e.key==='Escape')close()
      if((e.metaKey||e.ctrlKey)&&e.key==='l'){
        e.preventDefault()
        document.querySelector<HTMLInputElement>('input[data-log-search]')?.focus()
      }
    }
    window.addEventListener('message',onTarget)
    window.addEventListener('click',close)
    window.addEventListener('blur',close)
    window.addEventListener('keydown',keyboard)
    const unsubscribe=onRefresh(()=>void refresh())
    void refresh()
    void call('ready')
    return ()=>{
      unsubscribe()
      window.removeEventListener('message',onTarget)
      window.removeEventListener('click',close)
      window.removeEventListener('blur',close)
      window.removeEventListener('keydown',keyboard)
    }
  },[])
  useEffect(()=>{
    const selected=document.querySelector('.tabs .selected')
    selected?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[active])
  const menu:ShowMenu=(event,items)=>setPopup(placement(event,items))
  if(!ws) return <div className="empty">
    <FolderGit2/>{startupError || t('正在读取仓库…', 'Loading repository…')}
    {startupError && <button onClick={()=>call('refresh').catch(e=>setStartupError(describe(e)))}>{t('刷新', 'Refresh')}</button>}
  </div>
  const repo=ws.repo
  const current=ws.branch || shortRev(ws.head)
  async function operation(method:string,params:object) {
    if (busy) return
    setBusy(true)
    setProblem('')
    try { await call(method,{repo,head:ws!.head,branch:ws!.branch,...params}) }
    catch(e) { fail(e) }
    finally { setBusy(false);void refresh() }
  }
  const branch=(action:string, ref?:Ref)=>operation('branch',{action,ref:ref?.fullName,hash:ref?.hash})
  function changePair(pair:VersionPair,inspect=false) {
    setRight(true);save({showRight:true})
    if(pair.base.hash!==tab.pair?.base.hash||pair.target.hash!==tab.pair?.target.hash)setSelection({ids:[],source:''})
    switchTab(tabs.map(t=>t.id===active?{...t,pair,inspect}:t),active)
  }
  const actions:Actions = { workspace:ws, branch, open, fail, menu, tool:setTool, pick:ids=>operation('cherryPick',{ids}),
    undo:()=>operation('undoCommit',{}),revert:(hash,paths)=>operation('revertCommit',{hash,paths}),
    pin:async point=>{
      try{
        const pinned=await call<VersionPoint|undefined>('pinVersion',{repo,point})
        setWorkspace(prev=>prev?.repo===repo?{...prev,pinned}:prev)
      }catch(e){fail(e)}
    },
    pair:async(input,replace)=>{
      try{
        setProblem('')
        const pair=await call<VersionPair|undefined>('comparePair',{repo,pair:input})
        if(!pair||cache.repo!==repo)return
        if(replace && cache.active===active && cache.tabs?.some((t:Tab)=>t.id===active))changePair(pair)
        else open({pair})
      }catch(e){fail(e)}
    }
  }
  const props = {actions,tab,selection,select:setSelection,epoch:historyEpoch,preferences}
  const tree=tab.tree
  function filter(ref?:string) {
    if(tab.pair || tab.compare || tab.tree || tab.path) { open({ref});return }
    if(tab.ref===ref) return
    setSelection({ids:[],source:''})
    switchTab(tabs.map(t=>t.id===tab.id?{...t,ref}:t),tab.id)
  }
  const style={'--left':cache.left,'--right':cache.right,'--top':cache.top} as React.CSSProperties
  const closeTool=()=>{setTool(undefined);void refresh()}
  return <main className="workbench" style={style}>
    {tool?.kind==='worktrees' && <Worktrees repo={repo} epoch={epoch} start={tool.start} onClose={closeTool}/>}
    {tool?.kind==='rewrite' && <Rewrite repo={repo} request={tool.request} key={JSON.stringify(tool.request)} onClose={closeTool}
      paused={!!ws.operation} stale={ws.head!==tool.request.head||ws.branch!==tool.request.branch}/>}
    <div className="log-base" hidden={!!tool}>
    <div className="toolbar">
      {!tab.path && <button title={t('显示或隐藏分支', 'Toggle Branches')} aria-pressed={left} onClick={()=>{setLeft(!left);save({showLeft:!left})}}><PanelLeft/></button>}
      <button title={repo+t(' · 切换仓库', ' · Switch Repository')} className="repo" onClick={()=>call('pickRepo').catch(fail)}><FolderGit2/><span className="clip">{basename(repo)}</span><ChevronDown/></button>
      <button title={t('当前分支 · 分支操作', 'Current Branch · Branch Actions')} className="head-ref" onClick={()=>call('branches').catch(fail)}><BranchIcon/><span className="clip">{current}</span><ChevronDown/></button>
      <div className="tabs">
        {tabs.map(tabItem=><div className={'tab '+(tabItem.id===tab.id?'selected':'')} key={tabItem.id}>
          <button title={tabItem.pair?tabItem.pair.base.name+' · '+shortRev(tabItem.pair.base.hash)+' → '+tabItem.pair.target.name+' · '+shortRev(tabItem.pair.target.hash):tabItem.path||tabName(tabItem)} onClick={()=>{if(tabItem.id!==tab.id)switchTab(tabs,tabItem.id)}}>
            {tabItem.pair||tabItem.compare||tabItem.tree?<GitCompare/>:tabItem.path?<BookOpen/>:<GitCommitHorizontal/>}<span className="clip">{tabName(tabItem)}</span>
          </button>
          {tabs.length>1 && <button title={t('关闭标签', 'Close Tab')} onClick={()=>{
            const next=tabs.filter(item=>item.id!==tabItem.id)
            switchTab(next,tabItem.id===tab.id?next[Math.max(0,tabs.indexOf(tabItem)-1)].id:tab.id)
          }}><X/></button>}
        </div>)}
      </div>
      <button title={t('新建日志标签', 'New Log Tab')} onClick={()=>open({})}><Plus/></button>
      <div className="grow"/>
      <CompareTools actions={actions} quick={()=>call('compare').catch(fail)}/>
      <button title={t('工作树管理', 'Manage Worktrees')} onClick={()=>setTool({kind:'worktrees'})}><FolderTree/></button>
      <span aria-hidden className="tool-divider optional"/>
      <button className="optional" title={t('提取所有远程更新', 'Fetch All Remotes')} disabled={busy} onClick={()=>branch('fetch')}><CloudDownload/></button>
      <button className="optional" title={t('更新当前分支…', 'Update Current Branch…')} disabled={busy} onClick={()=>branch('pull')}><ArrowDown/></button>
      <button className="optional" title={t('推送当前分支', 'Push Current Branch')} disabled={busy} onClick={()=>branch('push')}><Upload/></button>
      <span aria-hidden className="tool-divider optional"/>
      <button title={t('打开提交面板', 'Open Commit Panel')} onClick={()=>call('showCommit').catch(fail)}><GitCommitHorizontal/><span className="large">{t('提交', 'Commit')}</span></button>
      <button title={t('刷新', 'Refresh')} onClick={()=>{setProblem('');void refresh(undefined,true)}}>{busy?<LoaderCircle className="spin"/>:<RefreshCw/>}</button>
      {!tab.path && <button title={t('显示或隐藏提交详情', 'Toggle Commit Details')} disabled={!!tree} aria-pressed={right} onClick={()=>{setRight(!right);save({showRight:!right})}}><PanelRight/></button>}
      <button title={t('更多 Git 操作', 'More Git Actions')} onClick={e=>menu(e,[
        action(t('切换仓库…', 'Switch Repository…'),()=>call('pickRepo'),FolderGit2),
        action(t('返回上一分支', 'Switch to Previous Branch'),()=>branch('previous'),ArrowLeft),
        action(t('更新当前分支…', 'Update Current Branch…'),()=>branch('pull'),ArrowDown),
        action(t('推送当前分支…', 'Push Current Branch…'),()=>branch('push'),Upload),
        action(t('提取多个仓库…', 'Fetch Multiple Repositories…'),()=>call('fetchRepos'),CloudDownload),
        ...(ws.branch&&ws.head?[action(t('撤销最近提交并保留修改…', 'Undo Last Commit and Keep Changes…'),actions.undo,Undo2,{separator:true})]:[]),
        action(t('历史操作备份…', 'History Backups…'),()=>call('backups'),History,{separator:true}),
        action(t('GitKite 快捷键…', 'GitKite Keyboard Shortcuts…'),()=>call('shortcuts'),Keyboard)
      ])}><Ellipsis/></button>
    </div>
    {problem && <div className="notice" role="alert"><span className="grow">{problem}</span><button title={t('关闭', 'Close')} onClick={()=>setProblem('')}><X/></button></div>}
    {(ws.operation || !!ws.conflicts.length) && <div className="operation">
      {ws.operation==='cherry-pick'?<Cherry aria-hidden/>:<GitPullRequest/>}
      {ws.operation && t('{0}进行中 · ', '{0} in progress · ', {merge:t('合并', 'Merge'),'cherry-pick':t('优选', 'Cherry-Pick'),rebase:t('变基', 'Rebase'),revert:t('还原', 'Revert')}[ws.operation])}
      {t('{0} 个冲突', ws.conflicts.length===1?'1 conflict':'{0} conflicts', ws.conflicts.length)}
      {!!ws.conflicts.length && <button onClick={()=>call('resolveConflict',{repo}).catch(fail)}>{t('解决冲突…', 'Resolve Conflicts…')}</button>}
      <button onClick={()=>call('scm').catch(fail)}>{t('源代码管理', 'Source Control')}</button>
      {ws.pausedForEdit && <button title={t('在源代码管理中暂存改动，然后修正当前提交', 'Stage changes in Source Control, then amend the current commit')} disabled={busy} onClick={()=>operation('amendPaused',{})}>{t('修正暂停的提交…', 'Amend Paused Commit…')}</button>}
      {ws.operation && <>
        <button disabled={busy||ws.conflicts.length>0} onClick={()=>operation('finish',{operation:ws.operation,abort:false})}>{t('继续', 'Continue')}</button>
        {ws.operation==='rebase' && !!ws.conflicts.length && <button disabled={busy} onClick={()=>operation('finish',{operation:ws.operation,skip:true})}>{t('跳过…', 'Skip…')}</button>}
        <button disabled={busy} onClick={()=>operation('finish',{operation:ws.operation,abort:true})}>{t('中止', 'Abort')}</button>
      </>}
    </div>}
    {tab.pair&&<PairBar pair={tab.pair} actions={actions} update={changePair} inspect={!!tab.inspect} toggle={()=>changePair(tab.pair!,!tab.inspect)}/>}
    {tab.path ? <FileHistory key={repo+tab.id} repo={repo} filename={tab.path} refName={tab.ref||'HEAD'} epoch={epoch} lines={tab.lines}
      selected={selection.ids[0]} select={hash=>setSelection({source:'history'+tab.id,ids:[hash]})}
      jump={hash=>{setRight(true);save({showRight:true});open({ref:hash})}}
      settings={cache.histories?.[tab.id] || {}} save={prefs=>save({histories:{...cache.histories,[tab.id]:prefs}})} fail={fail}/>
    : <div className={'panels '+(tree?'tree-only':'')}>
      {left && <BranchList key={repo} actions={actions} filter={filter} tab={tab}
        settings={cache.branchSettings?.[repo] || (cache.stars?.[repo]?{favorites:cache.stars[repo]}:undefined)}
        remember={value=>save({branchSettings:{...cache.branchSettings,[repo]:value}})}><Resize side="left"/></BranchList>}
      {!tree && <div className={'center '+(tab.compare||tab.pair?'duo':'')} key={repo+tab.id+(tab.pair?.base.hash||'')+(tab.pair?.target.hash||'')}>
        {tab.compare||tab.pair ? <><CommitList {...props} direction="incoming"/><CommitList {...props} direction="outgoing"/></>:<CommitList {...props}/>}
      </div>}
      {(right||tree) && <Inspector pair={tab.inspect?undefined:tab.pair} key={repo+(tab.pair&&!tab.inspect?JSON.stringify(tab.pair):selection.ids.join()+tree+selection.range)} actions={actions} selection={selection} tree={tree} epoch={tree ? epoch : historyEpoch}
        resetRange={()=>setSelection({...selection,range:!selection.range})}/>}
    </div>}
    </div>
    {popup && <Popup state={popup} fail={fail} close={()=>setPopup(undefined)}/>}
  </main>
}
createRoot(document.getElementById('root')!).render(
  <BranchIconProvider><FileIconProvider><Log/></FileIconProvider></BranchIconProvider>
)
