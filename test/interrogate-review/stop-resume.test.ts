// 担当が使えないときに止まり、再開できること（NOD-125 Task 4）を、launcher をプロセスとして起動して外から確かめる。
// 偽の omp（fake-omp.ts）が、run.json の「この実行で起動する担当」だけのセッション記録を書く（形は fixture.ts）。
import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RunRecord, SeatCheck } from "../../scripts/interrogate-review/record";
import { type Scenario, SEAT_REPLY_AT } from "./fixture";
import { overlay, REPO, releaseSandboxes, runJson, type Sandbox, sandbox, sha256 } from "./helpers";

afterAll(releaseSandboxes);

const QUOTA = "429 usage_limit_reached: You have hit your usage limit. Try again in 90 minutes.";
const NO_KEY =
  "MissingApiKeyError: No API key for provider: openai-codex (session 01aaaaaa-0000-7000-8000-00000000000a is restricted to its OAuth account pool and none of those accounts is available)";
const ASTRA = { model: "openai-codex/gpt-6.2-astra", effort: "xhigh" };
const FABLE = { model: "anthropic/claude-fable-5-2", effort: "high" };
const OPUS = { model: "anthropic/claude-opus-5-5", effort: "high" };

function onlyRun(dirs: string[]): string {
  expect(dirs.length).toBe(1);
  return dirs[0]!;
}

// 1回目: astra が回復しない失敗で終わって止まった実行
async function stopped(sb: Sandbox, args: string[] = []): Promise<{ dir: string; record: RunRecord }> {
  const run = await sb.start(args, { scenario: { seats: { astra: { error: QUOTA } } } });
  expect(run.exitCode).toBe(1);
  const dir = onlyRun(sb.runDirs());
  return { dir, record: runJson(dir) };
}

// 再開した実行（前の実行の置き場のほかに1つ増えたもの）
async function resumed(sb: Sandbox, previous: string, args: string[] = [], scenario: Scenario = {}) {
  const run = await sb.resume(previous, args, { scenario });
  const dir = onlyRun(sb.runDirs().filter((d) => d !== previous));
  return { run, dir, record: runJson(dir) };
}

