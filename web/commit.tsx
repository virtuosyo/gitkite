import {t} from '../src/i18n'
import {BranchIcon, BranchIconProvider} from './branchIcon'
import {memo, useCallback, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {
  Archive, Check, ChevronDown, ChevronRight, CircleAlert, ExternalLink, File, FileCode2, FileCog,
  FileDiff, FileImage, FileJson2, FileText, GitCommitHorizontal, GitGraph, GitMerge,
  History, Inbox, Undo2, FolderInput, LoaderCircle, RefreshCw, RotateCcw, Settings, Upload, X,
} from 'lucide-react';
import type {Change, Changes, CommitRequest, Hunk} from '../src/types';
import {call, onRefresh, ui} from './client';
import './commit.css';
import {PartialBlocks, hunkCount, partialLabel} from './PartialBlocks';
import {ListBar,type ListEdit} from './listBar';
import {Saves, type SaveKind, type SaveItem, type SaveAction} from './saves';
import type {CheckReport} from '../src/checks';
import {CommitChecks} from './checks';

const tabs = {commit: t('提交', 'Commit'), shelf: t('搁置', 'Shelf'), stash: t('储藏', 'Stash')};
type Panel = 'commit' | SaveKind;
const panelKeys = Object.keys(tabs) as Panel[];
type Selection = {token: string; hunks?: string[]};
type Draft = {draft: string; history: string[]};
type RollbackResult = {count: number; backup: string};
type Session = Draft & {
  list?: string;
  selected: Record<string, Selection>;
  head: string;
  branch: string;
  beforeAmend?: string;
  options?: CommitRequest['options'];
};
const sessions: Record<string, Session> = ui.getState() ?? {};
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const status = (file: Change) => (file.index + file.worktree).trim();
const mixed = (file: Change) => !!(file.index.trim() && file.worktree.trim() && file.index !== '?');
const reversible = new Set([' M', ' D', 'M ', 'D ', 'R ', 'MM', 'MD', 'RM', 'RD', 'AM', 'AD', 'CM', 'CD']);

function rollbackReason(file: Change, blocked: string) {
  if (blocked) return blocked;
  if (file.conflict) return t('请先解决冲突', 'Resolve conflicts first');
  const xy = file.index + file.worktree;
  if (xy === '??') return t('未跟踪文件没有可回滚的版本', 'Untracked files have no previous version to restore');
  if (xy === 'D?') return t('已暂存删除并重新创建的路径不能直接回滚', 'Cannot roll back a path that was recreated after its deletion was staged');
  if (xy === 'A ' || xy === 'C ') return t('新增或复制的文件没有原版本，可使用搁置所选', 'New and copied files have no previous version. Use Shelve instead.');
  return reversible.has(xy) ? '' : t('此类改动暂不支持回滚', 'This type of change cannot be rolled back');
}

function fileIcon(name: string) {
  if (/\.jsonc?$/i.test(name)) return FileJson2;
  if (/\.(png|jpe?g|svg|gif|bmp|webp|avif|ico)$/i.test(name)) return FileImage;
  if (/\.(ini|conf|cfg|ya?ml|toml|properties|env|lock|gitignore)$/i.test(name)) return FileCog;
  if (/\.(txt|mdx?|rst|log|csv)$/i.test(name)) return FileText;
  return /\.(tsx?|[cm]?jsx?|s?css|less|vue|html?|xml|dart|java|kt|swift|mm?|h|py|go|sh|rs|cpp|c|rb|php|sql)$/i.test(name)
    ? FileCode2 : File;
}

function remember(repo: string, session: Session) {
  sessions[repo] = session;
  ui.setState(sessions);
}

function Checkbox({label, checked, partial, disabled, toggle}: {
  label: string; checked: boolean; partial?: boolean; disabled?: boolean; toggle: () => void;
}) {
  return <input type="checkbox" aria-label={label} checked={checked} disabled={disabled}
    ref={element => { if (element) element.indeterminate = !!partial; }} onChange={toggle}/>;
}

const ChangesRow = memo(function ChangesRow({file, repo, busy, selection, rollbackBlocked, active, onFocus, onRollback, onSelect, onError, scope, edit}: {
  file: Change; repo: string; busy: boolean; selection?: Selection; rollbackBlocked: string;
  active: boolean; onFocus: (token: string) => void; onRollback: (files: Change[],hunks?:string[]) => void;
  scope?: Hunk[]; edit: ListEdit;
  onSelect: (repo: string, path: string, value?: Selection) => void;
  onError: (value: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loaded, setBlocks] = useState<Hunk[]>();
  const blocks=scope||loaded;
  const [failure, setFailure] = useState('');
  const [menu, setMenu] = useState<{left: number; top: number}>();
  const filename = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const code = status(file);
  const canSplit = (code === 'M' || code === 'MM') && !file.conflict;
  const slash = file.path.lastIndexOf('/');
  const name = file.path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const suffix = dot > 0 && name.length - dot <= 7 ? name.slice(dot) : '';
  const Icon = fileIcon(name);
  const added = code === '??' || code.includes('A') || code.includes('C');
  const removed = code.includes('D') && code !== 'D?';
  const kind = file.conflict ? t('冲突', 'Conflict') : removed ? t('删除', 'Deleted') : added ? t('新增', 'Added') : file.oldPath ? t('重命名', 'Renamed') : t('修改', 'Modified');
  const tone = file.conflict ? 'conflict' : removed ? 'removed' : added ? 'added' : file.oldPath ? 'renamed' : 'modified';
  const stage = file.conflict ? '' : mixed(file) ? t(' · 已暂存且有后续修改', ' · Staged with additional changes') :
    file.index.trim() && code !== '??' ? t(' · 已暂存', ' · Staged') : t(' · 未暂存', ' · Unstaged');
  const tooltip = (file.oldPath ? file.oldPath + ' → ' : '') + file.path + '\n' + kind + stage;
  const canOpen = !file.conflict && !removed;
  const reason = rollbackReason(file, rollbackBlocked);
  const rollbackTitle = reason || (scope?t('回滚此文件在当前列表中的所有改动块…', 'Roll back all hunks in this file in the current changelist…'):t('回滚此文件…（整个文件，不限勾选的改动块）', 'Roll back this entire file, including unselected hunks…'));
  const whole = !!selection?.token && (!selection.hunks || !!scope?.every(h=>selection.hunks?.includes(h.id)));
  const rollbackFile=()=>onRollback([file],scope?.map(h=>h.id));
  const select = (value?: Selection) => onSelect(repo, file.path, value);
  const toggle = () => select(whole ? undefined : {token: file.token,hunks:scope?.map(h=>h.id)});

  useEffect(() => {
    if (!expanded || blocks) return;
    let current = true;
    setFailure('');
    call<Hunk[]>('hunks', {repo, file}).then(items => {
      if (current) setBlocks(items);
    }).catch(error => { if (current) setFailure(messageOf(error)); });
    return () => { current = false; };
  }, [expanded, blocks, file, repo]);

  useEffect(() => {
    if (!menu) return;
    popup.current?.querySelector('button')?.focus({preventScroll: true});
    const close = () => setMenu(undefined);
    const outside = (e: Event) => { if (!(e.target instanceof Node) || !popup.current?.contains(e.target)) close(); };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', outside, true);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', outside, true);
    };
  }, [menu]);

  function diff(line?: number) {
    call('diffChange', {repo, file, line}).catch(error => onError(messageOf(error)));
  }
  function openFile() {
    if (canOpen) call('openFile', {repo, path: file.path}).catch(error => onError(messageOf(error)));
  }
  function showMenu(x: number, y: number) {
    setMenu({left: Math.max(4, Math.min(window.innerWidth - 212, x)),
      top: Math.max(4, Math.min(window.innerHeight - 178, y))});
  }
  function dismiss() {
    setMenu(undefined);
    filename.current?.focus({preventScroll: true});
  }

  return <div className="file" onFocus={() => onFocus(file.token)}>
    <div className="file-line" title={tooltip} data-checked={!!selection?.token} data-current={active}
      onContextMenu={event => {
        if (event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        showMenu(event.clientX, event.clientY);
      }}
      onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          showMenu(rect.left + 40, rect.bottom);
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!event.repeat) openFile();
        }
      }}>
      {canSplit ?
        <button className="icon disclosure" aria-expanded={expanded} title={expanded ? t('收起改动块', 'Collapse hunks') : t('按改动块选择', 'Select by hunk')}
          aria-label={expanded ? t('收起改动块 {0}', 'Collapse hunks in {0}', file.path) : t('展开改动块 {0}', 'Expand hunks in {0}', file.path)}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronDown/> : <ChevronRight/>}
        </button> : <span className="disclosure"/>}
      <Checkbox label={t('选择 {0}', 'Select {0}', file.path)} disabled={busy || file.conflict}
        checked={whole} partial={!whole && !!selection?.hunks} toggle={toggle}/>
      <button className="filename" data-diff ref={filename} onClick={() => diff()} aria-label={t('查看差异 {0}', 'Show diff for {0}', file.path)}
        title={tooltip + t('\nEnter 查看差异 · 空格勾选 · Shift+F10 更多操作', '\nEnter to show diff · Space to select · Shift+F10 for more actions')}
        onKeyDown={event => {
          if (event.key === ' ') { event.preventDefault(); if (!event.repeat && !busy && !file.conflict) toggle(); }
          if (event.key === 'ArrowRight' && canSplit) {
            event.preventDefault();
            if (!expanded) setExpanded(true);
            else event.currentTarget.closest('.file')?.querySelector<HTMLButtonElement>('.block [data-diff]')?.focus();
          }
          if (event.key === 'ArrowLeft') { event.preventDefault(); setExpanded(false); }
        }}>
        <Icon className={tone}/>
        <span className="name"><bdi>{name.slice(0, name.length - suffix.length)}</bdi>{suffix}</span>
        {slash > 0 && <span className="directory"><bdi>{file.path.slice(0, slash)}</bdi></span>}
        {(selection?.hunks||scope) && <span className="block-count">{selection?.hunks?partialLabel(selection.hunks):hunkCount(scope!.length)}</span>}
      </button>
      {file.conflict ? <button className="resolve" title={t('解决冲突 {0}', 'Resolve conflicts in {0}', file.path)}
        disabled={busy} onClick={() => call('resolveConflict', {repo, path: file.path})
          .catch(reason => onError(messageOf(reason)))}>
        <GitMerge/>{t('三方合并', '3-Way Merge')}
      </button> : <div className="file-tail">
        <span className={'code ' + tone}>{mixed(file) ? t('暂存+修改', 'Staged + edits') :
          code === '??' ? '?' : file.index.trim() ? code + t(' · 暂存', ' · Staged') : code}</span>
        <div className="file-tools">
          {canOpen && <button className="icon" title={t('打开源文件（⌘/Ctrl + Enter）', 'Open file (⌘/Ctrl + Enter)')} aria-label={t('打开源文件 {0}', 'Open file {0}', file.path)}
            onClick={openFile}><ExternalLink/></button>}
          <button className="icon rollback" title={rollbackTitle} aria-label={t('回滚此文件 {0}', 'Roll back {0}', file.path)}
            onClick={rollbackFile} disabled={busy || !!reason}><RotateCcw/></button>
        </div>
      </div>}
    </div>
    {menu && <div className="file-menu" role="menu" ref={popup} style={menu}
      onBlur={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setMenu(undefined);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const i = items.indexOf(event.target as HTMLButtonElement);
        items[(i + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
      }}>
      <button role="menuitem" onClick={() => { dismiss(); diff(); }}><FileDiff/>{t('查看差异', 'Show Diff')}</button>
      <button role="menuitem" disabled={!canOpen} onClick={() => { dismiss(); openFile(); }}><ExternalLink/>{t('打开源文件', 'Open File')}</button>
      <button role="menuitem" disabled={busy || file.conflict} onClick={()=>{dismiss();edit('move',[file]);}}><FolderInput/>{t('移动到更改列表…', 'Move to Changelist…')}</button>
      <button role="menuitem" disabled={busy || !!reason} title={rollbackTitle}
        onClick={() => { dismiss(); rollbackFile(); }}><RotateCcw/>{scope?t('回滚本列表的改动…', 'Roll Back List Changes…'):t('回滚整个文件…', 'Roll Back Entire File…')}</button>
      {reason && <small>{reason}</small>}
    </div>}
    {expanded && <div className="blocks">
      {!!failure && <div className="error">{failure}</div>}
      {!blocks && !failure && <LoaderCircle className="spin"/>}
      {blocks?.length === 0 && <div>{t('没有可单独选择的改动块', 'No individual hunks to select')}</div>}
      {blocks && <PartialBlocks blocks={blocks} whole={whole} ids={selection?.hunks} busy={busy} reason={reason}
        onSelect={(ids,all)=>select(!ids.length?undefined:all&&!scope&&!mixed(file)?{token:file.token}:{token:file.token,hunks:ids})}
        onRollback={ids=>onRollback([file],ids)} diff={diff} focusFile={()=>filename.current?.focus()}
        renderActions={block=><button className="move-part icon" title={t('将此块移到其他更改列表…', 'Move hunk to another changelist…')} disabled={busy}
          onClick={()=>edit('move',[file],block.id)}><FolderInput/></button>}/>} 
    </div>}
  </div>;
});

