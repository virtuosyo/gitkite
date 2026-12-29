import { t } from '../src/i18n'
import {createContext, memo, useContext, useLayoutEffect, type ReactNode, type RefObject} from 'react';
import type {Commit} from '../src/types';
import './graph.css';

const colors = [
  'var(--vscode-scmGraph-foreground1, var(--vscode-charts-blue, #5194ec))',
  'var(--vscode-scmGraph-foreground2, var(--vscode-charts-purple, #b588ee))',
  'var(--vscode-scmGraph-foreground3, var(--vscode-charts-green, #34b99c))',
  'var(--vscode-scmGraph-foreground4, var(--vscode-charts-orange, #e68c41))',
  'var(--vscode-scmGraph-foreground5, var(--vscode-charts-red, #df6479))',
  'var(--vscode-charts-yellow, #d0ac46)',
];
const maxLanes = 14;
const height = 26;
const mid = height / 2;

export const AuthorImages = createContext<ReadonlyMap<string, string>>(new Map());
export const authorKey = (commit: Commit) => (commit.email || '') + '\0' + commit.author;

function Avatar({commit, radius}: {commit: Commit, radius: number}) {
  const key = authorKey(commit);
  const image = useContext(AuthorImages).get(key);
  let color = 0;
  for (const char of key) color = (color * 31 + char.charCodeAt(0)) >>> 0;
  const letter = Array.from(commit.author.trim())[0]?.toUpperCase() || '?';
  return <g className="graph-avatar">
    <title>{commit.author}</title>
    <circle r={radius} fill={`hsl(${color % 360} 44% 34%)`}/>
    <text y=".35em" textAnchor="middle" fontSize={radius * 1.3} fontWeight={600} fill="white">{letter}</text>
    {image && <image href={image} x={-radius} y={-radius} width={2*radius} height={2*radius}
      preserveAspectRatio="xMidYMid slice" style={{clipPath:'circle(50%) fill-box'}}/>}
  </g>;
}

type Lane = {parent: number; color: string};
type Edge = {from: number; to: number; track: Lane};
type Row = {
  index: number;
  lane: number;
  color: string;
  incoming: boolean;
  edges: Edge[];
  parents: number[];
  head: boolean;
  merge: boolean;
  omitted: number;
};
type Graph = {
  width: number;
  rows: ReactNode[];
  positions: Map<string,number>;
  parents: number[][];
};

function nextColor(active: Lane[]) {
  const used = new Set(active.map(item => item.color));
  return colors.find(color => !used.has(color)) ?? colors[active.length % colors.length];
}

// Build SVG paths only for rows mounted by the virtualized log.
const GraphCell = memo(function GraphCell({row, width, pitch, more, commit}: {
  row: Row; width: number; pitch: number; more: boolean; commit: Commit;
}) {
  const x = (lane: number) => 15 + lane * pitch;
  const center = x(row.lane);
  const radius = Math.min(8, pitch / 2 - 2);
  const omitted = row.omitted > 0;
  const stub = row.edges.some(edge => edge.from === row.lane) ? pitch * 0.45 : 0;
  const description = (row.head ? 'HEAD · ' : '') + (row.merge ? t('合并提交', 'Merge commit') : t('提交', 'Commit')) +
    (omitted ? t('，{0} 条父线在当前视图中截断', row.omitted === 1 ? ', 1 parent link truncated in this view' : ', {0} parent links truncated in this view', row.omitted) : '');
  return <svg className="commit-graph" data-index={row.index} width={width} height={height}
    viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
    aria-label={description} role="img">
    <title>{description}</title>
    <g className="graph-links" fill="none" strokeWidth={1.8}>
      {row.incoming && <path data-target={row.index} stroke={row.color} d={`M${center} 0V${mid}`}/>}
      {row.edges.map(({from, to, track}, index) => {
        const start = from === row.lane ? mid : 0;
        const tail = from === to ? 'V26' : `V13C${x(from)} 20 ${x(to)} 19 ${x(to)} 26`;
        return <path key={index} data-target={track.parent} data-outgoing={from===row.lane ? '' : undefined}
          stroke={track.color} d={`M${x(from)} ${start}${tail}`}/>;
      })}
      {omitted && <path stroke={row.color} strokeDasharray="2 2" opacity={0.8}
        d={`M${center} 13l${stub} 6v${more ? 7 : 4}`}/>}
    </g>
    <g className="graph-node" transform={`translate(${center} ${mid})`} color={row.color}>
      <circle className="graph-halo" r={radius + (row.head ? 4 : 2.5)} fill="none"/>
      {row.head && <circle className="graph-head" r={radius + 2.5} fill="none" stroke="currentColor" strokeWidth={1.6}/>}
      <circle className="graph-dot" r={radius + .8} fill="currentColor"/>
      <Avatar commit={commit} radius={radius - .7}/>
      {row.merge && <path className="graph-merge" transform={`translate(${radius - 1} ${radius - 1})`}
        d="M0 -4 4 0 0 4 -4 0Z" stroke="currentColor" strokeWidth={1.6}/>}
    </g>
  </svg>;
});

