import { t } from '../src/i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowUp, ChevronsLeftRight, Copy, FileDiff, Files, GitGraph,
  List, Maximize2, PanelLeftClose, PanelLeftOpen, Search, X
} from 'lucide-react'
import type { Details, FilePreview, RevisionFile } from '../src/types'
import type { LinePage, LineRange } from '../src/lineHistory'
import { call } from './client'
import { FileIcon } from './fileIcon'
import { patchRows, type Line } from './patch'
import './fileHistory.css'

type HistoryProps = {
  repo:string, filename:string, refName:string, epoch:number, selected?:string, lines?:LineRange
  select:(hash:string)=>void, jump:(hash:string)=>void, fail:(err:unknown)=>void
  settings:HistorySettings, save:(props:HistorySettings)=>void
}
export type HistorySettings = {
  filter?:string, showFiles?:boolean, collapsed?:boolean, unified?:boolean, limit?:number, width?:number
}
const basename = (file:string) => file.split('/').at(-1)
const short = (rev:string) => rev.slice(0,8) || t('空', 'Empty')
const time = (ms:number) => new Date(ms).toLocaleString('sv-SE').slice(0,16)
const error = (e:unknown) => e instanceof Error ? e.message : String(e)

function Cell({line,other,unified}:{line?:Line, other?:Line, unified:boolean}) {
  const code = unified ? line || other : line
  return <div className={'source-line ' + (code?.kind || 'blank')}>
    <span className="gutter">{line?.number}</span>
    {unified && <span className="gutter">{other?.number}</span>}
    <span className="sign">{code?.kind==='add'?'+':code?.kind==='remove'?'−':' '}</span>
    <span>{code?.text}</span>
  </div>
}

function CodePreview({repo,file,unified,toggle,fail,selection}:{
  repo:string,file:RevisionFile,unified:boolean,toggle:()=>void,fail:HistoryProps['fail'],selection?:FilePreview
}) {
  const [whole,setWhole] = useState<FilePreview>()
  const [filtered,setFiltered] = useState(true)
  const partial = !!selection && filtered
  const preview = partial ? selection : whole
  const [index,setIndex] = useState(-1)
  const panes = useRef<HTMLDivElement>(null)
  const {rows,added,removed} = useMemo(()=>patchRows(preview?.patch || '', unified),[preview,unified])
  const hasChanges = useMemo(()=>rows.flatMap((row,i)=>row.header?.startsWith('@@') ? [i] : []),[rows])
  useEffect(()=>{
    if (partial || whole) return
    let live = true
    const timer = setTimeout(()=>{
      call<FilePreview>('filePreview',{repo,file}).then(result=>{if (live) setWhole(result)})
        .catch(e=>{if (live) setWhole({patch:'',note:error(e)})})
    },45)
    return ()=>{ live=false;clearTimeout(timer) }
  },[repo,file.path,file.before,file.after,file.oldPath,partial,whole])
  const open = ()=>call('diff',{repo,file,pin:true,preserveFocus:false}).catch(fail)
  function goto(dir:number) {
    const count = hasChanges.length
    if (!count) return
    const next = (index<0 ? dir===1 ? 0 : count-1 : (index+dir+count)%count)
    setIndex(next)
    const target = panes.current?.querySelector<HTMLElement>('.patch-side .source-row[data-i="'+hasChanges[next]+'"]')
    if (target) target.parentElement!.scrollTop = target.offsetTop
  }
  function side(which:'left'|'right') {
    return <div className="patch-side" key={which} tabIndex={0}
      aria-label={unified?t('统一差异', 'Unified Diff'):which==='left'?t('修改前', 'Before'):t('修改后', 'After')}
      onDoubleClick={open}
      onScroll={e=>{
        if (unified) return
        const el=e.currentTarget
        const sibling=(el.nextElementSibling || el.previousElementSibling) as HTMLElement|null
        if (sibling && sibling.scrollTop!==el.scrollTop) sibling.scrollTop=el.scrollTop
      }}>
      {rows.map((row,i)=><div key={i} className="source-row" data-i={i}>
        {row.header ? <div className={'chunk-title '+(hasChanges[index]===i?'highlight':'')}>{row.header}</div>
          : <Cell line={row[which]} other={row.right} unified={unified}/>}
      </div>)}
    </div>
  }
  const path = (file.oldPath?file.oldPath+' → ':'')+file.path
  return <div className="code-preview">
    <div className="bar">
      <span title={path} className="clip grow path"><bdi dir="ltr">{path}</bdi></span>
      {selection && <button title={partial?t('显示整个文件的改动', 'Show changes in the entire file'):t('仅显示选区改动', 'Show changes in the selection only')} aria-pressed={partial}
        onClick={()=>{setFiltered(!filtered);setIndex(-1)}}>{t('仅选区', 'Selection Only')}</button>}
      {!!(added || removed) && <span className="stats"><span>+{added}</span> <span>−{removed}</span></span>}
      <button title={t('上一个差异', 'Previous Change')} disabled={!hasChanges.length} onClick={()=>goto(-1)}><ArrowUp/></button>
      <button title={t('下一个差异', 'Next Change')} disabled={!hasChanges.length} onClick={()=>goto(1)}><ArrowDown/></button>
      <button title={unified?t('并排显示', 'Show Side by Side'):t('统一显示', 'Show Unified Diff')} onClick={toggle}>{unified?<ChevronsLeftRight/>:<List/>}</button>
      <button title={t('在编辑器中打开完整差异', 'Open Full Diff in Editor')} onClick={open}><Maximize2/></button>
    </div>
    <div className="before-after">
      <span>{short(file.before)} · {t('修改前', 'Before')}</span><span>{short(file.after)} · {t('修改后', 'After')}</span>
    </div>
    {!preview ? <p className="muted">{t('正在读取差异…', 'Loading diff…')}</p> : preview.note ?
      <div className="empty">{preview.note}<button onClick={open}>{t('打开差异', 'Open Diff')}</button></div> :
      <div className="patch-panes" ref={panes}>
        {side('left')}{!unified && side('right')}
      </div>}
  </div>
}

