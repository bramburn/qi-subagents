/**
 * workflow-failures.test.ts — why an `agent()` call failed.
 *
 * A failed call still resolves to `null`. The reason goes three places: the
 * journal entry's `error`, the read-only `agentError(label)` global, and the
 * run's `failures` list that the completion notification reports.
 */

import { describe, expect, it } from "vitest";
import { runWorkflow, type WorkflowHost, type WorkflowSpawnResult } from "../src/workflow/runtime.js";
import { completeWorkflowTask, createWorkflowTask, formatWorkflowNotification } from "../src/workflow/task.js";

const HEAD = 'export const meta = { name: "failures", description: "failure diagnostics" };\n';

function hostReturning(result: WorkflowSpawnResult): WorkflowHost {
  return {
    async spawnAgent() {
      return result;
    },
    abortAgent() {},
  };
}

const run = (body: string, host: WorkflowHost) => runWorkflow({ script: HEAD + body, host });

describe("agentError(label)", () => {
  it("reports the reason a null call failed under its label", async () => {
    const result = await run(
      'const value = await agent("review", { label: "reviewer" }); return { value, error: agentError("reviewer") };',
      hostReturning({ ok: false, error: "429 rate_limit_error" }),
    );
    expect(result.status).toBe("completed");
    expect(result.value).toEqual({ value: null, error: "429 rate_limit_error" });
    expect(result.failures).toEqual(["[reviewer] failed: 429 rate_limit_error"]);
  });

  it("clears the reason when a later call under the same label succeeds", async () => {
    let attempts = 0;
    const host: WorkflowHost = {
      async spawnAgent() {
        attempts++;
        return attempts === 1 ? { ok: false, error: "first failed" } : { ok: true, text: "done" };
      },
      abortAgent() {},
    };
    const result = await run(
      'const first = await agent("one", { label: "shared" });' +
        ' const afterFailure = agentError("shared");' +
        ' const second = await agent("two", { label: "shared" });' +
        ' return { first, afterFailure, second, afterSuccess: agentError("shared") === undefined };',
      host,
    );
    expect(result.value).toEqual({
      first: null,
      afterFailure: "first failed",
      second: "done",
      afterSuccess: true,
    });
    expect(result.failures).toEqual(["[shared] failed: first failed"]);
  });

  it("is undefined for an unknown label", async () => {
    const result = await run(
      'const known = await agent("review", { label: "known" }); return { known, unknown: agentError("unknown") === undefined };',
      hostReturning({ ok: true, text: "done" }),
    );
    expect(result.value).toEqual({ known: "done", unknown: true });
  });

  it("caps the reason at 500 characters", async () => {
    const long = "x".repeat(600);
    const result = await run(
      'const value = await agent("review", { label: "long" }); return { value, error: agentError("long") };',
      hostReturning({ ok: false, error: long }),
    );
    expect(result.value).toEqual({ value: null, error: "x".repeat(500) });
    expect(result.failures).toEqual([`[long] failed: ${"x".repeat(500)}`]);
  });
});

describe("the completion notification's <failures>", () => {
  function notified(result: Awaited<ReturnType<typeof runWorkflow>>): string {
    const task = createWorkflowTask({ id: "wf_test", script: HEAD, startTime: 0 });
    completeWorkflowTask(task, result);
    return formatWorkflowNotification(task, 1000);
  }

  it("lists the label and reason when a call failed", async () => {
    const result = await run(
      'await agent("review", { label: "reviewer" }); return "done";',
      hostReturning({ ok: false, error: "429 rate_limit_error" }),
    );
    const text = notified(result);
    expect(text).toContain("<failures>[reviewer] failed: 429 rate_limit_error</failures>");
  });

  it("leaves the notification unchanged when every call succeeded", async () => {
    const result = await run('await agent("review", { label: "reviewer" }); return "done";', hostReturning({ ok: true, text: "ok" }));
    const text = notified(result);
    expect(text).not.toContain("<failures>");
  });
});
