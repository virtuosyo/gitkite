const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { buildSync } = require('esbuild')

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'branchdesk-trees-')))
after(()=>fs.rmSync(scratch,{recursive:true,force:true}))
for (const key of ['GIT_DIR','GIT_INDEX_FILE','GIT_WORK_TREE','GIT_COMMON_DIR']) delete process.env[key]
process.env.GIT_CONFIG_GLOBAL = path.join(scratch,'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM = '1'
const mock = path.join(scratch,'vscode.cjs')
fs.writeFileSync(mock, 'module.exports = {window:{}, commands:{}, workspace:{textDocuments:[]}, Uri:{file:fsPath=>({fsPath})}}')
const vscode = require(mock)
const outfile = path.join(scratch,'worktrees.cjs')
buildSync({
  entryPoints:[path.resolve(__dirname,'../src/worktrees.ts')], outfile, platform:'node', bundle:true, format:'cjs',
  alias:{vscode:mock}, external:[mock]
})
const { listWorktrees, worktreeAction } = require(outfile)
const repo = path.join(scratch,'main')
fs.mkdirSync(repo)
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf-8'}).trimEnd()
const main = (...args)=>git(repo,...args)
const run = req=>worktreeAction(repo,req)
const get = async dir=>(await listWorktrees(repo)).items.find(item=>item.path===dir)
const yes = async (_message,options,action)=>{assert.equal(options.modal,true);return action}
const choose = name=>{
  vscode.window.showOpenDialog = async ()=>[{fsPath:scratch}]
  vscode.window.showInputBox = async ()=>name
  vscode.window.showWarningMessage = yes
}
const created = async (name,options)=>{
  choose(name)
  const result = await run({action:'create',...options})
  assert.equal(result.path,path.join(scratch,name))
  return get(result.path)
}
main('init','-q','-b','main')
main('config','user.name','Sample')
main('config','user.email','sample@example.invalid')
fs.writeFileSync(path.join(repo,'.gitignore'),'*.cache\n')
fs.writeFileSync(path.join(repo,'label.txt'),'old\n')
main('add','-A')
main('commit','-qm','first')
const base = main('rev-parse','HEAD')
main('branch','feature/apple')
fs.writeFileSync(path.join(repo,'label.txt'),'new\n')
main('commit','-qam','second')
const tip = main('rev-parse','HEAD')
const head = {ref:'HEAD',hash:tip}
const ref = {ref:'refs/heads/feature/apple',hash:base}
const detach = {mode:'detach',source:head}
const remove = tree=>run({action:'remove',tree})

test('已有分支、当前与主目录识别、新窗口打开、锁定及解锁',async()=>{
  const tree = await created('工作树 [1]',{mode:'existing',source:ref})
  assert.equal(tree.branch,'feature/apple')
  assert.equal(tree.head,base)
  const items = (await listWorktrees(tree.path)).items
  assert.ok(items[0].main && !items[0].current)
  assert.ok(items[1].current && !items[1].main)
  await assert.rejects(worktreeAction(tree.path,{action:'remove',tree:items[0]}),/主工作树/)
  await assert.rejects(worktreeAction(tree.path,{action:'remove',tree:items[1]}),/当前工作树/)
  await assert.rejects(run({action:'create',mode:'existing',source:ref}),/已在/)
  let opened
  vscode.commands.executeCommand = async (...args)=>{opened=args}
  await run({action:'open',tree})
  assert.deepEqual(opened,['vscode.openFolder',{fsPath:tree.path},true])
  vscode.window.showInputBox = async ()=>'请勿清理'
  await run({action:'lock',tree})
  const locked = await get(tree.path)
  assert.equal(locked.reason,'请勿清理')
  await assert.rejects(remove(locked),/锁定/)
  await assert.rejects(remove(tree),/已变化/)
  await run({action:'unlock',tree:locked})
  await remove(tree)
  assert.equal(fs.existsSync(tree.path),false)
  assert.equal(main('rev-parse',ref.ref),base)
})

test('从指定提交新建分支，拦截失效引用、无效分支名及路径，允许取消',async()=>{
  const tree = await created('旧版 本地',{mode:'new',name:'fix/line',source:{ref:base.slice(0,12),hash:''}})
  assert.equal(tree.branch,'fix/line')
  assert.equal(tree.head,base)
  assert.equal(main('rev-parse','HEAD'),tip)
  await assert.rejects(run({action:'create',mode:'new',name:'bad..name',source:head}),/有效/)
  await assert.rejects(run({action:'create',mode:'detach',source:{ref:'HEAD',hash:base}}),/已变化/)
  await assert.rejects(run({action:'create',mode:'detach',source:{ref:'--help',hash:''}}),/已变化/)
  choose('../bad')
  await assert.rejects(run({action:'create',...detach}),/文件夹/)
  choose('main')
  await assert.rejects(run({action:'create',...detach}),/空目录/)
  choose('nested')
  vscode.window.showOpenDialog = async ()=>[{fsPath:repo}]
  await assert.rejects(run({action:'create',...detach}),/以外/)
  vscode.window.showOpenDialog = async ()=>undefined
  assert.equal(await run({action:'create',...detach}),undefined)
  vscode.window.showWarningMessage = async ()=>undefined
  await remove(tree)
  assert.ok(fs.existsSync(tree.path))
  vscode.window.showWarningMessage = yes
  await remove(tree)
})

test('彻底检查未跟踪、已忽略、未提交、跳过检查、未保存及确认后新增的文件',async()=>{
  const tree = await created('detached',detach)
  assert.equal(tree.branch,'')
  assert.equal(tree.head,tip)
  const file = name=>path.join(tree.path,name)
  const label = file('label.txt')
  for (const name of ['new.txt','notes.cache']) {
    fs.writeFileSync(file(name),'work')
    await assert.rejects(remove(tree),/未跟踪或已忽略/)
    assert.ok(fs.existsSync(file(name)))
    fs.unlinkSync(file(name))
  }
  git(tree.path,'update-index','--assume-unchanged','label.txt')
  fs.writeFileSync(label,'modified')
  await assert.rejects(remove(tree),/跳过检查/)
  git(tree.path,'update-index','--no-assume-unchanged','label.txt')
  await assert.rejects(remove(tree),/本地更改/)
  git(tree.path,'add','label.txt')
  await assert.rejects(remove(tree),/本地更改/)
  git(tree.path,'restore','--source=HEAD','--staged','--worktree','--','label.txt')
  vscode.workspace.textDocuments = [{uri:{scheme:'file',fsPath:label},fileName:label,isDirty:true}]
  await assert.rejects(remove(tree),/请先保存/)
  vscode.workspace.textDocuments = []
  vscode.window.showWarningMessage = async (title,options,action)=>{
    assert.ok(options.detail.includes(tree.path))
    fs.writeFileSync(label,'changed after prompt')
    return action
  }
  await assert.rejects(remove(tree),/本地更改/)
  assert.equal(fs.readFileSync(label,'utf8'),'changed after prompt')
  git(tree.path,'commit','-qam','unreferenced')
  await assert.rejects(remove(await get(tree.path)),/创建分支/)
  git(tree.path,'branch','keep')
  vscode.window.showWarningMessage = yes
  await remove(await get(tree.path))
})

test('失效清理显示实际预览，取消、预览后目录恢复时保留记录，确认后只清理失效关联',async()=>{
  const tree = await created('disconnected',detach)
  const moved = path.join(scratch,'moved')
  fs.renameSync(tree.path,moved)
  assert.ok((await get(tree.path)).prunable)
  let detail = ''
  vscode.window.showWarningMessage = async (_,options)=>{detail=options.detail}
  await run({action:'prune'})
  assert.ok(detail.includes(tree.path) && detail.includes('Removing worktrees/'))
  assert.ok(await get(tree.path))
  vscode.window.showWarningMessage = async (_,options,label)=>{fs.renameSync(moved,tree.path);return label}
  await assert.rejects(run({action:'prune'}),/已变化/)
  assert.ok(await get(tree.path))
  fs.renameSync(tree.path,moved)
  vscode.window.showWarningMessage = yes
  await run({action:'prune'})
  assert.equal(await get(tree.path),undefined)
  assert.ok(fs.existsSync(path.join(moved,'label.txt')))
  assert.equal(main('rev-parse','HEAD'),tip)
})
