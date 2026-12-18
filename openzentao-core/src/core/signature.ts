// This module is also shipped to the independent terminal. It has no server or database dependency.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const accountPattern=/^[a-zA-Z0-9_.@-]{1,60}$/;
export const hash = (value:string) => createHash("sha256").update(value).digest("hex");
export const digest = (obj:unknown) => hash(JSON.stringify(obj));
export const keys = () => generateKeyPairSync("ed25519",{
  privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"},
});

function runPowerShell(script:string,env:Record<string,string>={},input?:string){
  const root=process.env.SystemRoot;
  if(!root)throw Error("缺少 Windows 系统目录");
  const exe=join(root,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const result=spawnSync(exe,["-NoProfile","-NonInteractive","-Command",script],{
    input,env:{...process.env,...env},windowsHide:true,encoding:"utf8",timeout:60_000,
  });
  if(result.error || result.status!==0)throw Error("Windows 安全检查失败");
  return result.stdout;
}

function windowsDpapi(data:Buffer,operation:"Protect"|"Unprotect"){
  if(process.platform!=="win32")throw Error("仅 Windows 支持 DPAPI");
  const script=
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;"+
    "$inBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());"+
    "$outBytes=[Security.Cryptography.ProtectedData]::"+operation+"($inBytes,$null,'CurrentUser');"+
    "[Console]::Out.Write([Convert]::ToBase64String($outBytes))";
  const output=runPowerShell(script,{},data.toString("base64")).trim();
  if(!output)throw Error("Windows 凭据保护失败");
  return Buffer.from(output,"base64");
}

const WINDOWS_CHECK_SCRIPT=`
$ErrorActionPreference='Stop';
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();
$sid=$identity.User;
$path=$env:OZT_KEY_PATH;
if(([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -ne 0){exit 3}
if($env:OZT_KEY_KIND -eq 'dir'){$acl=[IO.Directory]::GetAccessControl($path)}else{$acl=[IO.File]::GetAccessControl($path)}
$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]);
$admin=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544');
$elevated=@($identity.Groups | Where-Object { $_ -eq $admin }).Count -gt 0;
if($owner -ne $sid -and ($owner -ne $admin -or -not $elevated)){exit 11}
$raw=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0);
if($null -eq $raw.DiscretionaryAcl){exit 12}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.IdentityReference -ne $sid -and $rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band (-bnot 0x100000))){exit 13}
}
exit 0`;

const WINDOWS_RESTRICT_SCRIPT=`
$ErrorActionPreference='Stop';
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;
$type=[Security.AccessControl.AccessControlType]::Allow;
if($env:OZT_KEY_KIND -eq 'dir'){
  $acl=[Security.AccessControl.DirectorySecurity]::new();
  $acl.SetAccessRuleProtection($true,$false);
  $rights=[Security.AccessControl.FileSystemRights]'FullControl';
  $inh=[Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit';
  $prop=[Security.AccessControl.PropagationFlags]::None;
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,$inh,$prop,$type));
  [IO.Directory]::SetAccessControl($env:OZT_KEY_PATH,$acl);
}else{
  $acl=[Security.AccessControl.FileSecurity]::new();
  $acl.SetAccessRuleProtection($true,$false);
  $rights=[Security.AccessControl.FileSystemRights]'Read, Write, Delete';
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,$type));
  [IO.File]::SetAccessControl($env:OZT_KEY_PATH,$acl);
}
exit 0`;

export function isWindowsPrivatePath(path:string,isDirectory:boolean){
  try{
    runPowerShell(WINDOWS_CHECK_SCRIPT,{OZT_KEY_PATH:path,OZT_KEY_KIND:isDirectory?"dir":"file"});
    return true;
  }catch{
    return false;
  }
}

export function restrictWindowsPrivatePath(path:string,isDirectory:boolean){
  runPowerShell(WINDOWS_RESTRICT_SCRIPT,{OZT_KEY_PATH:path,OZT_KEY_KIND:isDirectory?"dir":"file"});
}

export function decodeApproverPrivateKey(record:unknown,isWindows=process.platform==="win32"):string{
  if(!record || typeof record!=="object" || Array.isArray(record))throw Error("密钥文件无效");
  const value=record as Record<string,unknown>;
  if(typeof value.privateKey!=="string" || !value.privateKey)throw Error("密钥文件无效");
  if("protection" in value){
    if(!isWindows || value.protection!=="dpapi")throw Error("密钥文件无效");
    const encoded=value.privateKey;
    if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length%4!==0)throw Error("密钥文件无效");
    const sealed=Buffer.from(encoded,"base64");
    if(!sealed.length || sealed.toString("base64")!==encoded)throw Error("密钥文件无效");
    const plain=windowsDpapi(sealed,"Unprotect").toString("utf8");
    if(!plain)throw Error("密钥文件无效");
    return plain;
  }
  return value.privateKey;
}

export function issueKey(name:unknown,out:string) {
  if(typeof name!=="string" || !accountPattern.test(name))throw Error("无效账号");
  const {privateKey,publicKey}=keys();
  const isWindows=process.platform==="win32";
  const approver=isWindows
    ? {account:name,privateKey:windowsDpapi(Buffer.from(privateKey,"utf8"),"Protect").toString("base64"),protection:"dpapi"}
    : {account:name,privateKey};
  mkdirSync(out,{mode:0o700});
  const written:string[]=[];
  try{
    if(isWindows)restrictWindowsPrivatePath(out,true);
    for(const [file,data] of [["approver.json",approver],["public.json",{account:name,publicKey}]] as const){
      const target=join(out,file);
      writeFileSync(target,JSON.stringify(data,null,2)+"\n",{mode:0o600,flag:"wx"});
      written.push(target);
      if(isWindows)restrictWindowsPrivatePath(target,false);
    }
  }catch(error){
    for(const target of written.reverse()){try{unlinkSync(target);}catch{}}
    try{rmdirSync(out);}catch{}
    throw error;
  }
}

export type Challenge={opId:string;account:string;expiresAt:number;digest:string};
export function challengeBytes(c:Challenge) {
  return Buffer.from(JSON.stringify(["openzentao-core/1/confirm",c.opId,c.account,c.expiresAt,c.digest]));
}
export function signPreview(c:Challenge,privateKey:string) {
  return sign(null,challengeBytes(c),privateKey).toString("base64url");
}
