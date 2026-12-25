const {test, after} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'branchdesk-update-'))
after(() => fs.rmSync(tmp, {recursive:true, force:true}))
Object.assign(process.env, {GIT_CONFIG_GLOBAL:path.join(tmp, 'empty'), GIT_CONFIG_NOSYSTEM:'1',
  GIT_ALLOW_PROTOCOL:'file', GIT_AUTHOR_NAME:'Test', GIT_AUTHOR_EMAIL:'test@example.invalid',
  GIT_COMMITTER_NAME:'Test', GIT_COMMITTER_EMAIL:'test@example.invalid'})
for (const name of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete process.env[name]
const vscodePath = path.join(tmp,'node_modules/vscode')
fs.mkdirSync(vscodePath,{recursive:true})
fs.writeFileSync(path.join(vscodePath,'index.js'),'module.exports={window:{},workspace:{textDocuments:[]}}')
const vscode = require(vscodePath)
require('esbuild').buildSync({stdin:{contents:`export * from './src/update'; export * from './src/actions'`,
  resolveDir:path.join(__dirname,'..')}, outfile:path.join(tmp,'api.cjs'), bundle:true, platform:'node', external:['vscode']})
const {updateBranch,getWorkspace,finishOperation} = require(path.join(tmp,'api.cjs'))

function setup() {
  const dir = fs.mkdtempSync(path.join(tmp,'case-'))
  function repo(name) {
    const root = path.join(dir, name)
    fs.mkdirSync(root)
    const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim()
    const write = (file,value) => fs.writeFileSync(path.join(root,file), value+'\n')
    const head = () => git('rev-parse','HEAD')
    const commit = (file,value) => {
      write(file,value)
      git('add','-f',file)
      git('commit','-qm',value)
      return head()
    }
    return {root,git,write,head,commit}
  }
  const remote = repo('upstream')
  remote.git('init','-q','-b','stable')
  const base = remote.commit('base','base')
  const local = repo('workspace')
  const {git,root} = local
  git('clone','-q',remote.root,'.')
  git('branch','-m','main')
  const ui = {current:true,dialogs:[],choose:'合并'}
  vscode.window.showWarningMessage = async (title,{modal,detail},...buttons) => {
    assert.equal(modal,true)
    ui.dialogs.push({title,detail,buttons})
    ui.onPrompt?.()
    if (buttons[0]==='合并') return buttons.find(x=>x===ui.choose)
    return ui.cancel ? undefined : buttons[0]
  }
  vscode.window.showInformationMessage = async text => {ui.note=text}
  const state = () => getWorkspace(root,[root])
  const run = async () => updateBranch(root,await state(),()=>ui.current)
  return {remote,base,local,ui,state,run}
}

test('更新异名跟踪分支，可在提取前取消，成功后返回比较端点', async () => {
  const {remote,base,local,ui,run}=setup()
  const after = remote.commit('new','upstream')
  ui.cancel=true
  assert.equal(await run(),undefined)
  assert.equal(local.git('rev-parse','origin/stable'),base)
  assert.match(ui.dialogs[0].detail,/main.*origin\/stable/)
  ui.cancel=false
  assert.deepEqual(await run(),{before:base,after})
  assert.equal(local.head(),after)
  assert.equal(await run(),undefined)
  assert.match(ui.note,/已包含/)
})

for (const mode of ['合并','变基']) test('分叉选择'+mode+'，保留双方文件且不推送', async()=>{
  const {remote,local,ui,run}=setup()
  const before=local.commit('local','ours')
  const target=remote.commit('upstream','theirs')
  ui.choose=mode
  const result=await run()
  assert.deepEqual(ui.dialogs[1].buttons,['合并','变基'])
  assert.deepEqual(result,{before,after:local.head()})
  assert.equal(local.git('rev-parse',mode==='变基'?'HEAD^':'HEAD^2'),target)
  assert.equal(local.git('show','HEAD:local'),'ours')
  assert.equal(local.git('show','HEAD:upstream'),'theirs')
  assert.equal(remote.head(),target)
  if (mode==='变基') assert.equal(local.git('for-each-ref','--format=%(objectname)','refs/branchdesk/backups/'),before)
})

test('分叉且本地提交已发布时只允许合并，可取消',async()=>{
  const {remote,local,ui,run}=setup()
  const before=local.commit('local','ours')
  local.git('update-ref','refs/remotes/other/published',before)
  remote.commit('upstream','theirs')
  ui.choose='变基'
  assert.equal(await run(),undefined)
  assert.deepEqual(ui.dialogs[1].buttons,['合并'])
  assert.match(ui.dialogs[1].detail,/已发布/)
  assert.equal(local.head(),before)
})

test('未跟踪或忽略文件碰撞、工作区已修改和确认后切换仓库都会停止更新',async()=>{
  const {remote,base,local,ui,run}=setup()
  remote.commit('private','theirs')
  local.write('private','mine')
  await assert.rejects(run(),/未跟踪或忽略/)
  local.write('.git/info/exclude','private')
  await assert.rejects(run(),/未跟踪或忽略/)
  assert.equal(fs.readFileSync(path.join(local.root,'private'),'utf8'),'mine\n')
  ui.onPrompt=()=>{ui.current=false}
  await assert.rejects(run(),/重新确认/)
  ui.current=true
  local.write('base','mine')
  await assert.rejects(run(),/已跟踪文件/)
  assert.equal(local.head(),base)
})

test('分叉合并冲突可由已有操作中止，恢复到更新前',async()=>{
  const {local,remote,state,run}=setup()
  const before=local.commit('base','ours')
  remote.commit('base','theirs')
  await assert.rejects(run())
  const current=await state()
  assert.equal(current.operation,'merge')
  assert.deepEqual(current.conflicts,['base'])
  await finishOperation(local.root,current,true)
  assert.equal(local.head(),before)
  assert.equal(local.git('status','--porcelain'),'')
})
