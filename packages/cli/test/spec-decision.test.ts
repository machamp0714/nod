import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as core from "@nod/core";
import { prepareSprint, acceptPreparedSprint, sprintTestClock } from "../../core/test/fixtures/sprint-start";
import { makeRepo, registerRepo, runNod, tempDb } from "./helpers";

function setup() {
  const db = tempDb(), cwd = makeRepo();
  registerRepo(db, cwd, "API");
  const opts = { cwd, db, env: { TYPESAFE_API_KEY: "" } };
  return { cwd, db, run: (args: string[], actor?: string) => runNod(args, { ...opts, ...(actor ? { actor } : {}) }) };
}

test("起票時に要らないと指定すると、有効な Workspace でも jev を呼ばずに記録し、着手できる", async () => {
  const { run } = setup();
  await run(["workspace", "spec-assessment", "set", "on"]);
  const created = await run(["issue", "create", "要らない", "--requested", "--no-needs-spec", "--spec-reason", "手順書を1か所直すだけ", "--json"], "mado");
  expect(created.exitCode).toBe(0);
  expect(created.json).toMatchObject({ specAssessment: null, specDecision: { needsSpec: false, reason: "手順書を1か所直すだけ", actor: "mado" } });
  expect(created.json.labels).not.toContain("needs-spec");
  expect(created.json.specDecision.decidedAt).toBe(created.json.createdAt);
  expect((await run(["issue", "show", created.json.id, "--json"])).json.specDecision).toEqual(created.json.specDecision);
  expect((await run(["issue", "next", "--json"], "codex")).json).toMatchObject({ id: created.json.id, status: "in_progress" });

  const unspecified = await run(["issue", "create", "指定なし", "--requested", "--json"]);
  expect(unspecified.json).toMatchObject({ specDecision: null, specAssessment: { status: "failed", failureKind: "missing_key" } });
  expect((await run(["issue", "start", unspecified.json.id])).exitCode).not.toBe(0);
});

test("要ると指定する3つの書き方は、どれも needs-spec を付けて理由ごと記録し、jev を呼ばない", async () => {
  const { cwd, run } = setup();
  await run(["workspace", "spec-assessment", "set", "on"]);
  writeFileSync(join(cwd, "template.md"), "## 目的");
  expect((await run(["template", "add", "雛形", "--from", join(cwd, "template.md")])).exitCode).toBe(0);
  const flag = await run(["issue", "create", "A", "--needs-spec", "--json"]);
  const label = await run(["issue", "create", "B", "-l", "needs-spec", "--spec-reason", "設計の論点がある", "--json"]);
  const template = await run(["issue", "create", "C", "--template", "雛形", "--needs-spec", "--json"]);
  for (const r of [flag, label, template]) {
    expect(r.exitCode).toBe(0);
    expect(r.json.labels).toContain("needs-spec");
    expect(r.json.specAssessment).toBeNull();
    expect(r.json.specDecision.needsSpec).toBe(true);
  }
  expect(flag.json.specDecision.reason).toBeNull();
  expect(label.json.specDecision.reason).toBe("設計の論点がある");
  expect(template.json.description).toBe("## 目的");
});

test("食い違う指定と理由だけの指定は、起票せずにエラーになる", async () => {
  const { run } = setup();
  for (const args of [
    ["--no-needs-spec", "-l", "needs-spec"],
    ["--needs-spec", "--no-needs-spec"],
    ["--no-needs-spec", "--needs-spec"],
    ["--spec-reason", "理由"],
  ]) {
    const r = await run(["issue", "create", "食い違い", ...args, "--json"]);
    expect(r.exitCode).not.toBe(0);
    expect(r.json.error.code).toBe("INVALID_ARGS");
  }
  expect((await run(["issue", "list", "--json"])).json).toEqual([]);
});

