import { locale, t } from './i18n'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { blameDiff, previousLine, readBlame, type BlameLine, type BlameSource } from './annotate'
import type { RevisionFile } from './types'

interface Services {
  rootFor(uri: vscode.Uri): string | undefined
  showLog(root: string, hash: string): Promise<void>
  showDiff(root: string, file: RevisionFile, line?: number): Promise<void>
  showVersion(root: string, hash: string, filename: string, line?: number): Promise<void>
}

interface Link {
  uri: string
  version: number
  line: number
  action: string
}

const detailsCommand = 'branchdesk.blameDetails'
const pageSize = 512
const clock = new Intl.DateTimeFormat(locale, {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function sourceFor(document: vscode.TextDocument, services: Services): BlameSource | undefined {
  const { uri } = document
  const root = services.rootFor(uri)
  if (!root) return
  if (uri.scheme === 'branchdesk') {
    const [, revision, ...name] = uri.path.split('/')
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)) return { root, file: name.join('/'), revision }
  }
  if (uri.scheme === 'file') {
    const file = path.relative(root, uri.fsPath).split(path.sep).join('/')
    if (file && !file.startsWith('../') && !path.isAbsolute(file)) return { root, file }
  }
}

function label(info: BlameLine, full: boolean) {
  if (!info.hash) return t('尚未提交', 'Uncommitted')
  const date = clock.format(info.date)
  return full ? info.hash.slice(0, 8) + '  ' + date.split(/,? /)[0] + '  ' + info.author.slice(0, 10)
    : info.author + t('，', ', ') + date + '  ·  ' + info.subject.slice(0, 140)
}

function actions(info: BlameLine) {
  const items = [{ label: t('查看差异', 'Show Diff'), action: 'diff' }]
  if (info.hash) {
    items.push({ label: t('在 Git 日志中显示', 'Show in Git Log'), action: 'log' })
    if (info.previous) items.push({ label: t('追溯上一版', 'Trace Previous Revision'), action: 'previous' })
    items.push({ label: t('复制提交哈希', 'Copy Commit Hash'), action: 'copy' })
  }
  return items
}

function hover(doc: vscode.TextDocument, line: number, info: BlameLine) {
  const text = new vscode.MarkdownString()
  text.isTrusted = { enabledCommands: [detailsCommand] }
  text.appendText(label(info, false))
  if (info.hash) text.appendMarkdown('  \n`' + info.hash.slice(0, 8) + '`')
  const links = actions(info).map(({ label, action }) => {
    const link: Link = { uri: doc.uri.toString(), version: doc.version, line, action }
    return '[' + label + '](command:' + detailsCommand + '?' + encodeURIComponent(JSON.stringify([link])) + ')'
  })
  return text.appendMarkdown('\n\n' + links.join('  ·  '))
}

function builtInInline(doc?: vscode.TextDocument) {
  return doc?.uri.scheme === 'file' &&
    vscode.workspace.getConfiguration('git.blame').get('editorDecoration.enabled', false)
}

function inlineEnabled(doc: vscode.TextDocument) {
  return vscode.workspace.getConfiguration('branchdesk', doc).get('inlineBlame', true) && !builtInInline(doc)
}

interface Cache {
  version: number
  root: string
  pages: Map<number, ReturnType<typeof readBlame>>
}

