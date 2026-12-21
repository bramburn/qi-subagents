/**
 * workflow-claude-code-compat.test.ts — a Claude Code script, run unchanged.
 *
 * Every other suite tests one seam. This one tests the claim the README makes:
 * that a script written for Claude Code's `Workflow` tool runs here. It is the
 * canonical example from that tool's own description, copied verbatim —
 * `schema`, `pipeline`, `parallel`, `phase`, template-literal labels and
 * `.then` chaining inside a stage, all at once.
 *
 * If a future change breaks compatibility, this is the test that should say so
 * before anyone finds out from a ported script.
 */

import { describe, expect, it } from "vitest";
import {
  runWorkflow,
  type WorkflowHost,
  type WorkflowSpawnRequest,
  type WorkflowSpawnResult,
} from "../src/workflow/runtime.js";

/** Claude Code's canonical review-changes example, verbatim from its tool description. */
const CC_SCRIPT = `export const meta = {
  name: 'review-changes',
  description: 'Review changed files across dimensions, verify each finding',
  phases: [{ title: 'Review' }, { title: 'Verify' }],
}
const FINDINGS_SCHEMA = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, file: { type: 'string' } }, required: ['title'] } } }, required: ['findings'] }
const VERDICT_SCHEMA = { type: 'object', properties: { isReal: { type: 'boolean' } }, required: ['isReal'] }
const DIMENSIONS = [{key: 'bugs', prompt: 'find bugs'}, {key: 'perf', prompt: 'find perf issues'}]
const results = await pipeline(
  DIMENSIONS,
  d => agent(d.prompt, {label: \`review:\${d.key}\`, phase: 'Review', schema: FINDINGS_SCHEMA}),
  review => parallel(review.findings.map(f => () =>
    agent(\`Adversarially verify: \${f.title}\`, {label: \`verify:\${f.file}\`, phase: 'Verify', schema: VERDICT_SCHEMA})
      .then(v => ({...f, verdict: v}))
  ))
)
const confirmed = results.flat().filter(Boolean).filter(f => f.verdict?.isReal)
return { confirmed: confirmed.length, total: results.flat().length }
`;

describe("a Claude Code script, unchanged", () => {
  it("runs the canonical review-changes example", async () => {
    const host: WorkflowHost = {
      async spawnAgent(request) {
        const text = request.label?.startsWith("verify:")
          ? JSON.stringify({ isReal: request.label.includes("a.ts") })
          : JSON.stringify({ findings: [{ title: "t1", file: "a.ts" }, { title: "t2", file: "b.ts" }] });
        return { ok: true, text, outputTokens: 10 };
      },
      abortAgent() {},
    };

    const result = await runWorkflow({ script: CC_SCRIPT, host });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe("completed");
    // 2 dimensions x 2 findings verified, of which the a.ts ones are real.
    expect(result.value).toEqual({ confirmed: 2, total: 4 });
    expect(result.agentCount).toBe(6);
  });
});

describe("the other Claude Code globals", () => {
  const host: WorkflowHost = {
    async spawnAgent() { return { ok: true, text: "ok", outputTokens: 25 }; },
    abortAgent() {},
    loadWorkflow: () => ({
      ok: true,
      script: 'export const meta = { name: "sub", description: "d" };\nreturn args.n * 2;\n',
    }),
  };

  it("runs the loop-until-budget and static-scaling patterns as written", async () => {
    const script = [
      "export const meta = { name: 'b', description: 'd' };",
      "const found = [];",
      "while (budget.total && budget.remaining() > 50_000) { found.push(await agent('find')); }",
      "const FLEET = budget.total ? Math.floor(budget.total / 100_000) : 5;",
      "return JSON.stringify([found.length, FLEET, budget.spent()]);",
    ].join("\n");

    const result = await runWorkflow({ script, host });
    // No target, so the loop never runs and the fallback fleet size is used —
    // which is exactly what those guards were written to do.
    expect(JSON.parse(result.value as string)).toEqual([0, 5, 0]);
  });

  it("composes a saved workflow through workflow()", async () => {
    const script = [
      "export const meta = { name: 'c', description: 'd' };",
      "const doubled = await workflow('sub', { n: 21 });",
      "return doubled;",
    ].join("\n");

    expect((await runWorkflow({ script, host })).value).toBe(42);
  });
});

describe("pipeline() ends an item at a null", () => {
  it("does not feed a null stage result into the next stage", async () => {
    const calls: WorkflowSpawnRequest[] = [];
    const host: WorkflowHost = {
      async spawnAgent(request) {
        calls.push(request);
        return { ok: true, text: `ok:${request.prompt}` };
      },
      abortAgent() {},
    };

    // Claude Code stops the chain at a null rather than spending the next
    // stage on "verify null", so the second stage only ever sees "keep".
    const script = [
      'export const meta = { name: "null-stage", description: "d" };',
      'return await pipeline(["skip", "keep"],',
      '  async (value) => (value === "skip" ? null : value),',
      '  async (value) => agent("verify " + value),',
      ");",
    ].join("\n");

    const result = await runWorkflow({ script, host });
    expect(result.status).toBe("completed");
    expect(result.value).toEqual([null, "ok:verify keep"]);
    expect(calls.map(c => c.prompt)).toEqual(["verify keep"]);
  });
});

