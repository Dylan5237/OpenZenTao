import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {resolve} from 'node:path'
import {parse,current,record,root} from '../scripts/progress.mjs'
import {server} from '../scripts/progress-server.mjs'
const md=readFileSync(resolve(root,'PROGRESS.md'),'utf8')
test('全部章节和状态，编号与表格完整',()=>{
  const b=parse(md)
  assert.equal(b.sections.length,13)
  assert.equal(b.summary.split('\n').length,7)
  assert.ok(b.accepted && b.reviewed && b.source)
  assert.ok(b.sections[1].tables[0].rows.length>=18)
  assert.ok(b.sections[7].tables[0].rows.length>=10)
  for(const bad of ['## 十三、','| A01 |','| 已实现 |']){
    assert.throws(()=>parse(md.replace(bad,bad.includes('A01')?'| A02 |':'| 无效 |')))
  }
})
test('提交按序登记，独立 CI 纳入，纯看板更新不递归',t=>{
  mkdirSync(resolve(root,'.local'),{recursive:true})
  const dir=mkdtempSync(resolve(root,'.local/board-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd=resolve(dir,'openzentao-core')
  mkdirSync(cwd)
  const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8',windowsHide:true}).trim()
  git('init','-q')
  const commit=(path,data)=>{
    writeFileSync(path,data)
    git('add','.')
    git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=disabled','commit','-qm','fixture')
    return git('rev-parse','HEAD')
  }
  const base=commit(resolve(cwd,'demo'),'1')
  const file=resolve(cwd,'PROGRESS.md')
  commit(file,md.replace(parse(md).revision,base))
  assert.deepEqual(current(cwd).pending,[])
  const first=commit(resolve(cwd,'demo'),'2')
  mkdirSync(resolve(dir,'.github/workflows'),{recursive:true})
  const second=commit(resolve(dir,'.github/workflows/openzentao-core.yml'),'sample')
  assert.deepEqual(current(cwd).pending,[first,second])
  assert.throws(()=>record(cwd,base,'A01','old'))
  assert.throws(()=>record(cwd,first,'A99999','invalid'))
  record(cwd,second,'A01,M01','one delivery')
  assert.equal(current(cwd).sections[12].tables.at(-1).rows[0][1],first.slice(0,8)+'…'+second.slice(0,8))
  commit(file,readFileSync(file))
  assert.deepEqual(current(cwd).pending,[])
})
test('回环服务只读，页面、协议和本机已有交付物可取',async t=>{
  const s=server()
  await new Promise(r=>s.listen(0,'127.0.0.1',r))
  t.after(()=>s.close())
  const get=(path,opts)=>fetch('http://127.0.0.1:'+s.address().port+path,opts)
  for(const path of ['/','/app.js','/style.css','/healthz','/PROGRESS.md'])assert.equal((await get(path)).status,200)
  const b=await (await get('/api/board')).json()
  assert.equal(b.sections.length,13)
  assert.equal((await get('/api/board',{method:'POST'})).status,405)
  for(const path of ['/files/.local/demo','/files/package.json','/files/AGENTS.md'])assert.equal((await get(path)).status,404)
  for(const [,path] of JSON.stringify(b).matchAll(/\]\((\/files\/[^)]+)\)/g)){
    if(path.startsWith('/files/artifacts/')&&!process.env.OZT_CHECK_BOARD_PACKAGES)continue
    assert.equal((await get(path)).status,200,path)
  }
})
