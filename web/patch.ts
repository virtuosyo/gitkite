import {t} from '../src/i18n'
export type Line = { number: number, text: string, kind: 'add' | 'remove' | 'context' }
export type Row = { header?: string, left?: Line, right?: Line }

// Git groups deletions and insertions in separate runs. Zip the two runs
// only within a single replacement so unchanged context stays aligned.
export function patchRows(patch: string, unified: boolean) {
  const rows: Row[] = []
  let before = 0, after = 0, added = 0, removed = 0
  const minus: Line[] = [], plus: Line[] = []
  function flush() {
    for (let i = 0; i < Math.max(minus.length, plus.length); i++) {
      rows.push({left: minus[i], right: plus[i]})
    }
    minus.length = 0
    plus.length = 0
  }
  for (const raw of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (header) {
      flush()
      before = Number(header[1])
      after = Number(header[2])
      rows.push({header:raw})
      continue
    }
    const text = raw.slice(1).replace(/\r$/, '')
    if (raw.startsWith('-')) {
      removed++
      const left: Line = {number:before++, text, kind:'remove'}
      if (unified) rows.push({left})
      else minus.push(left)
    } else if (raw.startsWith('+')) {
      added++
      const right: Line = {number:after++, text, kind:'add'}
      if (unified) rows.push({right})
      else plus.push(right)
    } else if (raw.startsWith(' ')) {
      flush()
      rows.push({left:{number:before++, text, kind:'context'},right:{number:after++, text, kind:'context'}})
    } else if (raw.startsWith('\\')) {
      flush()
      rows.push({header:t('文件末尾没有换行符', 'No newline at end of file')})
    }
  }
  flush()
  return {rows, added, removed}
}
