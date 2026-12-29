import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { FileIconTheme } from '../src/fileIcons'
import { FileIconFallback } from './fileIconFallback'

const Theme = createContext<FileIconTheme | undefined>(undefined)

export function FileIconProvider({children}: {children: ReactNode}) {
  const [theme, setTheme] = useState<FileIconTheme>()
  useEffect(() => {
    let faces: FontFace[] = []
    function reset() {
      for (const face of faces) document.fonts.delete(face)
      faces = []
    }
    async function receive({data}: MessageEvent) {
      if (data?.event !== 'fileIcons') return
      reset()
      const next: FileIconTheme | undefined = data.theme
      if (!next?.fonts.length) return setTheme(next)
      const current = faces
      const fonts = await Promise.all(next.fonts.map(async (src, index) => {
        if (!src) return ''
        try {
          const face = new FontFace('gitkite-file-' + index, 'url(' + JSON.stringify(src) + ')')
          current.push(face)
          await face.load()
          if (current === faces) document.fonts.add(face)
          return face.family
        } catch { return '' }
      }))
      if (current === faces) setTheme({...next, fonts})
    }
    window.addEventListener('message', receive)
    return () => { reset(); window.removeEventListener('message', receive) }
  }, [])
  return <Theme.Provider value={theme}>{children}</Theme.Provider>
}

// Names beat extensions, longest suffix first (e.g. "d.ts" before "ts").
export function resolveFileIcon(theme: FileIconTheme, path: string) {
  const parts = path.toLowerCase().split(/[\\/]/)
  const name = parts.pop()!
  const parent = parts.pop()
  const get = (map: Record<string, string>, key: string) => Object.hasOwn(map, key) ? map[key] : undefined
  const match = (map: Record<string, string>, key: string) =>
    (parent && get(map, parent + '/' + key)) || get(map, key)
  let id = match(theme.names, name)
  let language = get(theme.languages, name)
  for (let i = name.indexOf('.'); !id && i >= 0; i = name.indexOf('.', i + 1)) {
    id = match(theme.extensions, name.slice(i + 1))
    language ??= get(theme.languages, '*' + name.slice(i))
  }
  id ??= language ?? theme.file
  return id && Object.hasOwn(theme.icons, id) ? theme.icons[id] : undefined
}

export function FileIcon({path}: {path: string}) {
  const theme = useContext(Theme)
  const icon = theme && resolveFileIcon(theme, path)
  const [failed, setFailed] = useState<typeof icon>()
  if (icon && 'src' in icon && failed !== icon) {
    return <img className="file-type-icon" src={icon.src} alt="" draggable={false} aria-hidden="true"
      onError={() => setFailed(icon)}/>
  }
  if (icon && 'glyph' in icon && theme?.fonts[icon.font]) {
    return <span className="file-type-icon" aria-hidden="true" data-glyph={icon.glyph}
      style={{fontFamily:theme.fonts[icon.font], fontSize:icon.size ?? '100%', color:icon.color}}/>
  }
  return <span className="file-type-icon" aria-hidden="true"><FileIconFallback path={path}/></span>
}
