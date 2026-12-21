# Compatibility with qi

This branch is pinned to a pi API line, not to a feature set. Everything below exists so
that pinning survives backport traffic.

## What this branch is

`qi-0.19.0` is upstream **pi-subagents 0.19.0**, unchanged in scope. It is pinned there
because our host is `qi` — a hard fork of the pi coding agent built on the **pi 0.85 API**
(fork baseline `0.85.0-b1`, shipped as `0.87.4`).

Upstream **0.20.0** moved its `peerDependencies` floor to `>=1.1.0` and rebuilt parts of the
extension on mechanisms that only exist past 0.85. Nothing newer runs on qi. Fixes are
therefore cherry-picked onto this branch one at a time, and this document plus
`test/qi-compat.test.ts` are the filter that keeps a pick from silently importing a 1.x
mechanism.

Fork publication: `bramburn/qi-subagents` (npm package **`qi-subagents`**), release branch `qi-0.19.0`.

## How qi resolves our imports

qi's extension loader aliases the upstream specifiers to its own bundles
(`packages/coding-agent/src/core/extensions/loader.ts`, `VIRTUAL_MODULES`):

| Import specifier | qi bundle |
| --- | --- |
| `@earendil-works/pi-coding-agent` | `packages/coding-agent/dist/index.d.ts` |
| `@earendil-works/pi-tui` | `packages/tui/dist/index.d.ts` |
| `@earendil-works/pi-ai` | `packages/ai/dist/compat.d.ts` |
| `@earendil-works/pi-agent-core` | `packages/agent/dist/index.d.ts` |

Two consequences:

- **`peerDependencies` ranges are advisory on qi.** The alias resolves whatever the range
  says, so a 1.x-only import still loads — as `undefined`, or as an argument in the wrong
  position. A green typecheck against `node_modules` is not evidence of compatibility.
- **Keep the `@earendil-works/pi-*` specifiers.** Never rename them to qi's own package
  names (`@bramburn/*`, `@mariozechner/*`): the alias table only knows the four names above,
  and anything else works on qi and breaks every other host.

## What upgraded upstream and broke

0.20.0 raised the floor from `>=0.84.0` to `>=1.1.0` because three host mechanisms changed
underneath it. Each one fails quietly on 0.85 rather than loudly:

- **`SessionManager.inMemory` gained a third parameter.** qi:
  `inMemory(cwd: string, options?: ...)`. Upstream 0.20+: `inMemory(cwd, undefined, entries)`
  to replay a transcript. On qi the third argument is dropped and the second — `undefined` —
  lands in `options`, so the session boots against the wrong history.
- **`AgentState.systemPrompt` became a read-only getter** in pi 0.86. qi still exposes it as
  a writable field; upstream had to stop assigning it. Code written for 1.x that assigns it
  is a no-op here, and code that *reads* it expects a different lifecycle.
- **The transcript carries the system prompt and history** in pi 1.x sessions. qi does not
  have that model, so upstream's "rebuild the child from its transcript" paths have no
  equivalent state to rebuild from.

Evidence, for a reviewer reading the 0.20.0 diff: `inMemory(cwd, undefined, entries)` call
sites, removed `state.systemPrompt = ...` assignments, and the `SessionManager`/transcript
plumbing in the child-session code.

## Blocked on 0.85

- **`tool_search` and tool `exposure`.** qi 0.85 has no `tool_search` tool and
  `ToolDefinition` has no `exposure` field, so `workflowToolExposure: "deferred"` cannot be
  ported. The option would typecheck nowhere and do nothing at runtime.
- **Ajv-strict JSON Schema validation.** Ajv itself is portable — it is not using a pi API —
  but strict mode rejects the schemas we feed it, so adopting it is a separate decision with
  its own migration, not something that arrives inside a backport.

`test/qi-compat.test.ts` names each of these as a blocked shape so the failure message says
why, not just where.

One upstream assumption does hold: qi 0.85's manifest reader understands `pi.skills`
(`packages/coding-agent/src/core/pi-manifest.ts`), so the bundled `workflow-authoring` skill
is listed on qi. `deferred` exposure is still impossible — 0.85 has no `tool_search` and no
`exposure` field on `ToolDefinition` — so the tool always carries its own text rather than
being loaded on demand.

## Upgrade checklist

For any upstream pick, before it lands on `qi-0.19.0`:

1. **Does it use a 1.x mechanism?** Check the diff for three-argument `inMemory`, writes to
   `systemPrompt`, transcript-driven session rebuilds, `tool_search`, `exposure`, and any
   `peerDependencies` change.
2. **Does every symbol exist in `qi-compat/pi-api.json`?** `npm run test:compat` answers this
   for `src/`. A symbol that is missing there is missing on qi.
3. **Does `npm run test:compat` pass?** It must, and a broken glob cannot fake it — the test
   asserts a non-trivial number of imports was actually checked.
4. **Does the full suite pass at the 0.84 floor?** `npx vitest run` on the default install,
   and again with the three `@earendil-works/*` packages installed at `0.84.0`, which is what
   CI's `compat-floor-pi` job does.

If a pick genuinely needs a 1.x mechanism, it does not come to this branch. That is what the
pin is for.

## Regenerating the snapshot

```sh
node scripts/qi-api-snapshot.mjs C:/dev/qi > qi-compat/pi-api.json
# or, equivalently (the checkout path is the script's only argument):
npm run compat:snapshot -- C:/dev/qi > qi-compat/pi-api.json
```

The script walks the `.d.ts` entry behind each alias and collects every exported name,
following `export * from "./x"` barrels, so the snapshot matches the runtime namespace.

The snapshot records a **point in time** of qi's API: `forkBaseline` and `qiVersion` are
stamped into the file. Regenerate it when qi moves, and review the diff — a vanished symbol
is a breaking change for this branch, and an added one is newly available. Never hand-edit
it.

## Releasing

Publishing runs from GitHub Actions (`.github/workflows/publish.yml`) via npm **Trusted
Publishing** (OIDC), with no npm token stored in the repository. The npm package
`qi-subagents` has one trusted publisher registered: GitHub Actions, repository
`bramburn/qi-subagents`, workflow file `publish.yml`.

1. Bump `version` in `package.json`/`package-lock.json` and add the `CHANGELOG.md` entry.
2. Commit and push to `qi-0.19.0` and merge into `master` (both carry the same tree).
3. Publish a GitHub release tagged `v<version>` on that commit:
   `gh release create vX.Y.Z --target master --title vX.Y.Z --notes "..."`.
4. The workflow checks the tag matches `package.json`, runs `prepublishOnly` (lint,
   typecheck, `test:compat`, build), then publishes with provenance.

npm holds new versions for a short automated review after upload: until it finishes,
`npm view qi-subagents@X.Y.Z` returns 404 (and a brand-new package only shows the public
`0.0.0-stage` placeholder). Re-publishing the same version returns `E409`; wait and
re-read the registry instead.
