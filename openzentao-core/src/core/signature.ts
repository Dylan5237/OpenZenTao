// This module is also shipped to the independent terminal. It has no server or database dependency.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const accountPattern=/^[a-zA-Z0-9_.@-]{1,60}$/;
export const hash = (value:string) => createHash("sha256").update(value).digest("hex");
export const digest = (obj:unknown) => hash(JSON.stringify(obj));
export const keys = () => generateKeyPairSync("ed25519",{
  privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"},
});

export function issueKey(name:unknown,out:string) {
  if(typeof name!=="string" || !accountPattern.test(name))throw Error("无效账号");
  const {privateKey,publicKey}=keys();
  mkdirSync(out,{mode:0o700});
  for(const [file,data] of [["approver.json",{privateKey}],["public.json",{publicKey}]] as const)
    writeFileSync(join(out,file),JSON.stringify({account:name,...data},null,2)+"\n",{mode:0o600,flag:"wx"});
}

export type Challenge={opId:string;account:string;expiresAt:number;digest:string};
export function challengeBytes(c:Challenge) {
  return Buffer.from(JSON.stringify(["openzentao-core/1/confirm",c.opId,c.account,c.expiresAt,c.digest]));
}
export function signPreview(c:Challenge,privateKey:string) {
  return sign(null,challengeBytes(c),privateKey).toString("base64url");
}
