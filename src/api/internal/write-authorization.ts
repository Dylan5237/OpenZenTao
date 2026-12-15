import { AsyncLocalStorage } from "node:async_hooks";
import { withFreshReads } from "../../core/read-cache.ts";

// 本机确认和 W3 回执也要读取原生对象。这只限定读路径，不能建立或替换服务端写授权。
const nativeWriteChecks = new AsyncLocalStorage<boolean>();
export function withNativeWriteChecks<T>(run: () => Promise<T>): Promise<T> {
  return nativeWriteChecks.run(true, () => withFreshReads(run));
}
export function needsNativeWriteChecks(): boolean {
  return (
    nativeWriteChecks.getStore() === true ||
    currentAuthorization.getStore() !== undefined
  );
}

interface WriteAuthorization {
  readonly assertCurrent: () => void;
  readonly storyTargets?: ReadonlyMap<number, number> | undefined;
}

const currentAuthorization = new AsyncLocalStorage<WriteAuthorization>();

export function withZentaoWriteAuthorization<T>(
  assertCurrent: () => void,
  run: () => Promise<T>,
  storyTargets?: ReadonlyMap<number, number>,
): Promise<T> {
  return currentAuthorization.run({ assertCurrent, storyTargets }, run);
}

export function currentZentaoWriteAuthorization():
  WriteAuthorization | undefined {
  return currentAuthorization.getStore();
}
