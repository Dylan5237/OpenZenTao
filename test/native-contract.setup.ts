import { vi } from "vitest";

// 存量 22.6 原生端点夹具只替换数据库路由，沿用相同的 HTTP、权限、分页和 DTO。
// 真正的数据库读取由数据库契约、指定服务用例及编译后 MCP 离线评测覆盖。
const fixture = vi.hoisted(() => ({ database: false }));
vi.mock(import("../src/api/internal/database-query.ts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    databaseReader(transport, account, clock) {
      return fixture.database
        ? actual.databaseReader(transport, account, clock)
        : transport;
    },
  };
});

export function withDatabaseFixture<T>(create: () => T): T {
  fixture.database = true;
  try {
    return create();
  } finally {
    fixture.database = false;
  }
}
