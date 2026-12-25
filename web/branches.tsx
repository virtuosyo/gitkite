import { t } from '../src/i18n'
import {BranchIcon, branchChoices, useBranchStyle} from './branchIcon'
import {useEffect,useMemo,useRef,useState,type ReactNode,type CSSProperties,type KeyboardEvent} from 'react'
import {ArrowDown,ArrowUp,ArrowUpDown,Check,ChevronDown,ChevronRight,ChevronsDownUp,ChevronsUpDown,CircleDot,Cloud,
  Copy,Ellipsis,FileDiff,Folder,FolderGit2,FolderOpen,FolderTree,GitCommitHorizontal,GitCompare,GitFork,GitMerge,
  GitPullRequest,History,List,LocateFixed,PanelTopOpen,Pencil,Plus,Search,Settings2,Star,Tag,Tags,Trash2,Undo2,X} from 'lucide-react'
import type {BranchPrefs,Ref} from '../src/types'
import type {Actions,Tab} from './log'
import {action} from './menu'
import {pinMenu} from './compare'
import {ArrowLeft,PackageOpen} from 'lucide-react'
import {branchTree} from './refTree'
import {call} from './client'
import './branches.css'

const initial:BranchPrefs={favorites:[],collapsed:['remote','tag'],groupBy:'directory',sort:'recent'}
const toggle=(items:string[],key:string)=>items.includes(key)?items.filter(v=>v!==key):[...items,key]
export function BranchList({actions,tab,filter,settings,remember,children}:{
  actions:Actions,tab:Tab,filter:(name?:string)=>void,settings?:Partial<BranchPrefs>,remember:(prefs:BranchPrefs)=>void,children:ReactNode
}) {
  const {workspace:ws,branch,open,menu}=actions
  const [prefs,setPrefs]=useState<BranchPrefs>(()=>({...initial,...ws.branchPrefs,...settings}))
  const [text,setText]=useState('')
  const [only,setOnly]=useState(false)
  const [locate,setLocate]=useState(0)
  const input=useRef<HTMLInputElement>(null)
  const tree=useRef<HTMLDivElement>(null)
  const peek=useRef<HTMLElement[]>([])
  const [tip,setTip]=useState<{ref:Ref,top:number,left:number}>()
  const delay=useRef<number>()
  const current='refs/heads/'+ws.branch
  const active=tab.pair?(tab.pair.target.ref||tab.pair.target.hash):tab.compare || tab.tree || tab.ref
  const query=text.trim()
  const {items,matches,directories}=useMemo(()=>branchTree(ws.refs,current,prefs,query,only),[ws.refs,current,prefs,query,only])
  const stars=useMemo(()=>new Set(prefs.favorites),[prefs.favorites])
  const update=(patch:Partial<BranchPrefs>)=>{
    const value={...prefs,...patch}
    setPrefs(value)
    remember(value)
    void call('saveBranchPrefs',{repo:ws.repo,prefs:value}).catch(actions.fail)
  }
  const star=(name:string)=>update({favorites:toggle(prefs.favorites,name)})
  const clearPeek=()=>{
    window.clearTimeout(delay.current)
    setTip(undefined)
    peek.current.forEach(el=>el.classList.remove('ref-peek'))
    peek.current=[]
  }
  useEffect(()=>()=>{window.clearTimeout(delay.current);peek.current.forEach(el=>el.classList.remove('ref-peek'))},[])
  function preview(ref:Ref,el:HTMLElement) {
    clearPeek()
    const panels=el.closest('.panels')
    if(panels && /^[a-f0-9]{40,64}$/.test(ref.hash)) {
      peek.current=Array.from(panels.querySelectorAll<HTMLElement>('[data-commit="'+ref.hash+'"]'))
      peek.current.forEach(n=>n.classList.add('ref-peek'))
    }
    delay.current=window.setTimeout(()=>{
      if(!el.isConnected||!el.matches(':hover')||document.querySelector('[role=menu]'))return
      const box=el.getBoundingClientRect()
      setTip({ref,top:Math.max(6,Math.min(innerHeight-112,box.top-6)),left:Math.min(box.right+4,innerWidth-268)})
    },480)
  }
  function reveal() {
    clearPeek()
    setText('')
    setOnly(false)
    if(prefs.collapsed.includes('local'))update({collapsed:prefs.collapsed.filter(id=>id!=='local')})
    setLocate(n=>n+1)
  }
  useEffect(()=>{
    if(!locate)return
    const el=tree.current?.querySelector<HTMLButtonElement>('.current .refname')
    el?.focus({preventScroll:true})
    el?.scrollIntoView({block:'nearest'})
  },[locate])
  function options(ref:Ref) {
    const here=ref.fullName===current
    const compare=t('与 {0} 比较', 'Compare with {0}', ws.branch||'HEAD')
    return [
      action(t('在新标签中查看', 'Open in New Tab'),()=>open({ref:ref.fullName}),PanelTopOpen),
      ...(here?[action(t('返回上一分支', 'Switch to Previous Branch'),()=>branch('previous'),ArrowLeft)]:[]),
      ...(!here?[action(t('签出 {0}', 'Check Out {0}', ref.name),()=>branch('checkout',ref),Check),
        action(t('智能签出…', 'Smart Checkout…'),()=>branch('smartCheckout',ref),PackageOpen),
        action(compare,()=>open({compare:ref.fullName}),GitCompare)]:[]),
      action(t('显示与工作树的差异', 'Compare with Working Tree'),()=>open({tree:ref.fullName}),FileDiff),
      ...pinMenu(actions,{ref:ref.fullName,hash:ref.hash,name:ref.name}),
      action(t('从此处新建分支…', 'New Branch from Here…'),()=>branch('create',ref),BranchIcon,{separator:true}),
      action(t('从此处新建工作树…', 'New Worktree from Here…'),()=>actions.tool({kind:'worktrees',start:{ref:ref.fullName,hash:ref.hash}}),FolderTree),
      ...(!here && ws.branch && ref.kind!=='tag' ? [action(t('将 {0} 变基到 {1}…', 'Rebase {0} onto {1}…', ws.branch, ref.name),()=>branch('onto',ref),GitPullRequest)] : []),
      ...(!here && ws.branch ? [action(t('将 {0} 合并到 {1}…', 'Merge {0} into {1}…', ref.name, ws.branch),()=>branch('merge',ref),GitMerge)] : []),
      action(stars.has(ref.fullName)?t('取消收藏', 'Remove from Favorites'):ref.kind==='tag'?t('收藏标签', 'Add Tag to Favorites'):t('收藏分支', 'Add Branch to Favorites'),()=>star(ref.fullName),Star,{separator:true}),
      action(t('复制名称', 'Copy Name'),()=>call('copy',{text:ref.name}),Copy),
      ...(ref.kind==='local'?[action(t('重命名…', 'Rename…'),()=>branch('rename',ref),Pencil)]:[]),
      ...(ref.kind==='local'&&!here?[action(t('删除本地分支…', 'Delete Local Branch…'),()=>branch('delete',ref),Trash2,{danger:true})]:[])
    ]
  }
  const branchStyle=useBranchStyle()
  const views=(anchor:HTMLButtonElement)=>[
    action(t('按目录分组', 'Group by Directory'),()=>update({groupBy:'directory'}),FolderTree,{checked:prefs.groupBy==='directory'}),
    action(t('按目录与下划线前缀分组', 'Group by Directory and _ Prefix'),()=>update({groupBy:'prefix'}),FolderGit2,{checked:prefs.groupBy==='prefix'}),
    action(t('平铺显示', 'Flat List'),()=>update({groupBy:'flat'}),List,{checked:prefs.groupBy==='flat'}),
    action(t('分支图标…', 'Branch Icon…'),()=>menu(anchor,branchChoices.map(({id,label,Icon})=>
      action(label,()=>call('setBranchIcon',{icon:id}),Icon,{checked:branchStyle===id})
    )),BranchIcon,{separator:true}),
    action(t('按最近提交排序', 'Sort by Latest Commit'),()=>update({sort:'recent'}),History,{checked:prefs.sort==='recent',separator:true}),
    action(t('按名称排序', 'Sort by Name'),()=>update({sort:'name'}),ArrowUpDown,{checked:prefs.sort==='name'}),
    action(t('仅看收藏', 'Favorites Only'),()=>setOnly(!only),Star,{checked:only,separator:true}),
    action(t('全部展开', 'Expand All'),()=>{setOnly(false);setText('');update({collapsed:[]})},ChevronsUpDown),
    action(t('全部收起', 'Collapse All'),()=>{setOnly(false);setText('');update({collapsed:directories})},ChevronsDownUp),
    ...(ws.branch?[action(t('定位当前分支', 'Reveal Current Branch'),reveal,LocateFixed)]:[]),
    action(t('从当前分支新建分支…', 'New Branch from Current Branch…'),()=>branch('create'),Plus)
  ]
  const nodes=()=>Array.from(tree.current!.querySelectorAll<HTMLButtonElement>('[data-node]'))
  function keyboard(e:KeyboardEvent<HTMLDivElement>) {
    const node=e.target as HTMLButtonElement
    if(e.key==='Escape') {setText('');input.current?.focus();return}
    if(!node.hasAttribute('data-node'))return
    const all=nodes(), index=all.indexOf(node)
    const children=node.getAttribute('aria-expanded')
    let next:HTMLButtonElement|undefined
    if(e.key==='ArrowDown')next=all[index+1]
    else if(e.key==='ArrowUp')next=all[index-1]
    else if(e.key==='Home')next=all[0]
    else if(e.key==='End')next=all[all.length-1]
    else if(e.key==='ArrowRight'){
      if(children==='false')node.click()
      else if(children==='true')next=all[index+1]
    }else if(e.key==='ArrowLeft'){
      if(children==='true' && !query && !only)node.click()
      else next=all.find(a=>a.dataset.node===node.dataset.parent)
    }else if((e.key==='F10'&&e.shiftKey)||e.key==='ContextMenu'){
      const ref=ws.refs.find(r=>r.fullName===node.dataset.node)
      if(ref)menu(e,options(ref))
    }else if((e.key==='c'||e.key==='C')&&(e.ctrlKey||e.metaKey)){
      const ref=ws.refs.find(r=>r.fullName===node.dataset.node)
      if(ref)void call('copy',{text:ref.name}).catch(actions.fail)
    }else return
    e.preventDefault()
    next?.focus()
  }
  const Scope=only?Star:Search
  return <aside className="branches" aria-label={t('分支和标签', 'Branches and Tags')}>
    <div className="bar branch-tools">
      <div className="field grow">
        <Scope/><input ref={input} placeholder={only?t('搜索收藏', 'Find favorite'):t('分支或标签', 'Branch or tag')} aria-label={t('分支或标签', 'Branch or tag')} value={text}
          onChange={e=>setText(e.target.value)} onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return
            if(e.key==='Enter' && matches.length)filter((matches.find(r=>r.name===query)||matches[0]).fullName)
            if(e.key==='Escape'){if(text)setText('');else setOnly(false)}
            if(e.key==='ArrowDown'){e.preventDefault();(tree.current?.querySelector<HTMLButtonElement>('.refname')||nodes()[0])?.focus()}
          }}/>
        {text && <button title={t('清空', 'Clear')} onClick={()=>{setText('');input.current?.focus()}}><X/></button>}
      </div>
      <button className="br-locate" title={t('定位当前分支', 'Reveal Current Branch')} disabled={!ws.branch} onClick={reveal}><LocateFixed/></button>
      <button className="br-create" title={t('从当前分支新建分支', 'New Branch from Current Branch')} onClick={()=>branch('create')}><Plus/></button>
      <button title={t('分支视图选项', 'Branch View Options')} aria-haspopup="menu" onClick={e=>menu(e,views(e.currentTarget))}><Settings2/></button>
    </div>
    <div className="scroll ref-list" ref={tree} onKeyDown={keyboard} onScroll={clearPeek}>
      {!query&&<div className="ref-root">
        <button data-node="all" className={'branch-row root '+(!active?'active':'')} onClick={()=>filter()}><GitFork/><span className="clip">{t('全部分支', 'All Branches')}</span></button>
        <button className="favorites-only" title={only?t('显示全部分支和标签', 'Show All Branches and Tags'):t('仅看收藏', 'Favorites Only')} aria-pressed={only} onClick={()=>setOnly(!only)}><Star/></button>
      </div>}
      {items.map(({key,parent,label,depth,count,ref,closed})=>{
        const indent={'--depth':Math.min(depth,5)} as CSSProperties
        if(!ref){
          const Icon=key==='local'?FolderGit2:key==='remote'?Cloud:key==='tag'?Tags:closed?Folder:FolderOpen
          return <button key={key} className={'group'+(depth?' nested':'')} style={indent}
            data-node={key} data-parent={parent} aria-expanded={!closed}
            onClick={()=>{
              if(query||only){nodes().find(n=>n.dataset.parent===key)?.focus();return}
              update({collapsed:toggle(prefs.collapsed,key)})
            }}>
            {closed?<ChevronRight/>:<ChevronDown/>}<Icon/><span className="clip">{label}</span><small>{count}</small>
          </button>
        }
        const here=key===current, selected=key===active, favorite=stars.has(key)
        const Icon=here?CircleDot:ref.kind==='tag'?Tag:ref.kind==='remote'?Cloud:BranchIcon
        const index=label.toLowerCase().indexOf(query.toLowerCase())
        const caption=ref.name+(here?t(' · 当前分支', ' · Current branch'):'')+(selected?t(' · 已选中', ' · Selected'):'')+(ref.upstream?' → '+ref.upstream:'')+' · '+ref.hash.slice(0,8)
        return <div className={'branch-row leaf '+ref.kind+(selected?' active':'')+(here?' current':'')+(favorite?' favorite':'')} key={key}
          style={indent} onMouseEnter={e=>preview(ref,e.currentTarget)} onMouseLeave={clearPeek}
          onContextMenu={e=>{clearPeek();menu(e,options(ref))}}>
          <button className="br-star" title={favorite?t('取消收藏 {0}', 'Remove {0} from Favorites', ref.name):t('收藏 {0}', 'Add {0} to Favorites', ref.name)} aria-pressed={favorite}
            onClick={()=>{clearPeek();star(key)}}><Icon className="kind"/><Star className="star"/></button>
          <button className="refname" data-node={key} data-parent={parent} aria-label={caption} aria-current={here?'true':undefined}
            onClick={e=>{clearPeek();if(e.ctrlKey||e.metaKey)open({ref:key});else filter(key)}}>
            <span className="clip"><bdi dir="ltr">{query&&index>=0?<>{label.slice(0,index)}<mark>{label.slice(index,index+query.length)}</mark>{label.slice(index+query.length)}</>:label}</bdi></span>
          </button>
          <div className="br-status">
            {here && <code>HEAD</code>}
            {!!ref.behind && <small className="behind"><ArrowDown/>{ref.behind}</small>}
            {!!ref.ahead && <small className="ahead"><ArrowUp/>{ref.ahead}</small>}
          </div>
          <div className="br-actions">
            {!here&&<button title={t('与 {0} 比较', 'Compare with {0}', ws.branch||'HEAD')} onClick={()=>{clearPeek();open({compare:key})}}><GitCompare/></button>}
            <button className="more" title={t('分支操作', 'Branch Actions')} aria-haspopup="menu" onClick={e=>{clearPeek();menu(e,options(ref))}}><Ellipsis/></button>
          </div>
        </div>
      })}
      {!matches.length && <p className="muted">{query?t('没有匹配的分支或标签', 'No matching branches or tags'):only?t('暂无收藏，悬停分支后点击星标。', 'No favorites yet. Hover over a branch and click the star.'):t('暂无分支', 'No branches yet')}
        {only&&<button className="br-all" onClick={()=>setOnly(false)}><Undo2/>{t('查看全部', 'Show All')}</button>}</p>}
    </div>
    {tip && <div className="ref-tip" role="tooltip" style={{top:tip.top,left:Math.max(4,tip.left)}}>
      <strong>{tip.ref.kind==='tag'?<Tag/>:tip.ref.kind==='remote'?<Cloud/>:<BranchIcon/>}<span className="clip">{tip.ref.name}</span>{tip.ref.fullName===current&&<small>{t('当前分支', 'Current branch')}</small>}</strong>
      {tip.ref.upstream&&<><div className="clip">{t('跟踪 {0}', 'Tracking {0}', tip.ref.upstream)}</div>
        <div>{tip.ref.ahead===undefined?t('上游已移除', 'Upstream removed'):t('领先 {0} / 落后 {1}', '{0} ahead / {1} behind', tip.ref.ahead, tip.ref.behind)}</div></>}
      <div><GitCommitHorizontal/><code>{tip.ref.hash.slice(0,8)}</code>{!!tip.ref.date&&new Date(tip.ref.date).toLocaleString('sv-SE').slice(0,16)}</div>
    </div>}
    {children}
  </aside>
}
