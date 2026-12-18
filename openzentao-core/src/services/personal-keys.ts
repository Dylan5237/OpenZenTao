import {createPublicKey, randomUUID, verify} from "node:crypto";
import {z} from "zod";
import {BztError} from "../core/errors.js";
import type {Store} from "../core/store.js";

export const registration=z.union([z.literal("revoke"),z.strictObject({
  publicKey:z.string().max(256), proof:z.string().regex(/^[A-Za-z0-9_-]{86}$/)
})]);

export class PersonalKeys {
  constructor(private store:Store){
    store.db.exec(`CREATE TABLE IF NOT EXISTS personal_keys(
      origin TEXT NOT NULL, account TEXT NOT NULL, pem TEXT UNIQUE,
      epoch INTEGER NOT NULL, PRIMARY KEY(origin,account))`);
  }
  get(origin:string,account:string){
    return this.store.db.prepare("SELECT pem,epoch FROM personal_keys WHERE origin=? AND account=?")
      .get(origin,account) as {pem:string|null;epoch:number}|undefined;
  }
  update(origin:string,account:string,input:z.infer<typeof registration>,now:number){
    const denied=new BztError("FORBIDDEN","公钥核验失败或已有绑定，请先撤销旧绑定",403);
    const pem=input==="revoke"?null:input.publicKey;
    if(input!=="revoke"){
      try{
        const key=createPublicKey(input.publicKey);
        const bytes=Buffer.from(JSON.stringify(["openzentao/enroll/1",account,input.publicKey]));
        if(key.asymmetricKeyType!=="ed25519" || key.export({type:"spki",format:"pem"})!==pem ||
           !verify(null,bytes,key,Buffer.from(input.proof,"base64url")))throw denied;
      }catch{throw denied;}
    }
    return this.store.transaction(()=>{
      const old=this.get(origin,account);
      if(pem && old?.pem===pem)return old;
      if(pem && (old?.pem || this.store.db.prepare("SELECT 1 FROM personal_keys WHERE pem=?").get(pem)))throw denied;
      this.store.db.prepare(`INSERT INTO personal_keys VALUES(?,?,?,1)
        ON CONFLICT(origin,account) DO UPDATE SET pem=excluded.pem,epoch=epoch+1`).run(origin,account,pem);
      this.store.audit(now,account,pem?"key.enroll":"key.revoke",randomUUID(),"ok");
      return this.get(origin,account)!;
    });
  }
}
