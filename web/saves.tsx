import {t, locale} from '../src/i18n'
import {BranchIcon} from './branchIcon'
import {FileIcon} from './fileIcon'
import {useEffect, useState} from 'react';
import {
  ArchiveRestore, ChevronDown, ChevronRight, LoaderCircle,
  Pencil, Plus, RotateCcw, Trash2,
} from 'lucide-react';
import type {Changes, RevisionFile} from '../src/types';
import {call} from './client';
import './saves.css';

export type SaveKind = 'shelf' | 'stash';
export type SaveItem = {id: string; hash: string; title: string; date: number; branch?: string};
export type SaveAction = 'apply' | 'pop' | 'drop' | 'rename' | 'restore';

interface ListProps {
  data: Changes;
  kind: SaveKind;
  disabled: boolean;
  manage: (item: SaveItem, action: SaveAction) => void;
  onError: (message: string) => void;
}

const dateTime = new Intl.DateTimeFormat(locale, {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const describe = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

function SaveFiles({repo, kind, item, deleted, onError}: {
  repo: string; kind: SaveKind; item: SaveItem; deleted: boolean; onError: ListProps['onError'];
}) {
  const [files, setFiles] = useState<RevisionFile[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    call<RevisionFile[]>('saveFiles', {repo, kind, item, deleted}).then(list => {
      if (live) setFiles(list);
    }).catch(reason => { if (live) setError(describe(reason)); });
    return () => { live = false; };
  }, [repo, kind, item.id, item.hash, deleted]);

  function preview(file: RevisionFile, pin: boolean) {
    call('diff', {repo, file, pin, preserveFocus: !pin}).catch(reason => onError(describe(reason)));
  }
  if (error) return <div className="save-info error">{error}</div>;
  if (!files) return <div className="save-info"><LoaderCircle className="spin"/>{t('正在读取文件…', 'Loading files…')}</div>;
  if (!files.length) return <div className="save-info">{t('没有文件差异', 'No file differences')}</div>;
  return <div className="save-files" onKeyDown={event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const next = index + (event.key === 'ArrowUp' ? -1 : 1);
    event.preventDefault();
    if (buttons[next]) {
      buttons[next].focus();
      preview(files[next], false);
    }
  }}>
    {files.map((file, index) => {
      const slash = file.path.lastIndexOf('/');
      const title = (file.oldPath ? file.oldPath + ' → ' : '') + file.path;
      const color = file.status === 'A' ? 'added' : file.status === 'D' ? 'removed' : 'modified';
      return <button className="save-file" key={index} title={title} aria-label={t('查看差异 {0}', 'Show diff for {0}', title)}
        onClick={event => { if (event.detail < 2) preview(file, false); }}
        onDoubleClick={() => preview(file, true)}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); preview(file, true); }
        }}>
        <FileIcon path={file.path}/>
        <span className="name">{file.path.slice(slash + 1)}</span>
        {slash > 0 && <span className="directory">{file.path.slice(0, slash)}</span>}
        <span className={'code ' + color}>{file.status}</span>
      </button>;
    })}
  </div>;
}

