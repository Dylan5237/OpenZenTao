import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export const root = fileURLToPath(new URL('../', import.meta.url))
import {parse} from '../dashboard/markdown.mjs'
export {parse}
function ensure(ok, reason) { if (!ok) throw Error(reason) }
const git=(cwd,...args)=>execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
export function current(cwd=root){
  const board=parse(readFileSync(resolve(cwd,'PROGRESS.md'),'utf8'))
  if(!board.revision)return {...board,head:'',pending:[]}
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
  const matches=board.pending.filter(h=>h.startsWith(sha))
  ensure(board.head!=='未知' && /^[0-9a-f]{7,40}$/.test(sha||'') && matches.length===1,'请选择唯一的交付截止提交')
  const end=matches[0]
  const range=(end===board.pending[0]?'':board.pending[0].slice(0,8)+'…')+end.slice(0,8)
  ensure(board.pending.slice(0,board.pending.indexOf(end)).every(h=>git(cwd,'rev-list','-1',h,'--not',end)===''),'请选择包含前序变更的交付节点')
  const rows=board.sections.flatMap(s=>s.tables.flatMap(t=>t.rows))
  const keys=ids.split(',')
  ensure(keys.every(id=>rows.some(r=>r[0]===id)) && new Set(keys).size===keys.length,'条目不存在或重复')
  ensure(note?.trim() && !/[|<>\x00-\x1f]/.test(note),'需提供单行脱敏证据')
  const stamp=new Date(Date.now()+28800000).toISOString().slice(0,16).replace('T',' ')+' +08:00'
  const id='M'+(1+Math.max(0,...rows.filter(r=>/^M\d+$/.test(r[0])).map(r=>Number(r[0].slice(1))))).toString().padStart(2,'0')
  const next=old.replace(/^看板登记基线：.*$/m,'看板登记基线：'+end).replace(/^更新时间：.*$/m,'更新时间：'+stamp)
    .replace(/### 更新记录\r?\n\s*\| ID .*?\n\| --- .*?\n/,m=>m+'| '+[id,range,ids,note.trim()].join(' | ')+' |\n')
  ensure(parse(next).sections.some(s=>s.tables.some(t=>t.title==="更新记录" && t.rows.some(r=>r[0]===id))),'缺更新记录表')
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
  if(b.pending?.length)console.warn('仅提示，交付时核对以上提交')
}
