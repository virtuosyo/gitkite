import {t} from '../src/i18n'
import {useMemo, useRef, useState, type ReactNode} from 'react';
import {ChevronDown, ChevronRight, RotateCcw} from 'lucide-react';
import {lineAt, lineId, parseChunk, type Chunk} from '../src/partial';
import type {Hunk} from '../src/types';
import './PartialBlocks.css';

type Props = {
  blocks:Hunk[];
  ids?:string[];
  whole:boolean;
  busy:boolean;
  reason:string;
  diff:(line:number)=>void;
  focusFile:()=>void;
  onSelect:(ids:string[],all:boolean)=>void;
  onRollback:(ids:string[])=>void;
  renderActions?:(block:Hunk)=>ReactNode;
};

export function hunkCount(count: number) {
  return t('{0} 块', count === 1 ? '{0} hunk' : '{0} hunks', count);
}

export function partialLabel(ids:string[]) {
  const lines = ids.filter(id=>id.includes(':')).length;
  return [ids.length>lines && hunkCount(ids.length-lines),
    lines>0 && t('{0} 行', lines === 1 ? '{0} line' : '{0} lines', lines)].filter(Boolean).join(' · ');
}

function visibleText(line:string) {
  return line.replace(/\r?\n$/,'') || ' ';
}

