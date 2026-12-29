export interface Change {
  path: string
  oldPath?: string
  index: string
  worktree: string
  token: string
  conflict?: boolean
}

export interface Changes {
  repo: string
  head: string
  branch: string
  lastMessage: string
  files: Change[]
  lists?: ListView
}

export interface ListView {
  revision: number
  active: string
  groups: {id: string, name: string, count: number}[]
  visible: string[]
  split: [string, Hunk[]][]
  warning?: string
}

export type VersionPoint = {name:string, hash:string, ref?:string}
export type VersionPair = {base:VersionPoint, target:VersionPoint, fromAncestor?:boolean}

export interface Hunk {
  id: string
  fingerprint?: string
  title: string
  patch: string
}

export interface CommitRequest {
  head: string
  branch?: string
  repo?: string
  files: { file: Change, hunks?: string[] }[]
  message: string
  amend: boolean
  options?: {
    message?: boolean
    whitespace?: boolean
    todo?: boolean
    diagnostics?: boolean
    author?: string
    signoff?: boolean
  }
}

export interface Ref {
  name: string
  fullName: string
  hash: string
  kind: 'local' | 'remote' | 'tag'
  upstream?: string
  ahead?: number
  behind?: number
  date: number
}

export interface RefState {
  head: string
  branch: string
  refs: Ref[]
  remotes: string[]
}

export interface LogQuery {
  ref?: string
  exclude?: string
  search?: string
  author?: string
  since?: string
  until?: string
  path?: string
  regex?: boolean
  matchCase?: boolean
  skip?: number
  limit?: number
}

export interface Commit {
  hash: string
  parents: string[]
  author: string
  email: string
  date: number
  subject: string
  refs: string[]
}

export interface LogPage {
  commits: Commit[]
  more: boolean
}

export interface RevisionFile {
  status: string
  path: string
  oldPath?: string
  before: string
  after: string
}

export interface FileRevision {
  hash: string
  author: string
  date: number
  subject: string
  file: RevisionFile
}

export interface FilePage {
  commits: FileRevision[]
  more: boolean
}

export interface FilePreview {
  patch: string
  note?: string
}

export interface Details {
  items: {
    hash: string
    author: string
    email: string
    date: number
    committed: number
    message: string
    branches: string[]
  }[]
  files: RevisionFile[]
}

export interface BranchPrefs {
  favorites: string[]
  collapsed: string[]
  groupBy: 'directory' | 'prefix' | 'flat'
  sort: 'recent' | 'name'
}

export interface Workspace extends RefState {
  branchPrefs?: BranchPrefs
  pinned?: VersionPoint
  repo: string
  repos: string[]
  operation?: 'merge' | 'cherry-pick' | 'rebase' | 'revert'
  pausedForEdit?: boolean
  conflicts: string[]
}
