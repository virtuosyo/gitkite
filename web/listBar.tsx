import {t} from '../src/i18n'
import {ChevronDown, ListTree, FolderInput, Plus, Pencil, Trash2} from 'lucide-react'
import type {ListView, Change} from '../src/types'
import type {EditList} from '../src/changelists'
import './listBar.css'

export type ListEdit=(action:EditList['action'],files?:Change[],block?:string,id?:string)=>void
export function ListBar({view,busy,edit,selection,partial}:{
  view:ListView,busy:boolean,edit:ListEdit,selection:Change[],partial:boolean
}) {
  const group=view.groups.find(g=>g.id===view.active)!
  return <div className="list-bar">
    <label className="list-switch" title={t('{0} · 切换更改列表，新增文件自动归入当前列表', '{0} · Switch changelists. New files go into the active changelist.', group.name)}>
      <ListTree/><span>{group.name}</span><small>{group.count}</small><ChevronDown/>
      <select value={view.active} aria-label={t('当前更改列表', 'Current changelist')} disabled={busy}
        onChange={e=>edit('switch',undefined,undefined,e.target.value)}>
        {view.groups.map(g=><option key={g.id} value={g.id}>{g.name}　{g.count}</option>)}
      </select>
    </label>
    <button className="icon" disabled={busy} title={t('新建更改列表…', 'New Changelist…')} onClick={()=>edit('create')}><Plus/></button>
    <button className="icon" disabled={busy||!selection.length||partial} title={partial?t('请在改动块行上单独移动', 'Move each hunk from its own row'):t('移动勾选的文件到其他列表…', 'Move selected files to another changelist…')}
      onClick={()=>edit('move',selection)}><FolderInput/></button>
    <button className="icon" disabled={busy} title={t('重命名当前列表…', 'Rename current changelist…')} onClick={()=>edit('rename')}><Pencil/></button>
    {view.active!=='default' && <button className="icon" disabled={busy} title={t('删除当前列表并保留修改…', 'Delete current changelist and keep changes…')} onClick={()=>edit('remove')}><Trash2/></button>}
  </div>
}
