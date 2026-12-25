const {test,after} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {execFileSync} = require('node:child_process')
const {buildSync} = require('esbuild')

const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'branchdesk-switch-'))
after(()=>fs.rmSync(scratch,{recursive:true,force:true}))
for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY'])delete process.env[key]
process.env.GIT_CONFIG_GLOBAL=path.join(scratch,'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM='1'
process.env.GIT_ALLOW_PROTOCOL='file'
const stub=path.join(scratch,'node_modules','vscode')
fs.mkdirSync(stub,{recursive:true})
fs.writeFileSync(path.join(stub,'index.js'),'module.exports={window:{},workspace:{},commands:{}}')
const vscode=require(stub)
const outfile=path.join(scratch,'switch.cjs')
buildSync({stdin:{contents:"export * from './actions'; export * from './saves'",resolveDir:path.resolve(__dirname,'../src')},
  platform:'node',bundle:true,format:'cjs',external:['vscode'],outfile})
const {branchAction,getWorkspace,listSaves,manageSave}=require(outfile)
const base=Array.from({length:20},(_,i)=>'line '+(i+1)+'\n').join('')
const updated=base.replace('line 1\n','upstream\n')
const local=base.replace('line 20\n','mine\n')

function setup() {
  const root=fs.mkdtempSync(path.join(scratch,'repo-'))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trimEnd()
  const write=(f,data)=>fs.writeFileSync(path.join(root,f),data)
  const read=f=>fs.readFileSync(path.join(root,f),'utf8')
  const ui={current:true,asks:[],calls:[],messages:[],choice:0}
  vscode.workspace.textDocuments=[]
  vscode.commands.executeCommand=async cmd=>{ui.calls.push(cmd)}
  vscode.window.showWarningMessage=async (title,{modal,detail},...buttons)=>{
    assert.equal(modal,true)
    ui.asks.push({title,detail,buttons})
    ui.onPrompt?.()
    return buttons[ui.choice]
  }
  vscode.window.showInputBox=async ({value})=>ui.input??value
  vscode.window.showInformationMessage=async text=>{ui.messages.push(text)}
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  write('shared',base)
  write('独立文件','original\n')
  write('.gitignore','generated\n')
  git('add','-A')
  git('commit','-qm','base')
  git('switch','-qc','release')
  write('shared',updated)
  write('added','tracked on release')
  git('add','-A')
  git('commit','-qm','upstream')
  git('switch','-q','main')
  const list=()=>listSaves(root,'shelf')
  const state=()=>getWorkspace(root,[root])
  const run=async (action='checkout',target='release')=>{
    const before=await state()
    const ref=before.refs.find(r=>r.name===target)
    assert.ok(ref)
    await branchAction(root,action,ref,before,()=>ui.current)
    return state()
  }
  return {root,ui,git,read,write,list,run}
}

test('普通签出无重叠时保留本地工作，显式智能签出也可改选普通',async()=>{
  const {ui,run,write,read,list}=setup()
  write('独立文件','local edit')
  write('notes','untracked')
  assert.equal((await run()).branch,'release')
  assert.equal(ui.asks.length,0)
  ui.choice=1
  assert.equal((await run('smartCheckout','main')).branch,'main')
  assert.deepEqual(ui.asks[0].buttons,['智能签出','普通签出'])
  assert.equal(read('独立文件'),'local edit')
  assert.equal(read('notes'),'untracked')
  assert.deepEqual(await list(),[])
})

test('智能签出自动三方合并重叠文件，保留其他部分暂存、未跟踪、忽略和原储藏记录',async()=>{
  const {ui,git,run,write,read,list}=setup()
  write('shared','unrelated stash')
  git('stash','push','-qm','keep')
  const original=git('rev-parse','refs/stash')
  write('shared',local)
  write('独立文件','staged\n')
  git('add','独立文件')
  write('独立文件','working\n')
  write('notes','untracked')
  write('generated','ignored')
  const branch=await run()
  assert.equal(branch.branch,'release')
  assert.deepEqual(branch.conflicts,[])
  assert.deepEqual(ui.asks[0].buttons,['智能签出'])
  assert.match(ui.asks[0].detail,/1 个文件.*重叠[\s\S]*shared/)
  assert.match(ui.messages[0],/已签出 release/)
  assert.equal(read('shared'),updated.replace('line 20\n','mine\n'))
  assert.equal(git('show',':独立文件'),'staged')
  assert.equal(read('独立文件'),'working\n')
  assert.equal(read('notes'),'untracked')
  assert.equal(read('generated'),'ignored')
  assert.equal(git('rev-parse','refs/stash'),original)
  const [item]=await list()
  assert.match(item.title,/智能签出.*main.*release/)
  assert.equal(git('show',item.hash+':shared'),local.trimEnd())
  assert.equal(git('show',item.hash+'^2:独立文件'),'staged')
})

test('冲突时在目标分支提供三方合并入口，完整备份可在源分支恢复',async()=>{
  const {ui,root,git,run,write,read,list}=setup()
  write('shared','changed by local\n')
  assert.deepEqual((await run()).conflicts,['shared'])
  assert.deepEqual(ui.calls,['branchdesk.resolveConflict'])
  assert.match(ui.asks.at(-1).detail,/搁置[\s\S]+shared/)
  const [item]=await list()
  git('restore','--staged','--worktree','--source=HEAD','shared')
  git('switch','-q','main')
  await manageSave(root,'shelf',item,'apply')
  assert.equal(read('shared'),'changed by local\n')
})

test('取消、仓库切换、确认后文件或引用变化时停止',async()=>{
  const {ui,git,run,write,read,list}=setup()
  write('shared',local)
  ui.choice=-1
  assert.equal((await run()).branch,'main')
  ui.choice=0
  ui.onPrompt=()=>{ui.current=false}
  await assert.rejects(run(),/仓库/)
  ui.current=true
  ui.onPrompt=()=>write('shared','updated during confirmation')
  await assert.rejects(run(),/变化/)
  ui.onPrompt=()=>git('branch','-f','release','HEAD')
  await assert.rejects(run(),/分支已更新/)
  assert.equal(read('shared'),'updated during confirmation')
  assert.equal(git('branch','--show-current'),'main')
  assert.deepEqual(await list(),[])
})

test('阻止未跟踪路径冲突，普通签出也保护 Git 忽略的同名文件',async()=>{
  const {git,run,write,read,list}=setup()
  write('added','precious')
  await assert.rejects(run(),/未跟踪.*\n.*added/)
  write('.git/info/exclude','added\n')
  assert.equal(git('status','--porcelain'),'')
  await assert.rejects(run(),/added/)
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(read('added'),'precious')
  assert.deepEqual(await list(),[])
})

test('签出失败时自动恢复源分支的工作和暂存，保留搁置',async()=>{
  const {git,run,write,read,list}=setup()
  write('.git/info/exclude','added\n')
  write('added','ignore this')
  write('shared',local)
  write('独立文件','stage')
  git('add','独立文件')
  await assert.rejects(run(),/原分支恢复/)
  assert.equal(git('branch','--show-current'),'main')
  assert.equal(read('shared'),local)
  assert.equal(git('show',':独立文件'),'stage')
  assert.equal(read('added'),'ignore this')
  assert.equal((await list()).length,1)
})

test('签出钩子产生新修改时终止恢复，提供搁置入口', {skip:process.platform==='win32'},async()=>{
  const {root,ui,run,write,read,list}=setup()
  const hook=path.join(root,'.git','hooks','post-checkout')
  fs.mkdirSync(path.dirname(hook),{recursive:true})
  fs.writeFileSync(hook,'#!/bin/sh\nif [ "$3" = "1" ]; then printf "hook edit" >shared; fi\n',{mode:0o755})
  write('shared',local)
  assert.equal((await run()).branch,'release')
  assert.equal(read('shared'),'hook edit')
  assert.deepEqual(ui.calls,['branchdesk.showShelf'])
  assert.equal((await list()).length,1)
})

test('智能签出可用于新建远端跟踪分支',async()=>{
  const {git,run,write,read}=setup()
  git('remote','add','origin','.')
  git('update-ref','refs/remotes/origin/next','release')
  write('shared',local)
  assert.equal((await run('smartCheckout','origin/next')).branch,'next')
  assert.equal(git('rev-parse','--abbrev-ref','@{u}'),'origin/next')
  assert.equal(read('shared'),updated.replace('line 20\n','mine\n'))
})

for (const retry of [true,false]) {
  test('原暂存内容与目标重叠时' + (retry ? '确认后以工作区方式合并' : '可以取消并保留独立搁置'),async()=>{
    const {ui,git,run,write,read,list}=setup()
    write('shared','mine, staged\n')
    git('add','shared')
    write('shared','mine, newer\n')
    ui.onPrompt=()=>{ if (ui.asks.length === 2 && !retry) ui.choice=-1 }
    const next=await run()
    assert.equal(next.branch,'release')
    assert.match(ui.asks[1].title,/暂存改动无法直接恢复/)
    const [item]=await list()
    assert.equal(git('show',item.hash+':shared'),'mine, newer')
    assert.equal(git('show',item.hash+'^2:shared'),'mine, staged')
    if(retry) {
      assert.deepEqual(next.conflicts,['shared'])
      assert.deepEqual(ui.calls,['branchdesk.resolveConflict'])
      assert.match(read('shared'),/mine, newer/)
    } else {
      assert.deepEqual(next.conflicts,[])
      assert.equal(read('shared'),updated)
      assert.equal(git('status','--porcelain'),'')
    }
  })
}

test('确认期间新增改动不会被自动纳入搁置或覆盖',async()=>{
  const {ui,git,run,write,read,list}=setup()
  write('shared',local)
  ui.onPrompt=()=>write('独立文件','changed during confirmation')
  await assert.rejects(run(),/变化/)
  assert.deepEqual(await list(),[])
  assert.equal(read('shared'),local)
  assert.equal(read('独立文件'),'changed during confirmation')
  assert.equal(git('branch','--show-current'),'main')
})

test('备份无法逐字节还原时不清理用户文件',async()=>{
  const {git,run,write,read,list}=setup()
  git('config','filter.lossy.clean','tr -d X')
  write('.gitattributes','shared filter=lossy\n')
  write('shared','keep X here')
  await assert.rejects(run(),/无法无损备份/)
  assert.equal(read('shared'),'keep X here')
  assert.equal(git('branch','--show-current'),'main')
  assert.deepEqual(await list(),[])
})

test('智能签出自动恢复完整的已暂存新增文件与删除状态',async()=>{
  const {git,run,write,read}=setup()
  write('new-file','added')
  git('add','new-file')
  git('rm','-q','独立文件')
  write('shared',local)
  assert.equal((await run()).branch,'release')
  assert.equal(read('new-file'),'added')
  assert.equal(git('show',':new-file'),'added')
  assert.equal(git('diff','--cached','--name-only','--diff-filter=D','-z'),'独立文件\0')
  assert.equal(read('shared'),updated.replace('line 20\n','mine\n'))
})

test('切换到标签分离 HEAD 时仍能保留并恢复本地改动',async()=>{
  const {git,run,write,read,ui}=setup()
  git('tag','v2','release')
  write('shared',local)
  const selected=await run('checkout','v2')
  assert.equal(selected.branch,'')
  assert.equal(selected.head,git('rev-parse','release'))
  assert.match(ui.asks[0].detail,/分离/)
  assert.deepEqual(ui.asks[1].buttons,['智能签出'])
  assert.equal(read('shared'),updated.replace('line 20\n','mine\n'))
})
