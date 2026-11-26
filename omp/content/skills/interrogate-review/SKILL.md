---
name: interrogate-review
description: "Not yet adopted: acceptance evaluation pending; nod:code-review stays the review in use. Starts one nod code review of a branch or PR with /interrogate and three pinned adversaries (Claude Fable 5.2, Claude Opus 5.5, GPT-6.2 Astra) in a separate omp process. Use only when the user explicitly asks for interrogate-review or an interrogate review."
---

# Interrogate review (not yet adopted)

Not yet adopted: the acceptance evaluation is pending, and `nod:code-review` stays the review in use. Say so when you report the result.

This skill only starts and waits for the launcher. The review itself runs in a separate `omp` process that the launcher starts. Do not review the change yourself, do not run `/skill:interrogate` here, and do not edit the files the run writes.

## 1. Find the launcher

The `read` result of this skill starts with `[Skill file: <path>]`. That path ends in `omp/content/skills/interrogate-review/SKILL.md` inside the nod repository. Strip that suffix to get the nod repository, and use `<nod repository>/scripts/interrogate-review/cli.ts` as the launcher. Run it with `bun`.

## 2. Build the command

```sh
bun <launcher> start --repo <target repository> [--base <ref>] [--head <ref>] [--pr <number>] [--issue <id>] [--request-file <file>] [--verify-skill <dir>]
```

- `--repo`: the repository the user wants reviewed. Default: the git repository of your working directory.
- `--base`: the base branch. Default: the PR's base when `--pr` is given, otherwise the repository's default branch.
- `--head`: the commit to review. Default: the repository's `HEAD`. Uncommitted changes are not reviewed; commit them first if the user wants them reviewed.
- `--pr`: the PR number, when the user names one. The launcher reads its description as input for the intent.
- `--issue`: the nod Issue ID, when the user names one.
- `--request-file`: write the user's request, in their words, to a file outside the target repository and pass it. The parent uses it for the intent.
- `--verify-skill`: only when the user names a verification skill directory to use instead of the one the target repository has.

## 3. Run it and wait

A review takes up to an hour or more. Start the command as a background job without a time limit (in OMP: `bash` with `async: true` and `timeout: 0`), and wait for its result. Do not poll the run directory, and do not start a second review of the same target while one runs.

## 4. Report

When the launcher ends, read its standard output. It prints the run directory and the paths of the report, the findings list, and the run record (`run.json`). Read the report and give the user:

- that this review is not yet adopted (acceptance evaluation pending),
- the status line, the seat model check (any `unusable` seat), the verified findings with their commands, and the Unverified section, in short,
- the Guardrails section, kept in its two parts: the operations the harness blocked in the review process, and the operations it did not block, which only the rules and each seat's own directories kept from happening. Never describe the second part as blocked or impossible,
- the paths of the report, the findings list, and the run record.

When the launcher exits with 1, relay its reason and the paths it printed. Do not retry on another model, and do not rerun the review unless the user asks.

## 5. When the review stopped

When the output says the review stopped (止まりました), a seat could not be used, and the launcher did not switch to another model. Give the user each unusable seat, its reason, the expected recovery time (or that it is unknown, and why), the seats whose results were kept, and the resume command it printed. Then wait for the user to choose. Do not choose for them.

- Resume as is, after the seat recovers: run the printed command, `bun <launcher> resume <run directory>`, the same way as `start` (background job, no time limit). When the target commit, the harness version, and the inputs are unchanged, the kept results are reused and only the missing seats run; otherwise all three seats run again.
- Continue on a substitute model, or with the remaining two seats: only when the user explicitly chooses it. Add `--substitute <seat>=<provider/model>[:<effort>]` or `--without <seat>`, with `--approved-by <the user's name>` and `--reason <the user's reason, in their words>`. That run is outside the acceptance-evaluated configuration; say so when you report it.