describe("止まる", () => {
  test("担当の1体が回復しない失敗で終われば、代わりのモデルに替えずに止まり、使えなかった担当・理由・回復の見込み時刻を記録して出す", async () => {
    const sb = sandbox();
    const run = await sb.start([], { scenario: { seats: { astra: { error: QUOTA } } } });
    const dir = onlyRun(sb.runDirs());
    const record = runJson(dir);

    expect(run.exitCode).toBe(1);
    expect(record.stop).toEqual({
      unusable: [
        {
          name: "astra",
          agent: "interrogate-astra",
          reasons: [`error: ${QUOTA}`],
          error: QUOTA,
          recovery: { at: "2026-11-26T01:40:00.000Z", detail: expect.stringContaining("Try again in 90 minutes") },
        },
      ],
      completed: ["fable", "opus"],
      resume: expect.stringContaining(`resume ${dir}`),
    });
    // 代わりのモデルへ自動で替えない設定のまま、親は指定のモデルで起動した
    expect(overlay(dir).retry.modelFallback).toBe(false);
    expect(overlay(dir).task).toBeUndefined();
    // 完了した担当の結果（最終返答・照合・記録の場所）を、再開のために残す
    const fable = record.results.find((r) => r.name === "fable")!;
    expect(fable).toMatchObject({ completed: true, usable: true, runId: record.runId, ...FABLE });
    expect(readFileSync(fable.reply!, "utf8")).toBe("fable report: no findings.");
    expect(fable.replySha256).toBe(sha256("fable report: no findings."));
    expect(fable.sessions.map((s) => s.sha256)).toEqual(fable.sessions.map((s) => sha256(readFileSync(s.path))));
    expect(record.results.find((r) => r.name === "astra")).toMatchObject({ completed: false, usable: false, reply: null });
    for (const text of ["止まりました", "代わりのモデルには替えていません", "astra", QUOTA, "2026-11-26T01:40:00.000Z", `resume ${dir}`]) expect(run.stdout).toContain(text);
  });

  test("照合で指定と違う・途中で替わった・確かめる情報がない担当も、使えなかった担当として止まり、回復の見込みは不明とその理由を書く", async () => {
    const sb = sandbox();
    const run = await sb.start([], {
      scenario: { seats: { fable: { model: "anthropic/claude-opus-5-5" }, opus: { changeTo: "anthropic/claude-fable-5-2" }, astra: { omit: true } } },
    });
    const record = runJson(onlyRun(sb.runDirs()));

    expect(run.exitCode).toBe(1);
    expect(record.stop!.unusable.map((u) => u.name)).toEqual(["fable", "opus", "astra"]);
    expect(record.stop!.unusable[0]!.reasons).toContain("mismatch: model anthropic/claude-opus-5-5, specified anthropic/claude-fable-5-2");
    expect(record.stop!.unusable[1]!.reasons).toContain("changed: model changed to anthropic/claude-fable-5-2 during the run");
    expect(record.stop!.unusable[2]!.reasons).toEqual(["missing: no session record"]);
    for (const u of record.stop!.unusable) {
      expect(u.error).toBeNull();
      expect(u.recovery.at).toBeNull();
      expect(u.recovery.detail).toMatch(/^unknown: /);
    }
    expect(record.stop!.completed).toEqual([]);
    expect(run.stdout).toContain("回復の見込み: 不明");
  });

  test("回復の見込み時刻を、エラーの文言の時刻・epoch 秒・待つ時間から読む", async () => {
    const sb = sandbox();
    await sb.start([], {
      scenario: {
        seats: {
          fable: { error: "rate_limit_error: limit reached, resets at 2026-11-26T05:00:00Z" },
          opus: { error: "Claude AI usage limit reached|1795660800" },
          astra: { error: "The usage limit has been reached. Retry after 2 hours." },
        },
      },
    });
    const record = runJson(onlyRun(sb.runDirs()));

    expect(record.stop!.unusable.map((u) => [u.name, u.recovery.at])).toEqual([
      ["fable", "2026-11-26T05:00:00.000Z"],
      ["opus", new Date(1795660800 * 1000).toISOString()],
      ["astra", new Date(Date.parse(SEAT_REPLY_AT) + 2 * 3600_000).toISOString()],
    ]);
  });

  test("OMP が Anthropic の 429 の文言に足す retry-after-ms から、失敗の応答の時刻に足して回復の見込み時刻を読む", async () => {
    const sb = sandbox();
    const error = '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."},"request_id":"req_x"} retry-after-ms=12585000';
    await sb.start([], { scenario: { seats: { fable: { error } } } });
    const record = runJson(onlyRun(sb.runDirs()));

    expect(record.stop!.unusable.map((u) => [u.name, u.recovery.at])).toEqual([["fable", new Date(Date.parse(SEAT_REPLY_AT) + 12_585_000).toISOString()]]);
    expect(record.stop!.unusable[0]!.recovery.detail).toContain("retry-after-ms=12585000");
  });

  test("親が同じ担当を起動し直したら、その担当を使えなかった担当にする", async () => {
    const sb = sandbox();
    await sb.start([], { scenario: { seats: { fable: { restarts: 1 } } } });
    const record = runJson(onlyRun(sb.runDirs()));

    expect(record.stop!.unusable.map((u) => u.name)).toEqual(["fable"]);
    expect(record.stop!.unusable[0]!.reasons).toContain("restarted: started 2 times in this run; the procedure allows one start per seat");
  });

  // 実 OMP（probe-nod125/task5-fault）: 空のアカウントプールの担当は、応答を1つも残さず task の失敗（MissingApiKeyError）で終わり、
  // 親は3体の後に、自分のセッションが続いている途中で check-seats を呼ぶ
  test("起動の直後に失敗した担当（応答の無い担当）は、親のセッションにある task の失敗の文言を理由と失敗の文言に残して止まる", async () => {
    const sb = sandbox();
    const run = await sb.start([], { scenario: { seats: { astra: { launchError: NO_KEY } } } });
    const record = runJson(onlyRun(sb.runDirs()));

    expect(run.exitCode).toBe(1);
    expect(record.stop!.unusable).toEqual([
      {
        name: "astra",
        agent: "interrogate-astra",
        reasons: ["missing: no assistant message", `error: ${NO_KEY}`],
        error: NO_KEY,
        recovery: { at: null, detail: `unknown: the error message gives no reset time (${NO_KEY})` },
      },
    ]);
    expect(record.stop!.completed).toEqual(["fable", "opus"]);
    expect(run.stdout).toContain(NO_KEY);
  });

  test("親が自分のセッションの途中で照合しても、照合を呼んだ途中の応答を理由に親を使えないとしない。終わった親の途中の応答は使えない", async () => {
    const sb = sandbox();
    await sb.start([], { scenario: { parent: { end: "running" } } });
    const dir = onlyRun(sb.runDirs());
    const check = await sb.checkSeats(dir);

    expect(check.exitCode).toBe(0);
    // check-seats は out/seat-check.json に書く（親が実行の途中で呼ぶもの）
    const inRun = JSON.parse(readFileSync(join(dir, "out/seat-check.json"), "utf8")) as SeatCheck;
    expect(inRun.parent).toMatchObject({ verdict: "usable", reasons: [] });

    const ended = sandbox();
    await ended.start([], { scenario: { parent: { end: "cut" } } });
    expect(runJson(onlyRun(ended.runDirs())).check!.parent.reasons).toEqual(["incomplete: the last assistant message ended with stop reason toolUse"]);
  });
});