export function registerBlame(context: vscode.ExtensionContext, services: Services): () => void {
  const color = new vscode.ThemeColor('editorCodeLens.foreground')
  const inline = vscode.window.createTextEditorDecorationType({ after: { color, margin: '0 0 0 3ch', fontStyle: 'italic' } })
  const annotations = vscode.window.createTextEditorDecorationType({ before: {
    color, margin: '0 2ch 0 0', width: '38ch', backgroundColor: new vscode.ThemeColor('editorGutter.background'),
  } })
  const expanded = new WeakSet<vscode.TextDocument>()
  let cache = new WeakMap<vscode.TextDocument, Cache>()
  let active: vscode.TextEditor | undefined
  let timer: NodeJS.Timeout | undefined
  let generation = 0
  let typingUntil = 0

  // Nearby cursor moves, scrolling, and hover commands share the same in-flight lookup.
  function page(doc: vscode.TextDocument, source: BlameSource, line: number) {
    let entry = cache.get(doc)
    if (!entry || entry.version !== doc.version || entry.root !== source.root) {
      entry = { version: doc.version, root: source.root, pages: new Map() }
      cache.set(doc, entry)
    }
    const first = Math.floor((line - 1) / pageSize) * pageSize + 1
    let pending = entry.pages.get(first)
    if (!pending) {
      if (doc.isDirty && doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > 4_000_000) {
        throw new Error(t('文件较大，请先保存再查看行注解。', 'This file is large. Save it before viewing blame.'))
      }
      const last = Math.min(first + pageSize - 1, doc.lineCount)
      pending = readBlame(source, first, last, doc.isDirty ? doc.getText() : undefined)
      if (entry.pages.size >= 12) entry.pages.delete(entry.pages.keys().next().value!)
      entry.pages.set(first, pending)
    }
    return pending
  }

  async function draw(editor: vscode.TextEditor, token: number) {
    const doc = editor.document
    const source = sourceFor(doc, services)
    const full = expanded.has(doc)
    if (!source || (!full && !inlineEnabled(doc))) return
    const lines = new Set<number>()
    if (full) {
      for (const range of editor.visibleRanges) {
        for (let i = range.start.line; i <= range.end.line; i++) lines.add(i + 1)
      }
    } else {
      lines.add(editor.selection.active.line + 1)
    }
    if (doc.lineAt(doc.lineCount - 1).range.isEmpty) lines.delete(doc.lineCount)
    const pages = new Map<number, ReturnType<typeof readBlame>>()
    for (const line of lines) {
      const index = Math.floor((line - 1) / pageSize)
      if (!pages.has(index)) pages.set(index, page(doc, source, line))
    }
    const blocks = await Promise.all(pages.values())
    if (generation !== token || doc.isClosed) return
    const decorations: vscode.DecorationOptions[] = []
    for (const block of blocks) {
      for (const [number, info] of block) {
        if (!lines.has(number)) continue
        const length = doc.lineAt(number - 1).text.length
        // Keep the annotation hover at the edge of the line, clear of symbol hovers.
        const start = full ? 0 : Math.max(0, length - 1)
        const range = new vscode.Range(number - 1, start, number - 1, Math.min(length, start + 1))
        const contentText = label(info, full)
        decorations.push({
          range, hoverMessage: hover(doc, number, info),
          renderOptions: full ? { before: { contentText } } : { after: { contentText } },
        })
      }
    }
    editor.setDecorations(full ? annotations : inline, decorations)
  }

  function clear(editor: vscode.TextEditor) {
    editor.setDecorations(inline, [])
    editor.setDecorations(annotations, [])
  }

  function schedule(wait = 80, reset = false) {
    const editor = vscode.window.activeTextEditor
    const token = ++generation
    clearTimeout(timer)
    if (active !== editor) typingUntil = 0
    if (active && (reset || active !== editor)) clear(active)
    active = editor
    if (!editor) return
    // Untracked files and new repositories may have no history. Only report
    // errors for explicit commands, never while the user is typing or scrolling.
    timer = setTimeout(() => void draw(editor, token).catch(() => {}), Math.max(wait, typingUntil - Date.now()))
  }

  function refresh() {
    cache = new WeakMap()
    schedule(100, true)
  }

  async function command(toggle: boolean, link?: Link) {
    const editor = vscode.window.activeTextEditor
    const doc = editor?.document
    const source = doc && sourceFor(doc, services)
    if (!editor || !doc || !source) throw new Error(t('请先打开仓库中的文本文件或历史版本。', 'Open a text file or revision in the repository first.'))
    if (toggle && expanded.delete(doc)) return schedule(0, true)
    const version = doc.version
    if (link && (link.uri !== doc.uri.toString() || link.version !== version)) return
    let number = link?.line ?? editor.selection.active.line + 1
    if (number < 1 || number > doc.lineCount) return
    if (number === doc.lineCount && doc.lineAt(number - 1).range.isEmpty) {
      if (!toggle || number === 1) throw new Error(t('这一行没有提交记录。', 'No commit found for this line.'))
      number--
    }
    const info = (await page(doc, source, number)).get(number)
    if (editor !== vscode.window.activeTextEditor || doc.version !== version) return
    if (toggle) {
      expanded.add(doc)
      return schedule(0, true)
    }
    if (!info) throw new Error(t('这一行没有提交记录。', 'No commit found for this line.'))
    const action = link?.action ?? (await vscode.window.showQuickPick(actions(info), { title: label(info, false) }))?.action
    if (action === 'diff') return services.showDiff(source.root, blameDiff(info), info.originalLine)
    if (!info.hash) return
    if (action === 'log') return services.showLog(source.root, info.hash)
    if (action === 'copy') return vscode.env.clipboard.writeText(info.hash)
    if (action === 'previous' && info.previous) {
      const line = await previousLine(source.root, info)
      return services.showVersion(source.root, info.previous.hash, info.previous.path, line)
    }
  }

  async function toggleInline() {
    const doc = vscode.window.activeTextEditor?.document
    const config = vscode.workspace.getConfiguration('branchdesk', doc)
    const setting = config.inspect<boolean>('inlineBlame')
    const scope = setting?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
      : setting?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global
    const enabled = !config.get('inlineBlame', true)
    await config.update('inlineBlame', enabled, scope)
    if (enabled && builtInInline(doc)) {
      void vscode.window.showInformationMessage(t('当前使用 VS Code 自带的行尾注解。关闭 git.blame.editorDecoration.enabled 后将显示 GitKite 注解。', 'VS Code inline blame is active. Turn off git.blame.editorDecoration.enabled to use GitKite inline blame.'))
    }
  }

  function report(error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    void vscode.window.showInformationMessage(/no such path|no such ref|no such file|no commits yet|bad revision/i.test(message)
      ? t('这个文件还没有提交记录。', 'This file has no commits yet.') : message)
  }

  context.subscriptions.push(
    inline, annotations,
    vscode.commands.registerCommand('branchdesk.toggleInlineBlame', () => toggleInline().catch(report)),
    vscode.commands.registerCommand('branchdesk.toggleBlame', () => command(true).catch(report)),
    vscode.commands.registerCommand(detailsCommand, (link?: Link) => command(false, link?.action ? link : undefined).catch(report)),
    vscode.window.onDidChangeActiveTextEditor(() => schedule(0)),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor === active && !expanded.has(textEditor.document)) schedule()
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
      if (textEditor === active && expanded.has(textEditor.document)) schedule(40)
    }),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      cache.delete(document)
      if (document === active?.document) {
        // A selection event follows each typed character and must not shorten this delay.
        typingUntil = Date.now() + 350
        schedule(350, true)
      }
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('branchdesk.inlineBlame') || event.affectsConfiguration('git.blame')) schedule(0, true)
    }),
    { dispose() { clearTimeout(timer); generation++ } }
  )
  schedule()
  return refresh
}
