const {test,after}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {buildSync}=require('esbuild')

const base=fs.mkdtempSync(path.join(os.tmpdir(),'branchdesk-compare-'))
after(()=>fs.rmSync(base,{recursive:true,force:true}))
for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete process.env[key]
process.env.GIT_CONFIG_GLOBAL=path.join(base,'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM='1'
process.env.GIT_ALLOW_PROTOCOL='file'
const mod=path.join(base,'node_modules','vscode')
fs.mkdirSync(mod,{recursive:true})
fs.writeFileSync(path.join(mod,'index.js'),'module.exports={window:{},workspace:{textDocuments:[]}}')
const vscode=require(mod)

const outfile=path.join(base,'pair.cjs')
buildSync({entryPoints:[path.resolve(__dirname,'../src/compare.ts')],platform:'node',bundle:true,format:'cjs',external:['vscode'],outfile})
const {commitId,pickPair,compareFiles}=require(outfile)
function repo(){
  const root=fs.mkdtempSync(path.join(base,'project'))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
  const add=name=>{
    fs.writeFileSync(path.join(root,name),name)
    git('add','--',name)
    git('commit','-qm','add '+name)
    return git('rev-parse','HEAD')
  }
  git('init','-q','-b','main')
  git('config','user.email','test@example.test')
  git('config','user.name','Test')
  const common=add('start.txt')
  git('switch','-qc','fix/old')
  const left=add('仅左侧.txt')
  git('tag','-a','v1','-m','release')
  git('switch','-qc','feature/app',common)
  const right=add('right.txt')
  return {root,git,add,left,right,common}
}
test('Choosing arbitrary tag and branch resolves immutable commit IDs and never checks out',async()=>{
  const {root,git,add,left,right}=repo()
  const answers=['v1','feature/app']
  vscode.window.showQuickPick=async rows=>rows.find(r=>r.point?.name===answers[0]&&r.point.ref.startsWith('refs/') && answers.shift())
  const pair=await pickPair(root,{})
  assert.equal(pair.base.hash,left)
  assert.equal(pair.target.hash,right)
  add('newer.txt')
  const files=await compareFiles(root,pair)
  assert.deepEqual(files.files.map(f=>f.status).sort(),['A','D'])
  assert.ok(!files.files.some(f=>f.path==='newer.txt'))
  assert.equal(git('branch','--show-current'),'feature/app')
  assert.equal(git('status','--porcelain'),'')
})
test('Divergent refs support both directions and a common ancestor diff',async()=>{
  const {root,left,right,common}=repo()
  const base={name:'A',hash:left},target={name:'B',hash:right}
  const net=await compareFiles(root,{base,target})
  const back=await compareFiles(root,{base:target,target:base})
  for(const file of net.files)assert.notEqual(file.status,back.files.find(f=>f.path===file.path).status)
  const ancestor=await compareFiles(root,{base,target,fromAncestor:true})
  assert.equal(ancestor.before,common)
  assert.deepEqual(ancestor.files.map(f=>f.path),['right.txt'])
})
test('Pinned comparisons allow short IDs but reject expressions, missing commits and equal tips',async()=>{
  const {root,left}=repo()
  assert.equal(await commitId(root,left.slice(0,9)),left)
  for(const bad of ['HEAD~1','--help','123','x','f'.repeat(40)])await assert.rejects(commitId(root,bad))
  const base={name:'x',hash:left}
  await assert.rejects(pickPair(root,{base,target:base}),/同一次提交/)
  vscode.window.showQuickPick=async()=>undefined
  assert.equal(await pickPair(root,{base}),undefined)
})
