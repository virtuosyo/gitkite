import './hostLanguage'
import { locale, t } from './i18n'
import * as vscode from 'vscode'
import { defaultBranchStyle, isBranchStyle } from './branchIcons'
import { loadFileIcons } from './fileIcons'
import * as path from 'node:path'
import { randomBytes } from 'node:crypto'
import { getDetails, getLog, getRangeDiff, getTreeDiff, getFileHistory, getFilePreview, recentBranches } from './history'
import { registerBlame } from './blame'
import { rollback, rollbackPartial } from './rollback'
import { undoCommit, revertCommit } from './undo'
import { ChangeLists } from './changelists'
import { pickPair, verifyPoint, compareFiles } from './compare'
import type { VersionPair, VersionPoint } from './types'
import { beforeCommit, formatSelection, listHooks, runChecks } from './checks'
import { listWorktrees, worktreeAction } from './worktrees'
import { getLineHistory, resolveLines } from './lineHistory'
import { repositoryItems } from './repositories'
import { amendPaused, type RewriteRequest } from './rewrite'
import { confirmRewrite, chooseBackup, previewRewrite } from './rewriteActions'
import { listSaves, listDeleted, saveFiles } from './saves'
import { createFromSelection, manageSaved } from './saveActions'
import { changedFiles, commit, getHunks, preview } from './commit'
import { openRemoteCommit } from './remotes'
import { git, useGit } from './git'
import { Snapshots, workFile } from './diff'
import { branchAction, cherryPick, confirm, finishOperation, getWorkspace, noDirtyEditors, push } from './actions'
import type { BranchPrefs, Ref, Workspace } from './types'

interface GitRepo {
  rootUri: vscode.Uri
  state: { onDidChange: vscode.Event<void> }
  status(): Promise<void>
}
interface GitApi {
  git: { path: string }
  repositories: GitRepo[]
  onDidOpenRepository: vscode.Event<GitRepo>
  onDidCloseRepository: vscode.Event<GitRepo>
}

type Target = { repo: string, ref?: string, compare?: string, path?: string, directory?: string, kind?: 'shelf'|'stash'|'commit',
  pair?:VersionPair, draftMessage?:string, draftHead?:string,
  search?:string, lines?:{start:number,end:number}, tool?:{kind:'worktrees',start?:{ref:string,hash:string}} | {kind:'rewrite',request:RewriteRequest} }
type Rpc = (method: string, params: any) => Promise<unknown>
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const focus = (view: string) => vscode.commands.executeCommand('branchdesk.' + view + '.focus')
const panelTheme = () => vscode.workspace.getConfiguration('branchdesk').get<string>('darkPanelTheme') === 'palenight'
  ? 'palenight' : 'vscode'
function logPreferences() {
  return { absolute: vscode.workspace.getConfiguration('branchdesk').get('logDateFormat') === 'absolute' }
}
function branchIcon() {
  const style = vscode.workspace.getConfiguration('branchdesk').get('branchIcon')
  return isBranchStyle(style) ? style : defaultBranchStyle
}

class View implements vscode.WebviewViewProvider {
  view?: vscode.WebviewView
  private ready = false
  private target?: Target

  constructor(private context: vscode.ExtensionContext, private name: string, private rpc: Rpc) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view
    this.ready = false
    const webview = view.webview
    const root = vscode.Uri.joinPath(this.context.extensionUri, 'dist')
    const nonce = randomBytes(18).toString('base64')
    const asset = (ext: string) => webview.asWebviewUri(vscode.Uri.joinPath(root, this.name + '.' + ext))
    webview.options = { enableScripts: true, localResourceRoots: [root] }
    let iconRequest = 0
    let iconsDirty = true
    const syncIcons = async () => {
      const request = ++iconRequest
      iconsDirty = true
      if (!view.visible || !this.ready) return
      const icons = await loadFileIcons(webview).catch(() => undefined)
      if (request !== iconRequest || !view.visible) return
      webview.options = { enableScripts: true, localResourceRoots: [root, ...(icons?.roots ?? [])] }
      iconsDirty = false
      await webview.postMessage({event:'fileIcons', theme:icons?.theme})
    }
    const iconSettings = vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('workbench.iconTheme')) void syncIcons()
    })
    const iconColors = vscode.window.onDidChangeActiveColorTheme(syncIcons)
    const iconExtensions = vscode.extensions.onDidChange(syncIcons)
    const sub = webview.onDidReceiveMessage(async ({ id, method, params }) => {
      if (method === 'ready') {
        this.ready = true
        this.syncTheme()
        void syncIcons()
        this.sendTarget()
      }
      try {
        const result = await this.rpc(method, params ?? {})
        await webview.postMessage({ id, result })
      } catch (error) {
        await webview.postMessage({ id, error: message(error) })
      }
    })
    const visibility = view.onDidChangeVisibility(() => {
      if (view.visible) {
        this.syncTheme()
        if (iconsDirty) void syncIcons()
        this.refresh()
        this.sendTarget()
      }
    })
    view.onDidDispose(() => {
      ++iconRequest
      iconSettings.dispose()
      iconColors.dispose()
      iconExtensions.dispose()
      sub.dispose()
      visibility.dispose()
      if (view === this.view) {
        this.view = undefined
        this.ready = false
      }
    })
    webview.html = `<!doctype html><html lang="${locale}" data-branchdesk-theme="${panelTheme()}" data-branch-icon="${branchIcon()}"><head>
      <meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
      <link rel="stylesheet" href="${asset('css')}">
      </head><body><div id="root"></div><script nonce="${nonce}" src="${asset('js')}"></script></body></html>`
  }

  syncTheme() {
    if (this.view?.visible) void this.view.webview.postMessage({event:'panelTheme', theme:panelTheme(), branchIcon:branchIcon(), log:logPreferences()})
  }

  refresh() {
    if (this.view?.visible) void this.view.webview.postMessage({ event: 'refresh' })
  }

  async open(target?: Target) {
    if (target) this.target = target
    await focus(this.name)
    this.sendTarget()
  }

  private sendTarget() {
    if (!this.ready || !this.target || !this.view?.visible) return
    void this.view.webview.postMessage({ event: 'target', target: this.target })
    this.target = undefined
  }
}

