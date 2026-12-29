import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { createRequire, isBuiltin } from 'node:module'
import { runInNewContext } from 'node:vm'

const common = { bundle: true, outdir: 'dist', logLevel: 'info', minify: true }
// jsonc-parser's UMD entry uses indirect require calls that esbuild cannot bundle.
await build({
  ...common, entryPoints: ['src/extension.ts'], platform: 'node', target: 'node18',
  mainFields: ['module', 'main'], external: ['vscode']
})
// A VSIX ships without node_modules. Check startup with only the host API and Node built-ins.
const require = createRequire(import.meta.url)
const entry = { exports: {} }
runInNewContext(await readFile('dist/extension.js', 'utf8'), {
  module: entry, exports: entry.exports,
  require(id) {
    if (id === 'vscode') return { env: { language: 'en' } }
    if (isBuiltin(id)) return require(id)
    throw new Error('Missing bundled dependency: ' + id)
  }
}, { filename: 'dist/extension.js' })
if (typeof entry.exports.activate !== 'function') throw new Error('Missing extension activation function')

await build({
  ...common,
  entryPoints: ['web/log.tsx', 'web/commit.tsx'],
  target: 'chrome120',
  define: { 'process.env.NODE_ENV': '"production"' }
})
