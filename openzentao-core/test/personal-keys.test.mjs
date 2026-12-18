import test from "node:test";
import assert from "node:assert/strict";
import {sign} from "node:crypto";
import {Store} from "../dist/core/store.js";
import {keys} from "../dist/core/trust.js";
import {Sessions} from "../dist/services/sessions.js";
import {PersonalKeys} from "../dist/services/personal-keys.js";
import {configSchema} from "../dist/config.js";

test("personal proof, product intersection, restart, revocation and separate re-enrollment",async t=>{
 const store=new Store(":memory:");t.after(()=>store.close());
 const policy={origin:"https://example.org",accounts:"native-employees",revoked:[],reads:["product","task"],
   readOnly:false,ttlSeconds:600,selfWrites:[{productId:1,accounts:["alice"],actions:["task.assign"]}]};
 const cfg={mode:"production",access:policy,nativeUrl:policy.origin,port:12345,users:[],channel:"disabled"};
 configSchema.parse(cfg);
 assert.equal(configSchema.safeParse({...cfg,access:{...policy,selfWrites:[]}}).success,false);
 const identity=async p=>({account:p.account,revision:"1",visibility:"2",nativeProducts:[1,2]});
 const open=()=>new Sessions(()=>policy,{login:async()=>"mock-native-ticket",read:identity,check:identity},Date.now,new PersonalKeys(store));
 let sessions=open();
 const login=async(registration,account="alice")=>(await sessions.invoke("login",{account,password:"fixture",registration},"")).body;
 const grant=({privateKey,publicKey},account="alice")=>({publicKey,proof:sign(null,Buffer.from(JSON.stringify(["openzentao/enroll/1",account,publicKey])),privateKey).toString("base64url")});
 const first=keys(),next=keys();
 assert((await login()).ok);
 assert((await login(grant(first))).ok);
 assert.deepEqual(sessions.access().users.map(u=>u.grants.map(g=>g.actions)),[[["task.assign"],[]]]);
 assert.equal((await login(grant(next))).ok,false);
 assert.equal((await login(grant(first),"bob")).ok,false);
 assert.equal((await login(grant(first,"bob"),"bob")).ok,false);
 sessions=open();assert((await login()).ok);
 assert.equal(sessions.access().users[0].publicKey,first.publicKey);
 assert.equal((await login("revoke")).data.revoked,true);
 assert.equal(sessions.access().users.length,0);
 assert((await login(grant(next))).ok);
 policy.revoked.push("alice");
 assert.equal(sessions.access().users.length,0);
});
