/**
 * workflow-tool-description.test.ts — the model reads this text on every turn,
 * and nothing else checks it.
 *
 * `tool-description.ts` is one exported template literal, so coverage reports it
 * at 100% (1/1 statements) no matter what it says. That is exactly the shape of
 * file that drifts: the description once told the model `resume` was only
 * exclusive with `agentType`, while the runtime rejected six options, and an
 * example once combined `resume` with `gate`, which throws.
 *
 * So the assertions here derive their expectations from `worker-source.ts`
 * rather than restating them: the option set, the exclusions and the effort
 * levels are parsed out of the runtime, and every `agent()` call written in the
 * description is checked against them. Changing the runtime without changing
 * the prose fails here, which is the point.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadSettings } from "../src/settings.js";
import {
  WORKFLOW_AGENT_CAP,
  WORKFLOW_ITEM_CAP,
  workflowConcurrency,
} from "../src/workflow/runtime.js";
import {
 compactWorkflowToolDescription,
 fullWorkflowToolDescription,
 WORKFLOW_SKILL_PATH,
 workflowToolDescription,
} from "../src/workflow/tool-description.js";
import { WORKER_SOURCE } from "../src/workflow/worker-source.js";

const description = fullWorkflowToolDescription;
const workerSource = readFileSync(
  fileURLToPath(new URL("../src/workflow/worker-source.ts", import.meta.url)),
  "utf8",
);

/** The literal string arrays the worker validates against, read from its source. */
function stringArray(name: string): string[] {
  const match = workerSource.match(new RegExp(`const ${name} = \\[(.*?)\\];`, "s"));
  if (!match) throw new Error(`could not find ${name} in worker-source.ts`);
  return [...match[1].matchAll(/"(\w+)"/g)].map(m => m[1]);
}

const AGENT_OPTIONS = stringArray("AGENT_OPTIONS");
const EFFORT_LEVELS = stringArray("EFFORT_LEVELS");

/** Options the runtime refuses to combine with `resume`, per its own messages. */
const RESUME_EXCLUSIONS = [
  ...new Set([
    ...[...workerSource.matchAll(/opts\.resume and opts\.(\w+) are mutually exclusive/g)].map(
      m => m[1],
    ),
    ...(workerSource.includes("opts.gate cannot be combined with opts.resume") ? ["gate"] : []),
  ]),
];

/** Every `{ ... }` options literal written as an `agent()` second argument. */
function documentedAgentOptions(): { keys: Set<string>; efforts: string[]; line: number }[] {
  const found: { keys: Set<string>; efforts: string[]; line: number }[] = [];
  for (const call of description.matchAll(/agent\(/g)) {
    const window = description.slice(call.index, call.index + 400);
    const literal = window.match(/\},\s*\{([^{}]*)\}\)|,\s*\{([^{}]*)\}\)/);
    if (!literal) continue;
    const body = literal[1] ?? literal[2];
    found.push({
      keys: new Set([...body.matchAll(/(\w+)\s*:/g)].map(m => m[1])),
      efforts: [...body.matchAll(/effort:\s*'(\w+)'/g)].map(m => m[1]),
      line: description.slice(0, call.index).split("\n").length,
    });
  }
  return found;
}

describe("the agent() contract it documents", () => {
  it("names every option the runtime accepts", () => {
    for (const option of AGENT_OPTIONS) {
      expect(description, `agent() opts.${option} is undocumented`).toContain(option);
    }
  });

  it("documents no option the runtime would reject by name", () => {
    const named = [...description.matchAll(/opts\.(\w+)/g)].map(m => m[1]);
    expect([...new Set(named)].filter(name => !AGENT_OPTIONS.includes(name))).toEqual([]);
  });

  it("lists every option resume cannot be combined with", () => {
    // The original drift: the prose named two of six, so a script could be told
    // `{ resume, model }` was legal and take a hard throw at the call.
    const sentence = description.match(/opts\.resume[^\n]*/)?.[0] ?? "";
    for (const excluded of RESUME_EXCLUSIONS) {
      expect(sentence, `resume/${excluded} exclusion missing from the resume line`).toContain(
        excluded,
      );
    }
    expect(RESUME_EXCLUSIONS.length).toBeGreaterThan(1);
  });

  it("offers every reasoning effort the runtime has, and no other", () => {
    const listed = description.match(/reasoning effort for this agent call \(([^)]*)\)/)?.[1] ?? "";
    const quoted = [...listed.matchAll(/'(\w+)'/g)].map(m => m[1]);
    expect(quoted).toEqual(EFFORT_LEVELS);
  });
});

