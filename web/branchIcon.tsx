import {createContext, forwardRef, useContext, useEffect, useState, type ReactNode} from 'react'
import {createLucideIcon, GitBranch, type LucideIcon, type LucideProps} from 'lucide-react'
import {branchStyles, defaultBranchStyle, isBranchStyle, type BranchStyle} from '../src/branchIcons'

const icons: Record<BranchStyle, LucideIcon> = {
  classic: createLucideIcon('BranchClassic', [
    ['path',{d:'M6 8v8m0 0c0-6 12-1 12-8',key:'path'}],
    ['circle',{cx:"6",cy:"5",r:"3",key:'top'}],
    ['circle',{cx:"18",cy:"5",r:"3",key:'side'}],
    ['circle',{cx:"6",cy:"19",r:"3",key:'base'}]
  ]),
  fork: createLucideIcon('BranchFork', [
    ['path',{d:'M12 16c0-6-7-5-7-11V3M2 6l3-3 3 3m4 10c0-6 7-5 7-11V3m-3 3 3-3 3 3',key:'arrows'}],
    ['circle',{cx:"12",cy:"19",r:"3",key:'base'}]
  ]),
  label: createLucideIcon('BranchLabel', [
    ['path',{d:'M3 5a2 2 0 0 1 2-2h7l9 9a2 2 0 0 1 0 2.8L14.8 21a2 2 0 0 1-2.8 0l-9-9Z',key:'outline'}],
    ['circle',{cx:"8",cy:"8",r:"1.7",stroke:'none',fill:'currentColor',key:'hole'}]
  ]),
  original: GitBranch
}

const StyleContext = createContext<BranchStyle>(defaultBranchStyle)
export const useBranchStyle = () => useContext(StyleContext)
export const branchChoices = (Object.keys(branchStyles) as BranchStyle[]).map(id =>
  ({id, label:branchStyles[id], Icon:icons[id]}))

export function BranchIconProvider({children}:{children:ReactNode}) {
  const initial = document.documentElement.dataset.branchIcon
  const [style, setStyle] = useState(isBranchStyle(initial) ? initial : defaultBranchStyle)
  useEffect(() => {
    const sync = ({data}: MessageEvent) => {
      if (data?.event === 'panelTheme' && isBranchStyle(data.branchIcon)) setStyle(data.branchIcon)
    }
    window.addEventListener('message', sync)
    return () => window.removeEventListener('message', sync)
  }, [])
  return <StyleContext.Provider value={style}>{children}</StyleContext.Provider>
}

export const BranchIcon = forwardRef<SVGSVGElement, LucideProps>((props, ref) => {
  const Icon = icons[useBranchStyle()]
  return <Icon {...props} ref={ref}/>
})
