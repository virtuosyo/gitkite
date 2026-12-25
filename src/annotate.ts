import { t } from './i18n'
import { runGit } from './git'
import type { RevisionFile } from './types'

export interface BlameLine {
  hash: string
  author: string
  date: number
  subject: string
  path: string
  originalLine: number
  previous?: { hash: string, path: string }
}

export interface BlameSource {
  root: string
  file: string
  revision?: string
}

// Git still quotes control characters and backslashes with core.quotePath=false.
function filename(value: string) {
  if (!value.startsWith('"')) return value
  const escapes: Record<string, string> = {
    a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r',
  }
  return value.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, code: string) => {
    if (code.length === 3) return String.fromCharCode(parseInt(code, 8))
    return escapes[code] ?? code
  })
}

const header = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+) (\d+)$/

// Incremental blame emits ranges out of order and omits repeated commit metadata.
// The filename and previous revision belong to the range, not the commit.
function parseBlame(data: string) {
  const lines = new Map<number, BlameLine>()
  const commits = new Map<string, Pick<BlameLine, 'author' | 'date' | 'subject'>>()
  const rows = data.split('\n')
  for (let index = 0; index < rows.length; index++) {
    const match = header.exec(rows[index])
    if (!match) continue
    const [, hash, source, destination, count] = match
    const info = commits.get(hash) ?? { author: '', date: 0, subject: '' }
    let previous: BlameLine['previous']
    while (++index < rows.length) {
      const row = rows[index]
      if (row.startsWith('author ')) info.author = row.slice(7)
      if (row.startsWith('author-time ')) info.date = Number(row.slice(12)) * 1000
      if (row.startsWith('summary ')) info.subject = row.slice(8)
      if (row.startsWith('previous ')) {
        const end = row.indexOf(' ', 9)
        previous = { hash: row.slice(9, end), path: filename(row.slice(end + 1)) }
      }
      if (row.startsWith('filename ')) {
        commits.set(hash, info)
        const path = filename(row.slice(9))
        const id = /^0+$/.test(hash) ? '' : hash
        for (let offset = 0; offset < Number(count); offset++) {
          lines.set(Number(destination) + offset, {
            ...info, hash: id, path, previous, originalLine: Number(source) + offset,
          })
        }
        break
      }
    }
  }
  return lines
}

export async function readBlame(source: BlameSource, first: number, last: number, contents?: string) {
  const { root, file, revision } = source
  const args = [
    '--literal-pathspecs', '-c', 'core.quotePath=false', 'blame', '--incremental',
    '--no-textconv', '--encoding=UTF-8', '-L', first + ',' + last,
  ]
  if (revision) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)) throw new Error(t('无效的文件版本。', 'Invalid file revision.'))
    args.push(revision)
  } else if (contents !== undefined) {
    args.push('--contents', '-')
  }
  const data = await runGit(root, [...args, '--', file], { input: contents })
  return parseBlame(data.toString())
}

export function blameDiff(line: BlameLine): RevisionFile {
  return {
    path: line.path,
    oldPath: line.previous?.path,
    status: !line.previous ? 'A' : line.previous.path === line.path ? 'M' : 'R',
    before: line.previous?.hash ?? '',
    after: line.hash || 'WORKTREE',
  }
}

export async function previousLine(root: string, line: BlameLine): Promise<number> {
  if (!line.previous || !line.hash) return line.originalLine
  // Compare blobs directly so a rename does not break the line mapping.
  const patch = await runGit(root, [
    'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0', '--end-of-options',
    line.previous.hash + ':' + line.previous.path, line.hash + ':' + line.path, '--',
  ])
  let shift = 0
  for (const match of patch.toString().matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [, oldStart, removed = '1', newStart, added = '1'] = match
    const position = line.originalLine - Number(newStart)
    if (position < 0) break
    if (position < Number(added)) {
      // A completely new line has no predecessor. Open the closest preceding context.
      const offset = Math.min(position, Math.max(0, Number(removed) - 1))
      return Math.max(1, Number(oldStart) + offset)
    }
    shift += Number(removed) - Number(added)
  }
  return Math.max(1, line.originalLine + shift)
}
