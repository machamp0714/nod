import { describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { runNod, tempDb, tempDir } from "./helpers";

describe("main.ts", () => {
  test("実行できるファイルで、先頭に bun の shebang がある", async () => {
    const main = join(import.meta.dir, "../src/main.ts");
    expect(statSync(main).mode & 0o111).not.toBe(0);
    expect((await Bun.file(main).text()).startsWith("#!/usr/bin/env bun\n")).toBe(true);
    const staged = Bun.spawnSync(["git", "ls-files", "-s", "src/main.ts"], { cwd: join(import.meta.dir, "..") });
    expect(staged.stdout.toString()).toStartWith("100755");
  });
});

test("公開された手引きは書き手共通の操作と確認方法を案内する", async () => {
  const guide = await runNod(["skills", "get", "nod"], { cwd: tempDir(), db: tempDb(), actor: "codex" });
  expect(guide.exitCode).toBe(0);
  expect(guide.stdout).not.toMatch(/FORBIDDEN_FOR_LLM|人だけが行える|LLM は読むだけ/);
  expect(guide.stdout).toMatch(/NOD_ACTOR.*OMPCODE=1.*CLAUDECODE=1.*CODEX_THREAD_ID.*me/);
  for (const command of [
    "nod issue send-instruction <id> <instructionId> --terminal <handle>",
    "nod sprint end <sprint> --input <file|->",
    "nod sprint record add <sprint> --input <file|->",
    "nod notification history",
  ]) expect(guide.stdout).toContain(command);
  expect(guide.stdout).toContain("CONFIRM_REQUIRED");
  expect(guide.stdout).toContain("NOT_INTERACTIVE");
  expect(guide.stdout).toContain("[y/N]");
});

test("手引きは needs-spec の Issue の仕様づくりを spec-planner へ引き渡し、nod:to-spec を勧めない", async () => {
  const guide = await runNod(["skills", "get", "nod"], { cwd: tempDir(), db: tempDb(), actor: "codex" });
  expect(guide.exitCode).toBe(0);
  const needsSpec = guide.stdout.split("\n").find((line) => line.startsWith("needs-spec があれば"));
  expect(needsSpec).toMatch(/実装を始めず.*Issue ID を添えて.*`spec-planner`/);
  expect(needsSpec).toMatch(/`spec-planner` を起動できない.*Issue ID を添えて mado に仕様づくりを依頼/);
  expect(needsSpec).toMatch(/仕様書の作成・添付.*確か.*まで.*外さない/);
  expect(needsSpec).toMatch(/`spec-planner` は仕様書の作成・添付を確かめてから `nod issue update <id> --remove-label needs-spec` で外す/);
  expect(needsSpec).not.toContain("未決事項");
  expect(guide.stdout).not.toContain("nod:to-spec");
});

test("手引きは消した4スキルと事前の to-plan を案内せず、needs-spec の無い Issue に事前の計画づくりを求めない", async () => {
  const guide = await runNod(["skills", "get", "nod"], { cwd: tempDir(), db: tempDb(), actor: "codex" });
  expect(guide.exitCode).toBe(0);
  for (const skill of ["nod:pm", "nod:to-plan", "nod:to-spec", "nod:wayfinder"]) expect(guide.stdout).not.toContain(skill);
  expect(guide.stdout).not.toContain("事前の to-plan");
  const withoutNeedsSpec = guide.stdout.split("\n").find((line) => line.startsWith("needs-spec がなく"));
  expect(withoutNeedsSpec).toMatch(/事前の計画づくり.*必須にしない/);
});

test("手引きは消した implement・code-review を案内せず、再試行と Spec の照合を issue-implementer の決まりとして伝える", async () => {
  const guide = await runNod(["skills", "get", "nod"], { cwd: tempDir(), db: tempDb(), actor: "codex" });
  expect(guide.exitCode).toBe(0);
  for (const skill of ["nod:implement", "nod:code-review"]) expect(guide.stdout).not.toContain(skill);
  const lines = guide.stdout.split("\n");
  const retry = lines.find((line) => line.includes("`nod issue assess <id>`"));
  expect(retry).toMatch(/^実装を始める agent（今は OMP の `issue-implementer`）は、Workspace の判定が有効で、初回判定が `pending` か `failed` で、`suspended` でも `recordOnly` でもないときだけ、start より先に `nod issue assess <id>` で同じ Issue の判定を1回だけ再試行し、再確認しても解消しなければ.*止める/);
  const specCheck = lines.find((line) => line.includes("`spec-conformance-reviewer`"));
  expect(specCheck).toMatch(/`issue-implementer` が `spec-conformance-reviewer` に委ねる照合は、仕様書が無ければ Issue 本文と計画で照合する/);
  expect(lines.filter((line) => line.includes("/interrogate") && line.includes("Spec"))).toEqual([]);
});

test("手引きは PM を案内せず、計画にない追加の Issue が Sprint 実行の対象にならないことを伝える", async () => {
  const guide = await runNod(["skills", "get", "nod"], { cwd: tempDir(), db: tempDb(), actor: "codex" });
  expect(guide.exitCode).toBe(0);
  expect(guide.stdout).not.toContain("PM は Orca");
  expect(guide.stdout).not.toContain("PM の監督");
  const sprintAdd = guide.stdout.split("\n").find((line) => line.startsWith("- `nod sprint add <sprint> <issue>`"));
  expect(sprintAdd).toMatch(/計画にない追加の Issue は Sprint 実行（[^）]*）の対象にならない/);
});

test("手引きの起票の節は、仕様の要否の指定の書き方と、指定すると jev を呼ばず省くと Workspace の設定どおりになることを伝える", async () => {
  const guide = await runNod(["skills", "get", "nod"], { cwd: tempDir(), db: tempDb(), actor: "codex" });
  expect(guide.exitCode).toBe(0);
  const section = guide.stdout.slice(guide.stdout.indexOf("## 起票"));
  for (const option of ["--needs-spec", "--no-needs-spec", "--spec-reason"]) expect(section).toContain(option);
  expect(section).toMatch(/決められるなら.*--needs-spec.*--no-needs-spec.*で指定する/);
  expect(section).toMatch(/指定すると.*jev を呼ばず/);
  expect(section).toMatch(/省くと今までどおり Workspace の設定に従い/);
  expect(section).toContain('[--needs-spec | --no-needs-spec] [--spec-reason "<理由>"]');
  expect(section).toContain('`-l needs-spec --spec-reason "<理由>"` は理由付きの「要る」になる');
});