describe("the examples it ships", () => {
  it("writes at least one options literal to check", () => {
    expect(documentedAgentOptions().length).toBeGreaterThan(4);
  });

  it("uses only options the runtime accepts", () => {
    for (const { keys, line } of documentedAgentOptions()) {
      const unknown = [...keys].filter(key => !AGENT_OPTIONS.includes(key));
      expect(unknown, `unknown agent() option at description line ${line}`).toEqual([]);
    }
  });

  it("never combines resume with an option that throws", () => {
    // `{ resume: 'fix', gate: 'npm test' }` shipped in a draft of this file and
    // would have thrown on first use.
    for (const { keys, line } of documentedAgentOptions()) {
      if (!keys.has("resume")) continue;
      const clashes = [...keys].filter(key => RESUME_EXCLUSIONS.includes(key));
      expect(clashes, `illegal resume combination at description line ${line}`).toEqual([]);
    }
  });

  it("never names an effort level the runtime would reject", () => {
    for (const { efforts, line } of documentedAgentOptions()) {
      for (const effort of efforts) {
        expect(EFFORT_LEVELS, `bad effort at description line ${line}`).toContain(effort);
      }
    }
  });
});

describe("the limits it quotes", () => {
  it("quotes the real agent and item caps", () => {
    expect(description).toContain(`capped at ${WORKFLOW_AGENT_CAP}`);
    expect(description).toContain(`at most ${WORKFLOW_ITEM_CAP} items`);
  });

  it("describes the concurrency formula the runtime actually applies", () => {
    expect(description).toContain("min(16, available CPUs - 2)");
    expect(workflowConcurrency(8)).toBe(6);
    expect(workflowConcurrency(64)).toBe(16);
  });
});

describe("rendering", () => {
  it("keeps the placeholder the live agent roster is substituted into", () => {
    expect(description).toContain("{{typeList}}");
  });

  it("leaves no unescaped template interpolation from the source literal", () => {
    // A bare `${...}` in the .ts literal would interpolate at module load and
    // reach the model as a value (or throw), not as the example text.
    expect(description).not.toContain("[object Object]");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal placeholder is the subject under test
    expect(description).toContain("${f.title}");
  });
});

/**
 * `workflowToolExposure`: the same reference, either in the tool description
 * (`inline`, the default) or behind a pointer at the bundled skill (`skill`,
 * several thousand tokens lighter per session). The sizes are pinned as floors
 * and ceilings, not exact strings: a reworded sentence is fine, silently
 * re-inlining the reference — which would undo the whole point of the setting —
 * is not.
 */
describe("workflowToolExposure picks where the reference lives", () => {
	const skillDescription = compactWorkflowToolDescription;

	it("defaults to the inline reference", () => {
		expect(workflowToolDescription(undefined)).toBe(workflowToolDescription("inline"));
		expect(workflowToolDescription("inline")).toContain(fullWorkflowToolDescription);
		expect(workflowToolDescription("inline")).toContain("Do not load the");
	});

	it("keeps the inline text large and the skill text small", () => {
		expect(fullWorkflowToolDescription.length).toBeGreaterThan(10_000);
		expect(skillDescription.length).toBeLessThan(4_000);
	});

	it("points at the shipped skill by absolute path", () => {
		expect(skillDescription).toContain(WORKFLOW_SKILL_PATH);
		expect(isAbsolute(WORKFLOW_SKILL_PATH)).toBe(true);
	});

	it("still carries the opt-in rule, the meta rules and the roster", () => {
		// The one thing a model cannot get from a file it has not opened: whether
		// it is allowed to call the tool at all.
		expect(skillDescription).toContain("ONLY call this tool when the user has explicitly opted");
		expect(skillDescription).toContain("PURE LITERAL");
		expect(skillDescription).toContain("{{typeList}}");
	});

	it("leaves the pointer out of the inline text", () => {
		expect(fullWorkflowToolDescription).not.toContain(WORKFLOW_SKILL_PATH);
	});
});