export function FileHistory({repo,filename,refName,epoch,selected,select,jump,fail,settings,save,lines}:HistoryProps) {
  const [prefs,setPrefs] = useState(settings)
  const [page,setPage] = useState<LinePage>()
  const [problem,setProblem] = useState('')
  const [busy,setBusy] = useState(false)
  const [details,setDetails] = useState<Details>()
  const [related,setRelated] = useState<{hash:string,file:RevisionFile}>()
  const [narrow,setNarrow] = useState(false)
  const [width,setWidth] = useState(settings.width || 0)
  const root = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const query = prefs.filter || ''
  const count = prefs.limit || 100
  const update = (change:HistorySettings)=>{
    const next = {...prefs,...change}
    setPrefs(next)
    save(next)
  }
  useEffect(()=>{
    const container=root.current!
    const observer = new ResizeObserver(()=>setNarrow(container.clientWidth<810))
    observer.observe(container)
    setNarrow(container.clientWidth<810)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    let live=true
    setBusy(true)
    setProblem('')
    void call<LinePage>('fileHistory',{repo,path:filename,ref:refName,count,lines}).then(value=>{
      if (live) setPage(value)
    }).catch(e=>{if(live){setPage(undefined);setProblem(error(e))}}).finally(()=>{if(live)setBusy(false)})
    return ()=>{live=false}
  },[repo,filename,refName,epoch,count,lines?.start,lines?.end])
  const data = useMemo(()=> (page?.commits || []).filter(item=>
    [item.subject,item.author,item.hash,item.file.path].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  ),[query,page])
  const index = Math.max(0,data.findIndex(c=>c.hash===selected))
  const current = data[index]
  const hash = current?.hash
  const file = hash && related?.hash===hash && prefs.showFiles ? related.file : current?.file
  const selection = lines && current?.patch!==undefined && file?.path===current.file.path ?
    {patch:current.patch,note:current.note} : undefined
  useEffect(()=>{
    if (hash && hash!==selected) select(hash)
    rows.current?.querySelector('.active')?.scrollIntoView({block:'nearest'})
  },[hash,selected,prefs.collapsed])
  useEffect(()=>{
    let live=true
    setDetails(undefined)
    if(!hash || !prefs.showFiles) return
    const timer=setTimeout(()=>call<Details>('details',{repo,ids:[hash]}).then(result=>{
      if(live)setDetails(result)
    }).catch(e=>{if(live)fail(e)}),60)
    return ()=>{live=false;clearTimeout(timer)}
  },[hash,repo,prefs.showFiles])
  function focusRow(i:number) {
    if (!data[i]) return
    select(data[i].hash)
    setRelated(undefined)
  }
  function fullDiff() {
    if (file) void call('diff',{repo,file,pin:true,preserveFocus:false}).catch(fail)
  }
  const unified = prefs.unified ?? narrow
  const detailsReady = hash && details?.items[0]?.hash===hash
  return <section className={'file-history'+(prefs.collapsed?' collapsed':'')} ref={root}>
    <div className="bar file-history-title">
      <button title={prefs.collapsed?t('展开历史', 'Expand History'):t('收起历史', 'Collapse History')} onClick={()=>update({collapsed:!prefs.collapsed})}>
        {prefs.collapsed?<PanelLeftOpen/>:<PanelLeftClose/>}
      </button>
      <FileIcon path={filename}/>
      <strong title={filename} className="clip path"><bdi dir="ltr">{filename}</bdi></strong>
      {lines && <code title={t('历史版本中的行号', 'Line numbers in this revision')}>L{lines.start}{lines.end!==lines.start?'–'+lines.end:''}</code>}
      <small className="clip" title={refName}>{lines?short(refName):refName.replace(/^refs\/(heads|remotes|tags)\//,'').slice(0,38)}</small>
      <div className="grow"/>
      <button title={t('显示所有受影响的文件', 'Show All Affected Files')} aria-pressed={!!prefs.showFiles}
        disabled={!current} onClick={()=>{update({showFiles:!prefs.showFiles});setRelated(undefined)}}>
        <Files/><span>{t('关联文件', 'Related Files')}</span>{detailsReady && <small>{details?.files.length}</small>}
      </button>
      <button title={t('在 Git 日志中显示', 'Show in Git Log')} disabled={!hash} onClick={()=>hash && jump(hash)}><GitGraph/><span>{t('跳转日志', 'Go to Log')}</span></button>
      <button title={t('打开此版本的文件', 'Open File at This Revision')} disabled={!file?.after} onClick={()=>file && call('version',{repo,path:file.path,hash:file.after}).catch(fail)}><FileDiff/></button>
      <button title={t('复制提交哈希', 'Copy Commit Hash')} disabled={!hash} onClick={()=>call('copy',{text:hash}).catch(fail)}><Copy/></button>
    </div>
    <div className="file-history-body">
      {!prefs.collapsed && <aside className="timeline" style={{width:width || undefined}}>
        <div className="bar">
          <div className="field grow"><Search/>
            <input data-log-search value={query} aria-label={t('搜索文件历史', 'Search file history')} placeholder={t('搜索作者、提交或哈希', 'Author, commit, or hash')}
              onChange={e=>update({filter:e.target.value})}
              onKeyDown={e=>{if(e.key==='Escape')update({filter:''})}}/>
            {query && <button title={t('清空搜索', 'Clear Search')} onClick={()=>update({filter:''})}><X/></button>}
          </div>
        </div>
        <div className="scroll grow timeline-rows" ref={rows} tabIndex={0} role="listbox" aria-label={lines?t('选区历史', 'Selection History'):t('文件历史', 'File History')}
          onKeyDown={e=>{
            if (e.key==='Enter') {e.preventDefault();fullDiff()}
            if(e.key==='ArrowUp'||e.key==='ArrowDown'){
              e.preventDefault()
              focusRow(index+(e.key==='ArrowUp'?-1:1))
            }
          }}>
          {data.map((rev,i)=><div key={rev.hash} role="option" aria-selected={i===index}
            title={rev.subject+'\n'+rev.file.path+'\n'+rev.hash}
            className={'revision'+(i===index?' active':'')} onClick={()=>focusRow(i)} onDoubleClick={fullDiff}>
            <div className="clip">{rev.subject || t('(无提交说明)', '(No commit message)')}</div>
            <div className="revision-meta"><time>{time(rev.date).slice(2)}</time>
              <small className="clip grow">{rev.author}</small><code>{short(rev.hash)}</code>
            </div>
          </div>)}
          {!data.length && <p className={problem?'error':'muted'}>{problem || (busy?t('正在读取历史…', 'Loading history…'):t('没有符合条件的历史记录', 'No matching history'))}</p>}
          {page?.more && count<5000 && <button className="load" disabled={busy} onClick={()=>update({limit:count+100})}>
            {busy?t('正在加载…', 'Loading…'):t('加载更多历史', 'Load More History')}</button>}
        </div>
        <div className="sash left" role="separator" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e=>{
            if(!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const box=root.current!.getBoundingClientRect()
            setWidth(Math.max(160,Math.min(box.width*.56,e.clientX-box.left)))
          }} onPointerUp={()=>update({width})}/>
      </aside>}
      {file && <CodePreview repo={repo} key={[hash,file.path,file.before,file.after].join('|')} file={file}
        selection={selection} unified={unified} toggle={()=>update({unified:!unified})} fail={fail}/>}
      {prefs.collapsed && !file && <div className="empty">{problem || (busy?t('正在读取历史…', 'Loading history…'):t('没有符合条件的历史记录', 'No matching history'))}</div>}
      {prefs.showFiles && hash && <aside className="related">
        <div className="bar"><Files/>{t('受影响的文件', 'Affected Files')}<div className="grow"/>
          <button title={t('收起关联文件', 'Hide Related Files')} onClick={()=>update({showFiles:false})}><X/></button></div>
        <div className="scroll">
          {!detailsReady ? <p className="muted">{t('正在读取…', 'Loading…')}</p> : details?.files.map((f,i)=>
            <button key={i} className={'file status-'+f.status+(f.path===file?.path?' active':'')} title={f.path}
              onClick={()=>setRelated({hash,file:f})}
              onDoubleClick={()=>call('diff',{repo,file:f,pin:true,preserveFocus:false}).catch(fail)}>
              <FileIcon path={f.path}/><span className="clip">{basename(f.path)}</span>
              <small className="clip">{f.path.split('/').slice(0,-1).join('/')}</small><span className="status">{f.status}</span>
            </button>)}
        </div>
      </aside>}
    </div>
  </section>
}
