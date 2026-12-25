const {test,after} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {execFileSync} = require('node:child_process')
const {buildSync} = require('esbuild')

const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'branchdesk-lines-'))
after(()=>fs.rmSync(scratch,{force:true,recursive:true}))
for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete process.env[key]
process.env.GIT_CONFIG_GLOBAL=path.join(scratch,'empty.gitconfig')
process.env.GIT_CONFIG_NOSYSTEM='1'
process.env.GIT_ALLOW_PROTOCOL='file'
const mod=path.join(scratch,'node_modules/vscode')
fs.mkdirSync(mod,{recursive:true})
fs.writeFileSync(path.join(mod,'index.js'),'module.exports={workspace:{textDocuments:[]},window:{}}')
const vscode=require(mod)
const outfile=path.join(scratch,'suite.cjs')
buildSync({stdin:{contents:"export * from './commit';export * from './rollback';export * from './checks';export * from './saves'",
  resolveDir:path.resolve(__dirname,'../src')},platform:'node',bundle:true,format:'cjs',external:['vscode'],outfile})
const {getChanges,getHunks,preview,commit,runChecks,rollbackPartial,listSaves,saveFiles,manageSave}=require(outfile)

async function setup(base,modified,staged) {
  const root=fs.mkdtempSync(path.join(scratch,'repo-'))
  const name='中文 [1]\tname.ts'
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'})
  const write=value=>fs.writeFileSync(path.join(root,name),value)
  const read=()=>fs.readFileSync(path.join(root,name),'utf8')
  const ui={current:true,confirm:true}
  vscode.window.showWarningMessage=async(title,{modal,detail},label)=>{
    assert.equal(modal,true)
    ui.title=title
    ui.detail=detail
    ui.onModal?.()
    return ui.confirm ? label : undefined
  }
  git('init','-q','-b','main')
  git('config','user.name','Tester')
  git('config','user.email','test@example.invalid')
  git('config','core.autocrlf','false')
  write(base)
  git('add','.')
  git('commit','-qm','base')
  if(staged!==undefined){write(staged);git('add','--',name)}
  write(modified)
  fs.writeFileSync(path.join(root,'other'),'untouched')
  git('add','other')
  const {head,branch,files}=await getChanges(root)
  const file=files.find(f=>f.path===name)
  const blocks=await getHunks(root,file)
  const id=(b,l)=>blocks[b].id+(l===undefined?'':':'+l)
  const req=(...hunks)=>({head,branch,files:[{file,hunks}],message:'lines',amend:false,options:{diagnostics:false}})
  const roll=(...hunks)=>rollbackPartial(root,{head,branch,file,hunks},()=>ui.current)
  const list=()=>listSaves(root,'shelf')
  const undo=async (action='apply')=>manageSave(root,'shelf',(await list())[0],action)
  const index=()=>git('show',':'+name)
  const current=()=>git('show','HEAD:'+name)
  return {root,name,git,ui,write,read,blocks,id,req,roll,list,undo,index,current}
}

test('选择同块中不相邻的行和另一完整块，预览、检查及实际提交范围一致',async()=>{
  const base='A\nB\nC\nkeep\nZ\n'
  const work='A1\nTODO unselected  \nC1\nTODO selected \nkeep\nZ1\n'
  const {root,id,req,read,index,current,git,blocks}=await setup(base,work)
  assert.equal(blocks.length,2)
  assert.match(blocks[0].fingerprint,/^[a-f0-9]{64}$/)
  const request=req(id(0,0),id(0,3),id(1))
  const patch=await preview(root,request)
  assert.match(patch,/\+A1/)
  assert.match(patch,/\+TODO selected /)
  assert.doesNotMatch(patch,/unselected|\+C1/)
  const result=await runChecks(root,request)
  assert.equal(result.lines,3)
  assert.deepEqual(result.issues.map(x=>x.line),[4,4])
  await commit(root,request)
  assert.equal(current(),'A1\nB\nC\nTODO selected \nkeep\nZ1\n')
  assert.equal(index(),current())
  assert.equal(read(),work)
  assert.equal(git('show',':other'),'untouched')
})

test('单选插入、删除及替换，未选的行保留，末尾换行和 CRLF 不变',async()=>{
  const base='first\r\nx\r\ny\r\nz\r\nlast'
  const work='a\r\nb\r\nfirst\r\nlast!'
  const {root,id,req,read,current,blocks}=await setup(base,work)
  assert.equal(blocks.length,2)
  await commit(root,req(id(0,1),id(1,2)))
  assert.equal(current(),'b\r\nfirst\r\nx\r\ny\r\nlast')
  assert.equal(read(),work)
})

test('拒绝会把旧末行和新增行意外粘连的选择',async()=>{
  const {root,id,req,current,read}=await setup('one','one\ntwo\n')
  await assert.rejects(preview(root,req(id(0,1))),/末行/)
  assert.equal(current(),'one')
  assert.equal(read(),'one\ntwo\n')
})

