import { posix } from 'node:path'
import { parse } from 'jsonc-parser'
import * as vscode from 'vscode'

type Associations = Record<string, string>
type Icon = { src: string } | { glyph: string, font: number, color?: string, size?: string }
export interface FileIconTheme {
  names: Associations
  extensions: Associations
  languages: Associations
  icons: Record<string, Icon>
  fonts: string[]
  file?: string
}
type Rules = { file?: string, fileNames?: Associations, fileExtensions?: Associations, languageIds?: Associations }
type Manifest = Rules & {
  light?: Rules, highContrast?: Rules
  iconDefinitions: Record<string, { iconPath?: string, fontCharacter?: string, fontColor?: string, fontId?: string, fontSize?: string }>
  fonts?: { id: string, size?: string, src: { path: string }[] }[]
}
type Language = { id: string, extensions?: string[], filenames?: string[] }

// Only the installed theme can supply asset paths. Git filenames are lookup keys, never URLs.
function relative(base: string, value: string) {
  if (!value || /^[/\\]|[:\\\0]/.test(value)) return
  const path = posix.join(base, value)
  if (path !== '..' && !path.startsWith('../')) return path
}

export async function loadFileIcons(webview: vscode.Webview) {
  const id = vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme')
  if (!id) return
  const extensions = vscode.extensions.all
  for (const extension of extensions) {
    const themes: { id: string, path: string }[] = extension.packageJSON.contributes?.iconThemes
    const match = Array.isArray(themes) && themes.find(theme => theme.id === id)
    if (!match) continue
    const manifest = relative('.', match.path)
    if (!manifest || !/\.jsonc?$/i.test(manifest)) return
    const root = extension.extensionUri
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, manifest))
    const data: Manifest = parse(new TextDecoder().decode(bytes), [], { allowTrailingComma: true })
    const kind = vscode.window.activeColorTheme.kind
    const variant = kind === vscode.ColorThemeKind.Light ? data.light :
      kind === vscode.ColorThemeKind.Dark ? undefined : data.highContrast
    const rules = (key: 'fileNames' | 'fileExtensions' | 'languageIds') => {
      const result: Associations = Object.create(null)
      for (const source of [data[key], variant?.[key]]) {
        for (const [name, icon] of Object.entries(source ?? {})) result[name.toLowerCase()] = icon
      }
      return result
    }
    const theme: FileIconTheme = {
      names: rules('fileNames'), extensions: rules('fileExtensions'), file: variant?.file ?? data.file,
      languages: Object.create(null), icons: Object.create(null), fonts: []
    }
    // Seti and other font themes use VS Code language IDs for most source files.
    const ids = rules('languageIds')
    for (const ext of extensions) {
      const languages: Language[] = ext.packageJSON.contributes?.languages
      if (!Array.isArray(languages)) continue
      for (const language of languages) {
        const icon = ids[language.id.toLowerCase()]
        if (!icon) continue
        for (const name of language.filenames ?? []) theme.languages[name.toLowerCase()] = icon
        for (const suffix of language.extensions ?? []) theme.languages['*' + suffix.toLowerCase()] = icon
      }
    }

    const base = posix.dirname(manifest)
    const directories = new Set<string>()
    function asset(value: string, allowed: RegExp) {
      const path = relative(base, value)
      if (!path || !allowed.test(path)) return
      directories.add(posix.dirname(path))
      return webview.asWebviewUri(vscode.Uri.joinPath(root, path)).toString()
    }
    const fonts = data.fonts ?? []
    theme.fonts = fonts.map(font => {
      for (const source of font.src) {
        const src = asset(source.path, /\.(woff2?|ttf|otf)$/i)
        if (src) return src
      }
      return ''
    })
    // Keep folder icons and unused theme variants out of the panel.
    const used = new Set([theme.file, ...Object.values(theme.names), ...Object.values(theme.extensions), ...Object.values(theme.languages)])
    for (const key of used) {
      if (!key) continue
      const def = data.iconDefinitions[key]
      if (def?.iconPath) {
        const src = asset(def.iconPath, /\.(svg|png|webp|gif|jpe?g)$/i)
        if (src) theme.icons[key] = { src }
      } else if (def?.fontCharacter) {
        const font = def.fontId ? fonts.findIndex(f => f.id === def.fontId) : 0
        if (!theme.fonts[font]) continue
        const hex = /^\\([0-9a-f]{1,6})$/i.exec(def.fontCharacter)
        const glyph = hex ? String.fromCodePoint(parseInt(hex[1], 16)) : def.fontCharacter
        if ([...glyph].length === 1) theme.icons[key] = { glyph, font, color: def.fontColor, size: def.fontSize ?? fonts[font].size }
      }
    }
    return { theme, roots: Array.from(directories, dir => vscode.Uri.joinPath(root, dir)) }
  }
}
