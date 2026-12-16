/** The only boundary between transports and the application. Never pass request headers wholesale. */
export type Envelope = {
  ok: boolean;
  opId: string;
  completeness: "complete" | "partial";
  gaps: string[];
  untrusted: true;
  data?: unknown;
  error?: {code: string; message: string};
};
export type Reply = {status: number; body: Envelope};
export type Invoke = (name: string, input: unknown, token: string) => Promise<Reply>;
export type Tool = {
  name: string; description: string; inputSchema: Record<string, unknown>; dataSchema?: Record<string, unknown>;
  access: "read" | "preview" | "confirm";
};
export const version = "1.0.0";
export function failure(status: number, code: string, message: string, opId: string): Reply {
  return {status, body: {ok: false, opId, completeness: "partial", gaps: [code],
    untrusted: true, error: {code, message}}};
}
