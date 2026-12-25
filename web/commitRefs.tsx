import { Cloud, Tag } from 'lucide-react'
import type { Ref } from '../src/types'
import { BranchIcon } from './branchIcon'

export function indexCommitRefs(refs: Ref[]) {
  const byHash = new Map<string, Ref[]>()
  for (const ref of refs) {
    const group = byHash.get(ref.hash)
    if (group) group.push(ref)
    else byHash.set(ref.hash, [ref])
  }
  return byHash
}

export function CommitRefs({ names, refs }: { names: string[], refs?: Ref[] }) {
  // Keep Git's display order. A branch and a tag can share a short name.
  const first = refs?.find(ref => ref.name === names[0])
  const second = names.length > 1 ? refs?.find(ref => ref !== first && ref.name === names[1]) : undefined
  return <span className="commit-refs" title={names.join('\n')}>
    {names.slice(0, 2).map((name, index) => {
      const kind = (index === 0 ? first : second)?.kind
      const Icon = kind === 'tag' ? Tag : kind === 'remote' ? Cloud : BranchIcon
      return <span className={'badge ' + (kind || '')} key={index}>
        <Icon aria-hidden/><span className="clip">{name}</span>
      </span>
    })}
    {names.length > 2 && <small className="extra-count" aria-label={names.slice(2).join(', ')}>+{names.length - 2}</small>}
    {names.length > 1 && <small className="compact-count" aria-label={names.slice(1).join(', ')}>+{names.length - 1}</small>}
  </span>
}
