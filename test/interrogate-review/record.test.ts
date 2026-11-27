// レビューの launcher の仕上げ（実行の記録）と、担当の照合（check-seats）を、プロセスとして起動して外から確かめる。
// 偽の omp（fake-omp.ts）が、run.json に従って親と3体のセッション記録と親の出力を書く（形は fixture.ts）。
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Scenario } from "./fixture";
import { put, releaseSandboxes, runJson, sandbox } from "./helpers";

afterAll(releaseSandboxes);

async function review(scenario: Scenario) {
  const sb = sandbox();
  const run = await sb.start([], { scenario });
  const dirs = sb.runDirs();
  expect(dirs.length).toBe(1);
  return { sb, run, dir: dirs[0]!, record: runJson(dirs[0]!) };
}

describe("実行の記録", () => {
  test("範囲・ハーネスの版・照合・時間とトークン・報告と指摘の一覧・ログの場所を残し、標準出力に結果の場所を出す", async () => {
    const { run, dir, record } = await review({
      parent: { tokens: 1000 },
      seats: { fable: { tokens: 300 }, opus: { tokens: 200 }, astra: { tokens: 400 } },
    });

    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    expect(record.status).toBe("finished");
    expect(record.problems).toEqual([]);
    expect(record.target.round).toBe(1);
    expect(record.target.scope).toBe("whole-pr");
    expect(record.harness!.afterRun).toEqual({ intact: true, changed: [] });
    expect(record.check!.parent.verdict).toBe("usable");
    expect(record.check!.seats.map((v) => [v.name, v.agent, v.verdict, v.changedMidRun, v.assignmentDelivered])).toEqual([
      ["fable", "interrogate-fable", "usable", false, true],
      ["opus", "interrogate-opus", "usable", false, true],
      ["astra", "interrogate-astra", "usable", false, true],
    ]);
    expect(record.check!.seats[2]!.observed).toMatchObject({ models: ["openai-codex/gpt-6.2-astra"], efforts: ["xhigh"], fallback: [false] });
    // 親の 100（手順を読んだ応答）と 1000、3体の 300・200・400
    expect(record.check!.tokens).toEqual({ parent: 1100, seats: 900, others: 0, total: 2000 });
    expect(record.check!.others).toEqual([]);
    expect(record.procedureRead).toMatchObject({ ok: true, first: true });
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
    expect(record.outputs.present).toEqual({ report: true, findings: true, outbox: true, prReport: true });
    expect(record.nod).toMatchObject({ mode: "no-issue", complete: true, operations: [] });
    expect(record.nod.note).toContain("Issue のないレビュー");
    expect(existsSync(record.logs.parentStdout)).toBe(true);
    expect(existsSync(record.logs.parentStderr)).toBe(true);
    expect(JSON.parse(readFileSync(record.outputs.checks, "utf8")).tokens.total).toBe(2000);
    for (const path of [dir, record.outputs.report, record.outputs.findings, record.outputs.outbox, record.outputs.prReport, join(dir, "run.json")]) expect(run.stdout).toContain(path);
    expect(run.stdout).toContain("fable usable");
    expect(run.stdout).toContain("受入評価の前で、採用されていません");
  });

  test("親が報告を書かず、親の手順を読んだ記録も無ければ、そのことを記録して 1 で終わる", async () => {
    const { run, record } = await review({ outputs: false, parent: { readProcedure: false } });

    expect(run.exitCode).toBe(1);
    expect(record.outputs.present).toEqual({ report: false, findings: false, outbox: false, prReport: false });
    expect(record.procedureRead).toMatchObject({ ok: false, detail: "the parent never read the procedure file" });
    expect(record.problems.join("\n")).toContain("報告");
    expect(run.stdout).toContain("（書かれていません）");
  });

  test("round two: a stop without a seat reply cannot advance the review", async () => {
    const { run, record } = await review({ seats: { astra: { reply: " " } } });
    expect(run.exitCode).toBe(1);
    expect(record.check!.seats.find((seat) => seat.name === "astra")?.verdict).toBe("unusable");
    expect(record.nod.complete).toBe(false);
  });

  test("OS harness protection rejects writes and metadata operations in the reviewer and its child", async () => {
    const sb = sandbox({ copyRepo: true });
    const canaries = ["write", "remove", "rename", "chmod", "chflags", "xattr", "child"];
    for (const name of canaries) put(join(sb.nodRepo, "omp/review", `${name}.canary`), name);
    const skill = join(sb.root, "verify-fixture");
    put(join(skill, "SKILL.md"), "---\nname: verify-fixture\ndescription: fixture\n---\n");
    put(join(skill, "probe.txt"), "verify fixture");
    const result = join(sb.root, "probe.json");
    const run = await sb.start(["--verify-skill", skill], { scenario: { harnessProbe: { result } } });
    const probe = JSON.parse(readFileSync(result, "utf8"));
    expect(probe.parent).toEqual({ write: true, remove: true, rename: true, chmod: true, chflags: true, xattr: true });
    expect(probe.childExit).toBe(0);
    expect(probe.verifyCopies).toEqual([true, true, true, true]);
    expect(probe.port).toBeGreaterThan(0);
    expect(run.exitCode).toBe(0);
    const dir = sb.runDirs()[0]!;
    expect(readFileSync(join(dir, "rerun/repo/allowed.txt"), "utf8")).toBe("workspace");
    expect(readFileSync(join(dir, "rerun/data/child.txt"), "utf8")).toBe("child data");
    for (const name of canaries) expect(readFileSync(join(dir, "harness/omp/review", `${name}.canary`), "utf8")).toBe(name);
    const recorded = runJson(dir);
    expect(recorded.harness!.afterRun).toEqual({ intact: true, changed: [] });
    expect(recorded.guardrails!.enforced.harnessSandbox.trees).toEqual([
      join(dir, "harness"),
      ...[...recorded.seats, recorded.rerun!].map((place) => join(place.repo, ".omp/skills/verify-fixture")),
    ]);
  });

  test("親の omp が失敗で終われば、終了コードを記録する", async () => {
    const { run, record } = await review({ exit: 3 });

    expect(run.exitCode).toBe(1);
    expect(record.parent!.exitCode).toBe(3);
  });
});

