import { AsyncLocalStorage } from "node:async_hooks";

// CR-018 P1-04：只传递在途合并范围，不保存凭据、响应或投影结果。
const scope = new AsyncLocalStorage<number | null>();
let nextScope = 0;

export function withReadCache<T>(run: () => Promise<T>): Promise<T> {
  return scope.run(scope.getStore() === null ? null : ++nextScope, run);
}

/** 权限复核、写入预检与读回必须独立发送，嵌套普通读取不能放宽。 */
export function withFreshReads<T>(run: () => Promise<T>): Promise<T> {
  return scope.run(null, run);
}

export function currentReadScope(): number | null {
  const current = scope.getStore();
  return current === undefined ? 0 : current;
}

const readSignal = new AsyncLocalStorage<AbortSignal>();
export function withReadSignal<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  return readSignal.run(signal, run);
}
export function currentReadSignal() {
  return readSignal.getStore();
}