function Entry({data, item, kind, deleted, disabled, manage, onError}: ListProps & {
  item: SaveItem; deleted: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const shelf = kind === 'shelf';
  const name = item.title || item.id;
  const timestamp = new Date(item.date);
  return <section className="save-entry">
    <button className="save-toggle" aria-expanded={expanded} title={shelf ? name : item.id + ' · ' + name}
      onClick={() => setExpanded(!expanded)}
      onKeyDown={event => {
        if (event.key === 'ArrowRight') setExpanded(true);
        if (event.key === 'ArrowLeft') setExpanded(false);
      }}>
      {expanded ? <ChevronDown/> : <ChevronRight/>}
      <span className="save-name">{!shelf && item.title && <small>{item.id} · </small>}{name}</span>
      <span className="save-meta">
        {item.branch && <span title={item.branch}><BranchIcon/>{item.branch}</span>}
        {Number.isFinite(timestamp.getTime()) && <time dateTime={timestamp.toISOString()}>{dateTime.format(timestamp)}</time>}
      </span>
    </button>
    {expanded && <>
      <div className="save-actions">
        {deleted ? <button disabled={disabled} onClick={() => manage(item, 'restore')}>
          <ArchiveRestore/>{t('还原到搁置', 'Restore to Shelf')}
        </button> : <>
          <button disabled={disabled} title={t('恢复到工作区并保留此记录', 'Apply to the working tree and keep this entry')} onClick={() => manage(item, 'apply')}>
            {shelf ? t('恢复', 'Unshelve') : t('应用', 'Apply')}
          </button>
          <button disabled={disabled} title={t('恢复成功后移除此记录', 'Remove this entry after applying it successfully')} onClick={() => manage(item, 'pop')}>
            {shelf ? t('恢复并移除', 'Unshelve and Remove') : t('弹出', 'Pop')}
          </button>
          {shelf && <button className="icon" disabled={disabled} title={t('重命名', 'Rename')} aria-label={t('重命名', 'Rename')}
            onClick={() => manage(item, 'rename')}><Pencil/></button>}
          <button className="icon" disabled={disabled} title={shelf ? t('移至最近删除', 'Move to Recently Deleted') : t('删除储藏', 'Drop Stash')} aria-label={t('删除', 'Delete')}
            onClick={() => manage(item, 'drop')}><Trash2/></button>
        </>}
      </div>
      <SaveFiles repo={data.repo} kind={kind} item={item} deleted={deleted} onError={onError}/>
    </>}
  </section>;
}

function List({deleted = false, ...props}: ListProps & {deleted?: boolean}) {
  const {data, kind} = props;
  const [items, setItems] = useState<SaveItem[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    call<SaveItem[]>('saves', {repo: data.repo, kind, deleted}).then(list => {
      if (!live) return;
      setItems(list);
      setError('');
    }).catch(reason => { if (live) setError(describe(reason)); });
    return () => { live = false; };
  }, [data, kind, deleted]);
  if (error) return <div className="save-info error">{error}</div>;
  if (!items) return <div className="save-info"><LoaderCircle className="spin"/>{t('读取中…', 'Loading…')}</div>;
  if (!items.length) return <div className="save-info">
    {deleted ? t('没有最近删除的记录', 'No recently deleted entries') : kind === 'shelf' ? t('暂无搁置的更改', 'No shelved changes') : t('暂无储藏的更改', 'No stashed changes')}
  </div>;
  return <>{items.map(item => <Entry key={item.id + ':' + item.hash} {...props} item={item} deleted={deleted}/>)}</>;
}

export function Saves({create, ...props}: ListProps & {create: () => void}) {
  const [showDeleted, setShowDeleted] = useState(false);
  const shelf = props.kind === 'shelf';
  const canStash = !!props.data.files.length && !props.data.files.some(file => file.conflict);
  return <section className="saves" aria-label={shelf ? t('搁置记录', 'Shelved Changes') : t('储藏记录', 'Stashes')}>
    <div className="saves-bar">
      <button onClick={create} disabled={props.disabled || (!shelf && !canStash)}
        title={shelf ? t('在提交页中勾选要搁置的文件', 'Select files to shelve on the Commit tab') : t('储藏当前仓库的所有更改…', 'Stash all changes in this repository…')}>
        <Plus/>{shelf ? t('选择要搁置的文件', 'Select Files to Shelve') : t('新建储藏…', 'New Stash…')}
      </button>
    </div>
    <div className="saves-scroll">
      <List {...props}/>
      {shelf && <>
        <button className="deleted-toggle" aria-expanded={showDeleted} onClick={() => setShowDeleted(!showDeleted)}>
          {showDeleted ? <ChevronDown/> : <ChevronRight/>}<RotateCcw/>{t('最近删除', 'Recently Deleted')}
        </button>
        {showDeleted && <List {...props} deleted/>}
      </>}
    </div>
  </section>;
}