describe("担当の照合", () => {
  test("指定と違うモデル・途中の切り替え・代わりのモデルの印・effort の違い・記録の無い担当を、使えなかった担当にする", async () => {
    const { run, record } = await review({
      seats: {
        fable: { model: "anthropic/claude-opus-5-5" },
        opus: { changeTo: "anthropic/claude-fable-5-2" },
        astra: { omit: true },
      },
    });

    expect(run.exitCode).toBe(1);
    const [fable, opus, astra] = record.check!.seats;
    expect(fable!.verdict).toBe("unusable");
    expect(fable!.reasons).toContain("mismatch: model anthropic/claude-opus-5-5, specified anthropic/claude-fable-5-2");
    expect(opus!.verdict).toBe("unusable");
    expect(opus!.changedMidRun).toBe(true);
    expect(opus!.reasons).toContain("changed: model changed to anthropic/claude-fable-5-2 during the run");
    expect(opus!.reasons).toContain("changed: assistant message from anthropic/claude-fable-5-2");
    expect(astra!.verdict).toBe("unusable");
    expect(astra!.reasons).toEqual(["missing: no session record"]);
    expect(run.stdout).toContain("使えなかった担当: astra");
  });

  test("代わりのモデルの印・印の無い記録・effort の違い・割り当ての欠けを見分ける", async () => {
    const { record } = await review({
      seats: { fable: { fallback: true }, opus: { noFallbackField: true }, astra: { effort: "high", dropAssignment: true } },
    });

    const [fable, opus, astra] = record.check!.seats;
    expect(fable!.reasons).toEqual(["fallback: resolvedModelIsFallback is true"]);
    expect(opus!.reasons).toEqual(["missing: model_change.resolvedModelIsFallback not recorded"]);
    expect(astra!.reasons).toEqual(["mismatch: effort high, specified xhigh", "missing: the seat session did not record the supplied assignment"]);
    expect(astra!.assignmentDelivered).toBe(false);
    expect(record.problems).toContain("担当 astra の依頼文に、割り当てのファイルがそのまま入っていません");
  });

  test("round two: one missing fallback marker makes the seat unusable", async () => {
    const { run, record } = await review({ seats: { astra: { missingLaterFallback: true } } });
    expect(run.exitCode).toBe(1);
    const seat = record.check!.seats.find((seat) => seat.name === "astra")!;
    expect(seat.verdict).toBe("unusable");
    expect(seat.reasons).toEqual(["missing: model_change.resolvedModelIsFallback not recorded"]);
  });

  test("親のモデル・effort も照合する", async () => {
    const { record } = await review({ parent: { model: "anthropic/claude-fable-5-2", effort: "medium" } });

    expect(record.check!.parent.verdict).toBe("unusable");
    expect(record.check!.parent.reasons).toEqual([
      "mismatch: model anthropic/claude-fable-5-2, specified anthropic/claude-opus-5-5",
      "mismatch: effort medium, specified high",
      "changed: assistant message from anthropic/claude-fable-5-2",
    ]);
  });

  test("check-seats は表を出して out/seat-check.json に書き、harness の launcher の写しからも動く", async () => {
    const { sb, dir, record } = await review({ seats: { astra: { omit: true } } });
    const fromRepo = await sb.checkSeats(dir);
    const harnessCli = join(record.harness!.dir, "launcher/cli.ts");
    const fromHarness = Bun.spawnSync([process.execPath, harnessCli, "check-seats", dir], { cwd: sb.root, stdout: "pipe", stderr: "pipe" });

    expect(fromRepo.exitCode).toBe(1);
    expect(fromRepo.stdout).toContain("| seat | agent | specified |");
    expect(fromRepo.stdout).toContain("| astra | - | openai-codex/gpt-6.2-astra xhigh | - | - | - | no | no | unusable | missing: no session record |");
    expect(fromRepo.stdout).toContain(`Recorded: ${record.outputs.checks}`);
    expect(fromHarness.stderr.toString()).toBe("");
    expect(fromHarness.stdout.toString()).toBe(fromRepo.stdout);
    expect(JSON.parse(readFileSync(record.outputs.checks, "utf8")).seats[2].verdict).toBe("unusable");
  });
});
