import { createServer } from 'node:http'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root, current } from './progress.mjs'

const files=new Set([
  'docs/ACCESS.md','docs/CAPABILITIES.md','docs/NOTIFICATIONS.md','docs/OPERATIONS.md',
  'docs/contract.md','docs/validation.md','docs/rules.md','docs/progress-protocol.md',
  'developer/AI_QUICKSTART.md','developer/skills/openzentao-developer/SKILL.md','developer/workbench/README.md',
  ...['openzentao-core-1.0.0.tar.gz','openzentao-access-1.0.0.tar.gz','SHA256SUMS'].map(f=>'artifacts/notification-41/'+f)
])
const pages=new Map([['/','dashboard/index.html'],['/style.css','dashboard/style.css'],['/app.js','dashboard/app.js'],['/template.md','dashboard/template.md'],['/markdown.mjs','dashboard/markdown.mjs'],['/PROGRESS.md','PROGRESS.md']])
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.gz':'application/gzip'}
export function server(){
  return createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Referrer-Policy','no-referrer')
    const send=(code,data,type='text/plain')=>res.writeHead(code,{'Content-Type':type+(type==='application/gzip'?'':'; charset=utf-8')}).end(data)
    if(req.headers.host!=='127.0.0.1:'+req.socket.localPort || (req.headers['sec-fetch-site']==='cross-site' && req.headers['sec-fetch-mode']!=='navigate'))return send(403,'Local access only')
    if(req.method!=='GET')return send(405,'GET only')
    const url=req.url
    try{
      if(url==='/healthz')return send(200,JSON.stringify({service:'openzentao-progress',pid:process.pid}),'application/json')
      if(url==='/api/board'){
        const b=current()
        b.pending=b.pending.map(s=>s.length===40?s.slice(0,12):s)
        for(const section of b.sections)for(const table of section.tables)for(const row of table.rows){
          row.forEach((cell,i)=>{row[i]=cell.replace(/\]\(([^)]+)\)/g,(all,path)=>files.has(path)?'](/files/'+path+')':all)})
        }
        return send(200,JSON.stringify(b),'application/json')
      }
      const file=pages.get(url) || (url.startsWith('/files/') && files.has(url.slice(7)) && url.slice(7))
      if(!file)return send(404,'Not found')
      const path=resolve(root,file)
      if(realpathSync(path)!==resolve(realpathSync(root),file))return send(403,'Invalid path')
      return send(200,readFileSync(path),types[extname(file)]||'text/plain')
    }catch(e){return e.code==='ENOENT'?send(404,'File unavailable'):send(503,'Board unavailable. Run node scripts/progress.mjs check')}
  })
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))server().listen(17841,'127.0.0.1')
