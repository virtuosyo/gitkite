import { t } from '../src/i18n'
import type {BranchPrefs,Ref} from '../src/types'

type Directory = {key:string, label:string, count:number, folders:Map<string,Directory>, entries:{ref:Ref,label:string}[]}
export type TreeItem = {key:string, parent:string, label:string, depth:number, count?:number, ref?:Ref, closed?:boolean}
const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'})
const folder=(key:string,label:string):Directory=>({key,label,count:0,folders:new Map(),entries:[]})

export function branchTree(refs:Ref[], current:string, prefs:BranchPrefs, search:string, favoritesOnly:boolean) {
  const titles={local:t('本地', 'Local'),remote:t('远程', 'Remote'),tag:t('标签', 'Tags')}
  const favorites=new Set(prefs.favorites)
  const query=search.toLowerCase().trim()
  const collapsed=new Set(prefs.collapsed)
  const rank=(r:Ref)=>r.fullName===current?2:Number(favorites.has(r.fullName))
  const directories=Object.keys(titles)
  const items:TreeItem[]=[]
  const visible=refs.filter(r=>(!favoritesOnly||favorites.has(r.fullName)) && r.name.toLowerCase().includes(query))
  const ordering=(a:Ref,b:Ref)=>rank(b)-rank(a) ||
    (prefs.sort==='recent' ? b.date-a.date : 0) || collator.compare(a.name,b.name)
  const matches:Ref[]=[]
  function visit(dir:Directory,depth:number,parent:string,hidden=false) {
    const closed=!query&&!favoritesOnly&&collapsed.has(dir.key)
    if(!hidden) items.push({key:dir.key,label:dir.label,parent,depth,count:dir.count,closed})
    const append=({ref,label}:Directory['entries'][number])=>{
      if(!closed&&!hidden)items.push({key:ref.fullName,label,depth:depth+1,parent:dir.key,ref})
    }
    dir.entries.filter(t=>rank(t.ref)>0).forEach(append)
    for(const child of dir.folders.values()){
      directories.push(child.key)
      visit(child,depth+1,dir.key,hidden||closed)
    }
    dir.entries.filter(t=>rank(t.ref)===0).forEach(append)
  }
  for(const kind of Object.keys(titles) as Ref['kind'][]) {
    const list=visible.filter(r=>r.kind===kind).sort(ordering)
    if(!list.length) continue
    matches.push(...list)
    const top=folder(kind,titles[kind])
    for (const ref of list) {
      // Keep the checked-out branch and favorites reachable even in a collapsed subdirectory.
      const grouped=!query && !rank(ref) && prefs.groupBy!=='flat'
      const parts=grouped ? ref.name.split('/') : [ref.name]
      const label=parts.pop()!
      const prefix=grouped && prefs.groupBy==='prefix' && /^([^_]+_).+/.exec(label)?.[1]
      let dir=top
      dir.count++
      function descend(key:string,title:string) {
        const id=dir.key+'/'+key
        if(!dir.folders.has(id)) dir.folders.set(id,folder(id,title))
        dir=dir.folders.get(id)!
        dir.count++
      }
      for(const name of parts) descend('d:'+name,name)
      if(prefix)descend('p:'+prefix,prefix)
      dir.entries.push({ref,label})
    }
    visit(top,0,'')
  }
  return {items,matches,directories}
}