function SingleBlock({chunk, chosen, change, controls}:{
  chunk:Chunk;
  chosen:Set<string>;
  change:(chunk:Chunk,next:string[])=>void;
  controls:Props;
}) {
  const {busy,reason,diff,focusFile,onRollback,renderActions} = controls;
  const {block,old,next,size} = chunk;
  const [expanded,setExpanded] = useState(false);
  const [limit,setLimit] = useState(80);
  const header = useRef<HTMLButtonElement>(null);
  const fully = chosen.has(block.id);
  const selected = useMemo(()=>fully ? [] : Array.from({length:size},(_,i)=>lineId(chunk,i))
    .filter(id=>chosen.has(id)),[chunk,chosen,fully,size]);
  const checked = fully || selected.length===size;
  const partial = !checked && !!selected.length;
  const toggle = ()=>change(chunk, checked ? [] : [block.id]);
  const toggleLine = (id:string)=>{
    const values = new Set(checked ? Array.from({length:size},(_,i)=>lineId(chunk,i)) : selected);
    if (!values.delete(id)) values.add(id);
    change(chunk,values.size===size ? [block.id] : [...values]);
  };
  const rollbackButton = (ids:string[], label:string) =>
    <button className="icon rollback" title={reason || label+'…'} aria-label={label}
      disabled={busy || !!reason} onClick={()=>onRollback(ids)}><RotateCcw/></button>;
  return <div className="split-change">
    <div className="block split-heading" data-checked={checked}>
      <button className="icon split-expand" aria-expanded={expanded}
        title={expanded?t('收起行选择', 'Collapse lines'):t('按行选择提交或回滚', 'Select lines to commit or roll back')} aria-label={expanded ? t('收起行选择 {0}', 'Collapse lines in {0}', block.title) : t('按行选择 {0}', 'Select lines in {0}', block.title)}
        onClick={()=>setExpanded(!expanded)}>{expanded?<ChevronDown/>:<ChevronRight/>}</button>
      <input type="checkbox" aria-label={block.title} checked={checked} disabled={busy}
        ref={node=>{if(node)node.indeterminate=partial}} onChange={toggle}/>
      <button data-diff ref={header} className="split-title" title={block.patch.slice(0,1200)}
        onClick={()=>diff(Math.max(1,chunk.after+Number(next.length>0)))}
        onKeyDown={e=>{
          if(e.key===' '){ e.preventDefault(); if(!busy&&!e.repeat)toggle(); }
          if(e.key==='ArrowRight'){ e.preventDefault(); setExpanded(true); }
          if(e.key==='ArrowLeft'){ e.preventDefault(); if(expanded)setExpanded(false); else focusFile(); }
        }}>
        <span>{block.title}</span>
        {partial ? <small>{selected.length}/{size}</small> : <code>{visibleText(next[0]??old[0]).trim()}</code>}
      </button>
      {renderActions?.(block)}
      {rollbackButton([block.id],t('回滚整个改动块 {0}', 'Roll back entire hunk {0}', block.title))}
    </div>
    {expanded && <div className="split-body">
      {partial && <button className="split-undo" title={reason || t('仅回滚本块勾选的行，保留其他改动', 'Roll back only the selected lines in this hunk and keep all other changes')}
        disabled={busy || !!reason} onClick={()=>onRollback(selected)}>
        <RotateCcw/>{t('回滚本块勾选的 {0} 行…', selected.length === 1 ? 'Roll Back {0} Selected Line…' : 'Roll Back {0} Selected Lines…', selected.length)}
      </button>}
      {Array.from({length:Math.min(size,limit)},(_,i)=>{
        const id = lineId(chunk,i);
        const on = checked || chosen.has(id);
        const label = next[i]!==undefined ? t('第 {0} 行', 'line {0}', chunk.after+i+1) : t('原第 {0} 行', 'original line {0}', chunk.before+i+1);
        const excerpt = [old[i]!==undefined ? '− '+visibleText(old[i]) : '',next[i]!==undefined ? '+ '+visibleText(next[i]) : '']
          .filter(Boolean).join('\n');
        return <div key={id} className="block split-line" data-checked={on}>
          <input type="checkbox" aria-label={t('选择{0}', 'Select {0}', label)} disabled={busy} checked={on} onChange={()=>toggleLine(id)}/>
          <button data-diff className="split-code" title={excerpt.slice(0,1800)+t('\n空格勾选 · Enter 查看差异', '\nSpace to select · Enter to show diff')}
            onClick={()=>diff(lineAt(chunk,i))} onKeyDown={e=>{
              if(e.key===' '){ e.preventDefault(); if(!busy&&!e.repeat)toggleLine(id); }
              if(e.key==='ArrowLeft'){e.preventDefault();header.current?.focus();}
            }}>
            {old[i]!==undefined && <code className="split-old"><b>{chunk.before+i+1} −</b>{visibleText(old[i])}</code>}
            {next[i]!==undefined && <code className="split-new"><b>{chunk.after+i+1} +</b>{visibleText(next[i])}</code>}
          </button>
          {rollbackButton([id],t('回滚{0}', 'Roll back {0}', label))}
        </div>;
      })}
      {size>limit && <button className="split-more" onClick={()=>setLimit(limit+80)}>{t('继续显示剩余 {0} 行', size-limit === 1 ? 'Show more ({0} line left)' : 'Show more ({0} lines left)', size-limit)}</button>}
    </div>}
  </div>;
}

export function PartialBlocks(props:Props) {
  const {blocks,whole,ids,onSelect} = props;
  const chosen = useMemo(()=>new Set(whole ? blocks.map(block=>block.id) : ids),[blocks,whole,ids]);
  const chunks = useMemo(()=>blocks.map(block=>{
    try { return parseChunk(block); } catch { return undefined; }
  }),[blocks]);
  const change = (chunk:Chunk,next:string[])=>{
    const others = [...chosen].filter(id=>id!==chunk.block.id && !id.startsWith(chunk.block.id+':'));
    const values = new Set([...others,...next]);
    onSelect([...values],blocks.every(b=>values.has(b.id)));
  };
  return <>{chunks.map((chunk,i)=>chunk
    ? <SingleBlock key={chunk.block.id} chunk={chunk} chosen={chosen} change={change} controls={props}/>
    : <div className="error" key={blocks[i].id}>{t('无法拆分这段差异，请查看文件差异。', 'Cannot split this hunk. Open the file diff to review it.')}</div>)}</>;
}
