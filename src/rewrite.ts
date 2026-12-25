import { t } from './i18n'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git, runGit } from './git'

export type RewriteRequest = {
  mode: 'rebase' | 'squash' | 'reset' | 'onto'
  ids: string[]
  head: string
  branch: string
  ref?: string
}
export type PlanRow = {
  hash: string
  subject: string
  author: string
  message: string
  action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop' | 'edit'
}
export interface RewritePlan extends RewriteRequest {
  rows: PlanRow[]
  target: string
  published: boolean
  dirty: boolean
}
type ResetMode = 'soft' | 'mixed' | 'keep' | 'hard'

const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const stale = t('分支、目标或文件状态已变化，请刷新后重新确认。', 'The branch, target, or file status has changed. Refresh and confirm again.')
const nonLinear = t('所选范围含合并提交或不在当前分支的主线上，无法安全改写。', 'GitKite cannot safely rewrite this range. It contains merge commits or is outside the current branch’s mainline.')

async function inspect(root: string, request: RewriteRequest) {
  const [head, branch, dir, status, conflicts] = await Promise.all([
    git(root, 'rev-parse', '--verify', 'HEAD'),
    runGit(root, ['symbolic-ref', '-q', 'HEAD'], { allow: [1] }),
    git(root, 'rev-parse', '--absolute-git-dir'),
    runGit(root, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uno', '--ignore-submodules=none']),
    runGit(root, ['ls-files', '--unmerged', '-z']),
  ])
  if (!request.branch || !branch.length) throw new Error(t('请先切换到本地分支。', 'Switch to a local branch first.'))
  if (head !== request.head || branch.toString().trimEnd() !== 'refs/heads/' + request.branch) throw new Error(stale)
  const markers = ['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_LOG']
  if (conflicts.length || markers.some(name => existsSync(join(dir, name)))) {
    throw new Error(t('请先解决冲突并结束正在进行的 Git 操作。', 'Resolve conflicts and finish the current Git operation first.'))
  }
  return status.length > 0
}

async function resolveBranch(root: string, ref?: string) {
  if (!ref || !/^refs\/(heads|remotes)\//.test(ref)) throw new Error(t('请选择一个本地或远程分支。', 'Select a local or remote branch.'))
  await git(root, 'check-ref-format', ref)
  return git(root, 'show-ref', '--verify', '--hash', ref)
}

async function readRows(root: string, head: string, base: string) {
  const fields = (await runGit(root, [
    'log', '--no-show-signature', '--no-notes', '--encoding=UTF-8', '--reverse', '--first-parent', '-z',
    '--format=%H%x00%P%x00%s%x00%an%x00%B', head, ...(base ? ['^' + base] : []), '--',
  ])).toString().split('\0')
  fields.pop()
  if (fields.length % 5) throw new Error(t('无法解析提交记录。', 'Could not parse the commit history.'))
  const rows: PlanRow[] = []
  let previous = base
  for (let i = 0; i < fields.length; i += 5) {
    const [hash, parents, subject, author, message] = fields.slice(i, i + 5)
    if (!oid.test(hash) || parents !== previous) throw new Error(nonLinear)
    rows.push({ hash, subject, author, message: message.replace(/\n$/, ''), action: 'pick' })
    previous = hash
  }
  if (previous !== head) throw new Error(nonLinear)
  return rows
}

export async function planRewrite(root: string, request: RewriteRequest): Promise<RewritePlan> {
  const { mode, ids, head, branch, ref } = request
  if (!oid.test(head) || !branch) throw new Error(t('请先切换到已有提交的本地分支。', 'Switch to a local branch with at least one commit first.'))
  if (!Array.isArray(ids) || ids.some(id => !oid.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error(t('提交选择无效，请重新选择。', 'Invalid commit selection. Select the commits again.'))
  }
  const dirty = await inspect(root, request)
  let target: string
  let rows: PlanRow[] = []
  let checkPublished = head
  if (mode === 'reset') {
    if (ids.length !== 1 || (await git(root, 'cat-file', '-t', ids[0])) !== 'commit') {
      throw new Error(t('请选择一个重置目标提交。', 'Select a target commit for the reset.'))
    }
    target = ids[0]
    const removed = await git(root, 'rev-list', '--first-parent', '--reverse', head, '^' + target, '--')
    checkPublished = removed.split('\n')[0]
  } else if (mode === 'onto') {
    target = await resolveBranch(root, ref)
    if (target === head) throw new Error(t('当前分支与目标分支指向相同提交。', 'Both branches point to the same commit.'))
    const base = (await runGit(root, ['merge-base', '--all', head, target], { allow: [1] })).toString().trim()
    if (!oid.test(base)) throw new Error(t('分支之间没有唯一的共同祖先，无法安全变基。', 'The branches have no unique merge base. A safe rebase is not possible.'))
    if (base === target) throw new Error(t('当前分支已包含目标分支。', 'The current branch already contains the target branch.'))
    rows = await readRows(root, head, base)
    checkPublished = rows[0]?.hash ?? ''
  } else if (mode === 'rebase' || mode === 'squash') {
    if (!ids.length || (mode === 'squash' && ids.length < 2)) throw new Error(t('请先选择要改写的提交，合并至少需要两条。', 'Select the commits to rewrite. Squashing requires at least two commits.'))
    // For a linear selection the common ancestor must be the oldest selected
    // commit. Limit the log walk to the affected range, even in a very old repo.
    const selected = new Set(ids)
    const oldest = ids.length === 1 ? ids[0] : await git(root, 'merge-base', '--octopus', ...ids)
    if (!selected.has(oldest) || await git(root, 'merge-base', oldest, head) !== oldest) throw new Error(nonLinear)
    target = await git(root, 'log', '-1', '--format=%P', '--no-notes', '--no-show-signature', oldest, '--')
    if (target && !oid.test(target)) throw new Error(nonLinear)
    if (!target && await git(root, 'rev-parse', '--is-shallow-repository') === 'true') {
      throw new Error(t('浅克隆缺少起始提交的父记录，请先补全历史。', 'The parent of the first commit is missing from this shallow clone. Fetch the missing history first.'))
    }
    rows = await readRows(root, head, target)
    if (rows[0]?.hash !== oldest || rows.filter(row => selected.has(row.hash)).length !== ids.length) {
      throw new Error(nonLinear)
    }
    checkPublished = rows[0].hash
    if (mode === 'squash') {
      if (rows.slice(0, ids.length).some(row => !selected.has(row.hash))) throw new Error(t('请选择连续的提交进行合并。', 'Select consecutive commits to squash.'))
      for (let i = 1; i < ids.length; i++) rows[i].action = 'squash'
    }
  } else {
    throw new Error(t('未知的历史改写操作。', 'Unknown history rewrite operation.'))
  }
  const published = !!checkPublished && !!(await git(root, 'for-each-ref', '--count=1',
    '--contains=' + checkPublished, '--format=%(refname)', 'refs/remotes/'))
  return { mode, head, branch, ids: ids.slice(), ref, rows, target, dirty, published }
}

// Git can overwrite ignored files on checkout, including while replaying a commit
// that is later reverted. Consider every intermediate tree, not just the two tips.
type RebaseStep = { mode: 'rebase-step', abort: boolean, skip: boolean, original: string, todo: string }

export async function protectFiles(root: string, plan: RewritePlan | RebaseStep) {
  const continuing = plan.mode === 'rebase-step' && !plan.abort && !plan.skip
  if (continuing && !plan.todo.trim()) return
  const [others, tracked, ignoreCase] = await Promise.all([
    runGit(root, ['ls-files', '--others', '--directory', '-z']),
    continuing ? undefined : runGit(root, ['ls-files', '-v', '-z']),
    runGit(root, ['config', '--bool', 'core.ignoreCase'], { allow: [1] }),
  ])
  if (tracked?.toString().split('\0').some(entry => /^[a-zS] /.test(entry))) {
    throw new Error(t('检测到跳过工作区检查或假定未修改的文件，请先恢复文件跟踪。', 'Clear the skip-worktree or assume-unchanged flags on the affected files first.'))
  }
  if (!others.length) return
  const fold = ignoreCase.toString().trim() === 'true'
  const key = (name: string) => fold ? name.normalize('NFC').toLowerCase() : name
  const files = new Set<string>()
  const parents = new Set<string>()
  const directories = new Set<string>()
  for (const file of others.toString().split('\0').filter(Boolean)) {
    const name = key(file.replace(/\/$/, ''))
    files.add(name)
    if (file.endsWith('/')) directories.add(name)
    for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) parents.add(name.slice(0, i))
  }
  const check = (data: Buffer) => {
    for (const file of data.toString().split('\0').filter(Boolean)) {
      const name = key(file)
      let collision = files.has(name) || parents.has(name)
      let inDirectory = false
      const parts = file.split('/')
      let prefix = ''
      for (let i = 0; !collision && i < parts.length; i++) {
        prefix = i === 0 ? parts[i] : prefix + '/' + parts[i]
        const path = key(prefix)
        // --directory avoids crawling ignored dependency trees. If the target
        // is inside one collapsed directory, only inspect its actual ancestors.
        if (directories.has(path)) inDirectory = true
        if (inDirectory) {
          const stat = lstatSync(join(root, prefix), { throwIfNoEntry: false })
          if (!stat) break
          collision = !stat.isDirectory() || i === parts.length - 1 || existsSync(join(root, prefix, '.git'))
        } else {
          collision = files.has(path)
        }
      }
      if (collision) throw new Error(t('可能覆盖未跟踪或忽略的文件，请先移走相关文件。涉及路径 {0}', 'Move untracked or ignored files that could be overwritten at {0} first.', file))
    }
  }
  const options = ['--name-only', '-z', '--no-renames', '--no-ext-diff']
  if (plan.mode === 'rebase-step') {
    // While stopped, an ignored file can appear at a path that Git will
    // silently replace on abort, or when replaying a later todo entry.
    if (plan.abort) {
      if (!oid.test(plan.original)) throw new Error(t('无法确认变基前的提交，请检查变基状态。', 'Could not verify the original commit. Check the rebase status.'))
      check(await runGit(root, ['diff', ...options, 'HEAD', plan.original, '--']))
    } else {
      const replay = /^[ \t]*(?:p(?:ick)?|r(?:eword)?|e(?:dit)?|s(?:quash)?|f(?:ixup)?)(?:[ \t]+-[cC])?[ \t]+([0-9a-f]{4,64})(?=\s|$)/gm
      const ids = Array.from(plan.todo.matchAll(replay), match => match[1])
      if (ids.length) check(await runGit(root, ['log', '--no-walk', '--format=', '--no-notes',
        '--no-show-signature', '--root', ...options, '--stdin', '--'], {input: ids.join('\n') + '\n'}))
    }
    return
  }
  const { mode, head, target, rows } = plan
  if (mode === 'reset' || mode === 'onto') check(await runGit(root, ['diff', ...options, head, target, '--']))
  if (rows.length) {
    const base = mode === 'onto' ? rows[0].hash + '^' : target
    check(await runGit(root, ['log', '--format=', '--no-notes', '--no-show-signature', '--root',
      ...options, head, ...(base ? ['^' + base] : []), '--']))
  }
}

// Git supplies the file to edit as $1. Both editor commands are constants. Only
// action names and full verified object IDs enter the todo list. Actual messages
// are private files in Git's per-worktree rebase directory, surviving conflicts
// and editor restarts until Git removes that directory on completion or abort.
const sequenceEditor = `sh -c '
  set -e
  cp "$BRANCHDESK_PLAN"/branchdesk-* "$(dirname "$1")/"
  cat "$BRANCHDESK_PLAN/branchdesk-todo" > "$1"
' branchdesk`

export const rebaseEditor = `sh -c '
  set -ef
  dir=$(git rev-parse --git-path rebase-merge)
  test -f "$dir/branchdesk-todo" && test -s "$dir/done" || exit 0
  last=$(tail -n 1 "$dir/done")
  set -- "$1" $last
  case "$2" in reword|r) ;; *) exit 0 ;; esac
  case "$3" in ""|*[!0-9a-f]*) exit 1 ;; esac
  hash=$(git rev-parse --verify "$3^{commit}")
  cat "$dir/branchdesk-$hash.msg" > "$1"
' branchdesk`

const commentChars = '#;@!%&|^=+:$~?'

function editorConfig(char: string) {
  if (char.length !== 1 || !commentChars.includes(char)) throw new Error(t('变基编辑器配置无效。', 'Invalid rebase editor configuration.'))
  return ['-c', 'core.commentChar=' + char, '-c', 'commit.cleanup=strip']
}

export async function rebaseConfig(root: string): Promise<string[]> {
  const dir = await git(root, 'rev-parse', '--absolute-git-dir')
  const file = join(dir, 'rebase-merge', 'branchdesk-comment')
  return existsSync(file) ? editorConfig(await readFile(file, 'utf8')) : []
}

function validateRows(plan: RewritePlan, fresh: RewritePlan) {
  if (plan.target !== fresh.target || plan.published !== fresh.published || plan.dirty !== fresh.dirty ||
      !Array.isArray(plan.rows) || plan.rows.length !== fresh.rows.length) throw new Error(stale)
  const byHash = new Map(fresh.rows.map(row => [row.hash, row]))
  const actions = ['pick', 'reword', 'squash', 'fixup', 'drop', 'edit']
  const todo: string[] = []
  const messages = new Map<string, string>()
  const firstChars = new Set<string>()
  let hasPrevious = false
  for (const [i, row] of plan.rows.entries()) {
    const source = byHash.get(row.hash)
    if (!source || !actions.includes(row.action) || typeof row.message !== 'string' || row.message.includes('\0')) {
      throw new Error(t('变基计划包含无效或重复的提交。', 'The rebase plan contains invalid or duplicate commits.'))
    }
    byHash.delete(row.hash)
    for (const text of [source.message, row.message]) {
      for (const line of text.split('\n')) if (line) firstChars.add(line[0])
    }
    if (plan.mode !== 'rebase' && (fresh.rows[i].hash !== row.hash || source.action !== row.action)) {
      throw new Error(t('只有交互式变基可以调整提交顺序和操作。', 'Only an interactive rebase can change the commit order or actions.'))
    }
    let action = row.action
    if (action === 'squash' || action === 'fixup') {
      if (!hasPrevious) throw new Error(t('首个保留的提交不能使用 squash 或 fixup。', 'The first retained commit cannot use squash or fixup.'))
      if (action === 'squash' && !row.message.trim()) action = 'fixup'
      else if (action === 'squash' && row.message !== source.message) throw new Error(t('请在合并后的首条提交中填写新消息。', 'Enter the new message in the first commit of the squash group.'))
    } else if (action !== 'drop') {
      hasPrevious = true
      if (action === 'pick' && row.message !== source.message && plan.mode !== 'onto') action = 'reword'
    }
    if (action === 'reword') {
      if (!row.message.trim()) throw new Error(t('提交消息不能为空。', 'The commit message cannot be empty.'))
      messages.set(row.hash, row.message)
    }
    todo.push(action + ' ' + row.hash)
  }
  if (!hasPrevious && !plan.target) throw new Error(t('至少保留一条提交。', 'Keep at least one commit.'))
  const comment = [...commentChars].find(char => !firstChars.has(char))
  if (!comment && (plan.mode === 'rebase' || plan.mode === 'squash')) throw new Error(t('未找到可安全区分提交消息的 Git 注释符。', 'Could not find a Git comment character that safely separates commit messages.'))
  return { todo: todo.join('\n') + '\n', messages, comment: comment || '#' }
}

async function guard(root: string, plan: RewritePlan, resetMode?: ResetMode) {
  const dirty = await inspect(root, plan)
  if (dirty !== plan.dirty || (plan.mode === 'onto' && await resolveBranch(root, plan.ref) !== plan.target)) {
    throw new Error(stale)
  }
  if (dirty && (plan.mode !== 'reset' || resetMode === 'hard')) {
    throw new Error(t('请先提交、搁置或储藏本地改动，再执行此操作。', 'Commit, shelve, or stash local changes first.'))
  }
  if (dirty && plan.mode === 'reset' && resetMode !== 'soft') {
    const staged = await runGit(root, ['diff', '--cached', '--name-only', '-z', '--ignore-submodules=none', plan.head, '--'])
    if (staged.length) throw new Error(t('暂存区有改动，请先妥善保存或选择 soft 重置。', 'Save the staged changes first or choose a soft reset.'))
  }
}

export async function applyRewrite(root: string, plan: RewritePlan, resetMode?: ResetMode): Promise<{ backup: string }> {
  const fresh = await planRewrite(root, plan)
  const { todo, messages, comment } = validateRows(plan, fresh)
  const { mode, head, target, branch } = fresh
  if (mode === 'reset' && (!resetMode || !['soft', 'mixed', 'keep', 'hard'].includes(resetMode))) {
    throw new Error(t('请明确选择重置模式。', 'Select a reset mode.'))
  }
  if (mode !== 'reset' || resetMode === 'hard' || resetMode === 'keep') await protectFiles(root, fresh)
  const interactive = mode === 'rebase' || mode === 'squash'
  const directory = interactive ? await mkdtemp(join(tmpdir(), 'branchdesk-plan-')) : undefined
  const backup = 'refs/branchdesk/backups/' + Date.now() + '-' + randomUUID()
  let saved = false
  try {
    if (directory) {
      await writeFile(join(directory, 'branchdesk-todo'), todo)
      await writeFile(join(directory, 'branchdesk-comment'), comment)
      for (const [hash, message] of messages) {
        await writeFile(join(directory, 'branchdesk-' + hash + '.msg'), message + '\n')
      }
    }
    await guard(root, fresh, resetMode)
    // Verify the source tip and create the backup in one ref transaction.
    await runGit(root, ['update-ref', '--stdin', '-z'], {
      input: ['verify refs/heads/' + branch, head, 'create ' + backup, head, ''].join('\0'),
    })
    saved = true
    // A reference-transaction hook or another Git client could have created
    // a previously absent file during backup. Hard reset must not erase it.
    if (mode === 'reset' && resetMode === 'hard') await protectFiles(root, fresh)
    await guard(root, fresh, resetMode)
    if (mode === 'reset') {
      await git(root, 'reset', '--' + resetMode, '--no-recurse-submodules', target, '--')
    } else {
      const args = [...(directory ? editorConfig(comment) : []), '-c', 'rebase.abbreviateCommands=false',
        '-c', 'rebase.missingCommitsCheck=error', 'rebase', '--no-update-refs', '--no-autostash',
        '--no-autosquash', '--no-rebase-merges', '--no-fork-point', '--empty=keep', '--reapply-cherry-picks']
      const env: NodeJS.ProcessEnv = { GIT_EDITOR: rebaseEditor }
      if (directory) {
        args.push('--interactive')
        env.GIT_SEQUENCE_EDITOR = sequenceEditor
        env.BRANCHDESK_PLAN = directory
      } else {
        args.push('--merge')
      }
      await runGit(root, [...args, target || '--root'], { env })
    }
    return { backup }
  } catch (error) {
    if (!saved) throw error
    throw new Error(t('{0}\n原分支备份 {1}', '{0}\nOriginal branch backup: {1}', (error instanceof Error ? error.message : String(error)), backup))
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true })
  }
}

