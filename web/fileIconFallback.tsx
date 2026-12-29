import {
  Atom, BookOpen, CodeXml, Database, File, FileArchive, FileAudio, FileCode, FileCode2,
  FileCog, FileImage, FileJson2, FileKey, FileLock, FileSpreadsheet, FileText, FileType,
  FileVideo, GitFork, Package, Palette, Terminal, type LucideIcon
} from 'lucide-react'

// Ordered so exact names and compound extensions win over generic suffixes.
const rules: [RegExp, LucideIcon][] = [
  [/^\.(gitignore|gitmodules|gitattributes|gitkeep)$/, GitFork],
  [/^\.env(?:\.|$)|\.env$/, FileKey],
  [/^(package-lock\.json|pnpm-lock\.yaml|npm-shrinkwrap\.json)$|\.lock$/, FileLock],
  [/^(package\.json|dockerfile|cargo\.toml)$/, Package],
  [/^(tsconfig|jsconfig)(\..*)?\.json$|^(makefile|\.editorconfig)$/, FileCog],
  [/\.[cm]?[tj]sx$/, Atom],
  [/\.[cm]?ts$/, FileType],
  [/\.[cm]?js$/, FileCode2],
  [/\.(s?css|sass|less|styl)$/, Palette],
  [/\.(html?|xml|vue|svelte)$/, CodeXml],
  [/\.(jsonc?|json5|jsonl)$/, FileJson2],
  [/\.(ini|conf|cfg|ya?ml|toml|properties|plist|gradle)$/, FileCog],
  [/\.(png|jpe?g|svg|gif|bmp|webp|avif|ico|tiff?|heic)$/, FileImage],
  [/\.(mp4|mkv|mov|webm|avi)$/, FileVideo],
  [/\.(mp3|wav|flac|ogg|m4a|aac)$/, FileAudio],
  [/\.(zip|gz|tar|7z|rar|xz|bz2)$/, FileArchive],
  [/\.(mdx?|markdown|rst)$|^readme$/, BookOpen],
  [/\.(txt|log|pdf|docx?)$|^license$/, FileText],
  [/\.(csv|tsv|xlsx?)$/, FileSpreadsheet],
  [/\.(sql|sqlite3?|db)$/, Database],
  [/\.(sh|bash|zsh|fish|bat|cmd|ps1)$/, Terminal],
  [/\.(dart|java|kts?|swift|mm?|hpp|h|py|go|rs|cpp|c|cc|cs|rb|php|lua|scala)$/, FileCode]
]

export function FileIconFallback({path}: {path: string}) {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const Icon = rules.find(([pattern]) => pattern.test(name))?.[1] ?? File
  return <Icon aria-hidden="true"/>
}
