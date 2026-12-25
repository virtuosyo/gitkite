import { t } from './i18n'
import { spawn } from 'node:child_process'

interface Options {
  env?: NodeJS.ProcessEnv
  input?: string | Buffer
  allow?: number[]
  stderr?: (text: string) => void
  signal?: AbortSignal
}

let gitPath = 'git'

export function useGit(path: string) {
  gitPath = path
}

export function runGit(root: string, args: string[], options: Options = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY']) {
      delete env[name]
    }
    // Electron can strip an empty helper reset while forwarding its indexed key.
    for (const key of Object.keys(env)) {
      if (/^GIT_CONFIG_KEY_\d+$/.test(key) && /^credential\..*helper$/i.test(env[key] || '')) {
        const value = key.replace('_KEY_', '_VALUE_')
        env[value] ??= ''
      }
    }
    Object.assign(env, options.env)
    const child = spawn(gitPath, ['--no-pager', '-c', 'color.ui=false', ...args], {
      cwd: root, env, signal: options.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    })
    const chunks: Buffer[] = []
    let error = ''
    let length = 0
    child.stdout.on('data', (data: Buffer) => {
      length += data.length
      if (length > 64 * 1024 * 1024) {
        child.kill()
        reject(new Error(t('Git 输出超过 64 MB，请缩小查询范围。', 'Git output exceeded 64 MB. Narrow your search.')))
        return
      }
      chunks.push(data)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', data => { error = (error + data).slice(-16000) })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 || (code !== null && options.allow?.includes(code))) {
        options.stderr?.(error)
        resolve(Buffer.concat(chunks))
      } else {
        const message = error.trim() || Buffer.concat(chunks).toString().trim() || t('Git 操作中断。', 'Git operation interrupted.')
        reject(new Error(message.replace(/(https?:\/\/)[^\s/]*@/gi, '$1***@')))
      }
    })
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE') reject(err)
    })
    child.stdin.end(options.input)
  })
}

export async function git(root: string, ...args: string[]): Promise<string> {
  return (await runGit(root, args)).toString('utf8').trimEnd()
}