test("改行を含むラベルも、読み出しと同じく改行で分けて needs-spec の指定として扱う", async () => {
  const { run } = setup();
  const conflict = await run(["issue", "create", "食い違い", "--no-needs-spec", "-l", "bug\nneeds-spec", "--json"]);
  expect(conflict.exitCode).not.toBe(0);
  expect(conflict.json.error.code).toBe("INVALID_ARGS");
  expect((await run(["issue", "list", "--json"])).json).toEqual([]);
  const needed = await run(["issue", "create", "要る", "-l", "bug\nneeds-spec", "--json"]);
  expect(needed.exitCode).toBe(0);
  expect(needed.json.labels).toEqual(["bug", "needs-spec"]);
  expect(needed.json.specDecision).toMatchObject({ needsSpec: true, reason: null });
});

test("自動判定が無効の Workspace でも指定を記録してラベルに反映し、無効中の assess は今までどおり拒む", async () => {
  const { run } = setup();
  const no = await run(["issue", "create", "無効で要らない", "--no-needs-spec", "--json"]);
  const yes = await run(["issue", "create", "無効で要る", "--needs-spec", "--json"]);
  expect(no.json).toMatchObject({ specAssessment: null, specDecision: { needsSpec: false, reason: null } });
  expect(no.json.labels).not.toContain("needs-spec");
  expect(yes.json.specDecision.needsSpec).toBe(true);
  expect(yes.json.labels).toContain("needs-spec");
  const assess = await run(["issue", "assess", no.json.id, "--json"]);
  expect(assess.exitCode).not.toBe(0);
  expect(assess.json.error).toMatchObject({ code: "INVALID_ARGS", message: "Workspace の自動仕様判定は無効です" });
});

test("CLI のテキストと Activity の起票の行に要否だけが出て、指定なしの起票の行は変わらない", async () => {
  const { run } = setup();
  const created = await run(["issue", "create", "テキスト確認", "--requested", "--no-needs-spec", "--spec-reason", "自明"], "mado");
  expect(created.exitCode).toBe(0);
  expect(created.stdout).toContain("起票時の仕様要否: 要らない（理由: 自明）  書き手: mado");
  const shown = await run(["issue", "show", "API-1"]);
  expect(shown.stdout).toContain("起票時の仕様要否: 要らない（理由: 自明）");
  expect(shown.stdout).toContain("仕様判定: jev の判定は実行していません");
  const createdLine = shown.stdout.split("\n").find(l => l.includes("起票した"))!;
  expect(createdLine).toContain("mado が me の依頼で起票した（仕様: 要らない）");
  expect(createdLine).not.toContain("自明");
  const json = await run(["issue", "show", "API-1", "--json"]);
  const event = json.json.activity.find((a: { type?: string }) => a.type === "created");
  expect(event.data).toEqual({ status: "todo", requested_by: "me", needs_spec: false });

  // 理由に改行や制御文字があっても、起票時の仕様要否は1行で出る
  const multiline = await run(["issue", "create", "複数行", "--no-needs-spec", "--spec-reason", "一行目\n二行目\u001b[31m"], "mado");
  expect(multiline.stdout).toContain("起票時の仕様要否: 要らない（理由: 一行目 二行目\ufffd[31m）  書き手: mado");
  const multilineShow = await run(["issue", "show", "API-2"]);
  expect(multilineShow.stdout).toContain("起票時の仕様要否: 要らない（理由: 一行目 二行目\ufffd[31m）  書き手: mado");
  expect((await run(["issue", "show", "API-2", "--json"])).json.specDecision.reason).toBe("一行目\n二行目\u001b[31m");
  // 書き手の改行も同じく行全体で畳む
  const actorLines = await run(["issue", "create", "書き手", "--needs-spec"], "Alex\nChen");
  expect(actorLines.stdout).toContain("起票時の仕様要否: 要る  書き手: Alex Chen  日時: ");
  // 「要る」と指定した起票の Activity には「仕様: 要る」が出る
  expect((await run(["issue", "show", "API-3"])).stdout).toContain("が起票した（仕様: 要る）");
  expect((await run(["issue", "show", "API-3", "--json"])).json.activity.find((a: { type?: string }) => a.type === "created").data).toEqual({ status: "triage", needs_spec: true });

  await run(["issue", "create", "指定なし", "--requested"], "mado");
  const plain = (await run(["issue", "show", "API-4"])).stdout.split("\n").find(l => l.includes("起票した"))!;
  expect(plain).toContain("mado が me の依頼で起票した（状態: Todo）");
  expect(plain).not.toContain("仕様:");
});