describe("再開", () => {
  test("対象のコミット・ハーネスの版・依頼の入力が同じなら、完了済みの担当の結果を使い直し、欠けた担当だけを起動する", async () => {
    const sb = sandbox();
    const previous = await stopped(sb, ["--request", "空の配列の平均は 0"]);
    const { run, dir, record } = await resumed(sb, previous.dir);

    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    expect(record.resume).toMatchObject({
      from: { runId: previous.record.runId, runDir: previous.dir },
      compared: {
        head: { previous: sb.head, current: sb.head, same: true },
        mergeBase: { same: true },
        harness: { previous: previous.record.harness!.version, current: record.harness!.version, same: true },
        inputs: { same: true, changed: [] },
      },
      decision: "reuse",
      reused: ["fable", "opus"],
      started: ["astra"],
      omitted: [],
    });
    expect(record.resume!.compared.inputs.current).toEqual(previous.record.inputSums);
    expect(readFileSync(join(dir, "inputs/request.md"), "utf8")).toBe("空の配列の平均は 0\n");
    // 欠けた担当だけに置き場を作って起動する
    expect(record.seats.map((s) => s.name)).toEqual(["astra"]);
    expect(existsSync(join(dir, "seats/fable/repo"))).toBe(false);
    expect(existsSync(join(dir, "seats/astra/repo"))).toBe(true);
    // 使い直す担当の結果を写して記録し、親への依頼で起動しないように渡す
    const fable = record.reused.find((r) => r.name === "fable")!;
    expect(fable.from).toEqual({ runId: previous.record.runId, runDir: previous.dir });
    expect(readFileSync(fable.reply, "utf8")).toBe("fable report: no findings.");
    expect(fable.reply.startsWith(dir)).toBe(true);
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief).toContain("## Reused seats");
    expect(brief).toContain(fable.reply);
    expect(brief).not.toContain(join(dir, "seats/fable/assignment.md"));
    expect(brief).toContain(join(dir, "seats/astra/assignment.md"));
    // 照合は、起動した担当をこの実行の記録で、使い直した担当を前の実行の照合で見る
    expect(record.check!.seats.map((v) => [v.name, v.verdict, v.reusedFrom])).toEqual([
      ["fable", "usable", previous.record.runId],
      ["opus", "usable", previous.record.runId],
      ["astra", "usable", null],
    ]);
    expect(record.stop).toBeNull();
    expect(record.results.map((r) => [r.name, r.completed, r.runId])).toEqual([
      ["fable", true, previous.record.runId],
      ["opus", true, previous.record.runId],
      ["astra", true, record.runId],
    ]);
    expect(run.stdout).toContain("前の実行の結果を使い直しました: fable、opus");
  });

  test("round two: resume only reuses a result whose assignment was delivered", async () => {
    const sb = sandbox();
    const run = await sb.start([], { scenario: { seats: { opus: { dropAssignment: true }, astra: { error: QUOTA } } } });
    expect(run.exitCode).toBe(1);
    const { record } = await resumed(sb, onlyRun(sb.runDirs()));
    expect(record.resume).toMatchObject({ decision: "reuse", reused: ["fable"], started: ["opus", "astra"] });
  });

  test("review regressions: a stop log on an Issue is not a change to the review inputs", async () => {
    const sb = sandbox();
    const issue = { id: "T-1", title: "平均", description: "空の配列は 0", documents: [] };
    sb.nod({ "--json issue show T-1": JSON.stringify({ ...issue, activity: [] }) });
    const previous = await stopped(sb, ["--issue", "T-1"]);
    const log = sb.nodCalls().find((c) => c.argv[2] === "log");
    expect(log).toBeDefined();
    sb.nod({ "--json issue show T-1": JSON.stringify({ ...issue, updatedAt: "2026-11-27", activity: [{ body: log!.argv[6] }] }) });
    const { record } = await resumed(sb, previous.dir);
    expect(record.resume).toMatchObject({ decision: "reuse", reused: ["fable", "opus"], started: ["astra"] });
  });

  test("対象のコミットが変わっていれば、3体とも取り直す", async () => {
    const sb = sandbox();
    const previous = await stopped(sb);
    const oldHead = sb.head;
    sb.commit({ "math.js": "export const add = (a, b) => a + b;\n" }, "simplify");
    const { record } = await resumed(sb, previous.dir);

    expect(record.resume).toMatchObject({
      compared: { head: { previous: oldHead, current: sb.head, same: false }, harness: { same: true } },
      decision: "retake-all",
      reused: [],
      started: ["fable", "opus", "astra"],
    });
    expect(record.resume!.reason).toContain("head");
    expect(record.seats.map((s) => s.name)).toEqual(["fable", "opus", "astra"]);
    expect(record.reused).toEqual([]);
  });

  test("ハーネスの版が変わっていれば、3体とも取り直す", async () => {
    const sb = sandbox({ copyRepo: true });
    const previous = await stopped(sb);
    appendFileSync(join(sb.nodRepo, "omp/review/seat.md"), "\nOne more rule.\n");
    const { record } = await resumed(sb, previous.dir);

    expect(record.resume).toMatchObject({ compared: { head: { same: true }, harness: { same: false }, inputs: { same: true } }, decision: "retake-all" });
    expect(record.resume!.reason).toContain("harness");
    expect(record.seats.map((s) => s.name)).toEqual(["fable", "opus", "astra"]);
  });

  test("依頼の入力が変わっていれば、3体とも取り直す", async () => {
    const sb = sandbox();
    const pr = (body: string) =>
      sb.gh({
        "pr view 12 --json number,title,body,url,baseRefName,headRefName,headRefOid": JSON.stringify({
          number: 12,
          title: "Add average",
          body,
          url: "https://example.invalid/pr/12",
          baseRefName: "main",
          headRefName: "feature",
          headRefOid: sb.head,
        }),
      });
    pr("空の配列は 0 を返す");
    const previous = await stopped(sb, ["--pr", "12"]);
    pr("空の配列は例外を投げる");
    const { record } = await resumed(sb, previous.dir);

    expect(record.target.pr).toBe(12);
    expect(record.resume).toMatchObject({ compared: { head: { same: true }, harness: { same: true }, inputs: { same: false, changed: ["pr.md"] } }, decision: "retake-all" });
    expect(record.seats.map((s) => s.name)).toEqual(["fable", "opus", "astra"]);
  });

  test("前の実行の記録が無い・動いている途中なら、再開しない", async () => {
    const sb = sandbox();
    const missing = await sb.resume(join(sb.runRoot, "nothing"));
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("止めました");
    expect(sb.runDirs()).toEqual([]);
  });
});

