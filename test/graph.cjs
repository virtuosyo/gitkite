const {test} = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const vm = require('node:vm')
const {buildSync} = require('esbuild')
const {renderToStaticMarkup} = require('react-dom/server')

// Render actual graph cells. Only the virtual scroll container, pointer and
// mutation notifications are simulated, with no browser or VS Code dependency.
const code = buildSync({
  entryPoints:[path.resolve(__dirname,'../web/graph.tsx')], bundle:true, write:false,
  format:'cjs', platform:'node', external:['react','./graph.css'], target:'node18'
}).outputFiles[0].text
const api = {exports:{}}
vm.runInNewContext(code,{
  module:api, require:name=>name==='./graph.css' ? {} : require(name),
  MutationObserver:class {
    constructor(fn) { this.sync=fn }
    observe(root) { this.root=root;root.sync=this.sync }
    disconnect() { delete this.root.sync }
  }
})
const {graphRows,bindGraphHover,rowHeight}=api.exports
const commit = (hash,...parents)=>({hash,parents,author:'Test',subject:hash,date:0,refs:[]})

function cell(graph,i) {
  const svg = renderToStaticMarkup(graph.rows[i])
  const index = svg.match(/data-index="(\d+)"/)[1]
  const paths = [...svg.matchAll(/<path\b[^>]+>/g)].map(([tag])=>{
    const target=tag.match(/data-target="(\d+)"/)?.[1]
    const outgoing=tag.includes('data-outgoing=')
    return {tag,dataset:{target,...(outgoing?{outgoing:''}:{})}}
  })
  return {svg,paths,dataset:{index},querySelectorAll:()=>paths.filter(p=>p.dataset.target!==undefined)}
}

function mount(graph,indices=graph.rows.map((_,i)=>i)) {
  const events={}
  let under
  const root={
    dataset:{}, cells:indices.map(i=>cell(graph,i)), scans:0,
    addEventListener:(event,fn)=>{events[event]=fn},
    removeEventListener:(event,fn)=>{assert.equal(events[event],fn);delete events[event]},
    querySelector:()=>under,
    querySelectorAll(){this.scans++;return this.cells}
  }
  const dispose=bindGraphHover(root,graph)
  const visible=()=>root.cells.filter(c=>c.dataset.graphFocus).map(c=>c.dataset.index+'='+c.dataset.graphFocus)
  const links=()=>root.cells.flatMap(c=>c.paths.filter(p=>p.dataset.graphFocus)
    .map(p=>c.dataset.index+(p.dataset.outgoing!==undefined?'→':'·')+p.dataset.target)).sort()
  function hover(hash,part='node') {
    under={dataset:{commit:hash},querySelector:name=>name==='.graph:hover' ? part!=='text' : part==='node'}
    events.mouseover({target:{closest:selector=>selector==='.graph' ? part!=='text' :
      selector==='.graph-node' ? part==='node' : under}})
  }
  return {root,events,dispose,visible,links,hover}
}

const commits = [
  commit('M','A','B'), commit('X','Y'), commit('A','P'), commit('B','P'),
  commit('Y','Q'), commit('P'), commit('Q')
]

test('提交树节点居中，直线、分叉与待加载的父线都延伸到行底',()=>{
  const graph = graphRows(commits,false)
  const merge = cell(graph,0)
  assert.ok(merge.svg.includes(`height="${rowHeight}"`))
  assert.ok(merge.svg.includes(`transform="translate(15 ${rowHeight / 2})"`))
  assert.equal(merge.paths.length,2)
  for (const {tag} of merge.paths) {
    const d = tag.match(/ d="([^"]+)"/)[1]
    assert.ok(d.startsWith(`M15 ${rowHeight / 2}V`))
    assert.ok(d.endsWith(`V${rowHeight}`) || d.endsWith(` ${rowHeight}`))
  }
  const pending = graphRows([commit('tip','unloaded')],true)
  assert.ok(cell(pending,0).svg.includes(`V${rowHeight}"`))
})

