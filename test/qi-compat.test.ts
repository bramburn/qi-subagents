// qi is a hard fork of the pi coding agent, built on the 0.85 API (fork baseline
// 0.85.0-b1, shipped as 0.87.4). This branch is pi-subagents 0.19.0 for exactly
// that reason: 0.20.0 raised its peer floor to pi >= 1.1.0 and rebuilt parts of
// the extension on 1.x mechanisms qi does not implement.
//
// Backport traffic onto this branch is therefore a filtering job, and a filtered
// backport fails in the worst possible way when the filter is wrong: qi's loader
// aliases `@earendil-works/pi-*` to its own bundles regardless of what a package
// declares, so a 1.x-only import still RESOLVES — it just yields undefined at the
// call site, or silently drops an argument. A green typecheck proves nothing here.
//
// This file is that filter, made static: src/ is checked against the checked-in
// snapshot of qi's extension-facing API (qi-compat/pi-api.json), so no qi checkout
// and no network are needed. Regenerate the snapshot with `npm run compat:snapshot`.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SRC_DIR = join(ROOT, "src");

// The four specifiers qi's extension loader aliases to its own bundles
// (packages/coding-agent/src/core/extensions/loader.ts, VIRTUAL_MODULES). An import
// from any other @earendil-works subpath is not aliased and is drift.
const ALIASED_SPECIFIERS = [
	"@earendil-works/pi-agent-core",
	"@earendil-works/pi-ai",
	"@earendil-works/pi-coding-agent",
	"@earendil-works/pi-tui",
];

// The peer range that encodes 0.85 compatibility. 0.20.0 upstream moved it to
// >=1.1.0, which is the single change that silently unbinds this branch from qi.
const PEER_SPECIFIERS = ["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "@earendil-works/pi-tui"];
const EXPECTED_PEER_RANGE = ">=0.84.0";

interface SourceFile {
	path: string;
	source: string;
}

interface ParsedImport {
	file: string;
	specifier: string;
	// Local binding names, i.e. what the rest of the file actually calls them.
	locals: string[];
}

interface ApiSnapshot {
	forkBaseline: string;
	qiVersion: string;
	modules: Record<string, string[]>;
}

// ---------------------------------------------------------------- source access

function readSources(dir: string, found: SourceFile[] = []): SourceFile[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) readSources(path, found);
		else if (entry.name.endsWith(".ts")) found.push({ path, source: readFileSync(path, "utf8") });
	}
	return found;
}

const IMPORT_RE = /^[ \t]*import\s+(type\s+)?([^;]*?)\bfrom\s*["']([^"']+)["']/gm;
const SIDE_EFFECT_IMPORT_RE = /^[ \t]*import\s*["']([^"']+)["']/gm;

function parseImports(file: SourceFile): ParsedImport[] {
	const statements: ParsedImport[] = [];
	for (const match of file.source.matchAll(IMPORT_RE)) {
		statements.push({ file: file.path, specifier: match[3], locals: localBindings(match[2]) });
	}
	for (const match of file.source.matchAll(SIDE_EFFECT_IMPORT_RE)) {
		statements.push({ file: file.path, specifier: match[1], locals: [] });
	}
	return statements;
}

// `{ type A, B as C }` -> ["A", "C"]; `Foo, { B }` -> ["Foo", "B"]; `* as ns` -> ["ns"].
function localBindings(clause: string): string[] {
	let rest = clause;
	const names: string[] = [];
	const open = rest.indexOf("{");
	if (open !== -1) {
		const close = rest.lastIndexOf("}");
		for (const part of rest.slice(open + 1, close).split(",")) {
			const cleaned = part.trim().replace(/^type\s+/, "");
			if (!cleaned) continue;
			const alias = cleaned.split(/\s+as\s+/);
			names.push((alias[1] ?? alias[0]).trim());
		}
		rest = rest.slice(0, open);
	}
	for (const part of rest.split(",")) {
		const cleaned = part.trim().replace(/^\*\s*as\s+/, "");
		if (cleaned) names.push(cleaned);
	}
	return names;
}

// Read once at module load: every test below is a pure function of these three.
const SNAPSHOT = JSON.parse(readFileSync(join(ROOT, "qi-compat", "pi-api.json"), "utf8")) as ApiSnapshot;
const FILES = readSources(SRC_DIR);
const IMPORTS = FILES.flatMap(parseImports);
const PI_IMPORTS = IMPORTS.filter((statement) => statement.specifier.startsWith("@earendil-works/"));

