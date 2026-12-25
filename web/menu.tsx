import {t} from '../src/i18n'
import {useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent} from 'react'
import { Check, type LucideIcon } from 'lucide-react'
export type MenuItem = {label:string, run:()=>unknown, Icon?:LucideIcon, separator?:boolean, danger?:boolean, checked?:boolean}
export type MenuState = {x:number,y:number,items:MenuItem[],anchor:HTMLElement}
type MenuSource = MouseEvent | KeyboardEvent | HTMLElement
export type ShowMenu = (e:MenuSource,items:MenuItem[])=>void
export function action(label:string,run:()=>unknown,Icon?:LucideIcon,extras:Partial<Pick<MenuItem,'separator'|'danger'|'checked'>>={}):MenuItem {
  return {label,run,Icon,...extras}
}
export function placement(event:MenuSource,items:MenuItem[]):MenuState {
  if (!(event instanceof HTMLElement)) {
    event.preventDefault()
    event.stopPropagation()
  }
  const anchor=event instanceof HTMLElement ? event : event.currentTarget as HTMLElement
  const box=anchor.getBoundingClientRect()
  const pointer='clientX' in event && event.type==='contextmenu' && (event.clientX || event.clientY)
  return {items,anchor,x:pointer?event.clientX:box.left,y:pointer?event.clientY:box.bottom+2}
}

export function Popup({state,fail,close}:{state:MenuState,fail:(e:unknown)=>void,close:()=>void}) {
  const ref=useRef<HTMLDivElement>(null)
  const restore=()=>{
    const element=state.anchor
    const target=element.matches('button,[tabindex]') ? element : element.closest<HTMLElement>('[tabindex]') || element.querySelector('button')
    target?.focus({preventScroll:true})
  }
  useLayoutEffect(()=>{
    const node=ref.current!
    const {x,y}=state
    const position=()=>{
      if(!state.anchor.isConnected){close();return}
      const {height,width}=node.getBoundingClientRect()
      const above=state.anchor.getBoundingClientRect().top-height-2
      node.style.left=Math.max(3,Math.min(innerWidth-width-3,x))+'px'
      node.style.top=Math.max(3,y+height<innerHeight-3 ? y : above>=3 ? above : innerHeight-height-3)+'px'
    }
    position()
    node.scrollTop=0
    node.querySelector('button')?.focus({preventScroll:true})
    const outside=(e:Event)=>{
      if(!(e.target instanceof Node)||node.contains(e.target)) return
      // A refresh in a different column can reset its scroll without moving the anchor.
      if(e.type==='scroll'&&!e.target.contains(state.anchor))return
      close()
    }
    window.addEventListener('resize',position)
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('scroll',outside,true)
    return ()=>{
      window.removeEventListener('resize',position)
      document.removeEventListener('pointerdown',outside,true)
      document.removeEventListener('scroll',outside,true)
    }
  },[state])
  return <div ref={ref} className="context-menu" role="menu" aria-label={t('Git 操作', 'Git Actions')} onContextMenu={e=>e.preventDefault()}
    onKeyDown={e=>{
      const entries=Array.from(ref.current!.querySelectorAll('button'))
      const i=entries.indexOf(e.target as HTMLButtonElement)
      if(e.key==='Escape'||e.key==='Tab') {
        e.preventDefault();e.stopPropagation();close();restore();return
      }
      if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return
      e.preventDefault()
      entries[e.key==='Home'?0:e.key==='End'?entries.length-1:(i+(e.key==='ArrowUp'?-1:1)+entries.length)%entries.length].focus()
    }}>
    {state.items.map(({label,run,Icon,danger,separator,checked},i)=>
      <button key={label} role={checked===undefined?'menuitem':'menuitemcheckbox'} aria-checked={checked} title={label}
        tabIndex={-1} className={(danger?'danger ':'')+(separator?'menu-section':'')}
        onClick={()=>{close();restore();Promise.resolve().then(run).catch(fail)}}>
        {Icon?<Icon aria-hidden/>:<span className="menu-gap"/>}<span className="clip grow">{label}</span>
        {checked && <Check className="menu-check"/>}
      </button>)}
  </div>
}
