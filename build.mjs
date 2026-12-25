import { build } from 'esbuild'

const common = { bundle: true, outdir: 'dist', logLevel: 'info', minify: true }
await build({ ...common, entryPoints: ['src/extension.ts'], platform: 'node', target: 'node18', external: ['vscode'] })
await build({
  ...common,
  entryPoints: ['web/log.tsx', 'web/commit.tsx'],
  target: 'chrome120',
  define: { 'process.env.NODE_ENV': '"production"' }
})
