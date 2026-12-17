import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCandidate, verifyCandidate } from "./build.mjs";

const EXPECTED = [
  "SHA256SUMS",
  "manifest.json",
  "openzentao-access-1.0.0.tar.gz",
  "openzentao-core-1.0.0.tar.gz",
];
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

export function compareDirectories(left, right) {
  const leftNames = readdirSync(left).sort();
  const rightNames = readdirSync(right).sort();
  if (leftNames.join("\0") !== rightNames.join("\0")) {
    throw new Error(`两次构建文件集合不一致: ${leftNames.join(", ")} / ${rightNames.join(", ")}`);
  }
  return leftNames.map((name) => {
    const a = readFileSync(join(left, name));
    const b = readFileSync(join(right, name));
    if (!a.equals(b)) throw new Error("两次构建字节不一致: " + name);
    return { name, bytes: a.length, sha256: sha256(a) };
  });
}

export async function verifyDeterministicBuild(base) {
  if (!base) throw new Error("必须提供构建输出根目录");
  const root = resolve(base);
  const first = join(root, "first");
  const second = join(root, "second");
  if (existsSync(first) || existsSync(second)) throw new Error("构建目标目录必须未创建: " + root);
  mkdirSync(root, { recursive: true });
  await buildCandidate(first);
  await buildCandidate(second);
  verifyCandidate(first, { requireEmployeeAccess: true });
  verifyCandidate(second, { requireEmployeeAccess: true });
  const files = compareDirectories(first, second);
  const names = files.map((file) => file.name);
  if (names.join("\0") !== EXPECTED.join("\0")) {
    throw new Error("候选输出与约定文件集合不一致: " + names.join(", "));
  }
  return { first, second, files };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const base = process.argv[2] ?? ".local/ci-worker/package";
    if (process.argv.length > 3) throw new Error("用法: node ops/package/ci-verify.mjs [未创建的构建输出根目录]");
    const report = await verifyDeterministicBuild(base);
    for (const file of report.files) {
      console.log(`${file.name}  ${file.bytes}  ${file.sha256}  byte-identical=true`);
    }
    console.log(`两次构建逐字节一致: ${report.files.length} 个文件`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
