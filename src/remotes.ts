import * as vscode from 'vscode'
import { runGit } from './git'
import { t } from './i18n'

export interface HostedRemote {
  name: string
  provider: 'github' | 'gitlab'
  host: string
  origin: string
  path: string
}

// Rebuild browser URLs from the host and repository path only. Never carry
// clone credentials, query parameters or SSH ports over to the browser.
export function parseHostedRemote(url: string, name = ''): HostedRemote | undefined {
  if (/[\x00-\x1f\x7f\\]/.test(url)) return
  const scp = /^(?:[^@:/?#]+@)?([\w.-]+):(?!\/\/)\/?(.+)/.exec(url)
  if (scp) url = `ssh://${scp[1]}/${scp[2]}`
  const match = /^(https|ssh):\/\/(?:[^/?#]*@)?([a-z0-9.-]+)(?::(\d{1,5}))?\/([^?#]+)/i.exec(url)
  if (!match) return
  const ssh = match[1].toLowerCase() === 'ssh'
  let host = match[2].toLowerCase()
  if (ssh && host === 'ssh.github.com') host = 'github.com'
  if (ssh && host === 'altssh.gitlab.com') host = 'gitlab.com'
  if (!/^(github|gitlab)\.(?!com\.)[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(host)) return
  const provider = host.startsWith('github.') ? 'github' : 'gitlab'
  const port = Number(match[3] || 443)
  if (!port || port > 65535) return
  const origin = 'https://' + host + (ssh || port === 443 ? '' : ':' + port)

  const parts = match[4].replace(/\/$/, '').split('/')
  if (parts.length < 2 || (provider === 'github' && parts.length !== 2)) return
  try {
    for (let i = 0; i < parts.length; i++) parts[i] = decodeURIComponent(parts[i])
  } catch { return }
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\.git$/, '')
  if (parts.some(part => !/^[\p{L}\p{N}_.-]+$/u.test(part) || ['.', '..', '-'].includes(part))) return
  return { name, provider, host, origin, path: parts.join('/') }
}

export async function listHostedRemotes(root: string, signal?: AbortSignal): Promise<HostedRemote[]> {
  const remotes: HostedRemote[] = []
  // Git expands insteadOf aliases. Partial clones can append a filter after "(fetch)".
  const output = await runGit(root, ['remote', '-v'], { signal })
  for (const line of output.toString().trimEnd().split('\n')) {
    const row = /^([^\s]+)\t(.+) \(fetch\)(?: \[.*\])?$/.exec(line)
    if (!row) continue
    const remote = parseHostedRemote(row[2], row[1])
    if (remote) remotes.push(remote)
  }
  return remotes
}

const localOnly = { GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }

export async function containingRemotes(root: string, hash: string, remotes: HostedRemote[], signal?: AbortSignal) {
  const refs = await runGit(root, ['for-each-ref', '--contains=' + hash, '--format=%(refname)%00%(symref)', 'refs/remotes/'],
    { signal, env: localOnly })
  // A remote name can itself contain slashes. Ignore symbolic aliases such as origin/HEAD.
  const byName = [...remotes].sort((a, b) => b.name.length - a.name.length)
  const found = new Set<HostedRemote>()
  for (const ref of refs.toString().trimEnd().split('\n')) {
    if (!ref.endsWith('\0')) continue
    const remote = byName.find(item => ref.startsWith('refs/remotes/' + item.name + '/'))
    if (remote) found.add(remote)
  }
  return remotes.filter(remote => found.has(remote))
}

export async function openRemoteCommit(root: string, hash: string, stillCurrent: () => boolean): Promise<void> {
  if (typeof hash !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) {
    throw new Error(t('无效的提交哈希。', 'Invalid commit hash.'))
  }
  const id = await runGit(root, ['rev-parse', '--quiet', '--verify', '--end-of-options', hash + '^{commit}'],
    { allow: [1], env: localOnly })
  if (id.toString().trim() !== hash) throw new Error(t('未找到该提交，请刷新后重试。', 'Commit not found. Refresh and try again.'))
  const remotes = await listHostedRemotes(root)
  if (!remotes.length) {
    if (stillCurrent()) void vscode.window.showInformationMessage(t(
      '当前仓库没有可识别的 GitHub 或 GitLab 远程仓库。请使用 HTTPS 或 SSH 地址。',
      'No supported remote found. Configure a GitHub or GitLab remote using HTTPS or SSH.'))
    return
  }
  const matches = await containingRemotes(root, hash, remotes)
  if (!stillCurrent()) return
  const candidates = matches.length ? matches : remotes
  const remote = candidates.length === 1 ? candidates[0] : (await vscode.window.showQuickPick(
    candidates.map(item => ({
      label: item.name.replace(/\$\(/g, '\\$('), description: item.origin.slice(8) + '/' + item.path, remote: item
    })), {
      title: t('选择远程仓库以打开提交 {0}', 'Select a remote to open commit {0}', hash.slice(0, 8)),
      matchOnDescription: true
    }))?.remote
  if (!remote || !stillCurrent()) return
  if (!matches.length) {
    const open = t('仍然打开', 'Open Anyway')
    const answer = await vscode.window.showWarningMessage(
      t('提交 {0} 可能还未推送到 {1}。', 'Commit {0} may need to be pushed to {1}.', hash.slice(0, 8), remote.name),
      { modal: true, detail: t(
        '本地的远程跟踪分支中没有这次提交。如果已推送，本地记录可能还未更新。',
        'No remote-tracking branch contains this commit. If you already pushed it, local tracking information may be out of date.') },
      open)
    if (answer !== open || !stillCurrent()) return
  }
  const path = remote.path.split('/').map(encodeURIComponent).join('/')
  const route = remote.provider === 'gitlab' ? '/-/commit/' : '/commit/'
  const uri = vscode.Uri.parse(remote.origin + '/' + path + route + hash)
  if (!await vscode.env.openExternal(uri)) {
    throw new Error(t('无法在默认浏览器中打开该提交。', 'Could not open the commit in your default browser.'))
  }
}
