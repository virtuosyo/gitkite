const {test} = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const {buildSync} = require('esbuild')

test('Manifest strings have both English defaults and Chinese translations', () => {
  const manifest = JSON.stringify(require('../package.json'))
  const keys = [...new Set([...manifest.matchAll(/"%([^%"]+)%"/g)].map(m => m[1]))].sort()
  const en = require('../package.nls.json')
  const zh = require('../package.nls.zh.json')
  assert.ok(keys.includes('command.showLog'))
  assert.doesNotMatch(manifest, /\p{Script=Han}/u)
  for (const bundle of [zh,en]) {
    assert.deepEqual(Object.keys(bundle).sort(), keys)
    for (const key of keys) assert.ok(bundle[key].trim(), key)
  }
  assert.doesNotMatch(JSON.stringify(en), /\p{Script=Han}/u)
})

// Exercise initialization order with the same module-level labels used in both panels.
function bundle(host) {
  return buildSync({
    stdin: {
      contents: (host ? "import './hostLanguage';" : '') +
        "export {locale,t} from './i18n'; export {branchStyles} from './branchIcons'",
      resolveDir:path.resolve(__dirname, '../src')
    },
    platform:host ? 'node' : 'browser', format:'cjs', external:['vscode'], bundle:true, write:false
  }).outputFiles[0].text
}

test('Host display language and webview lang agree, including regional codes and English fallback', () => {
  const host = new Function('module','require',bundle(true))
  const panel = new Function('module','document',bundle(false))
  for (const [language,expected] of [['zh-cn','zh-CN'],['ZH-TW','zh-CN'],['zh','zh-CN'],['en-GB','en'],['en','en'],['ja','en']]) {
    const backend = {}, frontend = {}
    host(backend, id => {
      assert.equal(id, 'vscode')
      return {env:{language}}
    })
    panel(frontend, {documentElement:{lang:backend.exports.locale}})
    for (const api of [backend.exports,frontend.exports]) {
      assert.equal(api.locale,expected)
      const zh = expected === 'zh-CN'
      assert.equal(api.branchStyles.classic,zh ? '经典三节点' : 'Classic three nodes')
      const name = '功能/{1}-$&'
      assert.equal(api.t('{0} 到 {1}','{1} from {0}',name,'main'),zh ? name+' 到 main' : 'main from '+name)
    }
  }
})