export async function activate(context: vscode.ExtensionContext) {
  const snapshots = new Snapshots()
  const lists=new ChangeLists(context.workspaceState)
  const pin=(root:string)=>context.workspaceState.get<VersionPoint>('pinned:'+root)
  const draftKey=(p:{repo:string,list?:string})=>p.list?'list-draft:'+JSON.stringify([p.repo,p.list]):'draft:'+p.repo
  for (const folder of vscode.workspace.workspaceFolders || []) snapshots.register(folder.uri.fsPath)
  const roots = new Set<string>()
  const repos = new Map<string, GitRepo>()
  const watched = new Map<GitRepo, vscode.Disposable>()
  let current = context.workspaceState.get<string>('repo') || ''
  let discoveryProblem = ''
  let timer: NodeJS.Timeout | undefined
  const locked = new Set<string>()
  const searches = new Map<string,AbortController>()
  const logView = new View(context, 'log', handle)
  const commitView = new View(context, 'commit', handle)
  let badgeRequest = 0
  const settings = { webviewOptions: { retainContextWhenHidden: true } }
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('branchdesk')) {
        logView.syncTheme()
        commitView.syncTheme()
      }
    }),
    snapshots, vscode.workspace.registerFileSystemProvider('branchdesk', snapshots, { isReadonly: true, isCaseSensitive: true }),
    vscode.window.registerWebviewViewProvider('branchdesk.log', logView, settings),
    vscode.window.registerWebviewViewProvider('branchdesk.commit', commitView, settings),
    { dispose() { clearTimeout(timer); watched.forEach(sub => sub.dispose()); searches.forEach(c=>c.abort()) } }
  )

  function repo() {
    if (!roots.has(current)) current = [...roots][0] || ''
    if (!current) throw new Error(discoveryProblem || t('请打开一个包含 Git 仓库的文件夹。', 'Open a folder containing a Git repository.'))
    return current
  }

  function rootFor(uri: vscode.Uri) {
    if (uri.scheme === 'branchdesk') {
      const root = snapshots.rootFor(uri)
      return root && roots.has(root) ? root : undefined
    }
    if (uri.scheme !== 'file') return
    return [...roots].sort((a,b) => b.length - a.length).find(dir =>
      uri.fsPath.startsWith(dir + path.sep) || uri.fsPath === dir)
  }

  const refreshBlame = registerBlame(context, {
    rootFor,
    showLog: async (root,hash) => {
      select(root)
      await logView.open({repo:root,ref:hash})
    },
    showDiff: (root,file,line) => snapshots.open(root,file,line,false,false),
    showVersion: (root,hash,filename,line) => snapshots.version(root,hash,filename,line)
  })

  function setBadge(request: number, count: number) {
    const view = commitView.view
    if (!view || request !== badgeRequest || (view.badge?.value ?? 0) === count) return
    view.badge = count ? {
      value: count,
      tooltip: t('{0} 个文件已更改', count === 1 ? '1 changed file' : '{0} changed files', count)
    } : undefined
  }

  function refresh() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      logView.refresh()
      commitView.refresh()
      // The visible panel supplies its own count. While hidden it sends no requests.
      const view = commitView.view
      if (view && !view.visible) {
        const request = ++badgeRequest
        const root = roots.has(current) ? current : [...roots][0]
        if (!root) setBadge(request, 0)
        else void changedFiles(root).then(files => setBadge(request, files.length), () => setBadge(request, 0))
      }
      refreshBlame()
    }, 220)
  }

  function select(root: string) {
    if (root !== current) setBadge(++badgeRequest, 0)
    current = root
    void context.workspaceState.update('repo', root)
    refresh()
  }

  async function pickRepo() {
    const items = await repositoryItems([...roots], current)
    const picked = await vscode.window.showQuickPick([
      ...items, {label:t('$(add) 添加文件夹到工作区…', '$(add) Add Folder to Workspace…'),root:''},
      ...(items.length>1 ? [{label:t('$(cloud-download) 提取多个仓库…', '$(cloud-download) Fetch Multiple Repositories…'),root:'fetch'}] : [])
    ], {title:t('切换 Git 仓库', 'Switch Git Repository'), placeHolder:t('搜索仓库、路径或当前分支', 'Search repositories, paths or current branches'), matchOnDescription:true, matchOnDetail:true})
    if (!picked) return
    if (!picked.root) return vscode.commands.executeCommand('workbench.action.addRootFolder')
    if (picked.root==='fetch') return fetchRepos()
    if (roots.has(picked.root)) select(picked.root)
  }

  async function fetchRepos() {
    const items = await repositoryItems([...roots], current)
    const chosen = await vscode.window.showQuickPick(items.map(item=>({...item,picked:item.root===current})), {
      title:t('提取多个仓库 · Fetch', 'Fetch Multiple Repositories'), canPickMany:true, matchOnDetail:true,
      placeHolder:t('勾选要获取远程更新的仓库，保留本地分支和工作区', 'Select repositories to fetch. Local branches and working trees will stay unchanged.')
    })
    if (!chosen?.length || !await confirm(t('提取 {0} 个仓库的远程更新？', chosen.length === 1 ? 'Fetch remote changes for this repository?' : 'Fetch remote changes for {0} repositories?', chosen.length),t('提取', 'Fetch'),chosen.map(x=>x.root).join('\n'))) return
    const failed:string[]=[]
    for (const {root} of chosen) {
      try {
        if(!roots.has(root)) throw new Error(t('仓库已关闭', 'Repository closed'))
        await mutate(root,async()=>{
          if(!await git(root,'remote')) throw new Error(t('没有远程仓库', 'No remotes configured'))
          await git(root,'fetch','--all')
        })
      } catch(e){ failed.push(root+' · '+message(e)) }
    }
    const info=t('已提取 {0} / {1} 个仓库', 'Repositories fetched: {0} / {1}', chosen.length-failed.length, chosen.length)
    if(failed.length) void vscode.window.showWarningMessage(info,{modal:true,detail:failed.join('\n')})
    else void vscode.window.showInformationMessage(info)
  }

  function openRepo(repository: GitRepo) {
    if (watched.has(repository)) return
    const root = repository.rootUri.fsPath
    roots.add(root)
    snapshots.register(root)
    repos.set(root, repository)
    watched.set(repository, repository.state.onDidChange(refresh))
    refresh()
  }

  function closeRepo(repository: GitRepo) {
    const root = repository.rootUri.fsPath
    watched.get(repository)?.dispose()
    watched.delete(repository)
    repos.delete(root)
    roots.delete(root)
    if (current === root) setBadge(++badgeRequest, 0)
    refresh()
  }

  async function discover() {
    const folders = vscode.workspace.workspaceFolders || []
    const found = await Promise.allSettled(folders.map(folder => git(folder.uri.fsPath, 'rev-parse', '--show-toplevel')))
    discoveryProblem = ''
    for (const result of found) {
      if (result.status === 'rejected' && !message(result.reason).includes('not a git repository')) {
        discoveryProblem = message(result.reason)
      }
    }
    for (const root of roots) if (!repos.has(root)) roots.delete(root)
    for (const result of found) if (result.status === 'fulfilled') roots.add(result.value)
    for (const root of roots) snapshots.register(root)
    refresh()
  }

  function mutate<T>(root: string, action: () => Promise<T>) {
    if (locked.has(root)) throw new Error(t('仓库操作正在进行中，请稍候。', 'A repository operation is in progress. Please wait.'))
    locked.add(root)
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'GitKite · ' + path.basename(root) }, async () => {
      try { return await action() }
      finally {
        locked.delete(root)
        void repos.get(root)?.status().catch(() => {})
        refresh()
      }
    })
  }

  async function executeBranch(state: Workspace, action: string, ref?: Ref) {
    if (action === 'worktree' && ref) return logView.open({repo:state.repo,tool:{kind:'worktrees',start:{ref:ref.fullName,hash:ref.hash}}})
    if (action === 'onto' && ref && ref.kind!=='tag') return logView.open({repo:state.repo,tool:{kind:'rewrite',
      request:{mode:'onto',head:state.head,branch:state.branch,ids:[],ref:ref.fullName}}})
    if (action === 'compare' && ref) return logView.open({ repo: state.repo, compare: ref.fullName })
    if (action === 'filter' && ref) return logView.open({ repo: state.repo, ref: ref.fullName })
    const stillCurrent = () => repo()===state.repo
    if (!stillCurrent()) throw new Error(t('当前仓库已切换，请重新选择。', 'The current repository changed. Select it again.'))
    if (action === 'push') return mutate(state.repo, () => push(state.repo, state.head, snapshots, stillCurrent))
    if (action === 'previous') {
      const [previous] = await recentBranches(state.repo, state)
      if (!previous) throw new Error(t('没有可返回的本地分支。', 'No previous local branch to switch to.'))
      if (ref && ref.fullName !== previous.fullName) throw new Error(t('签出记录已更改，请重新选择。', 'Checkout history changed. Select a branch again.'))
      ref = previous
      action = 'checkout'
    }
    const result = await mutate(state.repo, () => branchAction(state.repo, action, ref, state, stillCurrent))
    if (action === 'pull' && result && stillCurrent()) {
      await logView.open({repo:state.repo, pair:{
        base:{name:t('更新前', 'Before Update'),hash:result.before}, target:{name:state.branch + t(' 更新后', ' After Update'),hash:result.after}
      }})
    }
  }

  async function branches(compareOnly = false) {
    const root = repo()
    const state = await getWorkspace(root, [...roots])
    const recent = await recentBranches(root,state)
    const commands = compareOnly ? [] : [
      ...(recent.length ? [{label:t('$(arrow-left) 返回上一分支', '$(arrow-left) Switch to Previous Branch'),description:recent[0].name,action:'previous',ref:recent[0]}] : []),
      {label: t('$(git-branch) 新建分支…', '$(git-branch) New Branch…'), action: 'create'},
      {label: t('$(cloud-download) 提取远程更新', '$(cloud-download) Fetch'), action: 'fetch'},
      {label: t('$(arrow-down) 更新当前分支…', '$(arrow-down) Update Current Branch…'), action: 'pull'},
      {label: t('$(cloud-upload) 推送当前分支…', '$(cloud-upload) Push Current Branch…'), action: 'push'}
    ]
    const choices = [...recent, ...state.refs.filter(ref => !recent.includes(ref) &&
      (!compareOnly || ref.fullName !== 'refs/heads/' + state.branch))].map(ref => ({
        label: (recent.includes(ref) ? '$(history) ' : ref.kind === 'tag' ? '$(tag) ' : ref.kind === 'remote' ? '$(cloud) ' : '$(git-branch) ') + ref.name,
        description: [recent.includes(ref) && t('最近签出', 'Recently checked out'),ref.upstream].filter(Boolean).join(' · '), ref
      }))
    const selected = await vscode.window.showQuickPick([...commands, ...choices], {
      title: compareOnly ? t('与 {0} 比较', 'Compare with {0}', state.branch || 'HEAD') : t('Git 分支 · ', 'Git Branches · ') + (state.branch || 'HEAD'),
      placeHolder: t('搜索分支、标签或操作', 'Search branches, tags or actions')
    })
    if (!selected) return
    if ('action' in selected) return executeBranch(state, selected.action,'ref' in selected ? selected.ref : undefined)
    const ref = selected.ref
    if (compareOnly) return executeBranch(state, 'compare', ref)
    const here = ref.fullName === 'refs/heads/' + state.branch
    const actions = [
      ...(!here ? [['checkout', t('签出 ', 'Check Out ') + ref.name], ['smartCheckout',t('智能签出…', 'Smart Checkout…')], ['compare', t('与当前分支比较', 'Compare with Current Branch')], ['merge', t('将 {0} 合并到 {1}', 'Merge {0} into {1}', ref.name, state.branch)]] : []),
      ['filter', t('在日志中查看', 'Show in Git Log')], ['create', t('从此处新建分支…', 'New Branch from Here…')],
      ['worktree',t('从此处新建工作树…', 'New Worktree from Here…')],
      ...(!here && state.branch && ref.kind!=='tag' ? [['onto',t('将 {0} 变基到 {1}…', 'Rebase {0} onto {1}…', state.branch, ref.name)]] : []),
      ...(ref.kind === 'local' ? [['rename', t('重命名…', 'Rename…')]] : []),
      ...(ref.kind === 'local' && !here ? [['delete', t('删除本地分支…', 'Delete Local Branch…')]] : [])
    ]
    const picked = await vscode.window.showQuickPick(actions.map(([action,label]) => ({ action, label })), { title: ref.name })
    if (picked) return executeBranch(state, picked.action, ref)
  }

  async function resolveConflict(root: string, filename?: string) {
    const {conflicts} = await getWorkspace(root, [...roots])
    if (!conflicts.length) throw new Error(t('当前没有未解决的冲突。', 'There are no unresolved conflicts.'))
    const selected = filename || (conflicts.length===1 ? conflicts[0] : await vscode.window.showQuickPick(conflicts, {
      title: t('解决冲突 · ', 'Resolve Conflicts · ')+path.basename(root), placeHolder:t('选择要在三方合并编辑器中打开的文件', 'Select a file to open in the three-way merge editor')
    }))
    if (!selected) return
    if (!conflicts.includes(selected)) throw new Error(t('所选文件的冲突状态已变化，请刷新。', 'The conflict status of this file changed. Refresh and try again.'))
    const uri = workFile(root,selected)
    const stages = await git(root,'--literal-pathspecs','ls-files','--unmerged','-z','--',selected)
    const regular = stages.split('\0').filter(s=>/^100[0-7]{3} [0-9a-f]+ [23]\t/.test(s))
    if (regular.length !== 2) {
      await vscode.commands.executeCommand('workbench.view.scm')
      throw new Error(t('该冲突包含删除或特殊文件，请在源代码管理中选择要保留的版本。', 'The conflict involves a deletion or a special file. Choose which version to keep in Source Control.'))
    }
    noDirtyEditors(root,[selected])
    const repository = repos.get(root)
    if (!repository) throw new Error(t('三方合并需要 VS Code 内置 Git 扩展识别此仓库。', 'The built-in VS Code Git extension must recognize this repository to use three-way merge.'))
    await repository.status()
    await vscode.commands.executeCommand('git.openMergeEditor', uri)
  }

  async function historyAction(root:string,method:'undoCommit'|'revertCommit',params:{head:string,branch:string,hash?:string,paths?:string[]}) {
    const stillCurrent=()=>repo()===root
    const result=await mutate(root,()=>method==='undoCommit'?undoCommit(root,params,stillCurrent):
      revertCommit(root,{...params,hash:params.hash||''},stillCurrent))
    if(result && result.message && stillCurrent()) {
      await commitView.open({repo:root,kind:'commit',draftMessage:result.message,draftHead:result.head})
    }
    return !!result
  }
  async function historyCommand(revert=false){
    const root=repo()
    const {head,branch}=await getWorkspace(root,[...roots])
    if(!revert)return historyAction(root,'undoCommit',{head,branch})
    const page=await getLog(root,{ref:'HEAD',limit:200})
    const commit=await vscode.window.showQuickPick(page.commits.map(c=>({label:c.subject,description:c.hash.slice(0,8)+' · '+c.author,hash:c.hash})),
      {title:t('反做提交 · ', 'Revert Commit · ')+(branch||'HEAD'),placeHolder:t('选择最近 200 条中的一条，或从日志右键反做更早的提交', 'Select one of the last 200 commits, or right-click an older commit in Git Log to revert it'),matchOnDescription:true})
    if(commit && repo()===root)return historyAction(root,'revertCommit',{head,branch,hash:commit.hash})
  }
  async function openPair(){
    const root=repo()
    const pair=await pickPair(root,{},pin(root))
    if(pair && repo()===root)await logView.open({repo:root,pair})
  }
  async function newList(){
    const root=repo()
    const {branch,head,lists:view}=await lists.view(root)
    const ok=await mutate(root,()=>lists.edit(root,{head,branch,revision:view!.revision,action:'create'},()=>repo()===root))
    if(ok && repo()===root)await commitView.open({repo:root,kind:'commit'})
  }
  async function handle(method: string, params: any): Promise<unknown> {
    switch (method) {
      case 'ready': return
      case 'changes': {
        const request = ++badgeRequest
        try {
          const root = repo()
          const result = await lists.view(root, !locked.has(root))
          setBadge(request, result.files.length)
          return result
        } catch (error) {
          setBadge(request, 0)
          throw error
        }
      }
      case 'showLog': return logView.open()
      case 'showCommit': return commitView.open({repo:repo(),kind:'commit'})
      case 'pickRepo': return pickRepo()
      case 'fetchRepos': return fetchRepos()
      case 'shortcuts': return shortcuts()
      case 'backups': return backups()
      case 'refresh': return discover()
      case 'setBranchIcon':
        if (!isBranchStyle(params.icon)) throw new Error(t('未知的分支图标', 'Unknown branch icon'))
        if (params.icon !== branchIcon())
          await vscode.workspace.getConfiguration('branchdesk').update('branchIcon', params.icon, vscode.ConfigurationTarget.Global)
        return
      case 'branches': return branches()
      case 'compare': return branches(true)
      case 'copy': return vscode.env.clipboard.writeText(params.text)
      case 'scm': return vscode.commands.executeCommand('workbench.view.scm')
      case 'draft': return context.workspaceState.get(draftKey(params), {draft: '', history: []})
      case 'saveDraft':
        if (roots.has(params.repo)) await context.workspaceState.update(draftKey(params), { draft: params.draft, history: params.history })
        return
    }
    const root = repo()
    if (params.repo && params.repo !== root) throw new Error(t('当前仓库已切换，请刷新。', 'The current repository changed. Refresh and try again.'))
    switch (method) {
      case 'workspace': return {...await getWorkspace(root, [...roots]),pinned:pin(root),branchPrefs:context.workspaceState.get<BranchPrefs>('branches:'+root)}
      case 'pinVersion': {
        if(params.repo!==root)throw new Error(t('请重新选择比较基准。', 'Select the comparison base again.'))
        const point=params.point?await verifyPoint(root,params.point):undefined
        await context.workspaceState.update('pinned:'+root,point)
        return point
      }
      case 'comparePair':return pickPair(root,params.pair||{},pin(root))
      case 'pairFiles':return compareFiles(root,params.pair)
      case 'changeList':
        if(params.repo!==root)throw new Error(t('请重新选择仓库中的更改列表。', 'Select a changelist in this repository again.'))
        return mutate(root,()=>lists.edit(root,params,()=>repo()===root))
      case 'undoCommit':
      case 'revertCommit':
        if(params.repo!==root)throw new Error(t('请重新选择提交所在仓库。', 'Select the repository containing the commit again.'))
        return historyAction(root,method,params)
      case 'saveBranchPrefs': {
        const prefs:BranchPrefs=params.prefs
        if(params.repo!==root || !prefs || !Array.isArray(prefs.favorites) || !Array.isArray(prefs.collapsed)
            || ![...prefs.favorites,...prefs.collapsed].every(s=>typeof s==='string')
            || !['directory','prefix','flat'].includes(prefs.groupBy) || !['name','recent'].includes(prefs.sort)) {
          throw new Error(t('分支视图设置无效。', 'Invalid branch view settings.'))
        }
        return context.workspaceState.update('branches:'+root,prefs)
      }
      case 'rollbackPartial':
        if(params.repo!==root) throw new Error(t('请重新选择回滚文件所在的仓库。', 'Select the repository containing the files to roll back again.'))
        return mutate(root,()=>rollbackPartial(root,params,()=>repo()===root))
      case 'rollback':
        if(params.repo!==root) throw new Error(t('请重新选择回滚文件所在的仓库。', 'Select the repository containing the files to roll back again.'))
        return mutate(root,()=>rollback(root,params,()=>repo()===root))
      case 'hooks': return listHooks(root)
      case 'worktrees': return listWorktrees(root)
      case 'worktreeAction':
        if(params.repo!==root) throw new Error(t('请重新选择仓库。', 'Select the repository again.'))
        return mutate(root,()=>worktreeAction(root,params))
      case 'planRewrite': return previewRewrite(root,params.request)
      case 'applyRewrite':
        if(params.repo!==root) throw new Error(t('请重新选择仓库。', 'Select the repository again.'))
        return mutate(root,()=>confirmRewrite(root,params.plan,params.resetMode,()=>repo()===root))
      case 'saves':
      case 'saveFiles':
      case 'createSave':
      case 'manageSave': {
        if (params.repo !== root || !['shelf','stash'].includes(params.kind)) throw new Error(t('请选择当前仓库中的记录。', 'Select an entry in the current repository.'))
        if (method === 'saves') return params.deleted ? listDeleted(root) : listSaves(root,params.kind)
        if (method === 'saveFiles') return saveFiles(root,params.kind,params.item)
        return mutate(root,()=>method==='createSave'?createFromSelection(root,params):manageSaved(root,params))
      }
      case 'resolveConflict': return resolveConflict(root,params.path)
      case 'fileHistory': return params.lines ? getLineHistory(root,params.path,params.ref,params.count,params.lines)
        : getFileHistory(root,params.path,params.ref,params.count)
      case 'filePreview': return getFilePreview(root,params.file)
      case 'version': return snapshots.version(root,params.hash,params.path)
      case 'openRemoteCommit': return openRemoteCommit(root, params.hash, () => repo() === root)
      case 'hunks': return getHunks(root, params.file)
      case 'log': {
        // Stop only the superseded pane's search, leaving the other side of comparisons intact.
        const source=root+'\0'+params.source
        searches.get(source)?.abort()
        const task=new AbortController()
        searches.set(source,task)
        try { return await getLog(root,params.query,task.signal) }
        finally { if(searches.get(source)===task) searches.delete(source) }
      }
      case 'details': return getDetails(root, params.ids)
      case 'treeDiff': return getTreeDiff(root, params.ref)
      case 'rangeDiff': return getRangeDiff(root, params.before, params.after)
      case 'diff': return snapshots.open(root, params.file, undefined, params.pin, params.preserveFocus)
      case 'diffChange': return snapshots.local(root, params.file, params.line)
      case 'openFile': return vscode.window.showTextDocument(workFile(root, params.path)).then(() => {})
      case 'checks':
      case 'formatSelection':
      case 'preview':
      case 'commit': {
        if (params.repo !== root) throw new Error(t('请重新选择提交仓库。', 'Select the repository to commit to again.'))
        const paths = params.files.flatMap((entry: {file: {path: string, oldPath?: string}}) =>
          entry.file.oldPath ? [entry.file.path, entry.file.oldPath] : [entry.file.path])
        noDirtyEditors(root, paths)
        if (method === 'checks') return runChecks(root,params)
        if (method === 'formatSelection') return mutate(root,()=>formatSelection(root,params))
        if (method === 'preview') return snapshots.preview(await preview(root, params))
        return mutate(root, async () => {
          await beforeCommit(root,params)
          if (params.amend && !await confirm(t('修正上次提交 {0}？', 'Amend last commit {0}?', params.head.slice(0,8)), t('修正', 'Amend'), t('这会改写上次提交。', 'This will rewrite the last commit.'))) {
            throw new Error(t('已取消修正。', 'Amend canceled.'))
          }
          if (repo() !== root) throw new Error(t('当前仓库已切换，请重新选择。', 'The current repository changed. Select it again.'))
          noDirtyEditors(root, paths)
          const hash = await commit(root, params)
          if (params.push) {
            try { await push(root, hash, snapshots, ()=>repo()===root) }
            catch (error) { void vscode.window.showErrorMessage(t('本地提交 {0} 已完成，推送失败。{1}', 'Created local commit {0}. Push failed. {1}', hash.slice(0,8), message(error))) }
          }
          return hash
        })
      }
      case 'branch':
      case 'amendPaused':
      case 'cherryPick':
      case 'finish': {
        const state = await getWorkspace(root, [...roots])
        if (params.repo !== root || params.head !== state.head || params.branch !== state.branch) throw new Error(t('分支已变化，请刷新。', 'The branch changed. Refresh and try again.'))
        if (method === 'amendPaused') return mutate(root,async()=>{
          noDirtyEditors(root)
          const hash=await amendPaused(root,state.head,async detail=>{
            const ok=await confirm(t('修正暂停编辑的提交？', 'Amend the commit being edited?'),t('修正', 'Amend'),detail)
            if(ok) noDirtyEditors(root)
            return ok && repo()===root
          })
          if(hash) void vscode.window.showInformationMessage(t('已修正为 {0}。核对改动后可以继续变基。', 'Amended to {0}. Review the changes before continuing the rebase.', hash.slice(0,8)))
          return hash
        })
        if (method === 'cherryPick') return mutate(root, () => cherryPick(root, state, params.ids))
        if (method === 'finish') {
          if (params.operation !== state.operation) throw new Error(t('仓库状态已变更，请刷新。', 'The repository state changed. Refresh and try again.'))
          return mutate(root, () => finishOperation(root, state, params.abort, params.skip))
        }
        const ref = state.refs.find(item => item.fullName === params.ref)
        if (params.ref && (!ref || ref.hash !== params.hash)) throw new Error(t('所选分支已更新，请刷新。', 'The selected branch changed. Refresh and try again.'))
        return executeBranch(state, params.action, ref)
      }
      default: throw new Error(t('未识别的操作。', 'Unknown action.'))
    }
  }

  async function fileLog(uri?: vscode.Uri) {
    const file = uri || vscode.window.activeTextEditor?.document.uri
    if (!file) throw new Error(t('请先选择工作区文件。', 'Select a workspace file first.'))
    const root = rootFor(file)
    if (!root) throw new Error(t('文件不属于当前 Git 仓库。', 'The file is outside the current Git repository.'))
    select(root)
    if (file.scheme==='branchdesk') {
      const [,ref,...parts] = file.path.split('/')
      if (ref==='empty') throw new Error(t('空版本没有文件历史。', 'An empty revision has no file history.'))
      return logView.open({repo:root, ref, path:parts.join('/')})
    }
    const relative = path.relative(root,file.fsPath).split(path.sep).join('/')
    const directory = (await vscode.workspace.fs.stat(file)).type & vscode.FileType.Directory
    await logView.open({repo:root,ref:'HEAD', ...(directory?{directory:relative}:{path:relative})})
  }

  async function selectionLog() {
    const editor = vscode.window.activeTextEditor
    const uri = editor?.document.uri
    const root = uri && rootFor(uri)
    if (!root || !editor || !uri) throw new Error(t('请先在编辑器中打开仓库文件。', 'Open a repository file in the editor first.'))
    if (editor.document.isDirty) throw new Error(t('请先保存文件，以便确定选中代码的历史行号。', 'Save the file so the selection can be mapped to lines in its history.'))
    const {start,end} = editor.selection
    const lines = {start:start.line+1,end:end.line+(end.character===0 && end.line>start.line ? 0 : 1)}
    const [,ref,...parts] = uri.path.split('/')
    const historic = uri.scheme==='branchdesk'
    const filename = historic ? parts.join('/') : path.relative(root,uri.fsPath).split(path.sep).join('/')
    const target = historic ? {ref,lines} : await resolveLines(root,filename,lines)
    select(root)
    return logView.open({repo:root,path:filename,...target})
  }

  async function searchSelection() {
    const editor=vscode.window.activeTextEditor
    const root=editor && rootFor(editor.document.uri)
    if(!root || !editor) throw new Error(t('请在仓库中选中要查找的代码。', 'Select the code to search for in a repository file.'))
    const text=editor.document.getText(editor.selection).trim()
    if(!text || /[\x00-\x1f]/.test(text) || text.length>250) throw new Error(t('请选择不超过 250 字的单行文本。', 'Select up to 250 characters on a single line.'))
    select(root)
    return logView.open({repo:root,search:'change:'+JSON.stringify(text)})
  }

  async function compareFile(uri?:vscode.Uri) {
    const file = uri || vscode.window.activeTextEditor?.document.uri
    const root = file && rootFor(file)
    if (!root || !file || file.scheme!=='file') throw new Error(t('请在工作区中选择文件。', 'Select a file in the workspace.'))
    const name = path.relative(root,file.fsPath).split(path.sep).join('/')
    const state = await getWorkspace(root,[...roots])
    const pick = await vscode.window.showQuickPick(state.refs.map(ref=>({
      label:(ref.kind==='tag'?'$(tag) ':ref.kind==='remote'?'$(cloud) ':'$(git-branch) ')+ref.name,
      description:ref.hash.slice(0,8),ref
    })), {title:t('与其他分支或标签比较 · ', 'Compare with Another Branch or Tag · ')+path.basename(name),placeHolder:t('左侧为所选版本，右侧为当前文件', 'Selected revision on the left, current file on the right'),matchOnDescription:true})
    if(!pick) return
    const {hash} = pick.ref
    const blob = await git(root,'--literal-pathspecs','ls-tree','-z',hash,'--',name)
    if (!blob.startsWith('100')) throw new Error(t('所选版本在相同路径下没有普通文件，请使用文件历史查看重命名。', 'No regular file exists at this path in the selected revision. Check File History for renames.'))
    await snapshots.open(root,{before:hash,after:'WORKTREE',path:name,status:'M'},undefined,true,false)
  }

  async function rewriteFrom(mode: 'reset'|'rebase') {
    const root = repo()
    const state = await getWorkspace(root,[...roots])
    const log = await getLog(root,{ref:'HEAD',limit:200})
    if(!log.commits.length) throw new Error(t('当前分支还没有提交。', 'This branch has no commits yet.'))
    const item = await vscode.window.showQuickPick(log.commits.map(c=>({
      label:c.subject,description:c.hash.slice(0,8)+'  '+c.author,hash:c.hash
    })),{title:(mode==='rebase'?t('从所选提交开始交互式变基', 'Interactive Rebase from Selected Commit'):t('重置到所选提交', 'Reset to Selected Commit'))+' · '+state.branch,
      placeHolder:t('最近 200 条提交，更多历史可在 Git 日志中右键选择', 'Showing the last 200 commits. Right-click an older commit in Git Log for more options'),matchOnDescription:true})
    if (item && repo()===root) return logView.open({repo:root,tool:{kind:'rewrite',
      request:{mode,head:state.head,branch:state.branch,ids:[item.hash]}}})
  }
  async function backups() {
    const root = repo()
    const hash = await chooseBackup(root)
    if (hash && repo()===root) return logView.open({repo:root,ref:hash})
  }
  const shortcuts = () => vscode.commands.executeCommand('workbench.action.openGlobalKeybindings','@ext:' + context.extension.id)
  async function openGuide() {
    // vsce normalizes the packaged README filename to lowercase.
    const readme = context.extensionMode === vscode.ExtensionMode.Production ? 'readme.md' : 'README.md'
    const uri = vscode.Uri.joinPath(context.extensionUri, locale === 'zh-CN' ? 'docs/README.zh-CN.md' : readme)
    if ((await vscode.commands.getCommands()).includes('markdown.showPreview')) {
      await vscode.commands.executeCommand('markdown.showPreview', uri)
    } else {
      await vscode.window.showTextDocument(uri, { preview: true })
    }
  }
  const handlers: Record<string, (uri?: vscode.Uri) => unknown> = {
    undoCommit:()=>historyCommand(),revertCommit:()=>historyCommand(true),comparePair:openPair,newList,openGuide,
    selectionLog, searchSelection, compareFile, fetchRepos, backups, shortcuts,
    worktrees:()=>logView.open({repo:repo(),tool:{kind:'worktrees'}}),
    rebase:()=>rewriteFrom('rebase'), reset:()=>rewriteFrom('reset'),
    showLog: () => logView.open(), showCommit: () => commitView.open({repo:repo(),kind:'commit'}),
    showShelf: () => commitView.open({repo:repo(),kind:'shelf'}),
    showStash: () => commitView.open({repo:repo(),kind:'stash'}),
    resolveConflict: uri => {
      const root = uri ? rootFor(uri) : repo()
      if (!root) throw new Error(t('请先选择仓库。', 'Select a repository first.'))
      return resolveConflict(root,uri && path.relative(root,uri.fsPath).split(path.sep).join('/'))
    },
    compare: () => branches(true), branches: () => branches(), fileLog, pickRepo, refresh: discover,
    previousBranch: async () => executeBranch(await getWorkspace(repo(),[...roots]),'previous'),
    updateBranch: async () => executeBranch(await getWorkspace(repo(),[...roots]),'pull'),
    push: () => { const root = repo(); return mutate(root, () => push(root,undefined,snapshots,()=>repo()===root)) }
  }
  for (const [name, handler] of Object.entries(handlers)) {
    context.subscriptions.push(vscode.commands.registerCommand('branchdesk.' + name, async (uri?: vscode.Uri) => {
      try { await handler(uri) }
      catch (error) { void vscode.window.showErrorMessage(message(error)) }
    }))
  }

  const extension = vscode.extensions.getExtension<{ enabled: boolean, getAPI(version: 1): GitApi }>('vscode.git')
  try {
    const api = await extension?.activate()
    if (api?.enabled) {
      const gitApi = api.getAPI(1)
      if (gitApi.git.path) useGit(gitApi.git.path)
      gitApi.repositories.forEach(openRepo)
      context.subscriptions.push(gitApi.onDidOpenRepository(openRepo), gitApi.onDidCloseRepository(closeRepo))
    }
  } catch { /* Fall back to Git on PATH when the bundled extension is unavailable. */ }
  await discover()
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(discover),
    vscode.workspace.onDidSaveTextDocument(refresh),
    vscode.window.onDidChangeWindowState(state => { if (state.focused) refresh() })
  )
}
