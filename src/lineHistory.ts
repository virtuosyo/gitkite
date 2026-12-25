import { t } from './i18n'
import { isAbsolute } from 'node:path'
import { runGit } from './git'
import { getRangeDiff } from './history'
import type { FileRevision, RevisionFile } from './types'

export type LineRange = {start:number, end:number}
type LineRevision = FileRevision & {patch?:string, note?:string}
export type LinePage = {commits:LineRevision[], more:boolean}
const fullHash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const diffOptions = ['--no-color','--no-ext-diff','--no-textconv']

function validate(path:string, lines:LineRange) {
  if (!path || path.includes('\0') || isAbsolute(path) || path.split('/').some(s=>!s || s==='.' || s==='..')) {
    throw new Error(t('请选择仓库中的文件。', 'Select a file in the repository.'))
  }
  if (!Number.isSafeInteger(lines.start) || !Number.isSafeInteger(lines.end) ||
      lines.start<1 || lines.end<lines.start || lines.end>2147483647) throw new Error(t('选中行号无效。', 'Invalid line range.'))
}

async function revision(root:string, ref:string) {
  const named = /^refs\/(heads|remotes|tags)\/.+/.test(ref) && !/[\0\s~^:?*\[\\]|\.\.|@\{/.test(ref)
  if (ref!=='HEAD' && !fullHash.test(ref) && !named) {
    throw new Error(t('请选择有效的历史版本。', 'Select a valid revision.'))
  }
  const hash = (await runGit(root,['rev-parse','--verify','--quiet','--end-of-options',ref+'^{commit}'],
    {allow:[1]})).toString().trim()
  if (!fullHash.test(hash)) throw new Error(t('该版本尚无提交记录。', 'This revision has no commits yet.'))
  return hash
}

// Map saved working-copy coordinates directly to HEAD, including staged changes.
// A zero-length added range represents a deletion *after* the indicated line.
export async function resolveLines(root:string, path:string, lines:LineRange) {
  validate(path,lines)
  const ref = await revision(root,'HEAD')
  const [entry,flags,raw] = await Promise.all([
    runGit(root,['--literal-pathspecs','ls-tree','-z',ref,'--',path]),
    runGit(root,['--literal-pathspecs','ls-files','-v','-z','--',path]),
    runGit(root,['--literal-pathspecs','diff',...diffOptions,'--no-renames','--unified=0',
      '--inter-hunk-context=0',ref,'--',path])
  ])
  if (!/^100[0-7]{3} blob /.test(entry.toString())) throw new Error(t('该文件尚未提交或已在工作区改名，请先提交后再查看。', 'This file is new or has been renamed in the working tree. Commit it before viewing history.'))
  if (!flags.toString().startsWith('H ')) throw new Error(t('无法确认工作区文件的行号，请先检查冲突、索引标记或稀疏检出设置。', 'Cannot map working tree lines. Check for conflicts, index flags or sparse checkout settings.'))
  const patch = raw.toString()
  if (/^Binary files /m.test(patch)) throw new Error(t('二进制文件不支持选区历史。', 'Selection history is unavailable for binary files.'))
  let shift = 0
  for (const hunk of patch.matchAll(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const removed = Number(hunk[1] || 1)
    const start = Number(hunk[2])
    const added = Number(hunk[3] || 1)
    const overlaps = added ? start<=lines.end && start+added>lines.start : start>=lines.start && start<lines.end
    if (overlaps) throw new Error(t('选区包含未提交的改动，请只选择已提交的行，或提交后再查看历史。', 'The selection includes uncommitted changes. Select only committed lines or commit your changes first.'))
    if (start<lines.start) shift += removed-added
  }
  return {ref,lines:{start:lines.start+shift, end:lines.end+shift}}
}

function filename(header:string, prefix:string) {
  // Even with core.quotePath=false Git quotes control characters and appends a
  // separator tab to names containing spaces. The tab isn't part of the name.
  let value = header.replace(/\t$/,'')
  if (value==='/dev/null') return ''
  if (value.startsWith('"') && value.endsWith('"')) {
    const controls:Record<string,string> = {a:'\x07',b:'\b',t:'\t',n:'\n',v:'\v',f:'\f',r:'\r'}
    value = value.slice(1,-1).replace(/\\([0-7]{3}|.)/g,(_,code:string)=>
      code.length===3 ? String.fromCharCode(parseInt(code,8)) : controls[code] ?? code)
  }
  if (!value.startsWith(prefix)) throw new Error(t('未能识别历史文件名。', 'Cannot determine the previous filename.'))
  return value.slice(prefix.length)
}

function section(body:string, parent:string, hash:string) {
  const labels = /^--- (.+)\n\+\+\+ (.+)\n@@ -/m.exec(body)
  if (!labels) return
  const before = filename(labels[1],'a/')
  const after = filename(labels[2],'b/')
  const file:RevisionFile = {
    path:after || before, oldPath:before && after && before!==after ? before : undefined,
    before:before ? parent : '', after:after ? hash : '',
    status:!before ? 'A' : !after ? 'D' : before===after ? 'M' : 'R'
  }
  const patch = body.slice(body.search(/^@@ -/m))
  if (patch.length>512*1024 || patch.split('\n').length>3000) {
    return {file,patch:'',note:t('选区改动较大，请在编辑器中打开完整差异。', 'The selection diff is large. Open the full diff in the editor.')}
  }
  return {file,patch}
}

export async function getLineHistory(root:string, path:string, ref:string, count:number, lines:LineRange):Promise<LinePage> {
  validate(path,lines)
  const head = await revision(root,ref || 'HEAD')
  const limit = Math.min(5000,Math.max(1,Math.floor(count || 100)))
  let raw:Buffer
  try {
    raw = await runGit(root,['--literal-pathspecs','-c','core.quotePath=false','log',...diffOptions,
      '--no-show-signature','--no-notes','--encoding=UTF-8','--src-prefix=a/','--dst-prefix=b/','--find-renames',
      '--format=%x00%H%x00%P%x00%at%x00%an%x00%s%x00','--max-count='+(limit+1),
      '-L',lines.start+','+lines.end+':'+path,'--end-of-options',head,'--'])
  } catch (error) {
    if (error instanceof Error && /has only \d+ lines?|has no line|out of range/.test(error.message)) {
      throw new Error(t('选区超出历史文件的有效行数，请避开末尾的空行后重试。', 'The selection extends past the end of the revision. Exclude the trailing blank line and try again.'))
    }
    throw error
  }
  const text = raw.toString('utf8')
  if (!Buffer.from(text).equals(raw)) throw new Error(t('该文件的历史版本包含非 UTF-8 文本，无法预览选区。', 'Cannot preview the selection. This revision contains non-UTF-8 text.'))
  const fields = text.split('\0')
  const commits:LineRevision[] = []
  let previous = path
  for (let i=1;i<fields.length;i+=6) {
    const [hash,parents,time,author,subject,body] = fields.slice(i,i+6)
    if (!fullHash.test(hash) || body===undefined) throw new Error(t('Git 返回了无法解析的选区历史。', 'Cannot parse the selection history returned by Git.'))
    if (commits.length>=limit) return {commits,more:true}
    const parent = parents.split(' ')[0]
    const meta = {hash, date:Number(time)*1000, author, subject}
    const result = section(body,parent,hash)
    if (result) {
      commits.push({...meta,...result})
      previous = result.file.oldPath || result.file.path
    } else if (parents.includes(' ')) {
      // Git -L emits merge resolutions without a patch. Fall back to a diff
      // against the first parent only when the corresponding path is known.
      const files = await getRangeDiff(root,parent,hash)
      const file = files.find(f=>f.path===previous || f.path===path)
      if (file) commits.push({...meta,file,patch:'',note:t('Git 没有提供本次合并的选区差异，可以查看与第一父提交的完整文件差异。', 'Git did not return a selection diff for this merge. Compare the full file with its first parent instead.')})
    }
  }
  return {commits,more:false}
}
