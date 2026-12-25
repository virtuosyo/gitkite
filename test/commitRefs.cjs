const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const bundle = buildSync({
  entryPoints: [require.resolve('../web/commitRefs.tsx')],
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external'
})
const api = {}
new Function('module', 'require', bundle.outputFiles[0].text)(api, require)
const { CommitRefs, indexCommitRefs } = api.exports

function render(names, refs) {
  const byHash = indexCommitRefs(refs)
  return renderToStaticMarkup(createElement(CommitRefs, { names, refs: byHash.get('a') }))
}

test('Commit decorations match the correct revision and preserve Git order', () => {
  const html = render(['v1', 'release', 'origin/release'], [
    { hash: 'a', name: 'release', kind: 'local' },
    { hash: 'a', name: 'v1', kind: 'tag' },
    { hash: 'b', name: 'release', kind: 'tag' },
    { hash: 'a', name: 'origin/release', kind: 'remote' }
  ])
  assert.ok(html.includes('title="v1\nrelease\norigin/release"'))
  assert.match(html, /badge tag.*badge local/)
  assert.equal(html.match(/class="badge /g).length, 2)
  assert.match(html, /extra-count" aria-label="origin\/release">\+1/)
  assert.match(html, /compact-count" aria-label="release, origin\/release">\+2/)
})

test('Same-name tags and branches keep distinct icons, and remote names stay literal', () => {
  const html = render(['stable', 'stable'], [
    { hash: 'a', name: 'stable', kind: 'tag' },
    { hash: 'a', name: 'stable', kind: 'local' }
  ])
  assert.match(html, /badge tag.*badge local/)
  const remote = render(['origin/a&b'], [{ hash: 'a', name: 'origin/a&b', kind: 'remote' }])
  assert.match(remote, /badge remote.*origin\/a&amp;b/)
  assert.doesNotMatch(remote, /<small/)
  assert.match(render(['HEAD'], []), />HEAD<\/span>/)
})
