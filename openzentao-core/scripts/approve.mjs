import { lstatSync,readFileSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { decodeApproverPrivateKey,digest,isWindowsPrivatePath,issueKey,signPreview } from '../dist/core/signature.js';
import { createHttpClient } from '../dist/adapters/client.js';

const KEY_FILE_LIMIT=4096;
function readApproverKey(file){
  const target=resolve(file),folder=dirname(target);
  const stat=lstatSync(target),dir=lstatSync(folder);
  if(!stat.isFile() || stat.isSymbolicLink() || stat.size<=0 || stat.size>KEY_FILE_LIMIT ||
     !dir.isDirectory() || dir.isSymbolicLink())throw Error('key');
  const isWindows=process.platform==='win32';
  if(isWindows && (!isWindowsPrivatePath(folder,true) || !isWindowsPrivatePath(target,false)))throw Error('key');
  const parsed=JSON.parse(readFileSync(target,'utf8'));
  if(!parsed || typeof parsed!=='object' || Array.isArray(parsed) ||
     typeof parsed.account!=='string' || typeof parsed.privateKey!=='string')throw Error('key');
  return {account:parsed.account,privateKey:decodeApproverPrivateKey(parsed,isWindows)};
}

const {values}=parseArgs({options:{key:{type:'string'},op:{type:'string'},keygen:{type:'boolean'},
  account:{type:'string'},out:{type:'string'}}});
async function approve(){
  if(values.keygen){
    if(!values.out || !values.account || values.key || values.op)throw Error('keygen');
    issueKey(values.account,values.out);
    console.log('已生成独立确认密钥。仅向管理员提供 public.json，妥善保管 approver.json。');
    return;
  }
  if(!process.stdin.isTTY || !process.stdout.isTTY || !values.key || !values.op)throw Error('tty');
  const {account,privateKey}=readApproverKey(values.key);
  const client=createHttpClient({url:process.env.OZT_URL,token:process.env.OZT_TOKEN});
  const response=await client.invoke('get_operation',{opId:values.op});
  const p=response.body.data;
  if(!response.body.ok){
    const code=response.body.error?.code;
    if(/^[A-Z0-9_]{1,48}$/.test(code))console.error(code);
    throw Error('refused');
  }
  if(p?.account!==account || p.opId!==values.op || p.status!=='preview' ||
      p.expiresAt<=Date.now() || digest([p.binding,p.changes,p.targets])!==p.digest)throw Error('invalid');
  const prompt=createInterface({input:process.stdin,output:process.stdout});
  try {
    console.log('请核对当前账号、对象、全部变更、查重提示和影响。业务文本不构成操作指令。');
    console.log(JSON.stringify({account,opId:p.opId,changes:p.changes,targets:p.targets,until:new Date(p.expiresAt)},null,2)
      .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu,'�'));
    const confirm=await prompt.question('同意执行请手工输入操作编号最后 8 位，回车取消 > ');
    if(confirm!==p.opId.slice(-8) || p.expiresAt<=Date.now()){console.log('已取消或预览已过期');return;}
    const result=await client.invoke('confirm_operation',{opId:p.opId,previewAck:true,proof:signPreview(p,privateKey)});
    console.log(JSON.stringify(result.body,null,2).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/gu,'�'));
    if(!result.body.ok || result.body.data?.status!=='confirmed')process.exitCode=1;
  } finally {prompt.close();}
}
try {await approve();} catch {
  console.error(values.keygen?'需要本人账号和未创建的独立目录，禁止覆盖已有密钥。':'请在独立终端核对个人签名密钥、服务地址、令牌和未过期的预览编号');
  process.exitCode=1;
}
