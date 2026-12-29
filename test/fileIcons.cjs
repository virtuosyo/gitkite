const {test} = require('node:test')
const assert = require('node:assert/strict')
const {posix} = require('node:path')
const {buildSync} = require('esbuild')
const {createElement} = require('react')
const {renderToStaticMarkup} = require('react-dom/server')

function load(file, vscode) {
  const code = buildSync({
    entryPoints:[require.resolve(file)], format:'cjs', platform:'node',
    packages:'external', bundle:true, write:false
  }).outputFiles[0].text
  const api = {}
  new Function('module','require',code)(api, id => id === 'vscode' ? vscode : require(id))
  return api.exports
}

const {resolveFileIcon, FileIcon} = load('../web/fileIcon.tsx')
const host = {asWebviewUri: path => 'local:' + path}
function fixture(data, kind = 2, path = 'dist/icons.json') {
  const vscode = {
    extensions:{all:[
      {extensionUri:'/installed/theme', packageJSON:{contributes:{iconThemes:[{id:'example', path}]}}},
      {packageJSON:{contributes:{languages:[
        {id:'typescriptreact', extensions:['.tsx']}, {id:'json', extensions:['.json'], filenames:['.eslintrc']}
      ]}}}
    ]},
    workspace:{
      getConfiguration:() => ({get:() => 'example'}),
      fs:{readFile:async file => {
        assert.equal(file, '/installed/theme/dist/icons.json')
        return Buffer.from('// local theme\n' + JSON.stringify(data))
      }}
    },
    Uri:{joinPath:posix.join}, ColorThemeKind:{Light:1, Dark:2}, window:{activeColorTheme:{kind}}
  }
  return load('../src/fileIcons.ts', vscode).loadFileIcons(host)
}

test('File names win over compound suffixes, languages and defaults, including historical paths', async () => {
  const paths = ['package','declaration','ts','json','type','common','special','other']
  const {theme, roots} = await fixture({
    iconDefinitions:Object.fromEntries(paths.map(id => [id, {iconPath:'../icons/'+id+'.svg'}])),
    fileNames:{'Package.json':'package', 'test.d.ts':'special', 'fixtures/test.d.ts':'common'},
    fileExtensions:{ts:'ts', 'D.TS':'declaration', json:'json'},
    languageIds:{typescriptreact:'type', json:'common'}, file:'other'
  })
  assert.deepEqual(roots, ['/installed/theme/icons'])
  const transported = JSON.parse(JSON.stringify(theme))
  for (const [path, expected] of [
    ['dir.ts/no-extension','other'], ['src/PACKAGE.JSON','package'], ['dir/file.JsoN','json'],
    ['dir/file.TSX','type'], ['dir\\file.d.ts','declaration'], ['src/test.d.ts','special'],
    ['src/Fixtures/test.d.ts','common'], ['src/test.ts','ts'], ['.eslintrc','common'],
    ['src/constructor','other'], ['__proto__','other']
  ]) assert.equal(resolveFileIcon(transported,path).src, 'local:/installed/theme/icons/'+expected+'.svg', path)
})

test('Seti-style glyphs use a local font and honor per-theme overrides', async () => {
  for (const [kind, color] of [[1,'#224466'],[2,'#abcdef'],[3,'#ffffff']]) {
    const {theme} = await fixture({
      fonts:[{id:'seti', src:[{path:'./seti.woff'}], size:'150%'}],
      iconDefinitions:{
        dark:{fontCharacter:'\\E07D', fontColor:'#abcdef'},
        light:{fontCharacter:'\\E07d', fontColor:'#224466'},
        contrast:{fontCharacter:'\uE07D', fontColor:'#ffffff'}
      },
      languageIds:{typescriptreact:'dark'}, light:{languageIds:{typescriptreact:'light'}},
      highContrast:{languageIds:{typescriptreact:'contrast'}}
    },kind)
    assert.deepEqual(theme.fonts,['local:/installed/theme/dist/seti.woff'])
    assert.deepEqual(resolveFileIcon(theme,'renamed.tsx'),{glyph:'\uE07D', font:0, color, size:'150%'})
  }
})

test('An icon theme cannot point the webview to outside resources or unrelated file types', async () => {
  assert.equal(await fixture({},2,'../outside.json'), undefined)
  const invalid = ['https://example.org/a.svg','../../outside.svg','/outside.svg','..\\..\\file.svg','./file.js','data:image/png,invalid.png']
  const {theme, roots} = await fixture({
    fileExtensions:Object.fromEntries(invalid.map((_,i) => [String(i),String(i)])),
    iconDefinitions:invalid.map(iconPath => ({iconPath}))
  })
  assert.deepEqual(roots,[])
  assert.deepEqual(Object.keys(theme.icons),[])
})

test('Built-in icons are decorative and distinguish common file types without a theme', () => {
  const names = ['App.tsx','app.TS','app.js','site.css','data.json','photo.png','README.md',
    '.env.local','.gitignore','package-lock.json','package.json','unknown.xyz']
  const icons = names.map(path => {
    const html = renderToStaticMarkup(createElement(FileIcon,{path}))
    assert.match(html,/aria-hidden="true"/)
    assert.doesNotMatch(html,/<img/)
    return html.match(/class="lucide (lucide-[\w-]+)"/)[1]
  })
  assert.equal(new Set(icons).size,names.length)
  assert.equal(icons.at(-1),'lucide-file')
})