export function graphRows(commits: Commit[], more: boolean, head?: string): Graph {
  const positions = new Map(commits.map((commit, index) => [commit.hash, index]));
  let active: Lane[] = [];
  let widest = 0;
  const layout = commits.map((commit, index): Row => {
    // Each lane waits for one specific parent. Never connect neighboring rows by order alone.
    const incoming = active.findIndex(item => item.parent === index);
    const lane = incoming < 0 ? active.length : incoming;
    const color = active[lane]?.color ?? nextColor(active);
    const next = active.filter((_, slot) => slot !== incoming);
    const outgoing: Lane[] = [];
    let omitted = 0;
    let continued = false;
    for (const hash of new Set(commit.parents)) {
      const position = positions.get(hash);
      if (position === undefined || position <= index) {
        omitted++;
        continue;
      }
      const existing = next.find(item => item.parent === position);
      if (existing) {
        outgoing.push(existing);
        continue;
      }
      // Keep a spare column for unrelated tips. Truncate overflowing edges instead
      // of giving two parents the same track and drawing a fictitious merge.
      if (next.length === maxLanes) {
        omitted++;
        continue;
      }
      const parent = {parent:position, color: continued ? nextColor(next) : color};
      if (continued) next.push(parent);
      else next.splice(lane, 0, parent);
      continued = true;
      outgoing.push(parent);
    }
    const edges: Edge[] = [];
    active.forEach((track, from) => {
      if (from !== incoming) edges.push({from, to: next.indexOf(track), track});
    });
    for (const parent of outgoing) {
      edges.push({from: lane, to: next.indexOf(parent), track:parent});
    }
    widest = Math.max(widest, lane, next.length - 1);
    active = next;
    return {index, lane, color, incoming: incoming >= 0, edges, parents:outgoing.map(track=>track.parent),
      head:commit.hash===head, merge:commit.parents.length > 1, omitted};
  });
  const pitch = Math.min(22, 168 / Math.max(1, widest));
  const width = Math.ceil(30 + widest * pitch);
  const rows = layout.map((row, index) =>
    <GraphCell key={commits[index].hash} row={row} width={width} pitch={pitch} more={more} commit={commits[index]}/>);
  return {width, rows, positions, parents:layout.map(row=>row.parents)};
}

// Only visit cells mounted by the virtual list. A track can serve several
// children of the same parent, so matching the parent alone is insufficient.
export function bindGraphHover(root:HTMLElement, graph:Graph) {
  let active = -1;
  const marked: SVGElement[] = [];
  function mark(element:SVGElement, role:string) {
    element.dataset.graphFocus = role;
    marked.push(element);
  }
  function paint(next:number, force=false) {
    if (next===active && (active<0 || !force)) return;
    for (const el of marked) delete el.dataset.graphFocus;
    marked.length = 0;
    active = next;
    if (active<0) {
      delete root.dataset.graphHover;
      return;
    }
    root.dataset.graphHover = '';
    const parents = graph.parents[active];
    for (const cell of root.querySelectorAll<SVGSVGElement>('.commit-graph')) {
      const index = Number(cell.dataset.index);
      if (index===active) mark(cell,'self');
      else if (parents.includes(index)) mark(cell,'parent');
      else if (graph.parents[index]?.includes(active)) mark(cell,'child');
      for (const edge of cell.querySelectorAll<SVGPathElement>('[data-target]')) {
        const target = Number(edge.dataset.target);
        // Include every segment leading into the hovered node. Going out,
        // highlight its own forks plus the shared trunk *below* that node.
        if (target===active || (parents.includes(target) &&
          (edge.dataset.outgoing!==undefined ? index===active : index>active))) mark(edge,'link');
      }
    }
  }
  function over(event:MouseEvent) {
    const target = event.target as Element;
    // Crossing an unrelated lane in a row shouldn't activate that row's node.
    const hash = target.closest('.graph') && !target.closest('.graph-node') ? undefined :
      target.closest<HTMLElement>('.commit-row[data-commit]')?.dataset.commit;
    paint(hash ? graph.positions.get(hash) ?? -1 : -1);
  }
  const clear = () => paint(-1);
  function sync(force=false) {
    const row = root.querySelector<HTMLElement>('.commit-row[data-commit]:hover');
    const hash = row?.dataset.commit;
    paint(hash && (!row.querySelector('.graph:hover') || row.querySelector('.graph-node:hover'))
      ? graph.positions.get(hash) ?? -1 : -1, force);
  }
  // Virtualization can replace the rows beneath a stationary pointer.
  const observer = new MutationObserver(()=>sync(true));
  const scroll = () => sync();
  observer.observe(root,{childList:true,subtree:true});
  root.addEventListener('mouseover',over);
  root.addEventListener('mouseleave',clear);
  root.addEventListener('scroll',scroll);
  sync();
  return () => {
    observer.disconnect();
    root.removeEventListener('mouseover',over);
    root.removeEventListener('mouseleave',clear);
    root.removeEventListener('scroll',scroll);
    clear();
  };
}

export function useGraphHover(scroller:RefObject<HTMLDivElement>, graph:Graph) {
  useLayoutEffect(()=>{
    if (scroller.current) return bindGraphHover(scroller.current,graph);
  },[scroller,graph]);
}