test('已暂存文件按行提交时，其余已暂存行必须保留在索引',async()=>{
  const base='A\nB\nC\n'
  const staged='a\nb\nc\n'
  const {root,id,req,current,read,index}=await setup(base,staged,staged)
  await commit(root,req(id(0,1)))
  assert.equal(current(),'A\nb\nC\n')
  assert.equal(read(),staged)
  assert.equal(index(),staged)
})

test('混合暂存文件的选中行与相邻暂存内容可独立提交',async()=>{
  const {root,id,req,current,read,index}=await setup('A\nB\nC\n','a\nb\nc\n','a\nB\nC\n')
  await commit(root,req(id(0,1)))
  assert.equal(current(),'A\nb\nC\n')
  assert.equal(index(),'a\nb\nC\n')
  assert.equal(read(),'a\nb\nc\n')
})

test('同一行有不同暂存和工作区版本时停止，不覆盖任一版本',async()=>{
  const {root,id,req,current,read,index}=await setup('A\nB\n','work\nb\n','stage\nB\n')
  await assert.rejects(preview(root,req(id(0,0))),/重叠/)
  await assert.rejects(commit(root,req(id(0,0))),/重叠/)
  assert.equal(current(),'A\nB\n')
  assert.equal(index(),'stage\nB\n')
  assert.equal(read(),'work\nb\n')
})

test('局部回滚保留同块未选行与暂存区，搁置预览只显示本次撤下的内容，恢复原样',async()=>{
  const staged='A\nb\nC\n'
  const work='a\nb\nc\n'
  const {root,git,id,ui,roll,read,list,index,undo}=await setup('A\nB\nC\n',work,staged)
  const result=await roll(id(0,0),id(0,2))
  assert.match(ui.title,/2 行/)
  assert.match(ui.detail,/暂存区/)
  assert.equal(read(),staged)
  assert.equal(index(),staged)
  assert.equal(git('show',':other'),'untouched')
  const [item]=await list()
  assert.equal(item.title,result.backup)
  const [file]=await saveFiles(root,'shelf',item)
  assert.equal(git('show',file.before+':'+file.path),staged)
  assert.equal(git('show',file.after+':'+file.path),work)
  await undo('pop')
  assert.equal(read(),work)
  assert.equal(index(),staged)
  assert.deepEqual(await list(),[])
})

test('回滚一个完整块保留其他工作区修改，能恢复，之后新增改动禁止覆盖',async()=>{
  const base='111\n222\n333\n'
  const work='first\n222\nlast\n'
  const {id,roll,list,undo,index,read,write}=await setup(base,work)
  await roll(id(0))
  const partial='111\n222\nlast\n'
  assert.equal(read(),partial)
  assert.equal(index(),base)
  write('other work\n')
  await assert.rejects(undo(),/变化/)
  assert.equal(read(),'other work\n')
  assert.equal((await list()).length,1)
  write(partial)
  await undo()
  assert.equal(read(),work)
  assert.equal(index(),base)
  assert.equal((await list()).length,1)
})

test('纯暂存的局部回滚保留原暂存，恢复后仍然是纯暂存',async()=>{
  const staged='a\nb\n'
  const {id,roll,read,index,undo}=await setup('A\nB\n',staged,staged)
  await roll(id(0,1))
  assert.equal(read(),'a\nB\n')
  assert.equal(index(),staged)
  await undo()
  assert.equal(read(),staged)
  assert.equal(index(),staged)
})

test('跨块局部回滚，保留改动的暂存状态变化后不可恢复',async()=>{
  const {id,roll,read,git,name,undo,list}=await setup('a\nb\nx\nc\nd\n','A\nB\nx\nC\nD\n')
  await roll(id(0,1),id(1,0))
  assert.equal(read(),'A\nb\nx\nc\nD\n')
  git('add','--',name)
  await assert.rejects(undo(),/暂存区/)
  assert.equal(read(),'A\nb\nx\nc\nD\n')
  assert.equal((await list()).length,1)
})

test('无效行、块和行重叠、取消、切仓及确认期间文件变化均不执行回滚',async()=>{
  const {id,ui,roll,list,write,read,index}=await setup('abc\n','xyz\n')
  await assert.rejects(roll(id(0,2)),/刷新/)
  await assert.rejects(roll(id(0),id(0,0)),/刷新/)
  ui.confirm=false
  assert.equal(await roll(id(0)),false)
  ui.confirm=true
  ui.onModal=()=>ui.current=false
  await assert.rejects(roll(id(0)),/切换/)
  ui.current=true
  ui.onModal=()=>write('changed\n')
  await assert.rejects(roll(id(0)),/变化/)
  assert.deepEqual(await list(),[])
  assert.equal(index(),'abc\n')
  assert.equal(read(),'changed\n')
})
