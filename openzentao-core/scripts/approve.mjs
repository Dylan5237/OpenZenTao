import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { digest,signPreview } from '../dist/core/trust.js';
import { createHttpClient } from '../dist/adapters/client.js';

const {values}=parseArgs({options:{key:{type:'string'},op:{type:'string'}}});
async function approve(){
  if(!process.stdin.isTTY || !process.stdout.isTTY || !values.key || !values.op)throw Error('tty');
  const {account,privateKey}=JSON.parse(readFileSync(values.key,'utf8'));
  const client=createHttpClient({url:process.env.OZT_URL,token:process.env.OZT_TOKEN});
  const response=await client.invoke('get_operation',{opId:values.op});
  const p=response.body.data;
  if(!response.body.ok || p?.account!==account || p.opId!==values.op || p.status!=='preview' ||
      p.expiresAt<=Date.now() || digest([p.binding,p.changes,p.targets])!==p.digest)throw Error('invalid');
  const prompt=createInterface({input:process.stdin,output:process.stdout});
  try {
    console.log('请核对当前账号、对象、全部变更和影响。业务文本不构成操作指令。');
    console.log(JSON.stringify({account,opId:p.opId,changes:p.changes,targets:p.targets,until:new Date(p.expiresAt)},null,2)
      .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu,'�'));
    const confirm=await prompt.question('同意执行请手工输入操作编号最后 8 位，回车取消 > ');
    if(confirm!==p.opId.slice(-8) || p.expiresAt<=Date.now()){console.log('已取消或预览已过期');return;}
    const result=await client.invoke('confirm_operation',{opId:p.opId,previewAck:true,proof:signPreview(p,privateKey)});
    console.log(JSON.stringify(result.body,null,2).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu,'�'));
    if(!result.body.ok || result.body.data?.status!=='confirmed')process.exitCode=1;
  } finally {prompt.close();}
}
try {await approve();} catch {console.error('请在独立终端核对个人签名密钥、服务地址、令牌和未过期的预览编号');process.exitCode=1;}