describe("受入評価の外の構成", () => {
  test("人が残りの2体で続けると選んだ回は、外した担当・理由・人が認めたことと、担当ごとの指定と実際を記録し、報告にそう書く", async () => {
    const sb = sandbox();
    const previous = await stopped(sb);
    const { run, dir, record } = await resumed(sb, previous.dir, ["--without", "astra", "--approved-by", "ooide", "--reason", "astra の利用枠が戻るのを待たない"]);

    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(1);
    expect(record.outsideConfig).toMatchObject({
      label: "outside the acceptance-evaluated configuration",
      approvedBy: "ooide",
      reason: "astra の利用枠が戻るのを待たない",
      missing: ["astra"],
      seats: [
        { name: "fable", agent: "interrogate-fable", specified: FABLE, run: FABLE, plan: "reuse", actual: { models: [FABLE.model], efforts: [FABLE.effort] } },
        { name: "opus", agent: "interrogate-opus", specified: OPUS, run: OPUS, plan: "reuse", actual: { models: [OPUS.model], efforts: [OPUS.effort] } },
        { name: "astra", agent: "interrogate-astra", specified: ASTRA, run: null, plan: "omit", actual: null },
      ],
    });
    expect(record.seats).toEqual([]);
    expect(record.omitted).toEqual([{ name: "astra", agent: "interrogate-astra", ...ASTRA, reason: "astra の利用枠が戻るのを待たない" }]);
    expect(record.check!.seats.map((v) => [v.name, v.verdict])).toEqual([
      ["fable", "usable"],
      ["opus", "usable"],
      ["astra", "omitted"],
    ]);
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief).toContain("## Outside the acceptance-evaluated configuration");
    expect(brief).toContain("ooide");
    for (const text of ["受入評価の外の構成", "ooide", "astra の利用枠が戻るのを待たない", "欠けた担当: astra"]) expect(run.stdout).toContain(text);
  });

  test("review regressions: an approved two-seat run does not advance the last reviewed version", async () => {
    const sb = sandbox();
    const issue = { id: "T-1", title: "平均", description: "空の配列は 0", documents: [{ id: 100, title: "T-1 interrogate review findings", kind: "doc" }] };
    const reviewed = { commit: sb.head, baseRef: "main", base: sb.base, mergeBase: sb.base, runId: "prior", round: 1, at: "2026-11-26T00:00:00Z" };
    const [doc] = sb.nod({ "--json issue show T-1": JSON.stringify(issue) }, [{
      title: "T-1 interrogate review findings", issues: ["T-1"],
      body: `\n\`\`\`json interrogate-findings\n${JSON.stringify({ version: 1, issue: "T-1", reviewed, rounds: [], findings: [] })}\n\`\`\`\n`,
    }]);
    const before = readFileSync(doc!.path, "utf8");
    sb.commit({ "math.js": "export const answer = 42;\n" });
    const previous = await stopped(sb, ["--issue", "T-1"]);
    const { run, record } = await resumed(sb, previous.dir, ["--without", "astra", "--approved-by", "test", "--reason", "unavailable"]);
    expect(run.exitCode).toBe(1);
    expect(record.nod.complete).toBe(false);
    expect(readFileSync(doc!.path, "utf8")).toBe(before);
  });

  test("人が代わりのモデルで続けると選んだ回は、その担当だけオーバーレイでモデルを替え、指定と実際を記録する", async () => {
    const sb = sandbox();
    const previous = await stopped(sb);
    const { run, dir, record } = await resumed(sb, previous.dir, ["--substitute", "astra=anthropic/claude-opus-5-5:high", "--approved-by", "ooide", "--reason", "astra の代わりに Opus"]);

    expect(run.exitCode).toBe(0);
    expect(overlay(dir).task!.agentModelOverrides).toEqual({ "interrogate-astra": "anthropic/claude-opus-5-5:high" });
    expect(overlay(dir).retry.modelFallback).toBe(false);
    // 人が選んだ外の構成は、ハーネスの版を変えないので、ほかの2体の結果は使い直す
    expect(record.resume).toMatchObject({ decision: "reuse", reused: ["fable", "opus"], started: ["astra"] });
    expect(record.seats.map((s) => [s.name, s.model, s.effort])).toEqual([["astra", "anthropic/claude-opus-5-5", "high"]]);
    expect(record.check!.seats[2]).toMatchObject({ name: "astra", verdict: "usable", expected: { model: "anthropic/claude-opus-5-5", effort: "high" } });
    expect(record.outsideConfig).toMatchObject({
      missing: [],
      seats: [
        { name: "fable", plan: "reuse" },
        { name: "opus", plan: "reuse" },
        { name: "astra", specified: ASTRA, run: { model: "anthropic/claude-opus-5-5", effort: "high" }, plan: "start", actual: { models: ["anthropic/claude-opus-5-5"], efforts: ["high"] } },
      ],
    });
    expect(run.stdout).toContain("astra: 指定 openai-codex/gpt-6.2-astra xhigh、この回 anthropic/claude-opus-5-5 high、実際 anthropic/claude-opus-5-5 high");
  });

  test("人が選んだことを示す指定（認めた人と理由）が無ければ、外の構成で続けない", async () => {
    const sb = sandbox();
    const previous = await stopped(sb);
    const noApproval = await sb.resume(previous.dir, ["--without", "astra"]);
    const noChoice = await sb.resume(previous.dir, ["--approved-by", "ooide", "--reason", "x"]);
    const badSeat = await sb.resume(previous.dir, ["--substitute", "astra=gpt", "--approved-by", "ooide", "--reason", "x"]);
    const fromStart = await sb.start(["--without", "astra", "--approved-by", "ooide", "--reason", "x"]);

    for (const r of [noApproval, noChoice, badSeat, fromStart]) expect(r.exitCode).toBe(2);
    expect(noApproval.stderr).toContain("--approved-by");
    expect(sb.runDirs()).toEqual([previous.dir]);
  });
});

describe("親の手順と設定", () => {
  test("止まり方・再開・結果の採否・外の構成の決まりが親の手順にあり、オーバーレイの雛形が retry.modelFallback: false を保つ", () => {
    const procedure = readFileSync(join(REPO, "omp/review/parent.md"), "utf8");
    for (const heading of ["## Stopping when a seat is unusable", "## Resuming", "## Adopting results", "## Outside the acceptance-evaluated configuration"]) {
      expect(procedure).toContain(heading);
    }
    const template = Bun.YAML.parse(readFileSync(join(REPO, "omp/review/overlay.yml"), "utf8")) as { retry: { modelFallback: boolean } };
    expect(template.retry.modelFallback).toBe(false);
  });
});