function describeImports(statements: ParsedImport[]): string[] {
	return statements.map(
		(statement) => `${relative(ROOT, statement.file).replace(/\\/g, "/")} imports ${statement.specifier}`,
	);
}

function where(file: SourceFile, offset: number, snippet: string): string {
	const line = file.source.slice(0, offset).split("\n").length;
	return `${relative(ROOT, file.path).replace(/\\/g, "/")}:${line} ${snippet}`;
}

// --------------------------------------------------------------- code-vs-comments

// Comment bodies are replaced by spaces (newlines kept) so offsets and line numbers
// still line up with the raw file. That way a comment explaining a blocked API is not
// itself reported as a use of it.
function stripComments(source: string): string {
	let out = "";
	let i = 0;
	while (i < source.length) {
		const ch = source[i];
		const next = source[i + 1];
		if (ch === "/" && next === "/") {
			const end = source.indexOf("\n", i);
			const stop = end === -1 ? source.length : end;
			out += " ".repeat(stop - i);
			i = stop;
			continue;
		}
		if (ch === "/" && next === "*") {
			const end = source.indexOf("*/", i);
			const stop = end === -1 ? source.length : end + 2;
			out += source.slice(i, stop).replace(/[^\n]/g, " ");
			i = stop;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			const end = skipQuoted(source, i);
			out += source.slice(i, end);
			i = end;
			continue;
		}
		out += ch;
		i += 1;
	}
	return out;
}

function skipQuoted(source: string, start: number): number {
	const quote = source[start];
	let i = start + 1;
	while (i < source.length) {
		const ch = source[i];
		if (ch === "\\") {
			i += 2;
			continue;
		}
		if (ch === quote) return i + 1;
		if (quote === "`" && ch === "$" && source[i + 1] === "{") {
			i = skipBraced(source, i + 1);
			continue;
		}
		i += 1;
	}
	return source.length;
}

function skipBraced(source: string, openBrace: number): number {
	let depth = 0;
	let i = openBrace;
	while (i < source.length) {
		const ch = source[i];
		if (ch === '"' || ch === "'" || ch === "`") {
			i = skipQuoted(source, i);
			continue;
		}
		if (ch === "{") depth += 1;
		else if (ch === "}") {
			depth -= 1;
			if (depth === 0) return i + 1;
		}
		i += 1;
	}
	return source.length;
}

// --------------------------------------------------------------- argument splitting

// Arguments of the call whose opening paren is at `openParen`, split on top-level
// commas only. A naive split(",") breaks on `inMemory(ctx.cwd)`-style arguments that
// carry their own parentheses, which is exactly the shape being counted.
function splitArguments(source: string, openParen: number): string[] {
	const args: string[] = [];
	let current = "";
	let depth = 0;
	let i = openParen;
	while (i < source.length) {
		const ch = source[i];
		if (ch === "/" && source[i + 1] === "/") {
			const end = source.indexOf("\n", i);
			i = end === -1 ? source.length : end;
			continue;
		}
		if (ch === "/" && source[i + 1] === "*") {
			const end = source.indexOf("*/", i);
			i = end === -1 ? source.length : end + 2;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			const end = skipQuoted(source, i);
			if (depth >= 1) current += source.slice(i, end);
			i = end;
			continue;
		}
		if (ch === "(" || ch === "[" || ch === "{") {
			depth += 1;
			if (depth > 1) current += ch;
			i += 1;
			continue;
		}
		if (ch === ")" || ch === "]" || ch === "}") {
			depth -= 1;
			if (depth === 0) {
				args.push(current);
				return args.map((arg) => arg.trim()).filter((arg) => arg.length > 0);
			}
			current += ch;
			i += 1;
			continue;
		}
		if (ch === "," && depth === 1) {
			args.push(current);
			current = "";
			i += 1;
			continue;
		}
		current += ch;
		i += 1;
	}
	args.push(current);
	return args.map((arg) => arg.trim()).filter((arg) => arg.length > 0);
}

// ------------------------------------------------------------------- blocked shapes

interface BlockedShape {
	name: string;
	// Why it cannot land on this branch, quoted verbatim into the failure message.
	reason: string;
	scan: () => string[];
}

