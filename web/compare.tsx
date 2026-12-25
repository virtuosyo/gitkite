import { t } from '../src/i18n'
import {ArrowLeftRight, ChevronDown, GitCompare, GitFork, Pin, PinOff, FileDiff, GitCommitHorizontal, ArrowRight} from 'lucide-react'
import type {VersionPair,VersionPoint} from '../src/types'
import type {Actions} from './log'
import {action} from './menu'
import './compare.css'

export const label=(p:VersionPoint)=>p.name+' · '+p.hash.slice(0,8)
export function pinMenu(actions:Actions,point:VersionPoint) {
  const pinned=actions.workspace.pinned
  const same=pinned?.hash===point.hash
  return [
    ...(pinned&&!same ? [action(t('与固定基准 {0} 比较', 'Compare with Pinned Base {0}', pinned.name),()=>actions.pair({base:pinned,target:point}),GitCompare,{separator:true})]:[]),
    action(same?t('取消固定比较基准', 'Unpin Base'):t('固定为比较基准', 'Pin as Base'),()=>actions.pin(same?undefined:point),same?PinOff:Pin,{separator:!pinned||same}),
    action(t('选择另一个版本比较…', 'Compare with Another Revision…'),()=>actions.pair({base:point}),GitCompare)
  ]
}
export function CompareTools({actions,quick}:{actions:Actions,quick:()=>void}) {
  const pinned=actions.workspace.pinned
  return <>
    {pinned&&<div className="pin-chip">
      <button title={t('与固定基准比较 · {0}', 'Compare with Pinned Base · {0}', label(pinned))} onClick={()=>actions.pair({base:pinned})}><Pin/><span className="clip">{pinned.name}</span></button>
      <button title={t('取消固定比较基准', 'Unpin Base')} onClick={()=>actions.pin()}><PinOff/></button>
    </div>}
    <div className="compare-tools">
      <button title={t('比较任意两个版本…', 'Compare Two Revisions…')} onClick={()=>actions.pair({})}><GitCompare/><span className="large">{t('比较', 'Compare')}</span></button>
      <button title={t('更多比较操作', 'More Comparison Actions')} aria-haspopup="menu" onClick={e=>actions.menu(e,[
        action(t('与当前分支比较', 'Compare with Current Branch'),quick,GitCompare),
        action(t('比较任意两个版本…', 'Compare Two Revisions…'),()=>actions.pair({}),ArrowLeftRight),
        ...(pinned?[action(t('与固定基准 {0} 比较', 'Compare with Pinned Base {0}', pinned.name),()=>actions.pair({base:pinned}),Pin),
          action(t('取消固定比较基准', 'Unpin Base'),()=>actions.pin(),PinOff)]:[]),
      ])}><ChevronDown/></button>
    </div>
  </>
}

export function PairBar({pair,actions,update,inspect,toggle}:{
  pair:VersionPair,actions:Actions,update:(p:VersionPair)=>void,inspect:boolean,toggle:()=>void
}){
  const {base,target,fromAncestor}=pair
  const pinned=actions.workspace.pinned?.hash===base.hash
  const point=(p:VersionPoint,left:boolean)=><button className="version-point" title={(left?t('更换基准', 'Change Base'):t('更换目标', 'Change Target'))+' · '+label(p)}
    onClick={()=>actions.pair({base:left?undefined:base,target:left?target:undefined,fromAncestor},true)}>
      <span className="clip">{p.name}</span>{p.name!==p.hash.slice(0,8)&&<code>{p.hash.slice(0,8)}</code>}<ChevronDown/>
  </button>
  return <div className="pair-bar">
    <button title={pinned?t('取消固定比较基准', 'Unpin Base'):t('固定左侧版本为比较基准', 'Pin Left Revision as Base')} aria-pressed={pinned} onClick={()=>actions.pin(pinned?undefined:base)}><Pin/></button>
    {point(base,true)}
    <button title={t('交换基准和目标', 'Swap Base and Target')} className="swap" onClick={()=>update({...pair,base:target,target:base})}>
      <ArrowRight/><ArrowLeftRight/>
    </button>
    {point(target,false)}
    <button className="pair-option" title={t('从共同祖先到右侧版本的文件差异，不改变双方独有提交列表', 'Compare files from the merge base to the target without changing either commit list')}
      aria-pressed={!!fromAncestor} onClick={()=>update({...pair,fromAncestor:!fromAncestor})}><GitFork/>{t('共同祖先', 'Merge Base')}</button>
    <div className="grow"/>
    <button className="pair-option" title={t('查看两端版本的文件净差异', 'Show the net diff between the two revisions')} aria-pressed={!inspect} onClick={()=>{if(inspect)toggle()}}><FileDiff/>{t('文件差异', 'File Diff')}</button>
    <button className="pair-option" title={t('查看当前选中提交的更改', 'Show changes in the selected commit')} aria-pressed={inspect} onClick={()=>{if(!inspect)toggle()}}><GitCommitHorizontal/>{t('所选提交', 'Selected Commit')}</button>
  </div>
}
