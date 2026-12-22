---
name: setup-pstack
description: "Read-only guidance for choosing pstack seats with .pstack/config.md and checking their OMP model routes."
---

# Setup pstack

Do not create, edit, or write files or settings, including symlinks and OMP's `modelRoles`. Do not ask for a reasoning budget or set one.

## Answer format

Even when the user asks about only one role, answer with all three sections below. You may put the requested configuration change first, but the answer is incomplete if it leaves out any of these:

1. **Supported lines:** Show all four line names with their syntax and counts. Explain that their entries are OMP `modelRoles` keys, not model strings.
2. **Where the file is read:** Give the lookup order and warn that changing a shared target affects every project with a symlink to it.
3. **How to verify:** Explain when to use `status` and when to use `pstack_check_routes`.

## What to put in `.pstack/config.md`

Write one comma-separated line per role you want to override. These are example keys, not settings to install:

```text
interrogate reviewers: interrogate-fable, interrogate-opus, interrogate-astra
arena runners: plan, task, plan
arena cross-judge pool: review-spec, plan
swarm workers: task
```

| Line | Keys and seats |
| --- | --- |
| `interrogate reviewers` | At least one key. Run one reviewer per entry in order. In `issue-implementer`, the last seat handles a diff re-review when requirements have not changed. |
| `arena runners` | At least two keys. Run one candidate per entry; `eval` runs the same seats once per condition. |
| `arena cross-judge pool` | At least one key, in preference order, for one judge. Choose the first key known to be from a different maker than the parent. Skip judging if no key qualifies; if the parent's model or maker is unknown, use the first key and report that the maker check did not run. |
| `swarm workers` | Exactly one key for all workers. The partition of the work still determines how many workers run. |

Repeating a key creates separate seats in a panel. For example, the two `plan` entries in `arena runners` start independent candidates on the same route.

Use only keys defined in OMP's `modelRoles` for this project. The four-line example shows the syntax even when the project uses fewer lines; when suggesting a specific change, use keys available to that project. Set each key's value in OMP's settings (normally `~/.omp/agent/config.yml`, or Roles in `/model`) to one concrete `provider/model:effort` with a supported effort. Put only the key in `.pstack/config.md`, never the model string.

An omitted line keeps that role's existing behavior. Without an `interrogate reviewers` line, the three dedicated roles are `interrogate-fable`, `interrogate-opus`, and `interrogate-astra`, with InterrogateAstra handling a diff re-review. Arena and swarm use their normal OMP routes for omitted lines. Ordinary `poteto-agent` calls still use the `task` role.

Lines starting with `#`, including `# budget`, are comments and do not change effort. Work-type lines (`feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb`, `judgment and prose`) are not supported here. Remove unrecognized lines or comment them out. There is no global fallback file, and `$PSTACK_CONFIG` is not read.

## Where pstack looks

The OMP session's working directory determines the lookup, even when the subject of the work is in another repository.

1. In Git, look for `.pstack/config.md` at the current worktree root, even when the session starts in a subdirectory.
2. Only if it is missing in a linked worktree, look at the main checkout's root.
3. Outside Git, look directly in the session's working directory.

Use the first file found and do not merge lines from different files. Follow symlinks: editing a shared target changes the routing configuration for every project that points to it. If a path exists but cannot be read (for example, a broken symlink), report the problem instead of falling back. If no file exists, keep the existing defaults.

## How to verify

- From the project directory, run `bun "<path-to-nod>/scripts/pstack-omp/cli.ts" status`. It shows the chosen path, role lines, and global `modelRoles` values and checks their form. It does not resolve models or check their supported effort.
- In the project's OMP session, call `pstack_check_routes` with `{}` if the tool is listed. Use its config path, seats, and problems to explain which routes resolve and whether the models support the configured effort. If the tool is missing, tell the user to check that `extensions` includes nod's `omp/content` and to start a new OMP session. Do not start subagents to verify setup.