test('提交树用圆点和空心圈标记提交，节点不显示头像或首字',()=>{
  const graph = graphRows(commits,false,'A')
  const merge = cell(graph,0).svg
  const head = cell(graph,2).svg
  assert.match(merge,/<circle class="graph-merge"/)
  assert.doesNotMatch(merge,/graph-dot|graph-head/)
  assert.match(head,/<circle class="graph-dot"/)
  assert.match(head,/<circle class="graph-head"/)
  for(const node of [merge,head]) assert.doesNotMatch(node,/<image|<text|graph-avatar/)
})

test('HEAD、合并与普通提交形状独立，跨行的父线逐段高亮',()=>{
  const graph = graphRows(commits,false,'M')
  const {root,hover,visible,links,dispose}=mount(graph)
  assert.match(root.cells[0].svg,/graph-head/)
  assert.match(root.cells[0].svg,/graph-merge/)
  assert.match(root.cells[1].svg,/graph-dot/)
  assert.doesNotMatch(root.cells[1].svg,/graph-head|graph-merge/)
  hover('M')
  assert.deepEqual(visible(),['0=self','2=parent','3=parent'])
  assert.deepEqual(links(),['0→2','0→3','1·2','1·3','2·2','2·3','3·3'].sort())
  hover('P')
  assert.deepEqual(visible(),['2=child','3=child','5=self'])
  assert.deepEqual(links(),['2→5','3·5','3→5','4·5','5·5'].sort())
  dispose()
})

test('共用一条父线时不点亮另一个孩子的分支，也不把路过的线误认作节点',()=>{
  const {hover,links,visible,events,dispose,root}=mount(graphRows(commits,false))
  hover('A')
  assert.deepEqual(visible(),['0=child','2=self','5=parent'])
  assert.deepEqual(links(),['0→2','1·2','2·2','2→5','3·5','4·5','5·5'].sort())
  hover('B','text')
  assert.deepEqual(visible(),['0=child','3=self','5=parent'])
  assert.deepEqual(links(),['0→3','1·3','2·3','3·3','3→5','4·5','5·5'].sort())
  hover('X','lane')
  assert.deepEqual(links(),[])
  assert.equal(root.dataset.graphHover,undefined)
  hover('Y')
  events.mouseleave()
  assert.deepEqual(visible(),[])
  dispose()
  assert.equal(root.sync,undefined)
  assert.deepEqual(events,{})
})

test('相同颜色、未加载的父提交与截断路径均不产生虚假的连接',()=>{
  const graph=graphRows([commit('one','a'),commit('a'),commit('two','b'),commit('b','missing')],true)
  const {root,hover,visible,links,dispose}=mount(graph)
  const color=i=>root.cells[i].paths[0].tag.match(/stroke="([^"]+)"/)[1]
  assert.equal(color(0),color(2))
  assert.match(root.cells[3].svg,/stroke-dasharray/)
  hover('one')
  assert.deepEqual(visible(),['0=self','1=parent'])
  assert.deepEqual(links(),['0→1','1·1'].sort())
  hover('b')
  assert.deepEqual(visible(),['2=child','3=self'])
  assert.deepEqual(links(),['2→3','3·3'].sort())
  dispose()
  const octopus=Array.from({length:17},(_,i)=>commit('p'+i))
  const many=graphRows([commit('tip',...octopus.map(c=>c.hash)),...octopus],false)
  assert.equal(many.parents[0].length,14)
  assert.match(cell(many,0).svg,/3 条父线/)
})

test('大列表仅访问挂载行，同一节点重复经过不重算，滚动换行后更新高亮',()=>{
  const size=10000
  const rows=Array.from({length:size},(_,i)=>commit('c'+i,...(i+1===size?[]:['c'+(i+1)])))
  const graph=graphRows(rows,false)
  let reads=0
  graph.parents=new Proxy(graph.parents,{get(obj,key){reads++;return obj[key]}})
  const {root,hover,visible,dispose}=mount(graph,[4999,5000,5001])
  hover('c5000')
  for(let i=0;i<20;i++) hover('c5000','text')
  assert.equal(root.scans,1)
  assert.ok(reads<10)
  assert.deepEqual(visible(),['4999=child','5000=self','5001=parent'])
  root.cells=[cell(graph,5000),cell(graph,5001),cell(graph,5002)]
  root.sync()
  assert.deepEqual(visible(),['5000=self','5001=parent'])
  dispose()
  assert.deepEqual(visible(),[])
})
