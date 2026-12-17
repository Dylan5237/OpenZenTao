import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from '../../dist/demo.js';

test('按产品只查本人提出且未关闭的需求，保留未核实信息', async t => {
  const app = createDemo();
  t.after(() => app.close());
  const query = { productId: 1, openedByMe: true, openOnly: true };
  const reply = await app.invoke('query_stories', query, app.tokens.alice);
  assert.equal(reply.status, 200);
  assert.equal(reply.body.untrusted, true);
  const {items, total} = reply.body.data;
  assert.ok(total >= 2);
  assert.ok(items.every(row => row.productId === 1 && row.openedBy === 'alice' && row.status !== 'closed'));
  assert.ok(items.some(row => row.assignedTo && row.stage));
  assert.ok(items.some(row => row.gaps.length));
  assert.equal(reply.body.completeness, 'partial');
  assert.equal((await app.invoke('query_stories', {...query, account:'bob'}, app.tokens.alice)).status, 400);
  assert.equal((await app.invoke('query_stories', query, '')).status, 401);
  assert.equal((await app.invoke('query_stories', {productId:2}, app.tokens.bob)).status, 403);
});
