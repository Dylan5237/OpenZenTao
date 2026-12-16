export class BztError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
  }
}
export function denied(): never { throw new BztError("NOT_VISIBLE","对象不存在或当前不可见",403); }
export function expired(): never { throw new BztError("UNAUTHORIZED","个人凭据失效，请重新授权",401); }
export function unavailable(): never { throw new BztError("UPSTREAM_UNAVAILABLE","暂时无法核实原生权限或数据",503); }
