import { t } from './i18n'
import * as vscode from 'vscode'
import * as path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { git, runGit } from './git'
import type { Change, RevisionFile } from './types'

export function workFile(root: string, filename: string) {
  const file = path.resolve(root, filename)
  const rel = path.relative(root, file)
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(t('路径超出当前仓库。', 'The path is outside the current repository.'))
  }
  return vscode.Uri.file(file)
}

// A read-only file system lets the native diff editor handle both images and text.
export class Snapshots implements vscode.FileSystemProvider {
  private events = new vscode.EventEmitter<vscode.FileChangeEvent[]>()
  readonly onDidChangeFile = this.events.event
  private previews = new Map<string, Buffer>()
  private roots = new Map<string, string>()

  dispose() { this.events.dispose() }
  register(root: string) {
    const id = createHash('sha256').update(root).digest('hex')
    this.roots.set(id, root)
    return id
  }
  rootFor(uri: vscode.Uri) { return this.roots.get(uri.authority) }

  async version(root: string, revision: string, filename: string, line?: number) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error(t('请选择有效的历史版本。', 'Select a valid revision.'))
    const uri = this.uri(root,revision,filename)
    const options: vscode.TextDocumentShowOptions = { preview: true }
    if (line) options.selection = new vscode.Range(line-1,0,line-1,0)
    await vscode.window.showTextDocument(uri, options)
  }
  watch() { return new vscode.Disposable(() => {}) }
  createDirectory(): never { throw vscode.FileSystemError.NoPermissions() }
  writeFile(): never { throw vscode.FileSystemError.NoPermissions() }
  delete(): never { throw vscode.FileSystemError.NoPermissions() }
  rename(): never { throw vscode.FileSystemError.NoPermissions() }
  readDirectory(): never { throw vscode.FileSystemError.FileNotADirectory() }

  private source(uri: vscode.Uri) {
    const root = this.roots.get(uri.authority)
    if (!root) throw vscode.FileSystemError.FileNotFound(uri)
    const [revision, ...parts] = uri.path.slice(1).split('/')
    const filename = parts.join('/')
    workFile(root, filename)
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw vscode.FileSystemError.FileNotFound(uri)
    return { root, spec: revision + ':' + filename }
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const data = this.previews.get(uri.toString())
    let size = data?.length ?? 0
    if (!data && !uri.path.startsWith('/empty/')) {
      const {root, spec} = this.source(uri)
      size = Number(await git(root, 'cat-file', '-s', spec))
    }
    return { type: vscode.FileType.File, size, mtime: 1, ctime: 1, permissions: vscode.FilePermission.Readonly }
  }

  async readFile(uri: vscode.Uri) {
    const data = this.previews.get(uri.toString())
    if (data) return data
    if (uri.path.startsWith('/empty/')) return Buffer.alloc(0)
    const {root, spec} = this.source(uri)
    return runGit(root, ['cat-file', 'blob', spec])
  }

  private uri(root: string, revision: string, filename: string) {
    const working = workFile(root, filename)
    if (revision === 'WORKTREE') return working
    const id = this.register(root)
    return vscode.Uri.from({ scheme: 'branchdesk', authority: id, path: '/' + (revision || 'empty') + '/' + filename })
  }

  async open(root: string, file: RevisionFile, line?: number, pin = false, preserveFocus = true) {
    const left = this.uri(root, file.before, file.oldPath || file.path)
    const right = this.uri(root, file.after, file.path)
    const label = (rev: string) => rev === 'WORKTREE' ? t('工作区', 'Working Tree') : rev.slice(0, 8) || t('空', 'Empty')
    const title = path.basename(file.path) + '  ·  ' + label(file.before) + ' ↔ ' + label(file.after)
    const options: vscode.TextDocumentShowOptions = { preview: !pin, preserveFocus }
    if (line) options.selection = new vscode.Range(line - 1, 0, line - 1, 0)
    await vscode.commands.executeCommand('vscode.diff', left, right, title, options)
  }

  async local(root: string, file: Change, line?: number) {
    const xy = file.index + file.worktree
    const added = xy === '??' || file.index === 'A' || file.index === 'C'
    const deleted = file.worktree === 'D' || (file.index === 'D' && file.worktree === ' ')
    const before = added ? '' : await git(root, 'rev-parse', 'HEAD')
    return this.open(root, { path: file.path, oldPath: file.oldPath, before, after: deleted ? '' : 'WORKTREE', status: xy }, line)
  }

  async preview(text: string) {
    const uri = vscode.Uri.from({ scheme: 'branchdesk', authority: 'preview', path: '/' + randomUUID() + t('/本次提交.diff', '/Commit Preview.diff') })
    this.previews.set(uri.toString(), Buffer.from(text || t('# 本次仅修正提交信息', '# Only the commit message will be amended')))
    const doc = await vscode.workspace.openTextDocument(uri)
    const dispose = vscode.workspace.onDidCloseTextDocument(closed => {
      if (closed === doc) {
        this.previews.delete(uri.toString())
        dispose.dispose()
      }
    })
    await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: true })
  }
}
