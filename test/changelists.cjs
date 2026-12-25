const {test,after}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {execFileSync}=require('node:child_process')
const {buildSync}=require('esbuild')

const base=fs.mkdtempSync(path.join(os.tmpdir(),'branchdesk-lists-'))
after(()=>fs.rmSync(base,{recursive:true,force:true}))
for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete process.env[key]
process.env.GIT_CONFIG_GLOBAL=path.join(base,'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM='1'
process.env.GIT_ALLOW_PROTOCOL='file'
const mod=path.join(base,'node_modules','vscode')
fs.mkdirSync(mod,{recursive:true})
fs.writeFileSync(path.join(mod,'index.js'),'module.exports={window:{},workspace:{textDocuments:[]}}')
const vscode=require(mod)
const outfile=path.join(base,'lists.cjs')
buildSync({
  stdin:{contents:"export {setHostLanguage} from './i18n';export {ChangeLists} from './changelists';export {getHunks,preview,commit} from './commit'",
    resolveDir:path.resolve(__dirname,'../src')},
  platform:'node',bundle:true,format:'cjs',external:['vscode'],outfile
})
const {ChangeLists,getHunks,preview,commit,setHostLanguage}=require(outfile)
const original='A\nstay\nB\nstay\nC\n'
const edited='changed first\nstay\nchanged second\nstay\nchanged third\n'
const name='中文 [1].ts'
const byPath=(view,p=name)=>view.files.find(f=>f.path===p)
const owned=view=>new Map(view.lists.split).get(name)
const counts=view=>view.lists.groups.map(g=>g.count)
const snapshot=()=>({
  data:new Map(),
  get(key){return structuredClone(this.data.get(key))},
  async update(key,value){this.data.set(key,structuredClone(value))}
})

// Keep each fixture's index, hunks, preview, commit and branch changes real.
// Only prompts and VS Code workspaceState are replaced.
function fixture(store=snapshot(),initial=original) {
  const root=fs.mkdtempSync(path.join(base,'repo-'))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'})
  const write=(value,p=name)=>fs.writeFileSync(path.join(root,p),value)
  const read=(p=name)=>fs.readFileSync(path.join(root,p),'utf8')
  git('init','-q','-b','main')
  git('config','user.name','Test')
  git('config','user.email','test@example.invalid')
  git('config','core.autocrlf','false')
  write(initial)
  write('other\n','second')
  git('add','-A')
  git('commit','-qm','base')
  const ui={current:true,answer:'新列表',moveTo:'',ok:true}
  vscode.window.showInputBox=async opts=>{
    ui.validate=opts.validateInput
    ui.onInput?.()
    if(ui.answer!==undefined)assert.equal(await opts.validateInput(ui.answer),undefined)
    return ui.answer
  }
  vscode.window.showQuickPick=async items=>{
    ui.onPick?.()
    return items.find(item=>item.id===ui.moveTo)
  }
  vscode.window.showWarningMessage=async (title,opts,label)=>{
    assert.equal(opts.modal,true)
    ui.onConfirm?.()
    return ui.ok?label:undefined
  }
  const lists=new ChangeLists(store)
  const view=(persist=true)=>lists.view(root,persist)
  const edit=(data,action,extra={})=>lists.edit(root,{head:data.head,branch:data.branch,
    revision:data.lists.revision,action,...extra},()=>ui.current)
  const act=async(action,extra={})=>{
    assert.equal(await edit(await view(),action,extra),true)
    return view()
  }
  const select=id=>act('switch',{id})
  const move=async(target,block,fileNames=[name])=>{
    const data=await view()
    const files=fileNames.map(p=>byPath(data,p))
    ui.moveTo=target
    const id=block===undefined ? undefined : (await getHunks(root,files[0]))[block].id
    assert.equal(await edit(data,'move',{files,block:id}),true)
    return view()
  }
  return {root,git,read,write,ui,view,edit,act,select,move,store}
}

test('默认列表收纳已有修改，新列表仅接收后续文件，切换和重启保留归属',async()=>{
  const {write,view,act,ui,select,store,root}=fixture()
  write(edited)
  const first=await view()
  assert.equal(first.lists.active,'default')
  assert.deepEqual(first.lists.visible,[name])
  assert.deepEqual(counts(first),[1])
  ui.answer='  发布准备  '
  const created=await act('create')
  const id=created.lists.active
  assert.notEqual(id,'default')
  assert.equal(created.lists.groups[1].name,'发布准备')
  assert.deepEqual(created.lists.visible,[])
  assert.deepEqual(counts(created),[1,0])
  write('new','__proto__')
  const next=await view()
  assert.deepEqual(next.lists.visible,['__proto__'])
  assert.deepEqual(counts(next),[1,1])
  assert.deepEqual((await select('default')).lists.visible,[name])
  assert.deepEqual((await select(id)).lists.visible,['__proto__'])
  assert.deepEqual((await new ChangeLists(store).view(root)).lists,{...next.lists,revision:next.lists.revision+2})
})

test('整文件批量移动和移入新列表均不改写暂存区或工作区',async()=>{
  const {write,git,move,select,ui,act,read}=fixture()
  write(edited)
  write('staged','second')
  git('add','second')
  write('working','second')
  const index=git('write-tree')
  const moved=await move('',undefined,[name,'second'])
  assert.equal(moved.lists.groups.length,2)
  assert.deepEqual(counts(moved),[0,2])
  const previous=moved.lists.active
  ui.answer='检查'
  const target=(await act('create')).lists.active
  await select(previous)
  const one=await move(target,undefined,['second'])
  assert.equal(one.lists.active,target)
  assert.deepEqual(one.lists.visible,['second'])
  assert.deepEqual((await select(previous)).lists.visible,[name])
  assert.equal(git('write-tree'),index)
  assert.equal(read('second'),'working')
  assert.equal(read(),edited)
})

test('按块移入三个列表，整文件移动只迁移当前列表归属的块，重载不存储源码',async()=>{
  const {write,move,ui,select,store,root}=fixture()
  write(edited)
  const moved=await move('',1)
  const first=moved.lists.active
  assert.deepEqual(counts(moved),[1,1])
  assert.equal(owned(moved).length,1)
  assert.match(owned(moved)[0].patch,/\+changed second/)
  assert.equal(owned(await select('default')).length,2)
  ui.answer='第三组'
  const last=await move('',2)
  const third=last.lists.active
  assert.deepEqual(counts(last),[1,1,1])
  assert.match(owned(last)[0].patch,/\+changed third/)
  assert.doesNotMatch(JSON.stringify([...store.data]),/changed (first|second|third)|@@ /)
  const restored=await new ChangeLists(store).view(root)
  assert.equal(restored.lists.active,third)
  assert.deepEqual(owned(restored),owned(last))
  await select('default')
  const combined=await move(first)
  assert.deepEqual(counts(combined),[0,1,1])
  assert.equal(owned(combined).length,2)
  assert.match(owned(await select(third))[0].patch,/\+changed third/)
})

for (const commitHome of [false,true]) {
  test('提交'+(commitHome?'原列表':'拆分列表')+'后其余改动仍归另一列表，预览与提交一致',async()=>{
    const {root,write,read,move,view,git,select}=fixture()
    write(edited)
    const moved=await move('',1)
    const selected=commitHome ? await select('default') : moved
    const request={head:selected.head,branch:selected.branch,message:'one task',amend:false,
      files:[{file:byPath(selected),hunks:owned(selected).map(h=>h.id)}]}
    const diff=await preview(root,request)
    assert.equal(diff.includes('+changed second'),!commitHome)
    assert.equal(diff.includes('+changed first'),commitHome)
    assert.equal(diff.includes('+changed third'),commitHome)
    await commit(root,request)
    assert.equal(git('show','HEAD:'+name),commitHome?'changed first\nstay\nB\nstay\nchanged third\n':'A\nstay\nchanged second\nstay\nC\n')
    assert.equal(read(),edited)
    const empty=await view()
    assert.deepEqual(empty.lists.visible,[])
    assert.deepEqual(counts(empty),commitHome?[0,1]:[1,0])
    const other=await select(commitHome?moved.lists.active:'default')
    assert.deepEqual(other.lists.visible,[name])
    assert.deepEqual(other.lists.split,[])
    const next={...request,head:other.head,files:[{file:byPath(other)}]}
    await commit(root,next)
    assert.equal(git('show','HEAD:'+name),edited)
    assert.equal(git('status','--porcelain'),'')
  })
}

test('重命名校验、取消、删除并合并到默认列表，文件与暂存内容不变',async()=>{
  const {write,git,act,ui,move,view,edit}=fixture()
  write(edited)
  const index=git('write-tree')
  const moved=await move('',0)
  ui.answer='调整'
  const renamed=await act('rename')
  assert.equal(renamed.lists.active,moved.lists.active)
  assert.equal(renamed.lists.groups[1].name,'调整')
  assert.ok(ui.validate(' 默认更改 '))
  assert.ok(ui.validate('   '))
  assert.ok(ui.validate('x'.repeat(81)))
  assert.equal(ui.validate('调整'),undefined)
  ui.ok=false
  assert.equal(await edit(renamed,'remove'),false)
  ui.answer=undefined
  assert.equal(await edit(renamed,'create'),false)
  assert.deepEqual((await view()).lists,renamed.lists)
  ui.ok=true
  const fallback=await act('remove')
  assert.equal(fallback.lists.active,'default')
  assert.deepEqual(counts(fallback),[1])
  assert.deepEqual(fallback.lists.split,[])
  assert.deepEqual(fallback.lists.visible,[name])
  assert.equal(git('write-tree'),index)
  await assert.rejects(edit(fallback,'remove'),/不可用/)
})

test('同名分支跨仓库与同仓不同分支隔离，切回时恢复原列表',async()=>{
  const a=fixture()
  a.write(edited)
  const previous=await a.act('create')
  const b=fixture(a.store)
  b.write(edited)
  const second=await b.view()
  assert.deepEqual(counts(second),[1])
  assert.equal(second.lists.active,'default')
  a.git('switch','-qc','topic')
  const alternate=await a.view()
  assert.deepEqual(counts(alternate),[1])
  assert.equal(alternate.lists.active,'default')
  await assert.rejects(a.edit(previous,'switch',{id:'default'}),/已经更新/)
  a.git('switch','-q','main')
  assert.deepEqual((await a.view()).lists,previous.lists)
})

test('过期版本、仓库切换和移动对话框期间文件更新不落盘',async()=>{
  const {view,act,edit,ui,write}=fixture()
  write(edited)
  const initial=await view()
  const created=await act('create')
  await assert.rejects(edit(initial,'create'),/已经更新/)
  ui.onInput=()=>{ui.current=false}
  ui.answer='未保存的列表'
  await assert.rejects(edit(created,'create'),/已经更新/)
  ui.current=true
  ui.onInput=undefined
  const active=await act('switch',{id:'default'})
  ui.moveTo=created.lists.active
  ui.onPick=()=>write('changed during prompt')
  await assert.rejects(edit(active,'move',{files:[byPath(active)]}),/已经更新/)
  assert.deepEqual((await view()).lists,active.lists)
})

test('重复改动块不能按位置猜测归属，但可整文件移动',async()=>{
  const {write,view,move,root}=fixture(snapshot(),'same\nanchor\nsame\n')
  write('same replacement\nanchor\nsame replacement\n')
  const first=await view()
  const hunks=await getHunks(root,byPath(first))
  assert.equal(hunks.length,2)
  assert.equal(hunks[0].fingerprint,hunks[1].fingerprint)
  await assert.rejects(move('',0),/相同的改动块/)
  assert.deepEqual((await view()).lists,first.lists)
  assert.deepEqual(counts(await move('')),[0,1])
})

test('已分配的块在文件移动行号后仍匹配，内容失配时警告并回归原列表',async()=>{
  const {write,move,view,edit,ui}=fixture()
  write(edited)
  const selected=await move('',1)
  write('a new header\n'+edited)
  const shifted=await view()
  assert.equal(owned(shifted).length,1)
  assert.match(owned(shifted)[0].patch,/\+changed second/)
  assert.notEqual(owned(shifted)[0].id,owned(selected)[0].id)
  ui.moveTo='default'
  await assert.rejects(edit(shifted,'move',{files:[byPath(shifted)],block:owned(selected)[0].id}),/已经更新/)
  write(edited.replace('changed second','replaced elsewhere'))
  const orphaned=await view()
  assert.ok(orphaned.lists.warning)
  assert.deepEqual(orphaned.lists.visible,[])
  assert.deepEqual(counts(orphaned),[1,0])
})

test('Only the built-in changelist label follows language changes',async t=>{
  t.after(()=>setHostLanguage('zh-cn'))
  const {ui,act,select,view}=fixture()
  ui.answer='新功能'
  await act('create')
  setHostLanguage('en')
  const changed=await select('default')
  assert.deepEqual(changed.lists.groups.map(g=>g.name),['Default Changes','新功能'])
  setHostLanguage('zh-cn')
  assert.equal((await view()).lists.groups[0].name,'默认更改')
  ui.answer='我的列表'
  await act('rename')
  setHostLanguage('en')
  assert.deepEqual((await view()).lists.groups.map(g=>g.name),['我的列表','新功能'])
})