describe("agent() options as Claude Code writes them", () => {
  const collect = () => {
    const calls: WorkflowSpawnRequest[] = [];
    const host: WorkflowHost = {
      async spawnAgent(request): Promise<WorkflowSpawnResult> {
        calls.push(request);
        return { ok: true, text: "ok" };
      },
      abortAgent() {},
    };
    return { calls, host };
  };
  const meta = 'export const meta = { name: "opts", description: "d" };\n';

  it("reads effort case-insensitively, takes med for medium and an empty value as unset", async () => {
    const { calls, host } = collect();
    const script =
      meta +
      'await agent("a", { effort: "High" });\nawait agent("b", { effort: "med" });\nawait agent("c", { effort: "" });\nreturn null;';

    const result = await runWorkflow({ script, host });
    expect(result.status).toBe("completed");
    expect(calls.map(c => c.effort)).toEqual(["high", "medium", undefined]);
  });

  it("still refuses an unknown effort, naming the accepted levels", async () => {
    const { calls, host } = collect();
    const result = await runWorkflow({ script: `${meta}return await agent("a", { effort: "turbo" });`, host });
    expect(result.status).toBe("failed");
    expect(result.error).toBe(
      "agent() opts.effort must be one of: minimal, low, medium, high, xhigh, max."
    );
    expect(calls).toHaveLength(0);
  });

  it("carries disallowedTools deduped and sorted, and reads [] as unset", async () => {
    const { calls, host } = collect();
    const script =
      meta +
      'await agent("a", { disallowedTools: ["Write", "Bash", "Write"] });\nawait agent("b", { disallowedTools: [] });\nreturn null;';

    const result = await runWorkflow({ script, host });
    expect(result.status).toBe("completed");
    expect(calls[0].disallowedTools).toEqual(["Bash", "Write"]);
    expect(calls[1].disallowedTools).toBeUndefined();
  });

  for (const [name, value, got] of [
    ["a string", "'Bash'", "string"],
    ["a padded entry", "[' Bash']", "an array with non-string, empty, or whitespace-padded entries"],
    ["an empty entry", "['']", "an array with non-string, empty, or whitespace-padded entries"],
  ] as const) {
    it(`refuses disallowedTools given ${name}`, async () => {
      const { calls, host } = collect();
      const result = await runWorkflow({
        script: `${meta}return await agent("a", { disallowedTools: ${value} });`,
        host,
      });
      expect(result.status).toBe("failed");
      expect(result.error).toBe(
        `agent() opts.disallowedTools must be an array of non-empty tool-name strings (e.g. ['Bash', 'Write']); got ${got}. Refusing the spawn rather than running it un-narrowed.`
      );
      expect(calls).toHaveLength(0);
    });
  }

  it("refuses disallowedTools together with resume", async () => {
    const { host } = collect();
    const result = await runWorkflow({
      script: `${meta}return await agent("a", { resume: "x", disallowedTools: ["Bash"] });`,
      host,
    });
    expect(result.status).toBe("failed");
    expect(result.error).toContain("opts.resume and opts.disallowedTools are mutually exclusive");
  });
});

describe("setTimeout and clearTimeout", () => {
  const host: WorkflowHost = {
    async spawnAgent() {
      return { ok: true, text: "ok" };
    },
    abortAgent() {},
  };

  it("paces work, drops a cleared timer, and swallows a callback that throws", async () => {
    const script = [
      'export const meta = { name: "timers", description: "d" };',
      "const seen = [];",
      'const cancelled = setTimeout(() => seen.push("cancelled"), 1);',
      "clearTimeout(cancelled);",
      // A timer cannot fail a run that has already moved past the line that
      // armed it, whether it throws or, being async, rejects.
      'setTimeout(() => { throw new Error("ignored"); }, 1);',
      'setTimeout(async () => { throw new Error("ignored too"); }, 1);',
      'await new Promise(resolve => setTimeout(() => { seen.push("fired"); resolve(); }, "5"));',
      "return { seen, id: typeof cancelled };",
    ].join("\n");

    const result = await runWorkflow({ script, host });
    expect(result.status).toBe("completed");
    expect(result.value).toEqual({ seen: ["fired"], id: "number" });
  });

  it("validates the callback rather than arming a timer that can never fire", async () => {
    const result = await runWorkflow({
      script: 'export const meta = { name: "timers", description: "d" };\nreturn setTimeout("nope", 1);',
      host,
    });
    expect(result.status).toBe("failed");
    expect(result.error).toContain("setTimeout(callback, ms) expects a function.");
  });
});

describe("strict mode, as Claude Code runs it", () => {
	const host: WorkflowHost = {
		async spawnAgent() {
			return { ok: true, text: "ok" };
		},
		abortAgent() {},
	};

	it("refuses a script that assigns to an undeclared name", async () => {
		const script = [
			'export const meta = { name: "strict", description: "d" };',
			// Sloppy mode would create a global here, which the journal cannot
			// replay and the next call would read by accident.
			"undeclaredValue = 1;",
			"return { ok: true };",
		].join("\n");

		const result = await runWorkflow({ script, host });
		expect(result.error).toMatch(/undeclaredValue/);
	});

	it("keeps `this` undefined in a plain function called from a stage", async () => {
		const script = [
			'export const meta = { name: "strict-this", description: "d" };',
			"function whoami() { return this === undefined; }",
			"return { strict: whoami() };",
		].join("\n");

		const result = await runWorkflow({ script, host });
		expect(result.error).toBeUndefined();
		expect(result.value).toEqual({ strict: true });
	});
});