// A native "edit" pause is detached at the commit recorded in amend. Its
// stopped-sha may differ after earlier commits were rewritten. The amend
// marker remains unchanged after a manual amend, so require the exact tip.
async function pausedState(root: string) {
  const dir = await git(root, 'rev-parse', '--absolute-git-dir')
  const state = join(dir, 'rebase-merge')
  if (!existsSync(join(state, 'amend')) || ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some(
    marker => existsSync(join(dir, marker)))) return
  const read = async (file: string) => (await readFile(join(state, file), 'utf8')).trim()
  const [amend, stopped, original, done, head, symbolic, conflicts] = await Promise.all([
    read('amend'), read('stopped-sha'), read('orig-head'), read('done'),
    git(root, 'rev-parse', '--verify', 'HEAD'),
    runGit(root, ['symbolic-ref', '-q', 'HEAD'], { allow: [1] }),
    runGit(root, ['ls-files', '--unmerged', '-z']),
  ])
  const edit = /^(?:edit|e)\s+([0-9a-f]+)\b/.exec(done.split('\n').at(-1) ?? '')
  if (symbolic.length || conflicts.length || amend !== head || !oid.test(stopped) || !oid.test(original) ||
      !edit || !stopped.startsWith(edit[1])) return
  return { dir, head, stopped, original, done }
}

