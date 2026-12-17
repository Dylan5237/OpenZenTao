import { createHash } from "node:crypto";
import {
  withIsolatedDatabaseQuery,
  type ZentaoReadClient,
} from "../api/client.ts";
import { sampleMyActivity, readStoryHints } from "../api/my.ts";
import type { StoryHint } from "../core/dto/database.ts";
import { BztError } from "../core/errors.ts";
import type { StoryReadIndex } from "../core/store/story-read-index.ts";

function incomplete(): never {
  throw new BztError(
    "ZENTAO_SCHEMA_MISMATCH",
    "需求变化提示不完整，已丢弃本轮更新。",
  );
}

// CR-026 变化探测独立于页面，每 512 个连续编号为一段。只接收完整段，绝不缓存业务明细。
export async function syncMyActivity(
  client: ZentaoReadClient,
  index: StoryReadIndex,
  viewerId: number,
  assertCurrent?: () => void,
  recheckLocalConfig?: () => Promise<void>,
) {
  const checkpoint = index.checkpoint();
  const updates = new Map<number, { digest?: string; rows: StoryHint[] }>();
  const result = await withIsolatedDatabaseQuery(async () => {
    const summary = await sampleMyActivity(client);
    if (!checkpoint) return summary;
    const pending = new Set(checkpoint.blocks.keys());
    const changed: number[] = [];
    for (const { block, digest } of summary.blocks) {
      pending.delete(block);
      if (checkpoint.blocks.get(block) !== digest) {
        changed.push(block);
        updates.set(block, { digest, rows: [] });
      }
    }
    for (const block of pending) updates.set(block, { rows: [] });
    for (let start = 0; start < changed.length; start += 128) {
      assertCurrent?.();
      const blocks = changed.slice(start, start + 128);
      const expected = new Set(blocks);
      const hints = await readStoryHints(client, blocks);
      let prior = 0;
      for (const row of hints) {
        const block = Math.ceil(row.id / 512);
        if (!expected.has(block) || row.id <= prior) incomplete();
        prior = row.id;
        updates.get(block)!.rows.push(row);
      }
      for (const block of blocks) {
        const { digest, rows } = updates.get(block)!;
        const content = rows
          .map((r) => [r.id, r.product, Number(r.design), r.stamp].join(":"))
          .join("|");
        if (
          !rows.length ||
          createHash("sha256").update(content).digest("hex") !== digest
        )
          incomplete();
      }
    }
    return summary;
  }, viewerId);
  if (recheckLocalConfig) await recheckLocalConfig();
  // 原生与本机配置复核完成后，核实本站会话和权限版本并同步提交。
  assertCurrent?.();
  if (checkpoint) index.applyChanges(checkpoint.version, updates);
  return result;
}