function App() {
  const [data, setData] = useState<Changes>();
  const [session, setSession] = useState<Session>();
  const [panel, setPanel] = useState<Panel>('commit');
  const target = useRef<{repo: string; kind: Panel;draftMessage?:string;draftHead?:string}>();
  const currentRepo = useRef('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<string | (RollbackResult & {partial: boolean})>('');
  const [activeToken, setActiveToken] = useState('');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [result, setResult] = useState<{key: string; report: CheckReport}>();
  const input = useRef<HTMLTextAreaElement>(null);
  const version = useRef(0);
  const loadingFailed = useRef(false);
  const pendingSaves = useRef(new Map<string, number>());

  function persistDraft(repo: string) {
    window.clearTimeout(pendingSaves.current.get(repo));
    pendingSaves.current.delete(repo);
    const {draft, history, beforeAmend, list} = sessions[repo];
    return call('saveDraft', {repo, list, draft: beforeAmend ?? draft, history})
      .catch(reason => setError(messageOf(reason)));
  }

  function save(repo: string, next: Session) {
    remember(repo, next);
    setSession(next);
  }
  const selectFile = useCallback((repo: string, path: string, value?: Selection) => {
    const current = sessions[repo];
    const updated = value ? {...current.selected, [path]: value} : {...current.selected};
    if (!value) delete updated[path];
    setNotice('');
    save(repo, {...current, selected: updated});
  }, []);
  async function refresh() {
    const request = ++version.current;
    setLoading(true);
    try {
      const changes = await call<Changes>('changes');
      const {repo, head, branch, files} = changes;
      const list=changes.lists?.active && changes.lists.active!=='default'?changes.lists.active:undefined;
      if (!sessions[repo] || sessions[repo].list!==list) {
        if(sessions[repo])await persistDraft(repo);
        if(request!==version.current)return;
        const draft = await call<Draft>('draft', {repo,list});
        if (request !== version.current) return;
        remember(repo, {...draft, list, head, branch, selected: {}});
      }
      if (request !== version.current) return;
      const current = sessions[repo];
      const next: Session = {...current, head, branch, selected: Object.create(null)};
      if (head === current.head && branch === current.branch) {
        const visible=changes.lists?new Set(changes.lists.visible):undefined;
        const split=new Map(changes.lists?.split);
        for (const file of files) {
          if(visible && !visible.has(file.path))continue;
          const choice = current.selected[file.path];
          const scoped=split.get(file.path);
          if(scoped && !choice?.hunks?.every(id=>scoped.some(h=>h.id===id.split(':')[0])))continue;
          if (choice && !file.conflict && choice.token === file.token) next.selected[file.path] = choice;
        }
      } else {
        if (current.options) next.options = {...current.options, author: undefined, signoff: false};
        next.draft = current.beforeAmend ?? current.draft;
        delete next.beforeAmend;
      }
      if (Object.keys(next.selected).length < Object.keys(current.selected).length) {
        setNotice(t('部分文件或分支已更新，请重新勾选。', 'Files or branches changed. Select the changes again.'));
      }
      if (currentRepo.current && currentRepo.current !== repo) { setNotice(''); setError(''); }
      if(changes.lists?.warning)setNotice(changes.lists.warning);
      const pending=target.current;
      if(pending?.repo===repo && pending.draftMessage && pending.draftHead===head){
        const prior=next.beforeAmend ?? next.draft;
        if(prior.trim() && prior!==pending.draftMessage) {
          next.history=[prior,...next.history.filter(s=>s!==prior)].slice(0,25);
          setNotice(t('原草稿已保留在提交消息历史中。', 'The original draft is in your commit message history.'));
        } else setNotice(t('已带回提交说明，请核对并勾选要提交的更改。', 'Commit message restored. Review and select the changes to commit.'));
        delete next.beforeAmend;
        next.draft=pending.draftMessage;
      }
      save(repo, next);
      if(pending?.repo===repo && pending.draftMessage)void persistDraft(repo);
      currentRepo.current = repo;
      setData(changes);
      if (target.current?.repo === repo) {
        setPanel(target.current.kind);
        target.current = undefined;
        setError('');
      }
      if (loadingFailed.current) setError('');
      loadingFailed.current = false;
    } catch (reason) {
      if (request !== version.current) return;
      setData(undefined);
      currentRepo.current = '';
      loadingFailed.current = true;
      setError(messageOf(reason));
    } finally {
      if (request === version.current) setLoading(false);
    }
  }
  useEffect(() => {
    const receiveTarget = ({data}: MessageEvent) => {
      if (data?.event !== 'target' || !panelKeys.includes(data.target?.kind)) return;
      target.current = data.target;
      void refresh();
    };
    window.addEventListener('message', receiveTarget);
    const unsubscribe = onRefresh(refresh);
    void refresh();
    void call('ready').catch(reason => setError(messageOf(reason)));
    const flush = () => pendingSaves.current.forEach((_, repo) => persistDraft(repo));
    window.addEventListener('pagehide', flush);
    return () => {
      unsubscribe();
      window.removeEventListener('message', receiveTarget);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  function action(name: string) {
    setError('');
    call(name).catch(reason => setError(messageOf(reason)));
  }
  const hasConflicts = !!data?.files.some(file => file.conflict);
  const rollbackBlocked = !data?.head ? t('当前分支还没有提交', 'The current branch has no commits yet') : hasConflicts ? t('请先解决仓库中的文件冲突', 'Resolve file conflicts in this repository first') : '';
  const rollback = useCallback(async (files: Change[], hunks?:string[]) => {
    if (!data || busy || !files.length || files.some(file => rollbackReason(file, rollbackBlocked))) return;
    const {repo, head, branch} = data;
    setBusy('rollback');
    setError('');
    setNotice('');
    try {
      const outcome = hunks?await call<false | RollbackResult>('rollbackPartial',{repo,head,branch,file:files[0],hunks})
        :await call<false | RollbackResult>('rollback', {repo, head, branch, files});
      if (!outcome) return;
      const current = sessions[repo];
      const selected = {...current.selected};
      for (const file of files) {
        if (selected[file.path]?.token === file.token) delete selected[file.path];
      }
      const next = {...current, selected};
      remember(repo, next);
      if (currentRepo.current !== repo) return;
      setSession(next);
      setResult(undefined);
      await refresh();
      if (currentRepo.current === repo) setNotice({...outcome, partial: !!hunks});
    } catch (reason) {
      if (currentRepo.current === repo) setError(messageOf(reason));
    } finally {
      setBusy('');
    }
  }, [busy, data, rollbackBlocked]);
  if (!data || !session) return <main className="empty">
    {loading ? <><LoaderCircle className="spin"/>{t('正在读取更改…', 'Loading changes…')}</> :
      <><p>{error}</p><button onClick={() => action('pickRepo')}>{t('选择仓库', 'Select Repository')}</button>
        <button onClick={() => action('refresh')}>{t('刷新', 'Refresh')}</button></>}
  </main>;

  const {repo: root, head, branch, lastMessage, lists} = data;
  const visible=lists?new Set(lists.visible):undefined;
  const files=visible?data.files.filter(f=>visible.has(f.path)):data.files;
  const split=new Map(lists?.split);
  const {selected, draft: message, beforeAmend, history, options} = session;
  const suggestions = history.length || !lastMessage ? history : [lastMessage];
  const amend = beforeAmend !== undefined;
  const candidates = files.filter(file => !file.conflict);
  const chosen = files.filter(file => Object.hasOwn(selected, file.path));
  const all = !!candidates.length && candidates.every(file => selected[file.path]?.token && (!selected[file.path].hunks||split.get(file.path)?.every(h=>selected[file.path].hunks!.includes(h.id))));
  const canReview = !busy && !loading && !hasConflicts && (!!chosen.length || amend);
  const canCommit = canReview && !!message.trim();
  const includesMixed = chosen.some(file => mixed(file) && !selected[file.path].hunks);
  const partial = chosen.some(file => selected[file.path].hunks);
  const selectedParts=chosen.length===1?selected[chosen[0].path]?.hunks:undefined;
  const rollbackDisabled = !chosen.length ? t('请先勾选要回滚的文件', 'Select the files to roll back first') : partial && !selectedParts ? t('批量回滚多个文件需要勾选整个文件，行和改动块请逐个文件回滚', 'Select entire files to roll back multiple files. Roll back lines or hunks one file at a time.') :
    chosen.map(file => rollbackReason(file, rollbackBlocked)).find(Boolean);
  const blocked = !!busy || loading;
  const request: CommitRequest = {
    repo: root, branch, head, message, amend, options,
    files: chosen.map(file => ({file, hunks: selected[file.path].hunks})),
  };
  const checkKey = optionsOpen ? JSON.stringify([root, branch, head, message, amend, options, selected]) : '';
  const note = [options?.author?.trim(), options?.signoff && 'Sign-off'].filter(Boolean).join(' · ');

  const edit:ListEdit=async(action,files,block,id)=>{
    if(blocked||!lists)return;
    setError('');setBusy('lists');
    try{
      const result=await call<boolean>('changeList',{repo:root,branch,head,revision:lists.revision,action,files,block,id});
      if(result&&currentRepo.current===root){
        setResult(undefined);
        setNotice(action==='move'?t('已移动，当前显示目标更改列表。', 'Changes moved. Showing the destination changelist.'):'');
        await refresh();
      }
    }catch(e){setError(messageOf(e));await refresh()}
    finally{setBusy('')}
  };
  async function undo(){
    if(blocked)return;
    setBusy('undo');setError('');
    try{await call('undoCommit',{repo:root,head,branch})}
    catch(e){setError(messageOf(e))}
    finally{setBusy('')}
  }
  function switchPanel(next: Panel) {
    target.current = undefined;
    setPanel(next);
    setError('');
  }
  async function saveChanges(kind: SaveKind, existing?: {item: SaveItem; action: SaveAction}) {
    if (blocked || (!existing && (hasConflicts || !data!.files.length))) return;
    if (!existing && kind === 'shelf' && (!chosen.length || partial)) return;
    setBusy(kind);
    setError('');
    setNotice('');
    try {
      const changed = existing
        ? await call<boolean>('manageSave', {repo: root, kind, ...existing})
        : await call<boolean>('createSave', {repo: root, kind, head, branch, files: kind === 'shelf' ? chosen : data!.files});
      if (changed && currentRepo.current === root) {
        if (!existing) {
          save(root, {...sessions[root], selected: {}});
          setNotice('');
          switchPanel(kind);
        }
        await refresh();
      }
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy('');
    }
  }

  function revise(edit: Partial<Session>) {
    setNotice('');
    const next = {...sessions[root], ...edit};
    save(root, next);
    if (edit.draft !== undefined && next.beforeAmend === undefined) {
      window.clearTimeout(pendingSaves.current.get(root));
      pendingSaves.current.set(root, window.setTimeout(() => persistDraft(root), 250));
    }
  }
  function selectAll() {
    revise({selected: all ? {} : Object.fromEntries(candidates.map(file => [file.path, {token: file.token,hunks:split.get(file.path)?.map(h=>h.id)}]))});
  }
  function toggleAmend() {
    if (amend) revise({beforeAmend: undefined, draft: beforeAmend});
    else revise({beforeAmend: message, draft: lastMessage});
    input.current?.focus();
  }
  async function submit(task: 'preview' | 'commit' | 'push' | 'checks' | 'formatSelection') {
    if (task === 'commit' || task === 'push' ? !canCommit : !canReview) return;
    setError('');
    setNotice('');
    setBusy(task);
    try {
      if (task === 'checks') {
        setResult(undefined);
        const report = await call<CheckReport>('checks', request);
        setResult({key: checkKey, report});
        return;
      }
      if (task === 'preview' || task === 'formatSelection') {
        if (task === 'formatSelection') setResult(undefined);
        await call(task, request);
        return;
      }
      const hash = await call<string>('commit', {...request, push: task === 'push'});
      const recent = [message, ...history.filter(item => item !== message)].slice(0, 25);
      const next = {head: hash, branch, list: session!.list, selected: {}, history: recent, draft: beforeAmend ?? '',
        options: options && {...options, author: undefined, signoff: false}};
      setResult(undefined);
      setOptionsOpen(false);
      remember(root, next);
      persistDraft(root);
      setNotice(t('已提交 {0}', 'Committed {0}', hash.slice(0, 8)));
      await refresh();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy('');
    }
  }

  const statusText = error || (panel === 'commit' ? notice : '');
  const feedback = statusText && <div className={error ? 'status error' : 'status'} role="status">
    <span>{typeof statusText === 'string' ? statusText : <>
      {statusText.partial ? t('已回滚所选行，可在', 'Selected lines rolled back. Restore from ')
        : t('已回滚 {0} 个文件，可在', statusText.count === 1 ? '{0} file rolled back. Restore from ' : '{0} files rolled back. Restore from ', statusText.count)}
      <button className="recovery" title={statusText.backup} onClick={() => switchPanel('shelf')}>{t('「搁置」', 'Shelf')}</button>{t('中恢复。', '.')}
    </>}</span>
    <button className="icon" title={t('关闭', 'Close')} aria-label={t('关闭', 'Close')} onClick={() => {setNotice(''); setError('');}}><X/></button>
  </div>;
  return <main className="commit-panel">
    <header>
      <button className="repo" disabled={!!busy} onClick={() => action('pickRepo')} title={t('{0} · 切换仓库', '{0} · Switch repository', root)}
        aria-label={t('切换仓库 · {0}', 'Switch repository · {0}', root)}>
        <span>{root.split(/[\\/]/).pop()}</span><ChevronDown/>
      </button>
      <button className="branch" disabled={!!busy} onClick={() => action('branches')} title={t('{0} · 分支操作', '{0} · Branch actions', branch)}
        aria-label={t('分支操作 · {0}', 'Branch actions · {0}', branch)}>
        <BranchIcon/><span>{branch || head.slice(0, 8) || t('未提交', 'No commits')}</span>
      </button>
      <button className="icon" onClick={() => action('showLog')} title={t('打开 Git 日志', 'Open Git Log')} aria-label={t('打开 Git 日志', 'Open Git Log')}><GitGraph/></button>
      <button className="icon" disabled={loading || !!busy} title={t('刷新', 'Refresh')} aria-label={t('刷新', 'Refresh')}
        onClick={() => {setError(''); setNotice(''); void refresh();}}><RefreshCw className={loading ? 'spin' : ''}/></button>
    </header>
    <nav className="commit-tabs" role="tablist" aria-label={t('本地更改', 'Local Changes')}>
      {panelKeys.map((kind, index) => <button role="tab" aria-selected={kind === panel}
        id={'tab-' + kind} tabIndex={kind === panel ? 0 : -1} key={kind}
        onClick={() => switchPanel(kind)}
        onKeyDown={event => {
          if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const step = event.key === 'ArrowRight' ? 1 : -1;
          const next = event.key === 'Home' ? panelKeys[0] : event.key === 'End' ? panelKeys[panelKeys.length - 1] :
            panelKeys[(index + step + panelKeys.length) % panelKeys.length];
          switchPanel(next);
          document.getElementById('tab-' + next)?.focus();
        }}>
        {tabs[kind]}{busy === kind && <LoaderCircle className="spin"/>}
      </button>)}
      <button className="icon undo-local" title={t('撤销最近提交并保留修改… {0}', 'Undo last commit and keep changes… {0}', lastMessage?.split('\n')[0] || '')} aria-label={t('撤销最近提交并保留修改', 'Undo last commit and keep changes')}
        disabled={blocked||!head||hasConflicts||!branch||branch==='HEAD'} onClick={undo}>
        {busy==='undo'?<LoaderCircle className="spin"/>:<Undo2/>}<span>{t('撤销提交', 'Undo Commit')}</span>
      </button>
    </nav>
    {panel !== 'commit' && <div role="tabpanel" className="saves-panel" aria-labelledby={'tab-' + panel}>
      <Saves key={root + ':' + panel} data={data} kind={panel} disabled={blocked} onError={setError}
        create={() => panel === 'shelf' ? switchPanel('commit') : saveChanges('stash')}
        manage={(item, saveAction) => saveChanges(panel, {item, action: saveAction})}/>
      {feedback}
    </div>}
    <div role="tabpanel" aria-labelledby="tab-commit" className="changes-panel" hidden={panel !== 'commit'}>
      {lists && <ListBar view={lists} busy={blocked} edit={edit} selection={chosen}
        partial={chosen.some(f=>selected[f.path].hunks && !split.get(f.path)?.every(h=>selected[f.path].hunks!.includes(h.id)))}/>}
      <div className="summary">
        <Checkbox label={t('全选更改', 'Select all changes')} checked={all} partial={!!chosen.length && !all}
          disabled={!candidates.length || !!busy} toggle={selectAll}/>
        <strong>{t('更改', 'Changes')}</strong>
        <span className="selected-count" title={t('已选 {0} 个文件，共 {1} 个', '{0} of {1} selected', chosen.length, files.length)}>
          {chosen.length > 0 ? chosen.length + '/' + files.length : files.length}
        </span>
        <button className="icon rollback" aria-label={t('回滚勾选的文件', 'Roll back selected files')} disabled={blocked || !!rollbackDisabled}
          title={rollbackDisabled || (selectedParts?t('回滚此文件勾选的行和改动块…', 'Roll back selected lines and hunks in this file…'):t('回滚勾选的文件…', 'Roll back selected files…'))} onClick={() => rollback(chosen,selectedParts)}>
          {busy === 'rollback' ? <LoaderCircle className="spin"/> : <RotateCcw/>}
        </button>
        <button disabled={blocked || !chosen.length || hasConflicts || partial}
          title={partial ? t('搁置需要勾选整个文件', 'Select entire files to shelve changes') : t('搁置勾选的文件…', 'Shelve selected files…')} onClick={() => saveChanges('shelf')}>
          <Inbox/>{t('搁置所选', 'Shelve')}
        </button>
        <button disabled={blocked || !data.files.length || hasConflicts} title={t('储藏当前仓库的所有更改…', 'Stash all changes in this repository…')}
          onClick={() => saveChanges('stash')}><Archive/>{t('储藏全部', 'Stash All')}</button>
      </div>
      <section className="changes" aria-label={t('更改文件', 'Changed files')} onKeyDown={event => {
        const target = event.target as HTMLElement;
        if (target.closest('[role=menu]')) return;
        if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
          event.preventDefault();
          if (!all && !busy) selectAll();
          return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-diff]'));
        const row = target.closest('.file-line, .block')?.querySelector<HTMLButtonElement>('[data-diff]');
        const index = row ? rows.indexOf(row) : -1;
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
          index + (event.key === 'ArrowUp' ? -1 : 1);
        rows[next]?.focus();
      }}>
        {!files.length && <div className="clean"><Check/>{data.files.length?t('当前列表暂无更改', 'No changes in this changelist'):t('工作区干净', 'Working tree clean')}</div>}
        {files.map(file => <ChangesRow key={root + '/' + file.path + ':' + file.token} repo={root}
          rollbackBlocked={rollbackBlocked} active={activeToken === file.token} onFocus={setActiveToken} onRollback={rollback}
          scope={split.get(file.path)} edit={edit} file={file} busy={!!busy} onError={setError} selection={selected[file.path]} onSelect={selectFile}/>)}
      </section>
      <footer onKeyDown={event => {
        if (event.key === 'Escape' && optionsOpen && (event.target as HTMLElement).closest('.commit-options')) {
          setOptionsOpen(false);
          event.currentTarget.querySelector<HTMLButtonElement>('[aria-controls="commit-options"]')?.focus();
        }
      }}>
        {hasConflicts && <div className="warning"><CircleAlert/>{t('请先解决文件冲突。', 'Resolve file conflicts first.')}</div>}
        {includesMixed && <div className="warning"><CircleAlert/>{t('整文件提交将采用工作区版本，包含暂存后的修改。', 'Committing entire files includes all working tree changes, even edits made after staging.')}</div>}
        {panel === 'commit' && feedback}
        <div className="review">
          <label title={lastMessage || t('暂无上次提交', 'No previous commit')}>
            <Checkbox label={t('修正上次提交', 'Amend last commit')} checked={amend} disabled={!head || !!busy} toggle={toggleAmend}/>
            {t('修正上次提交', 'Amend')}
          </label>
          <label className="icon history" title={suggestions.length ? t('提交消息历史', 'Commit message history') : t('暂无提交消息历史', 'No commit message history')}>
            <History/>
            <select aria-label={t('提交消息历史', 'Commit message history')} value="" disabled={!suggestions.length || !!busy}
              onChange={event => { revise({draft: event.target.value}); input.current?.focus(); }}>
              <option value="" disabled>{t('提交消息历史', 'Commit message history')}</option>
              {suggestions.map(item => <option key={item} value={item}>{item.split('\n')[0].slice(0, 90)}</option>)}
            </select>
          </label>
          <button className="preview" disabled={!canReview} title={t('预览本次实际提交的差异', 'Preview the exact changes to be committed')} onClick={() => submit('preview')}>
            {busy === 'preview' ? <LoaderCircle className="spin"/> : <FileDiff/>}{t('预览', 'Preview')}
          </button>
          <button className="icon" title={t('提交选项', 'Commit Options')} aria-label={t('提交选项', 'Commit Options')} aria-expanded={optionsOpen}
            aria-controls="commit-options" onClick={() => setOptionsOpen(!optionsOpen)}>
            <Settings/>
          </button>
        </div>
        {optionsOpen ? <CommitChecks key={root} request={request} busy={busy} canCheck={canReview}
          onOptions={next => revise({options: next})} onAction={submit} onError={setError}
          report={result?.key === checkKey ? result.report : undefined}/> :
          note && <button className="options-note" title={note} onClick={() => setOptionsOpen(true)}>
            <span>{note}</span>
          </button>}
        <textarea ref={input} aria-label={t('提交消息', 'Commit message')} placeholder={t('提交消息', 'Commit message')} value={message} readOnly={!!busy}
          spellCheck={false} onChange={event => revise({draft: event.target.value})}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!event.repeat) void submit(event.shiftKey ? 'push' : 'commit');
            }
          }}/>
        <div className="actions">
          <button disabled={!canCommit} title={t('提交 (⌘/Ctrl + Enter)', 'Commit (⌘/Ctrl + Enter)')} onClick={() => submit('commit')}>
            {busy === 'commit' ? <LoaderCircle className="spin"/> : <GitCommitHorizontal/>}{t('提交', 'Commit')}
          </button>
          <button disabled={!canCommit} title={t('提交并推送 (⌘/Ctrl + Shift + Enter)', 'Commit and Push (⌘/Ctrl + Shift + Enter)')} onClick={() => submit('push')}>
            {busy === 'push' ? <LoaderCircle className="spin"/> : <Upload/>}{t('提交并推送', 'Commit and Push')}
          </button>
        </div>
      </footer>
    </div>
  </main>;
}

createRoot(document.getElementById('root')!).render(<BranchIconProvider><App/></BranchIconProvider>);