export async function canAmendPaused(root: string): Promise<boolean> {
  return !!(await pausedState(root).catch(() => undefined))
}

export async function amendPaused(root: string, head: string, confirm: (detail: string) => Promise<boolean>) {
  const current = await pausedState(root)
  if (!current || current.head !== head) throw new Error(t('请确认变基正在编辑该提交，且没有未解决的冲突。', 'Verify that the rebase is editing this commit and that all conflicts are resolved.'))
  const diff = ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none', '-z', head, '--']
  const [snapshot, subject] = await Promise.all([
    runGit(root, diff), git(root, 'log', '-1', '--no-notes', '--no-show-signature', '--format=%s', head, '--'),
  ])
  if (!snapshot.length) throw new Error(t('请先暂存需要纳入这次修正的改动。', 'Stage the changes to include in the amended commit first.'))
  const fields = snapshot.toString().split('\0')
  const files = []
  for (let i = 0; i < fields.length - 1; i += 2) {
    files.push(fields[i].slice(-1) + '  ' + JSON.stringify(fields[i + 1]))
  }
  const detail = [
    head.slice(0, 8) + '  ' + subject, '',
    t('将全部 {0} 个已暂存文件纳入此提交，保留原消息和未暂存的改动。', 'Include all staged files ({0}) in this commit. The original message and unstaged changes will be preserved.', files.length),
    ...files.slice(0, 30), ...(files.length > 30 ? [t('另有 {0} 个文件', 'Additional files: {0}', (files.length - 30))] : []),
  ].join('\n')
  if (!await confirm(detail)) return false

  // Acquire the index lock only after confirmation. Commit using that copy to
  // prevent newly staged work slipping into the set the user just approved.
  const index = join(current.dir, 'index')
  const lock = index + '.lock'
  await copyFile(index, lock, constants.COPYFILE_EXCL).catch(error => {
    if (error.code === 'EEXIST') throw new Error(t('暂存区正被占用，请稍后再试。', 'The index is locked. Try again later.'))
    throw error
  })
  let committed = false
  try {
    const env = { GIT_INDEX_FILE: lock }
    const [fresh, latest] = await Promise.all([pausedState(root), runGit(root, diff, { env })])
    if (!fresh || fresh.head !== head || fresh.original !== current.original || fresh.stopped !== current.stopped ||
        fresh.done !== current.done || !snapshot.equals(latest)) {
      throw new Error(t('变基状态或暂存内容已变化，请刷新后重新确认。', 'The rebase state or staged changes have changed. Refresh and confirm again.'))
    }
    await runGit(root, ['commit', '--amend', '--no-edit'], { env })
    committed = true
    await rename(lock, index).catch(() => {
      throw new Error(t('修正已完成，但未能更新暂存区。请检查 {0}，不要重复提交。', 'Commit amended, but updating the index failed. Check {0} and do not commit again.', lock))
    })
    return await git(root, 'rev-parse', '--verify', 'HEAD')
  } finally {
    if (!committed) await rm(lock, { force: true })
  }
}
