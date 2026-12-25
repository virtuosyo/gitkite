const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { buildSync } = require('esbuild')

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'branchdesk-push-'))
after(()=>fs.rmSync(sandbox,{recursive:true,force:true}))
for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY']) delete process.env[key]
Object.assign(process.env, { GIT_CONFIG_GLOBAL:path.join(sandbox,'empty'), GIT_CONFIG_NOSYSTEM:'1', GIT_ALLOW_PROTOCOL:'file' })
const api = path.join(sandbox,'node_modules/vscode')
fs.mkdirSync(api,{recursive:true})
fs.writeFileSync(path.join(api,'index.js'),'module.exports={window:{}}')
const ui = require(api).window
const outfile = path.join(sandbox,'push.cjs')
buildSync({entryPoints:[path.resolve(__dirname,'../src/push.ts')],platform:'node',bundle:true,external:['vscode'],outfile})
const { push } = require(outfile)

function fixture() {
  const root = fs.mkdtempSync(path.join(sandbox,'work-'))
  const git = (...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trimEnd()
  const remote = root+'.git'
  const remoteHead = ()=>git('--git-dir='+remote,'rev-parse','refs/heads/main')
  const commit = text=>{
    fs.writeFileSync(path.join(root,'页面 one.ts'),text)
    git('add','.')
    git('commit','-qm',text)
    return git('rev-parse','HEAD')
  }
  git('init','-q','-b','main')
  git('config','user.name','Dev')
  git('config','user.email','dev@example.invalid')
  const base = commit('initial')
  git('init','-q','--bare','-b','main',remote)
  git('remote','add','origin',remote)
  git('push','-qu','origin','main')
  ui.showInformationMessage = async ()=>{}
  ui.showWarningMessage = async (_title,_opts,label)=>label
  ui.showQuickPick = async rows=>rows[0]
  return {root,git,commit,base,remoteHead}
}

test('查看单次提交和全部文件的原生差异，支持回到列表及取消', async ()=>{
  const {root,git,commit,base,remoteHead} = fixture()
  const first = commit('first')
  git('mv','页面 one.ts','two.ts')
  git('commit','-qm','rename')
  const head = git('rev-parse','HEAD')
  const choices = ['commit','file','back','files','file','back','cancel']
  ui.showQuickPick = async rows=>{
    const action = choices.shift()
    if (action==='cancel') return
    if (action==='back') return rows[0]
    if (action==='file') return rows.find(row=>row.file?.path==='two.ts')
    return rows.find(row=>row.action===action)
  }
  const diffs = []
  await push(root,head,{open:async (cwd,file)=>{assert.equal(cwd,root);diffs.push(file)}})
  assert.deepEqual(choices,[])
  assert.equal(diffs.length,2)
  assert.equal(diffs[0].before,first)
  assert.equal(diffs[0].oldPath,'页面 one.ts')
  assert.equal(diffs[1].after,head)
  assert.equal(remoteHead(),base)
})

test('全部 103 条待推送提交可分页查看，翻页不改变实际推送范围',async ()=>{
  const {root,git,base,remoteHead} = fixture()
  const start = Number(git('log','-1','--format=%ct')) + 1
  const data = Array.from({length:103},(_,i)=>'commit refs/heads/main\ncommitter Dev <dev@example.invalid> '+(start+i)+' +0000\ndata 3\n'+String(i).padStart(3,'0')+'\n'+(i?'':'from '+base+'\n')+'\n').join('')
  execFileSync('git',['fast-import','--quiet'],{input:data,cwd:root})
  const head = git('rev-parse','HEAD')
  const seen = []
  ui.showQuickPick = async rows=>{
    seen.push(...rows.filter(r=>r.action==='commit').map(r=>r.hash))
    return rows.find(r=>r.action==='next') || rows[0]
  }
  await push(root,head)
  assert.equal(new Set(seen).size,103)
  assert.equal(seen.length,103)
  assert.ok(!seen.includes(base))
  assert.equal(remoteHead(),head)
})

test('确认期间 HEAD、目标地址、当前仓库改变或取消均不推送',async ()=>{
  const {root,git,commit,base,remoteHead} = fixture()
  const first = commit('change')
  ui.showWarningMessage = async ()=>undefined
  await push(root,first)
  ui.showWarningMessage = async ()=>{commit('concurrent');return '推送'}
  await assert.rejects(push(root,first),/已变化/)
  let active = true
  ui.showWarningMessage = async ()=>{active=false;return '推送'}
  await assert.rejects(push(root,undefined,undefined,()=>active),/已变化/)
  ui.showWarningMessage = async ()=>{git('remote','set-url','--push','origin',root+'.other');return '推送'}
  await assert.rejects(push(root),/已变化/)
  assert.equal(remoteHead(),base)
})

test('已知分叉时要求先更新，不更改远程',async ()=>{
  const {root,git,commit,base,remoteHead} = fixture()
  const newer = commit('remote')
  git('push','-q','origin','main')
  git('switch','-qc','local',base)
  git('branch','-qu','origin/main','local')
  commit('local')
  await assert.rejects(push(root),/先更新/)
  assert.equal(remoteHead(),newer)
})
