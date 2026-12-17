import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { StoryHint } from "../dto/database.ts";
import type { Story } from "../dto/story.ts";
import type { Clock } from "../clock.ts";
import type { StoreLocation } from "./location.ts";
import { queryAll } from "./sqlite-support.ts";

// CR-024 只保存检索提示。独立于业务库和 cache_kv，重建或回退不影响历史数据。
const idRow = z.object({ id: z.int().positive() });
const ttl = 86400000;
function stamp(row: Story) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        row.lastEditedDate,
        row.assignedDate,
        row.status,
        row.stage,
        row.category,
        row.plan,
        row.branch,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

export class StoryReadIndex {
  private db?: DatabaseSync;
  private disabled = false;
  readonly path: string;
  constructor(
    location: StoreLocation,
    private readonly clock: Clock,
  ) {
    const scope = createHash("sha256")
      .update(JSON.stringify([location.instanceHash, location.account]))
      .digest("hex")
      .slice(0, 24);
    this.path =
      location.dbPath === ":memory:"
        ? ":memory:"
        : location.dbPath + "." + scope + ".story-index.sqlite";
  }
  private run<T>(fn: (db: DatabaseSync) => T, fallback: T): T {
    if (this.disabled) return fallback;
    try {
      if (!this.db) {
        this.db = new DatabaseSync(this.path, { timeout: 50 });
        this.db
          .exec(`CREATE TABLE IF NOT EXISTS hints(product INTEGER NOT NULL,id INTEGER NOT NULL,stamp TEXT NOT NULL,design INTEGER NOT NULL,phase TEXT,expires INTEGER NOT NULL,PRIMARY KEY(product,id)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS activity_blocks(block INTEGER PRIMARY KEY,digest TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS by_story ON hints(id);
 CREATE INDEX IF NOT EXISTS by_phase ON hints(product,phase);
 CREATE INDEX IF NOT EXISTS by_design ON hints(product,design);`);
        if (
          !this.db
            .prepare(
              "SELECT 1 FROM pragma_table_info('hints') WHERE name='source'",
            )
            .get()
        )
          this.db.exec("ALTER TABLE hints ADD COLUMN source TEXT");
      }
      return fn(this.db);
    } catch {
      // 竞争、磁盘满或索引损坏都不改变实时核对结果。
      this.close();
      return fallback;
    }
  }
  close() {
    this.disabled = true;
    this.db?.close();
    this.db = undefined;
  }
  // 读取期间不持有写锁。同连接的前台同步或另一个进程先更新时放弃迟到批次。
  private generation(db: DatabaseSync) {
    return JSON.stringify([
      db.prepare("PRAGMA data_version").get(),
      db.prepare("SELECT total_changes() AS changes").get(),
    ]);
  }
  checkpoint() {
    return this.run((db) => {
      const version = this.generation(db);
      const blocks = new Map(
        queryAll(
          db,
          "SELECT block,digest,expires FROM activity_blocks",
          [],
          z.object({
            block: z.int().positive(),
            digest: z.string(),
            expires: z.int(),
          }),
          "读取同步进度",
        ).map(({ block, digest, expires }) => [
          block,
          expires > this.clock() ? digest : "",
        ]),
      );
      // 旧版索引或前台新建的段尚无摘要。即使已整段删除，本轮也需要清理。
      for (const { block } of queryAll(
        db,
        "SELECT DISTINCT ((id-1)/512)+1 AS block FROM hints WHERE source IS NULL OR expires<=?",
        [this.clock()],
        z.object({ block: z.int().positive() }),
        "读取未核实编号段",
      ))
        blocks.set(block, "");
      return { version, blocks };
    }, undefined);
  }
  applyChanges(
    version: string,
    changes: ReadonlyMap<
      number,
      { digest?: string; rows: readonly StoryHint[] }
    >,
  ) {
    if (!changes.size) return 0;
    return this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      if (this.generation(db) !== version) {
        db.exec("ROLLBACK");
        return 0;
      }
      const now = this.clock();
      const upsert =
        db.prepare(`INSERT INTO hints(product,id,stamp,design,expires,source) VALUES(?,?,'',?,?,?)
        ON CONFLICT(product,id) DO UPDATE SET stamp='',design=excluded.design,phase=NULL,expires=excluded.expires,source=excluded.source
        WHERE hints.source IS NOT excluded.source OR hints.expires<=?`);
      const remove = db.prepare("DELETE FROM hints WHERE product=? AND id=?");
      const sync = db.prepare(
        "INSERT OR REPLACE INTO activity_blocks(block,digest,expires) VALUES(?,?,?)",
      );
      const forget = db.prepare("DELETE FROM activity_blocks WHERE block=?");
      let writes = 0;
      for (const [block, { digest, rows }] of changes) {
        const old = queryAll(
          db,
          "SELECT id,product FROM hints WHERE id BETWEEN ? AND ?",
          [(block - 1) * 512 + 1, block * 512],
          idRow.extend({ product: z.int().positive() }),
          "核对变化编号段",
        );
        const current = new Map(rows.map((r) => [r.id, r.product]));
        for (const { id, product } of old)
          if (current.get(id) !== product)
            writes += Number(remove.run(product, id).changes);
        for (const row of rows)
          writes += Number(
            upsert.run(
              row.product,
              row.id,
              Number(row.design),
              now + ttl,
              row.stamp,
              now,
            ).changes,
          );
        // 未改变行保留已有阶段和原来的过期时间。最早一行过期后再完整核对该段。
        if (digest) sync.run(block, digest, now + ttl);
        else forget.run(block);
      }
      db.exec("COMMIT");
      return writes;
    }, 0);
  }
  sync(product: number, rows: readonly Story[], complete: boolean) {
    return this.run((db) => {
      const now = this.clock();
      db.exec("BEGIN IMMEDIATE");
      const prior = new Map(
        queryAll(
          db,
          "SELECT id,stamp,expires FROM hints WHERE product=?",
          [product],
          idRow.extend({ stamp: z.string(), expires: z.int() }),
          "读取需求索引",
        ).map((r) => [r.id, r]),
      );
      const upsert =
        db.prepare(`INSERT INTO hints(product,id,stamp,design,expires) VALUES(?,?,?,?,?)
 ON CONFLICT(product,id) DO UPDATE SET stamp=excluded.stamp,design=excluded.design,phase=NULL,expires=excluded.expires,
 source=CASE WHEN hints.stamp='' AND hints.design=excluded.design THEN hints.source ELSE NULL END`);
      let writes = 0;
      for (const row of rows) {
        if (row.product !== product || row.type !== "story" || row.deleted)
          continue;
        const old = prior.get(row.id);
        prior.delete(row.id);
        const fingerprint = stamp(row);
        if (old && old.stamp === fingerprint && old.expires > now) continue;
        upsert.run(
          product,
          row.id,
          fingerprint,
          Number(row.category === "design"),
          now + ttl,
        );
        writes++;
      }
      const remove = db.prepare("DELETE FROM hints WHERE product=? AND id=?");
      for (const old of prior.values())
        if (complete || old.expires <= now) {
          remove.run(product, old.id);
          db.prepare("DELETE FROM activity_blocks WHERE block=?").run(
            Math.ceil(old.id / 512),
          );
          writes++;
        }
      db.exec("COMMIT");
      return writes;
    }, 0);
  }
  record(
    product: number,
    observations: ReadonlyMap<number, { row: Story; phase: string }>,
  ) {
    if (!observations.size) return;
    this.run((db) => {
      db.exec("BEGIN IMMEDIATE");
      const update = db.prepare(
        "UPDATE hints SET phase=? WHERE product=? AND id=? AND stamp=? AND phase IS NOT ?",
      );
      for (const [id, { row, phase }] of observations)
        if (row.product === product && id === row.id)
          update.run(phase, product, id, stamp(row), phase);
      db.exec("COMMIT");
    }, undefined);
  }
  candidates(product: number, category?: string, progress?: readonly string[]) {
    return this.run((db) => {
      let sql = "SELECT id FROM hints WHERE product=? AND expires>?";
      const params: (string | number)[] = [product, this.clock()];
      if (category) {
        sql += " AND design=?";
        params.push(Number(category === "design"));
      }
      if (progress?.length) {
        sql += " AND phase IN (" + progress.map(() => "?").join(",") + ")";
        params.push(...progress);
      }
      return new Set(
        queryAll(db, sql, params, idRow, "查询候选需求").map((r) => r.id),
      );
    }, new Set<number>());
  }
}