test("複製は needs-spec を引き継ぐが起票時の要否は写さず、jev は Workspace の設定どおり動く", async () => {
  const { run } = setup();
  await run(["workspace", "spec-assessment", "set", "on"]);
  const source = await run(["issue", "create", "元", "--needs-spec", "--json"]);
  const copied = await run(["issue", "copy", source.json.id, "--json"]);
  expect(copied.exitCode).toBe(0);
  expect(copied.json.specDecision).toBeNull();
  expect(copied.json.labels).toContain("needs-spec");
  expect(copied.json.specAssessment).toMatchObject({ status: "failed", failureKind: "missing_key" });
});

test("指定済みの Issue へのあとの assess は記録のみで、jev が 0.9 を返してもラベルを付けず、失敗のあとも着手できる", async () => {
  const { cwd, db, run } = setup();
  const failing = await run(["issue", "create", "失敗する", "--requested", "--no-needs-spec", "--json"]);
  // 無効のときに起票し、あとで有効にして判定しても記録のみになる
  await run(["workspace", "spec-assessment", "set", "on"]);
  const failed = await run(["issue", "assess", failing.json.id, "--json"]);
  expect(failed.json.specAssessment).toMatchObject({ status: "failed", failureKind: "missing_key", generation: 1, recordOnly: true });
  expect(failed.json.specDecision).toEqual(failing.json.specDecision);
  expect((await run(["issue", "start", failing.json.id, "--json"], "codex")).exitCode).toBe(0);

  const no = await run(["issue", "create", "要らない", "--requested", "--no-needs-spec", "--json"]);
  const yes = await run(["issue", "create", "要る", "--requested", "--needs-spec", "--json"]);
  await run(["issue", "update", yes.json.id, "--remove-label", "needs-spec"]);
  const preload = join(cwd, "fake-jev.ts");
  writeFileSync(preload, 'globalThis.fetch = async () => Response.json({model:"jev-1.13.0", answers:{needs_spec:{type:"noul",noul:0.9}},usage:{input_tokens:2}});');
  const fake = { cwd, db, env: { TYPESAFE_API_KEY: "test-key", BUN_OPTIONS: "--preload=" + preload } };
  for (const issue of [no.json, yes.json]) {
    const assessed = await runNod(["issue", "assess", issue.id, "--json"], fake);
    expect(assessed.stderr).toBe("");
    expect(assessed.json.specAssessment).toMatchObject({ status: "completed", probability: 0.9, recordOnly: true });
    expect(assessed.json.labels).not.toContain("needs-spec");
    expect(assessed.json.specDecision).toEqual(issue.specDecision);
  }
});

test("CLI で要否を指定した Issue は、明示の判定が失敗しても Sprint の実行可否で止まらない", async () => {
  const { db: path, run } = setup();
  await run(["workspace", "spec-assessment", "set", "on"]);
  const decided = (await run(["issue", "create", "採択する", "--requested", "--no-needs-spec", "--json"])).json;
  const unspecified = (await run(["issue", "create", "指定なし", "--requested", "--json"])).json;
  expect((await run(["issue", "assess", decided.id, "--json"])).json.specAssessment).toMatchObject({ status: "failed", recordOnly: true });
  const db = core.openDb(path);
  const me = { db, actor: "me" }, llm = { db, actor: "codex" };
  const prepared = prepareSprint(me, "API", [decided.id, unspecified.id]);
  const ready = acceptPreparedSprint(me, prepared);
  const sprint = core.activateSprint(me, ready.sprint.id, { expectedVersion: ready.sprint.version, requestKey: "開始" }, sprintTestClock);
  const check = (index: number) => core.getSprintIssueEligibility(llm, sprint.id, prepared.items[index]!.id, sprintTestClock);
  expect(check(0)).toMatchObject({ eligible: true, reason: null });
  expect(check(1)).toMatchObject({ eligible: false, reason: { code: "SPEC_ASSESSMENT_REQUIRED" } });
  db.close();
});