describe("the skill file it points at", () => {
	const body = readFileSync(WORKFLOW_SKILL_PATH, "utf8");

	it("exists, is not empty, and carries pi's frontmatter", () => {
		expect(existsSync(WORKFLOW_SKILL_PATH)).toBe(true);
		expect(body.startsWith("---\n")).toBe(true);
		const frontmatter = body.slice(4, body.indexOf("\n---\n", 4));
		expect(frontmatter).toContain("name: workflow-authoring");
		expect(frontmatter).toContain("description: ");
		// A stub would satisfy "exists"; the reference has to be worth loading.
		expect(body.length).toBeGreaterThan(5_000);
	});

	it("documents the globals this branch provides, and nothing it does not", () => {
		// `agentError` was ported from upstream, so the reference names it and
		// says how a portable script checks for it.
		expect(body).toContain("agentError");
		expect(body).toContain("typeof agentError");
		// No Ajv here: schemas are validated by this branch's own walker.
		expect(body).not.toContain("Ajv");
		// And no deferred exposure: qi 0.85 has no tool_search to load the tool with.
		expect(body).not.toContain("deferred");
	});

	it("documents the caps the runtime actually applies", () => {
		expect(body).toContain(`capped at ${WORKFLOW_AGENT_CAP}`);
		expect(body).toContain(`at most ${WORKFLOW_ITEM_CAP} items`);
		expect(body).toContain("min(16, available CPUs - 2)");
	});

	it("keeps every agent() option and global in both the inline text and the skill", () => {
		// The runnable reference lives twice: the inline tool description and the
		// shipped skill file. Parse the option list out of the worker itself so a
		// new option cannot land in the runtime while both copies stay silent.
		const block = WORKER_SOURCE.match(/const AGENT_OPTIONS = \[(.*?)\];/s)?.[1] ?? "";
		const options = [...block.matchAll(/"(\w+)"/g)].map(m => m[1]);
		expect(options.length).toBeGreaterThanOrEqual(10);
		for (const option of options) {
			expect(description, `agent() opts.${option} missing from the inline description`).toContain(
				option,
			);
			expect(body, `agent() opts.${option} missing from the skill`).toContain(option);
		}
		for (const global of [
			"parallel",
			"pipeline",
			"phase",
			"log",
			"agentError",
			"setTimeout",
			"clearTimeout",
			"budget",
			"args",
		]) {
			expect(body, `global ${global} missing from the skill`).toContain(global);
		}
	});
});

describe("an unknown stored exposure clamps to inline", () => {
	it("is dropped at load, so the default stays in force", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-wf-exposure-"));
		const previous = process.env.PI_CODING_AGENT_DIR;
		// The global file is read too, so it is redirected: otherwise a real
		// ~/.pi/agent/subagents.json could decide this test's outcome.
		process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-wf-exposure-global-"));
		try {
			mkdirSync(join(dir, ".pi"), { recursive: true });
			// `deferred` is upstream's third mode; this branch cannot honour it.
			writeFileSync(
				join(dir, ".pi", "subagents.json"),
				JSON.stringify({ workflowToolExposure: "deferred" }),
			);
			const loaded = loadSettings(dir);
			expect(loaded.workflowToolExposure).toBeUndefined();
			expect(workflowToolDescription(loaded.workflowToolExposure)).toBe(workflowToolDescription(undefined));
		} finally {
			process.env.PI_CODING_AGENT_DIR = previous;
			if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
