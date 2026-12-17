import { DatabaseSync } from "node:sqlite";
import { hash } from "./trust.js";

/** Single writer for command state, audit and the durable event outbox. Never store a token or proof. */
export class Store {
  readonly db:DatabaseSync;
  private readonly lease?:DatabaseSync;
  constructor(path:string) {
    // The lease is released by SQLite on process death. A second server cannot
    // turn a live writer's dispatch checkpoint into a recovered unknown operation.
    if(path!==":memory:"){
      const lease=this.lease=new DatabaseSync(path+".lease");
      try {lease.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");}
      catch {lease.close();throw new Error("已有服务进程占用该数据目录");}
    }
    try{
    const db=this.db=new DatabaseSync(path);
    const version=Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if(version>1) {db.close();throw new Error("数据版本高于本程序支持的版本");}
    db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, request_key TEXT NOT NULL,
        status TEXT NOT NULL, updated INTEGER NOT NULL, record TEXT NOT NULL,
        UNIQUE(actor, request_key)
      );
      CREATE TABLE IF NOT EXISTS pending (
        actor TEXT NOT NULL, fingerprint TEXT NOT NULL, op_id TEXT NOT NULL,
        PRIMARY KEY(actor, fingerprint)
      );
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, method TEXT NOT NULL,
        op_id TEXT NOT NULL, outcome TEXT NOT NULL, object_id INTEGER
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, kind TEXT NOT NULL, object_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL, created INTEGER NOT NULL, processed INTEGER NOT NULL DEFAULT 0
      );
      PRAGMA user_version=1; COMMIT;`);
    }catch(e){this.lease?.close();throw e;}
  }
  transaction<T>(fn:()=>T):T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result=fn();
      this.db.exec("COMMIT");
      return result;
    } catch(error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  audit(at:number,actor:string,method:string,opId:string,outcome:string,id?:number) {
    this.db.prepare("INSERT INTO audit(at,actor,method,op_id,outcome,object_id) VALUES(?,?,?,?,?,?)")
      .run(at,hash(actor).slice(0,24),method,opId,outcome,id??null);
  }
  close(){try{this.db.close();}finally{this.lease?.close();}}
}
