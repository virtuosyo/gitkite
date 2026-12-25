const {test}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {buildSync}=require('esbuild')
function load(file,lang) {
  const code=buildSync({entryPoints:[path.resolve(__dirname,file)],bundle:true,write:false,
    format:'cjs',platform:'node',target:'node18'}).outputFiles[0].text
  const mod={exports:{}}
  new Function('module','document',code)(mod,{documentElement:{lang}})
  return mod.exports
}
test('Branch icon choices match the settings and only known IDs reach webviews',()=>{
  const {properties}=require('../package.json').contributes.configuration
  const setting=properties['branchdesk.branchIcon']
  const {branchStyles,defaultBranchStyle,isBranchStyle}=load('../src/branchIcons.ts','zh-CN')
  assert.equal(defaultBranchStyle,'classic')
  assert.equal(setting.default,defaultBranchStyle)
  assert.deepEqual(setting.enum,Object.keys(branchStyles))
  for(const [lang,messages] of [['zh-CN',require('../package.nls.zh.json')],['en',require('../package.nls.json')]]) {
    const labels=setting.enumItemLabels.map(key=>messages[key.slice(1,-1)])
    assert.deepEqual(labels,Object.values(load('../src/branchIcons.ts',lang).branchStyles))
  }
  for(const value of setting.enum)assert.ok(isBranchStyle(value))
  for(const value of [null,undefined,[],{},'__proto__','toString','classic"','unknown'])assert.equal(isBranchStyle(value),false)
})
const {branchTree}=load('../web/refTree.ts','zh-CN')
const local='refs/heads/',remote='refs/remotes/',tag='refs/tags/'
const ref=(name,date,kind='local')=>({name,kind,date,fullName:({local,remote,tag})[kind]+name})
const refs=[
  ref('app_10',2),ref('app_9',1),ref('feature/chat/sound',4),ref('feature/ui',3),
  ref('origin/app_10',2,'remote'),ref('app_10',2,'tag'),ref('develop_720',0),
]
const current=local+'develop_720'
const list=(prefs={},query='',only=false)=>branchTree(refs,current,
  {groupBy:'directory',favorites:[],collapsed:['remote','tag'],sort:'recent',...prefs},query,only)
const names=tree=>tree.items.filter(i=>i.ref).map(i=>i.key)
test('Current and favorite refs stay visible once, sorted before folders and scoped to kind',()=>{
  const prefs={favorites:[local+'feature/chat/sound',tag+'app_10'],collapsed:['local/d:feature','remote','tag']}
  assert.deepEqual(names(list(prefs)),[current,local+'feature/chat/sound',local+'app_10',local+'app_9'])
  assert.deepEqual(names(list(prefs,'',true)),[local+'feature/chat/sound',tag+'app_10'])
  assert.equal(list(prefs).items.find(i=>i.key==='local').count,5)
})
test('Directory and underscore grouping preserve ref identity and distinguish identical names',()=>{
  const tree=list({groupBy:'prefix',collapsed:[]})
  const entry=name=>tree.items.find(i=>i.key===name)
  assert.equal(entry(local+'app_10').parent,'local/p:app_')
  assert.equal(entry(local+'app_10').label,'app_10')
  assert.equal(entry(remote+'origin/app_10').parent,'remote/d:origin/p:app_')
  assert.equal(entry(tag+'app_10').parent,'tag/p:app_')
  assert.equal(entry(local+'feature/chat/sound').depth,3)
  assert.equal(entry(current).parent,'local')
  assert.equal(new Set(tree.items.map(i=>i.key)).size,tree.items.length)
})
test('Search expands hidden matches with full names without clearing collapsed folders',()=>{
  const prefs={collapsed:['local','remote','tag']}
  assert.deepEqual(names(list(prefs)),[])
  assert.deepEqual(names(list(prefs,' APP_10 ')),[local+'app_10',remote+'origin/app_10',tag+'app_10'])
  assert.deepEqual(names(list(prefs,'CHAT')),[local+'feature/chat/sound'])
  assert.deepEqual(names(list(prefs)),[])
})
test('Flat view sorts by version number or last commit without mutating refs',()=>{
  const original=JSON.stringify(refs)
  assert.deepEqual(names(list({groupBy:'flat',sort:'name'})).slice(0,3),[current,local+'app_9',local+'app_10'])
  assert.deepEqual(names(list({groupBy:'flat'})).slice(-2),[local+'app_10',local+'app_9'])
  assert.equal(original,JSON.stringify(refs))
})
