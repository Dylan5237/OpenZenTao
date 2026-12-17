import {readFileSync} from "node:fs";
import {assertLab} from "../ops/lab/identity.mjs";
import {resolve} from "node:path";
import {strict as assert} from "node:assert";

const read=name=>JSON.parse(readFileSync(resolve(".local/lab",name),"utf8"));
export function getLab() {
  const state=read("state.json"),lab=read("runtime.json"),verify=read("verify-result.json");
  assert.equal(state.project,"oztcorelab");
  assert.ok(state.seeded && verify.ok && state.baseUrl===lab.baseUrl && lab.baseUrl===verify.baseUrl);
  assertLab(state);
  return lab;
}
