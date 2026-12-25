import { t } from './i18n'
import type {Hunk} from './types';

// A replacement is one selectable change: its old and new lines stay together.
// Pair by position inside each zero-context Git hunk. The tail of unequal-length
// replacements consists of individual insertions or deletions.
export interface Chunk {
  block:Hunk
  before:number
  after:number
  old:string[]
  next:string[]
  size:number
}

const malformed = t('无法按行解析这段差异，请选择整个文件。', 'Cannot split this diff into lines. Select the entire file.');
const stale = t('改动块或行选择已变化，请刷新后重新勾选。', 'The selected hunks or lines have changed. Refresh and select them again.');
export function parseChunk(block:Hunk):Chunk {
  const lines = block.patch.split('\n');
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[0]);
  if (!match) throw new Error(malformed);
  const [, oldStart, removed='1', newStart, added='1'] = match;
  const old:string[] = [], next:string[] = [];
  let previous:string[] | undefined;
  for (let i=1; i<lines.length; i++) {
    const row = lines[i];
    if (row.startsWith('\\ ') && previous) {
      previous[previous.length-1] = previous[previous.length-1].slice(0,-1);
      previous = undefined;
    } else if (row.startsWith('-') || row.startsWith('+')) {
      previous = row[0] === '-' ? old : next;
      previous.push(row.slice(1)+'\n');
    } else if (row || i<lines.length-1) throw new Error(malformed);
  }
  if (old.length !== Number(removed) || next.length !== Number(added) || !old.length && !next.length) {
    throw new Error(malformed);
  }
  return {block, before:Number(oldStart) - Number(old.length>0), after:Number(newStart) - Number(next.length>0),
    old,next,size:Math.max(old.length,next.length)};
}

export const lineId = (chunk:Chunk, index:number) => chunk.block.id + ':' + index;
export const lineAt = (chunk:Chunk, index:number) =>
  Math.max(1, chunk.after + Math.min(index + 1, chunk.next.length));

export function splitSelection(blocks:Hunk[], ids:string[]) {
  if (!Array.isArray(ids) || !ids.length) throw new Error(stale);
  const remaining = new Set(ids);
  if (remaining.size !== ids.length) throw new Error(stale);
  const result = blocks.map(parseChunk).map(chunk=>{
    const all = remaining.delete(chunk.block.id);
    const selected = Array.from({length:chunk.size}, (_,index)=>all || remaining.delete(lineId(chunk,index)));
    return {...chunk,selected};
  });
  // Includes duplicates expressed as a whole block plus individual rows.
  if (remaining.size) throw new Error(stale);
  return result;
}

type Selected = ReturnType<typeof splitSelection>;
const patchLine = (mark:string, line:string) => mark + line + (line.endsWith('\n') ? '' : '\n\\ No newline at end of file\n');

// Checks run on the selected additions at their *working-tree* coordinates.
// Keep separate ranges so skipped rows cannot shift a TODO/diagnostic.
export function checkHunks(chunks:Selected):Hunk[] {
  const result:Hunk[] = [];
  for (const chunk of chunks) {
    const {block,old,next,selected,before,after} = chunk;
    if (selected.every(Boolean)) {result.push(block); continue;}
    for (let i=0;i<selected.length;i++) {
      if (!selected[i]) continue;
      const removed = Number(i<old.length), added = Number(i<next.length);
      const left = before + Math.min(i,old.length) + removed;
      const right = after + Math.min(i,next.length) + added;
      const patch = '@@ -'+left+','+removed+' +'+right+','+added+' @@\n'
        + (removed ? patchLine('-',old[i]) : '') + (added ? patchLine('+',next[i]) : '');
      result.push({id:lineId(chunk,i), title:block.title, patch});
    }
  }
  return result;
}

// Build the exact Git blob instead of applying a partial patch with fuzzy offsets.
// Inverting the selection leaves all unselected working changes in place.
export function project(base:string, chunks:Selected, invert=false) {
  const lines = base.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const output:string[] = [];
  let cursor=0;
  for (const {before,old,next,selected} of chunks) {
    if (before<cursor || before>lines.length || old.some((line,i)=>lines[before+i]!==line)) throw new Error(stale);
    while (cursor<before) output.push(lines[cursor++]);
    for (let i=0;i<selected.length;i++) {
      const line = selected[i] !== invert ? next[i] : old[i];
      if (line!==undefined) output.push(line);
    }
    cursor += old.length;
  }
  while (cursor<lines.length) output.push(lines[cursor++]);
  if (output.some((line,i)=>i<output.length-1 && !line.endsWith('\n'))) {
    throw new Error(t('所选内容会让文件末尾两行粘连，请把末行的换行符改动一起选中。', 'This selection would join the last two lines. Include the change to the final newline.'));
  }
  return output.join('');
}
