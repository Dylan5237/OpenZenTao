import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export const root = fileURLToPath(new URL('../', import.meta.url))
const numbers = '一 二 三 四 五 六 七 八 九 十 十一 十二 十三'.split(' ')
const states = '已实现 部分实现 缺失 未开放 明确禁止 仅模拟 待验证 已验证 待决策'.split(' ')
function ensure(ok, reason) { if (!ok) throw Error(reason) }
export function parse(md) {
  const [intro,...parts] = md.replaceAll('\r','').split(/^## /m)
  const field = name => intro.split('\n').find(l=>l.startsWith(name))?.slice(name.length).trim()
  const revision = field('业务基线：'), updated = field('更新时间：'), summary = field('摘要：'), title = field('# ')
  ensure(parts.length===13 && title && summary && updated && /^[a-f0-9]{40}$/.test(revision||''),'缺少章节或元数据')
  const ids = new Set()
  const sections = parts.map((part,i)=>{
    const [name,...lines] = part.trim().split('\n')
    const prefix = numbers[i]+'、'
    ensure(name.startsWith(prefix) && name.length>prefix.length,'章节顺序错误 '+prefix)
    const notes=[],tables=[]
    let table, divider
    for(const line of lines.map(l=>l.trim()).filter(Boolean)){
      if(line.startsWith('> ')){notes.push(line.slice(2));continue}
      if(line.startsWith('### ')){
        table={title:line.slice(4),columns:[],rows:[]}
        tables.push(table)
        divider=false
        continue
      }
      ensure(table && line.startsWith('|') && line.endsWith('|'),'表格格式错误 '+name)
      const cells=line.slice(1,-1).split('|').map(c=>c.trim())
      if(!table.columns.length){
        ensure(cells[0]==='ID' && cells.length>1 && cells.every(Boolean),'表头错误')
        table.columns=cells
        continue
      }
      ensure(cells.length===table.columns.length && cells.every(Boolean),'空值或列数错误 '+cells[0])
      if(!divider){ensure(cells.every(v=>/^:?-{3,}:?$/.test(v)),'缺少分隔行');divider=true;continue}
      const id=cells[0],status=table.columns.indexOf('状态')
      ensure(/^[A-M]\d{2,}$/.test(id) && id.charCodeAt(0)===65+i && !ids.has(id),'编号错误 '+id)
      ensure(status<0 || states.includes(cells[status]),'状态错误 '+id)
      ids.add(id)
      table.rows.push(cells)
    }
    ensure(tables.length && tables.every(t=>t.rows.length),'空章节或表格 '+name)
    return {number:i+1,title:name.slice(prefix.length),notes,tables}
  })
  return {title,revision,updated,summary,sections}
}
const git=(cwd,...args)=>execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
export function current(cwd=root){
  const board=parse(readFileSync(resolve(cwd,'PROGRESS.md'),'utf8'))
  try {
    const head=git(cwd,'rev-parse','HEAD')
    git(cwd,'merge-base','--is-ancestor',board.revision,head)
    const paths=['.','PROGRESS.md','AGENTS.md','CLAUDE.md','GEMINI.md','dashboard/**','docs/progress-protocol.md','scripts/progress*.mjs','ops/dashboard.ps1','test/dashboard/**']
    const dir=git(cwd,'rev-parse','--show-prefix')
    const include=dir==='openzentao-core/'?[':(top).github/workflows/openzentao-core.yml']:[]
    const log=git(cwd,'log','--reverse','--topo-order','--format=%H',board.revision+'..'+head,'--',paths[0],...include,...paths.slice(1).map(p=>':(exclude)'+p))
    return {...board,head,pending:log?log.split(/\r?\n/):[]}
  }catch{return {...board,head:'未知',pending:['无法核实 Git 历史']}}
}
export function record(cwd,sha,ids,note){
  const path=resolve(cwd,'PROGRESS.md'),old=readFileSync(path,'utf8'),board=current(cwd)
  const first=board.pending[0]
  ensure(board.head!=='未知' && /^[0-9a-f]{7,40}$/.test(sha||'') && first?.startsWith(sha),'须按顺序登记最早的待同步提交')
  const rows=board.sections.flatMap(s=>s.tables.flatMap(t=>t.rows))
  const keys=ids.split(',')
  ensure(keys.every(id=>rows.some(r=>r[0]===id)) && new Set(keys).size===keys.length,'条目不存在或重复')
  ensure(note?.trim() && !/[|<>\x00-\x1f]/.test(note),'需提供单行脱敏证据')
  const stamp=new Date(Date.now()+28800000).toISOString().slice(0,16).replace('T',' ')+' +08:00'
  const id='M'+(1+Math.max(...rows.filter(r=>r[0][0]==='M').map(r=>Number(r[0].slice(1))))).toString().padStart(2,'0')
  const next=old.replace(/^业务基线：.*$/m,'业务基线：'+first).replace(/^更新时间：.*$/m,'更新时间：'+stamp)
    .replace(/### 更新记录\r?\n\s*\| ID .*?\n\| --- .*?\n/,m=>m+'| '+[id,first.slice(0,12),ids,note.trim()].join(' | ')+' |\n')
  ensure(parse(next).sections[12].tables.some(t=>t.rows.some(r=>r[0]===id)),'缺更新记录表')
  const tmp=path+'.'+process.pid+'.tmp'
  writeFileSync(tmp,next,{flag:'wx'})
  try{
    ensure(old===readFileSync(path,'utf8') && git(cwd,'rev-parse','HEAD')===board.head,'文件或提交已变化，请重查')
    renameSync(tmp,path)
  }finally{rmSync(tmp,{force:true})}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [cmd='check',...args]=process.argv.slice(2)
  ensure(['record','check','status','validate'].includes(cmd),'使用 validate / status / record / check')
  if(cmd==='record') record(root,...args)
  const b=cmd==='validate'?parse(readFileSync(resolve(root,'PROGRESS.md'),'utf8')):current()
  console.log({sections:b.sections.length,rows:b.sections.flatMap(s=>s.tables.flatMap(t=>t.rows)).length,revision:b.revision,head:b.head,pending:b.pending})
  if(cmd==='check' && b.pending.length)process.exitCode=1
}
