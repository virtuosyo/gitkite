import { t } from './i18n'
import * as path from 'node:path'
import { runGit } from './git'

// Each rename consumes an extra NUL-terminated record. Never split filenames at whitespace.
export async function repositorySummary(root: string) {
  const raw = await runGit(root,['--no-optional-locks','status','--porcelain=v2','-z','--branch','--untracked-files=normal'])
  const records = raw.toString().split('\0')
  let branch='', head='', tracking='', changes=0, conflicts=0
  for(let i=0; i<records.length; i++) {
    const entry=records[i]
    if(entry.startsWith('# branch.head ')) branch=entry.slice(14)
    else if(entry.startsWith('# branch.oid ')) head=entry.slice(13)
    else if(entry.startsWith('# branch.ab ')) {
      const [,up,down]=entry.match(/\+(\d+) -(\d+)/) || []
      tracking=[Number(up)?'↑'+up:'',Number(down)?'↓'+down:''].filter(Boolean).join(' ')
    } else if (/^[12u?] /.test(entry)) {
      changes++
      if(entry[0]==='u') conflicts++
      if(entry[0]==='2') i++
    }
  }
  return {root, label:path.basename(root), branch:branch==='(detached)'?head.slice(0,8):branch, tracking,changes,conflicts}
}

export async function repositoryItems(roots: string[], current: string) {
  const items = []
  for (let i=0; i<roots.length; i+=4) {
    const batch = await Promise.all(roots.slice(i,i+4).map(async root=>{
      const label=(current===root?'$(check) ':'$(repo) ')+path.basename(root)
      try {
        const {branch,tracking,changes,conflicts}=await repositorySummary(root)
        const description=['$(git-branch) '+branch, tracking, changes?t('{0} 项更改', changes === 1 ? '{0} change' : '{0} changes', changes):t('干净', 'Clean'),conflicts?'$(warning) '+t('{0} 个冲突', conflicts === 1 ? '{0} conflict' : '{0} conflicts', conflicts):''].filter(Boolean).join('   ')
        return {root,label,detail:root,description}
      } catch {
        return {root,label,detail:root,description:t('$(warning) 无法读取状态', '$(warning) Cannot read repository status')}
      }
    }))
    items.push(...batch)
  }
  return items
}
