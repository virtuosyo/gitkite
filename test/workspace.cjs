const {test, after} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {execFileSync} = require('node:child_process')
const {buildSync} = require('esbuild')

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'branchdesk-workspace-'))
after(()=>fs.rmSync(temp,{recursive:true,force:true}))
process.env.GIT_CONFIG_NOSYSTEM='1'
process.env.GIT_CONFIG_GLOBAL=path.join(temp,'empty')
process.env.GIT_ALLOW_PROTOCOL='file'
for(const key of ['GIT_DIR','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_OBJECT_DIRECTORY']) delete process.env[key]
const fake=path.join(temp,'node_modules','vscode')
fs.mkdirSync(fake,{recursive:true})
fs.writeFileSync(path.join(fake,'index.js'),'module.exports={window:{showInformationMessage(){}},workspace:{textDocuments:[]}}')
const vscode=require(fake)
const api=path.join(temp,'api.cjs')
buildSync({stdin:{contents:"export * from './src/rewriteActions'; export * from './src/repositories'; export * from './src/history';",resolveDir:path.resolve(__dirname,'..')},
  outfile:api,platform:'node',bundle:true,format:'cjs',external:['vscode']})
const {repositoryItems,repositorySummary,previewRewrite,confirmRewrite,chooseBackup,getLog}=require(api)
function fixture() {
  const root=fs.mkdtempSync(path.join(temp,'repo-'))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trimEnd()
  git('init','-q','-b','main')
  git('config','user.email','local@example.invalid')
  git('config','user.name','Demo')
  const add=(text)=>{
    fs.writeFileSync(path.join(root,'a file'),text+'\n')
    git('add','--','a file')
    git('commit','-qm',text)
    return git('rev-parse','HEAD')
  }
  const first=add('最初版本')
  const head=add('修复输入')
  return {root,first,head,git}
}

test('仓库选择栏区分分支和分离 HEAD，重命名只统计一次，关闭的仓库不阻断列表',async()=>{
  const a=fixture(), b=fixture()
  a.git('mv','a file','更名.txt')
  b.git('switch','--detach','-q')
  const entries=await repositoryItems([a.root,b.root,path.join(temp,'missing')],b.root)
  assert.equal(entries.length,3)
  assert.match(entries[0].description,/main.+1 项更改/)
  assert.match(entries[1].description,new RegExp(b.head.slice(0,8)))
  assert.match(entries[1].label,/check/)
  assert.match(entries[2].description,/无法读取/)
  assert.equal((await repositorySummary(a.root)).conflicts,0)
})

test('预览显示改写范围和远端标记，取消、仓库切换和未保存文档均阻止重置',async()=>{
  const {root,head,first,git}=fixture()
  git('update-ref','refs/remotes/origin/main',head)
  const plan=await previewRewrite(root,{mode:'reset',branch:'main',head,ids:[first]})
  assert.equal(plan.impact.removed,1)
  assert.equal(plan.impact.added,0)
  assert.equal(plan.impact.subject,'最初版本')
  assert.match(plan.impact.diff,/1 个文件/)
  assert(plan.published)
  vscode.window.showWarningMessage=async(title,options)=>{
    assert(options.modal)
    assert.match(options.detail,/远程/)
    return undefined
  }
  assert.equal(await confirmRewrite(root,plan,'mixed',()=>true),false)
  vscode.window.showWarningMessage=async(title,options,label)=>label
  await assert.rejects(confirmRewrite(root,plan,'mixed',()=>false),/已切换/)
  const file=path.join(root,'a file')
  vscode.workspace.textDocuments=[{uri:{scheme:'file',fsPath:file},isDirty:true,fileName:file}]
  await assert.rejects(confirmRewrite(root,plan,'mixed',()=>true),/先保存/)
  vscode.workspace.textDocuments=[]
  assert.equal(git('rev-parse','HEAD'),head)
  assert.equal(git('for-each-ref','refs/branchdesk/backups/'),'')
})

test('备份可从原提交打开，默认日志不会把已移出的提交当作活动历史',async()=>{
  const {root,head,first,git}=fixture()
  const plan=await previewRewrite(root,{mode:'reset',branch:'main',head,ids:[first]})
  vscode.window.showWarningMessage=async(title,options,label)=>label
  const {backup}=await confirmRewrite(root,plan,'soft',()=>true)
  assert.equal(git('rev-parse',backup),head)
  assert.equal(git('rev-parse','HEAD'),first)
  vscode.window.showQuickPick=async rows=>rows[0]
  assert.equal(await chooseBackup(root),head)
  const page=await getLog(root,{})
  assert.deepEqual(page.commits.map(c=>c.hash),[first])
  const old=await getLog(root,{ref:head})
  assert.equal(old.commits[0].hash,head)
  assert(!old.commits[0].refs.some(r=>r.includes('backups')))
})