function scanInMemoryArity(): string[] {
	const failures: string[] = [];
	for (const file of FILES) {
		const code = stripComments(file.source);
		const call = /SessionManager\s*\.\s*inMemory\s*\(/g;
		for (const match of code.matchAll(call)) {
			const openParen = (match.index ?? 0) + match[0].length - 1;
			const args = splitArguments(code, openParen);
			if (args.length <= 1) continue;
			failures.push(where(file, match.index ?? 0, `${match[0]}${args.join(", ")}) takes ${args.length} arguments`));
		}
	}
	return failures;
}

function scanToken(token: RegExp, what: string): string[] {
	const failures: string[] = [];
	for (const file of FILES) {
		const code = stripComments(file.source);
		for (const match of code.matchAll(token)) {
			failures.push(where(file, match.index ?? 0, `${what}: ${match[0].trim()}`));
		}
	}
	return failures;
}

const BLOCKED_SHAPES: BlockedShape[] = [
	{
		name: "SessionManager.inMemory() is called with at most one argument",
		reason:
			"qi's inMemory(cwd, options?) takes two arguments; upstream 0.20+ calls it with three " +
			"(inMemory(cwd, undefined, entries)) after pi 1.x added a transcript replay parameter. " +
			"On qi the second argument silently becomes the options object, so the session boots " +
			"against the wrong history instead of failing.",
		scan: scanInMemoryArity,
	},
	{
		name: "no tool_search / deferred tool exposure",
		reason:
			"qi 0.85 has no tool_search tool and ToolDefinition has no `exposure` field, so upstream's " +
			'workflowToolExposure: "deferred" cannot be ported — the option typechecks nowhere and does ' +
			"nothing at runtime.",
		scan: () => [
			...scanToken(/\btool_search\b/g, "tool_search"),
			...scanToken(/\bexposure\s*:/g, "exposure field"),
		],
	},
	{
		name: "no ajv imports",
		reason:
			"Ajv-strict validates JSON Schema against qi-hosted tools whose schemas are not strict-clean, " +
			"so adopting it is a separate decision with its own migration; it must not arrive as a " +
			"side-effect of a backport.",
		scan: () => describeImports(IMPORTS.filter((statement) => /^ajv(\/|-|$)/.test(statement.specifier))),
	},
];

// ------------------------------------------------------------------------- the guard

describe("qi compatibility guard", () => {
	it("scans the whole of src/", () => {
		// A broken walk would satisfy every assertion below by checking nothing.
		expect(FILES.length).toBeGreaterThan(30);
		expect(PI_IMPORTS.length).toBeGreaterThan(15);
	});

	it("only imports the four specifiers qi aliases", () => {
		expect(Object.keys(SNAPSHOT.modules).sort()).toEqual(ALIASED_SPECIFIERS);

		const unknown = PI_IMPORTS.filter((statement) => !SNAPSHOT.modules[statement.specifier]);
		expect(describeImports(unknown)).toEqual([]);
	});

	it("does not drift to the fork-published package names", () => {
		// qi aliases `@earendil-works/pi-*` regardless of what a package.json declares.
		// Importing the fork's own names works on qi and breaks every other host, so it
		// is a one-way door: keep the specifiers the alias table knows.
		const drifted = IMPORTS.filter(
			(statement) => statement.specifier.startsWith("@bramburn/") || statement.specifier.startsWith("@mariozechner/"),
		);
		expect(describeImports(drifted)).toEqual([]);
	});

	it("imports only symbols qi actually exports", () => {
		const missing: string[] = [];
		for (const statement of PI_IMPORTS) {
			const exported = SNAPSHOT.modules[statement.specifier] ?? [];
			for (const local of statement.locals) {
				if (exported.includes(local)) continue;
				missing.push(
					`${relative(ROOT, statement.file).replace(/\\/g, "/")} imports ${local} from ${statement.specifier}, ` +
						`which qi ${SNAPSHOT.qiVersion} (baseline ${SNAPSHOT.forkBaseline}) does not export`,
				);
			}
		}
		expect(missing).toEqual([]);
	});

	it("keeps the peer dependency floor on the 0.85-compatible range", () => {
		const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
			peerDependencies?: Record<string, string>;
		};
		const peers = pkg.peerDependencies ?? {};
		for (const specifier of PEER_SPECIFIERS) {
			// Upstream 0.20.0 moved these to >=1.1.0. Declaring 1.x here would tell npm
			// and every reader that this branch wants an API qi does not provide.
			expect(peers[specifier], `${specifier} must stay at ${EXPECTED_PEER_RANGE}`).toBe(EXPECTED_PEER_RANGE);
		}
	});

	for (const shape of BLOCKED_SHAPES) {
		it(shape.name, () => {
			const failures = shape.scan();
			// The reason goes into the message so a red build explains itself.
			expect(failures, shape.reason).toEqual([]);
		});
	}
});
