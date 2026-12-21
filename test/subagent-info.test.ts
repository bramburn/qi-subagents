/**
 * subagent-info.test.ts — the shared `subagents:*` payload shape.
 *
 * `toSubagentInfo` is the single builder behind lifecycle events and, later,
 * the cross-extension RPC replies. It is a whitelist: a key only reaches a
 * listener by being named here, and absent values are omitted outright — never
 * present as `undefined` — so `"sessionFile" in info` answers "is there one?".
 */
import { describe, expect, it } from "vitest";
import { toSubagentInfo } from "../src/subagent-info.js";
import type { AgentRecord } from "../src/types.js";

function record(over: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "id-1",
    type: "Explore",
    description: "find flaky tests",
    status: "completed",
    result: "found it",
    toolUses: 3,
    startedAt: 1000,
    completedAt: 2500,
    lifetimeUsage: { input: 0, output: 0, cacheWrite: 0 },
    compactionCount: 0,
    ...over,
  } as AgentRecord;
}

describe("toSubagentInfo", () => {
  it("keeps the legacy payload fields and omits unknown keys outright", () => {
    const info = toSubagentInfo(record());

    expect(info).toEqual({
      id: "id-1",
      type: "Explore",
      description: "find flaky tests",
      result: "found it",
      error: undefined,
      status: "completed",
      toolUses: 3,
      durationMs: 1500,
      tokens: undefined,
      usage: undefined,
    });
    expect("sessionFile" in info).toBe(false);
    expect("structuredJson" in info).toBe(false);
  });

  it("carries sessionFile and structuredJson when the record has them", () => {
    const info = toSubagentInfo(record({
      sessionFile: "/tmp/sessions/id-1.jsonl",
      structuredJson: '{"ok":true}',
    }));

    expect(info.sessionFile).toBe("/tmp/sessions/id-1.jsonl");
    expect(info.structuredJson).toBe('{"ok":true}');
  });

  it("leaves every other field identical whether or not those two are set", () => {
    const plain = toSubagentInfo(record({ lifetimeUsage: { input: 10, output: 5, cacheWrite: 2 } }));
    const withExtras = toSubagentInfo(record({
      lifetimeUsage: { input: 10, output: 5, cacheWrite: 2 },
      sessionFile: "/tmp/sessions/id-1.jsonl",
      structuredJson: '{"ok":true}',
    }));

    const { sessionFile, structuredJson, ...rest } = withExtras;
    expect(sessionFile).toBeTruthy();
    expect(structuredJson).toBeTruthy();
    expect(rest).toEqual(plain);
  });

  it("computes tokens and usage exactly as the lifecycle event did", () => {
    const info = toSubagentInfo(record({
      lifetimeUsage: { input: 100, output: 50, cacheWrite: 10, cacheRead: 900, cost: 0.0123 },
    }));

    expect(info.tokens).toEqual({ input: 100, output: 50, total: 160 });
    expect(info.usage).toEqual({
      input: 100,
      output: 50,
      cacheRead: 900,
      cacheWrite: 10,
      totalTokens: 1060,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0123 },
    });
  });

  it("uses the supplied now for an unfinished record", () => {
    const info = toSubagentInfo(record({ status: "running", completedAt: undefined }), 1750);

    expect(info.durationMs).toBe(750);
  });
});
