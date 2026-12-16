import { Synthetic } from "./api/synthetic.js";
import { actions, objects } from "./core/catalog.js";
import { clock, type Clock } from "./core/clock.js";
import type { Row } from "./core/model.js";
import { Store } from "./core/store.js";
import { Authority, keys, hash, secret, signPreview, type Challenge, type User } from "./core/trust.js";
import { Application } from "./services/application.js";

export function issue(account:string,nativeToken:string,products:number[],expiresAt:number) {
  const token=secret(), {publicKey,privateKey}=keys();
  const user:User={account,nativeToken,tokenHash:hash(token),publicKey,expiresAt,
    grants:products.map(productId=>({productId,reads:[...objects],actions:[...actions]})),
    epoch:1,purpose:"personal"};
  return {user,token,privateKey};
}
export function createDemo(options:{clock?:Clock;rows?:Row[];database?:string}={}) {
  const time=options.clock??clock;
  const store=new Store(options.database??":memory:");
  const credentials=Object.fromEntries(["alice","bob"].map(account=>[account,
    issue(account,secret(),account==="alice"?[1,2]:[1],time()+86400000)]));
  const config={users:Object.values(credentials).map(c=>c.user)};
  const gateway=new Synthetic(store,config.users,options.rows,time);
  const auth=new Authority(()=>config,gateway,time);
  const app=new Application(store,auth);
  return {invoke:app.invoke,store,auth,gateway,config,tokens:Object.fromEntries(
    Object.entries(credentials).map(([a,c])=>[a,c.token])),
    sign:(p:Challenge,account:string)=>signPreview(p,credentials[account]!.privateKey),close:()=>app.close()};
}
