// Issue のあるレビューの指摘の一覧と2回目以降（NOD-125 Task 6）を、launcher をプロセスとして起動して外から確かめる。
// nod は偽物（fake-nod.ts）で、読み取りの応答をテストが決め、書き込み（Document の作成、Triage への起票、関連付け、作業ログ）を真似て呼び出しを記録する。
// omp は偽物（fake-omp.ts）で、シナリオの nod の予定（nod-outbox.json）を親の出力として書く。
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { FakeNodCall } from "./fake-nod";
import type { Scenario } from "./fixture";
import { releaseSandboxes, runJson, type Sandbox, sandbox } from "./helpers";

afterAll(releaseSandboxes);

const ISSUE = "T-1";
const TITLE = `${ISSUE} interrogate review findings`;
const ALL_ISSUES = "--json issue list --status triage,backlog,needs_clarification,todo,in_progress,in_review,done,canceled";
const BLOCK = "```json interrogate-findings";

function issueShow(documents: { id: number; kind: string; title: string }[]): string {
  return JSON.stringify({ id: ISSUE, title: "平均", description: "平均を出す。空の配列は 0", documents });
}

function finding(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: `${id} title`,
    cause: `${id} cause`,
    command: `bun -e 'import { average } from "./math.js"; if (Number.isNaN(average([]))) process.exit(1)' # ${id}`,
    failureCondition: "exit code 1 because average([]) is NaN",
    status: "open",
    section: "regular",
    firstFound: "{{head}}",
    lastChecked: "{{head}}",
    linkedIssues: [],
    origin: null,
    note: "",
    ...over,
  };
}

// 前の回の指摘の一覧の Document の本文（機械が読む部分だけ）
function previousBody(list: Record<string, unknown>): string {
  return `\nPrevious list.\n\n${BLOCK}\n${JSON.stringify(list, null, 2)}\n\`\`\`\n`;
}

interface Reviewed {
  commit: string;
  baseRef?: string;
  base?: string;
  mergeBase?: string;
}

// 前の回をレビュー済みの Document を持つ Issue（Document の id は 100）
function withPrevious(sb: Sandbox, reviewed: Reviewed, findings: Record<string, unknown>[], extra: Record<string, string> = {}) {
  const r = { baseRef: "main", base: sb.base, mergeBase: sb.base, runId: "20261126-000000-aaaaa", round: 1, at: "2026-11-26T00:00:00.000Z", ...reviewed };
  const list = { version: 1, issue: ISSUE, reviewed: r, rounds: [{ round: 1, runId: r.runId, head: r.commit, scope: "whole-pr", range: `${r.mergeBase}..${r.commit}`, reasons: ["round 1"], at: r.at, complete: true }], findings };
  return sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([{ id: 100, kind: "doc", title: TITLE }]), ...extra }, [{ title: TITLE, issues: [ISSUE], body: previousBody(list) }])[0]!;
}

function onlyRun(sb: Sandbox): string {
  const dirs = sb.runDirs();
  expect(dirs.length).toBe(1);
  return dirs[0]!;
}

// 書き込みの呼び出し（読み取り: issue show・issue list・doc show を除く）
function writes(calls: FakeNodCall[]): FakeNodCall[] {
  return calls.filter((c) => !["issue show", "issue list", "doc show"].includes(`${c.argv[1]} ${c.argv[2]}`));
}

function machine(text: string): { reviewed: Record<string, unknown> | null; rounds: Record<string, unknown>[]; findings: Record<string, unknown>[] } {
  const start = text.indexOf(BLOCK);
  expect(start).toBeGreaterThan(-1);
  const body = text.slice(start + BLOCK.length + 1);
  return JSON.parse(body.slice(0, body.indexOf("\n```")));
}

const complete = (outbox: Record<string, unknown>): Scenario => ({ outbox: { status: "complete", head: "{{head}}", rerun: null, triage: [], workLog: "Reviewed.", ...outbox } });

test("review regressions: use the canonical Issue ID and find a prior list even if its title has legacy casing", async () => {
  const sb = sandbox();
  const previous = sb.head;
  const legacyTitle = TITLE.toLowerCase();
  const seeded = sb.nod({
    "--json issue show t-1": issueShow([{ id: 100, kind: "doc", title: legacyTitle }]),
    [ALL_ISSUES]: JSON.stringify([{ id: ISSUE, title: "Current", status: "in_progress" }]),
  }, [{ title: legacyTitle, issues: [ISSUE], body: previousBody({
    version: 1, issue: "t-1",
    reviewed: { commit: previous, baseRef: "main", base: sb.base, mergeBase: sb.base, runId: "prior", round: 1, at: "2026-11-26T00:00:00Z" },
    rounds: [], findings: [],
  }) }])[0]!;
  const head = sb.commit({ "math.js": "export const answer = 42;\n" });
  const run = await sb.start(["--issue", "t-1"], { scenario: complete({ findings: [] }) });
  const record = runJson(onlyRun(sb));
  expect(run.exitCode).toBe(0);
  expect(record.target).toMatchObject({ issue: ISSUE, scope: "since-previous" });
  expect(readFileSync(join(record.runDir, "inputs/known-issues.json"), "utf8").trim()).toBe("[]");
  expect(machine(readFileSync(seeded.path, "utf8")).reviewed).toMatchObject({ commit: head });
  expect(writes(sb.nodCalls())[0]!.argv[5]).toBe(ISSUE);
});

test("review regressions: a human edit during the review is not overwritten", async () => {
  const sb = sandbox();
  const seeded = withPrevious(sb, { commit: sb.head }, []);
  const edited = `${readFileSync(seeded.path, "utf8")}\n利用者が追記した理由\n`;
  sb.commit({ "math.js": "export const answer = 42;\n" });
  const run = await sb.start(["--issue", ISSUE], {
    scenario: { ...complete({ findings: [] }), editFindingsDocument: { path: seeded.path, content: edited } },
  });
  expect(run.exitCode).toBe(1);
  expect(run.stdout).toContain("Document 100");
  expect(readFileSync(seeded.path, "utf8")).toBe(edited);
});

test("review regressions: a failed relation is not saved as a linked Issue", async () => {
  const sb = sandbox();
  sb.nod({
    [`--json issue show ${ISSUE}`]: issueShow([]),
    "--json issue relate T-1 --related=T-9": null,
  });
  const run = await sb.start(["--issue", ISSUE], { scenario: complete({
    findings: [finding("F1", { section: "preexisting", origin: "fails at the base" })],
    triage: [{ finding: "F1", action: "link", issue: "T-9", duplicateCheck: "T-9 has the same cause" }],
  }) });
  expect(run.exitCode).toBe(1);
  const doc = sb.nodDocuments().find((d) => d.issues.includes(ISSUE))!;
  expect(machine(readFileSync(doc.path, "utf8")).findings[0]!.linkedIssues).toEqual([]);
});

test.each([
  { findings: [null], triage: [] },
  { findings: [], triage: [null] },
])("review regressions: malformed outbox elements become validation errors", async (invalid) => {
  const sb = sandbox();
  const run = await sb.start([], { scenario: complete(invalid) });
  expect(run.exitCode).toBe(1);
  const record = runJson(onlyRun(sb));
  expect(record.status).not.toBe("running");
  expect(record.nod.outbox).toMatchObject({ valid: false });
  expect(record.nod.outbox?.errors.join("\n")).toContain("not an object");
});

test("review regressions: incomplete outbox returns failure even when all seats responded", async () => {
  const sb = sandbox();
  const run = await sb.start([], { scenario: complete({ status: "incomplete", workLog: "Verification did not finish." }) });
  expect(run.exitCode).toBe(1);
  expect(runJson(onlyRun(sb)).nod).toMatchObject({ complete: false, outbox: { valid: true } });
});

test("round two: a previously fixed finding still requires a rerun", async () => {
  const sb = sandbox();
  const previous = sb.head;
  const seeded = withPrevious(sb, { commit: previous }, [finding("F1", { firstFound: previous, lastChecked: previous, status: "fixed" })]);
  sb.commit({ "math.js": "export const answer = 42;\n" });
  const run = await sb.start(["--issue", ISSUE], {
    scenario: complete({ findings: [finding("F1", { firstFound: previous, lastChecked: previous, status: "fixed" })] }),
  });
  expect(run.exitCode).toBe(1);
  expect(runJson(onlyRun(sb)).nod.outbox?.errors.join("\n")).toContain("F1");
  expect(machine(readFileSync(seeded.path, "utf8")).reviewed?.commit).toBe(previous);
});

test("round two: a complete outbox without rerun is rejected without leaving a running record", async () => {
  const sb = sandbox();
  const run = await sb.start([], { scenario: { outbox: { status: "complete", head: "{{head}}", findings: [], triage: [], workLog: "Reviewed." } } });
  expect(run.exitCode).toBe(1);
  const record = runJson(onlyRun(sb));
  expect(record.status).toBe("finished");
  expect(record.nod.outbox?.errors.join("\n")).toContain("rerun");
});

test("round two: a stopped outbox without an observed seat failure still fails", async () => {
  const sb = sandbox();
  const run = await sb.start([], { scenario: complete({ status: "stopped", workLog: "Stopped without a seat failure." }) });
  expect(run.exitCode).toBe(1);
  expect(run.stdout).toContain("stopped");
  expect(runJson(onlyRun(sb)).nod.complete).toBe(false);
});

test("round two: a generated findings list can be read after a quoted code fence in a command", async () => {
  const sb = sandbox();
  sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([]) });
  const previous = sb.head;
  const f = finding("F1", { command: "printf '%s\\n' '\n```json interrogate-findings\nexample\n```\n'" });
  expect((await sb.start(["--issue", ISSUE], { scenario: complete({ findings: [f] }) })).exitCode).toBe(0);
  const content = readFileSync(sb.nodDocuments()[0]!.path, "utf8");
  const body = content.slice(content.indexOf("\n") + 1);
  sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([{ id: 100, kind: "doc", title: TITLE }]) }, [{ title: TITLE, issues: [ISSUE], body }]);
  sb.commit({ "math.js": "export const answer = 42;\n" });
  const next = await sb.start(["--issue", ISSUE], { scenario: complete({
    rerun: { startedAt: "{{now}}", finishedAt: "{{now}}", findings: ["F1"] },
    findings: [{ ...f, firstFound: previous }],
  }) });
  expect(next.exitCode).toBe(0);
});

describe("入力の書き出しと範囲", () => {
  test("指摘の一覧の Document が無ければ1回目として PR 全体を範囲にし、既出の一覧（空）と重複確認用の Issue の一覧を入力に書く", async () => {
    const sb = sandbox();
    sb.nod({
      [`--json issue show ${ISSUE}`]: issueShow([]),
      [ALL_ISSUES]: JSON.stringify([{ id: "T-9", title: "古い不具合", status: "triage", description: "x".repeat(2000) }]),
    });
    await sb.start(["--issue", ISSUE]);
    const dir = onlyRun(sb);
    const record = runJson(dir);

    expect(record.target).toMatchObject({ round: 1, scope: "whole-pr", range: `${sb.base}..${sb.head}`, previous: null });
    expect(record.target.scopeReasons.join("\n")).toContain("round 1");
    expect(JSON.parse(readFileSync(join(dir, "inputs/previous-findings.json"), "utf8"))).toEqual({ issue: ISSUE, document: null, reviewed: null, rounds: [], findings: [] });
    const known = JSON.parse(readFileSync(join(dir, "inputs/known-issues.json"), "utf8"));
    expect(known).toEqual([{ id: "T-9", title: "古い不具合", status: "triage", summary: expect.any(String) }]);
    expect(known[0].summary.length).toBeLessThanOrEqual(500);
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief).toContain("- Round: 1, the whole PR");
    expect(brief).toContain(join(dir, "inputs/previous-findings.json"));
    expect(brief).toContain(join(dir, "inputs/known-issues.json"));
    for (const seat of record.seats) expect(readFileSync(seat.assignment, "utf8")).toContain("Known findings: none");
  });

  test("round three: duplicate-check input includes done and canceled Issues", async () => {
    const sb = sandbox();
    sb.nod({
      [`--json issue show ${ISSUE}`]: issueShow([]),
      [ALL_ISSUES]: JSON.stringify([
        { id: ISSUE, title: "Current", status: "in_progress" },
        { id: "T-8", title: "Handled", status: "done" },
        { id: "T-9", title: "Dismissed", status: "canceled" },
      ]),
    });
    await sb.start(["--issue", ISSUE], { scenario: complete({ findings: [] }) });
    const file = join(onlyRun(sb), "inputs/known-issues.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([
      { id: "T-8", title: "Handled", status: "done", summary: "" },
      { id: "T-9", title: "Dismissed", status: "canceled", summary: "" },
    ]);
  });

  test.each([["spec", undefined], ["plan", " \n"]] as const)("round three: missing %s body prevents launch", async (kind, content) => {
    const sb = sandbox();
    sb.nod({
      [`--json issue show ${ISSUE}`]: issueShow([{ id: 41, kind, title: "Requirements" }]),
      "--json doc show 41": JSON.stringify({ id: 41, content }),
    });
    const run = await sb.start(["--issue", ISSUE], { scenario: complete({ findings: [] }) });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Document 41");
    expect(run.stderr).toContain(kind);
    expect(runJson(onlyRun(sb)).status).toBe("not-started");
    expect(sb.record()).toBeUndefined();
    expect(writes(sb.nodCalls())).toEqual([]);
  });

  test("2回目は前回レビューした版からの差分を範囲にし、既出の一覧を入力と担当の割り当てに渡し、clone に前回の版と基点の版を含める", async () => {
    const sb = sandbox();
    const previous = sb.head;
    // 基点のブランチが進み、基点の版が head の祖先でなくなる（merge-base は変わらない）
    sb.git(sb.repo, "checkout", "-q", "main");
    sb.commit({ "NOTES.md": "main moved\n" }, "main moves");
    const base = sb.git(sb.repo, "rev-parse", "HEAD");
    sb.git(sb.repo, "checkout", "-q", "feature");
    const head = sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix");
    withPrevious(sb, { commit: previous }, [finding("F1", { firstFound: previous, lastChecked: previous })]);
    await sb.start(["--issue", ISSUE]);
    const dir = onlyRun(sb);
    const record = runJson(dir);

    expect(record.target).toMatchObject({ round: 2, scope: "since-previous", range: `${previous}..${head}`, prRange: `${sb.base}..${head}`, base, mergeBase: sb.base });
    expect(record.target.previous).toMatchObject({ commit: previous, baseRef: "main", mergeBase: sb.base, round: 1 });
    expect(record.target.scopeReasons).toEqual([]);
    const input = JSON.parse(readFileSync(join(dir, "inputs/previous-findings.json"), "utf8"));
    expect(input.document).toMatchObject({ id: 100 });
    expect(input.findings.map((f: { id: string }) => f.id)).toEqual(["F1"]);
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief).toContain("- Round: 2, the changes since the previous reviewed version");
    expect(brief).toContain(`- Range: \`${previous}..${head}\``);
    expect(brief).toContain(`- Previous reviewed version: \`${previous}\``);
    for (const place of [...record.seats, record.rerun!]) {
      for (const sha of [head, previous, base, sb.base]) expect(sb.git(place.repo, "cat-file", "-t", sha)).toBe("commit");
      expect(sb.git(place.repo, "rev-parse", "HEAD")).toBe(head);
    }
    for (const seat of record.seats) {
      const assignment = readFileSync(seat.assignment, "utf8");
      expect(assignment).toContain("F1 title");
      expect(assignment).toContain("F1 cause");
      expect(assignment).toContain(previous);
      expect(assignment).toContain(base);
    }
  });

  test.each([
    ["人が全体を指定した", "whole", "a person asked for the whole PR"],
    ["前回の版が head の祖先でない", "not-ancestor", "is not an ancestor of the head"],
    ["前回の版を取り出せない", "missing", "cannot be retrieved"],
    ["マージ先が変わった", "base-ref", "the base branch changed"],
    ["merge base が変わった", "merge-base", "the merge-base changed"],
  ])("%sときは PR 全体をレビューし、理由を記録と依頼に書く", async (_label, kind, reason) => {
    const sb = sandbox();
    let previous = sb.head;
    const reviewed: Reviewed = { commit: previous };
    if (kind === "not-ancestor") {
      sb.git(sb.repo, "checkout", "-q", "-b", "other", "main");
      previous = sb.commit({ "other.js": "1\n" }, "other");
      sb.git(sb.repo, "checkout", "-q", "feature");
      reviewed.commit = previous;
    }
    if (kind === "missing") reviewed.commit = "f".repeat(40);
    if (kind === "base-ref") reviewed.baseRef = "develop";
    if (kind === "merge-base") reviewed.mergeBase = "e".repeat(40);
    const head = sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix");
    withPrevious(sb, reviewed, [finding("F1", { firstFound: reviewed.commit, lastChecked: reviewed.commit })]);
    await sb.start(["--issue", ISSUE, ...(kind === "whole" ? ["--whole-pr"] : [])]);
    const dir = onlyRun(sb);
    const record = runJson(dir);

    expect(record.target).toMatchObject({ round: 2, scope: "whole-pr", range: `${sb.base}..${head}` });
    expect(record.target.scopeReasons.join("\n")).toContain(reason);
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief).toContain("- Round: 2, the whole PR");
    expect(brief).toContain(reason);
  });

  test("前回レビューした版が head と同じなら、新しい差分が無いので起動しない", async () => {
    const sb = sandbox();
    withPrevious(sb, { commit: sb.head }, []);
    const run = await sb.start(["--issue", ISSUE]);

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("前回レビューした版");
    expect(sb.record()).toBeUndefined();
  });

  test("Issue の指摘の一覧の Document の機械が読む部分が壊れていれば起動しない", async () => {
    const sb = sandbox();
    sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([{ id: 100, kind: "doc", title: TITLE }]) }, [{ title: TITLE, issues: [ISSUE], body: `\n${BLOCK}\n{ broken\n\`\`\`\n` }]);
    const run = await sb.start(["--issue", ISSUE]);

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("Document 100");
    expect(sb.record()).toBeUndefined();
  });
});

describe("親の予定から nod への書き込み", () => {
  test("1回目: PR より前からある問題を Triage に起票して関連付け、既存の Issue にはリンクし、指摘の一覧の Document を作って Issue にリンクし、作業ログに件数を残す", async () => {
    const sb = sandbox();
    sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([]), [ALL_ISSUES]: JSON.stringify([{ id: "T-9", title: "古い不具合", status: "triage", description: "d" }]) });
    const run = await sb.start(["--issue", ISSUE], {
      scenario: complete({
        findings: [
          finding("F1"),
          finding("F2", { section: "preexisting", origin: "fails at the base: same command exits 1" }),
          finding("F3", { section: "preexisting", origin: "fails at the base: exit 1" }),
        ],
        triage: [
          { finding: "F2", action: "create", title: "average の古い不具合", description: "基点の版でも失敗する。", duplicateCheck: "no Issue in known-issues.json has this cause" },
          { finding: "F3", action: "link", issue: "T-9", duplicateCheck: "T-9 has the same cause" },
        ],
        workLog: "Round 1 of T-1: three verified findings.",
      }),
    });
    const dir = onlyRun(sb);
    const record = runJson(dir);
    const head = sb.head;

    expect(run.stdout).not.toContain("人が見るべきこと");
    expect(run.exitCode).toBe(0);
    const w = writes(sb.nodCalls());
    expect(w.map((c) => c.argv.slice(1, 3).join(" "))).toEqual(["issue create", "issue relate", "doc create", "issue log"]);
    const [create, relate, doc, log] = w as [FakeNodCall, FakeNodCall, FakeNodCall, FakeNodCall];
    expect(create.argv).toEqual(["--json", "issue", "create", "--description=基点の版でも失敗する。", `--discovered-from=${ISSUE}`, "--", "average の古い不具合"]);
    expect(create.cwd).toBe(realpathSync(sb.repo));
    expect(relate.argv).toEqual(["--json", "issue", "relate", ISSUE, "--related=T-9"]);
    expect(doc.argv).toEqual(["--json", "doc", "create", "t-1-interrogate-findings.md", "--title", TITLE, "--kind", "doc", "--issue", ISSUE, "--body", "-"]);
    const list = machine(doc.stdin!);
    expect(list.reviewed).toMatchObject({ commit: head, baseRef: "main", mergeBase: sb.base, runId: record.runId, round: 1 });
    expect(list.findings.map((f) => [f.id, f.status, f.section, f.linkedIssues])).toEqual([
      ["F1", "open", "regular", []],
      ["F2", "open", "preexisting", ["TRI-1"]],
      ["F3", "open", "preexisting", ["T-9"]],
    ]);
    // 人が読める部分に、各指摘の項目がある
    for (const text of ["### F2: F2 title", "F2 cause", "exit code 1 because average([]) is NaN", "fails at the base", "TRI-1"]) expect(doc.stdin).toContain(text);
    expect(log.argv.slice(0, 6)).toEqual(["--json", "issue", "log", "--kind=progress", "--", ISSUE]);
    const text = log.argv[6]!;
    for (const part of ["前回のレビューが見逃した指摘: 0 件", "PR より前からある問題: 2 件", "TRI-1", "T-9", "Round 1 of T-1: three verified findings."]) expect(text).toContain(part);

    expect(record.nod).toMatchObject({ mode: "issue", complete: true, document: { id: 200, created: true }, workLog: { id: 1 } });
    expect(record.nod.triage).toEqual([
      { finding: "F2", action: "create", issue: "TRI-1" },
      { finding: "F3", action: "link", issue: "T-9" },
    ]);
    expect(record.nod.counts).toMatchObject({ missed: 0, preexisting: 2, new: 3 });
    // この回の指摘の一覧のファイルは、Document と同じ本文
    expect(readFileSync(record.outputs.findings, "utf8")).toBe(readFileSync(sb.nodDocuments().find((d) => d.id === 200)!.path, "utf8"));
  });

  test("2回目: 既出の指摘の状態を更新した一覧で Document を書き換え、前回の見逃しと再実行の時間を作業ログと記録に残し、PR の本文用の報告に直っていない指摘を入れる", async () => {
    const sb = sandbox();
    const previous = sb.head;
    const old = { firstFound: previous, lastChecked: previous };
    const seeded = withPrevious(sb, { commit: previous }, [
      finding("F1", old),
      finding("F2", old),
      finding("F3", { ...old, status: "deferred", note: "the author deferred it to T-20" }),
    ]);
    const head = sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix F1");
    const run = await sb.start(["--issue", ISSUE], {
      scenario: complete({
        rerun: { startedAt: "{{now}}", finishedAt: "{{now}}", findings: ["F1", "F2", "F3"] },
        findings: [
          finding("F1", { ...old, status: "fixed", lastChecked: "{{head}}" }),
          finding("F2", { ...old, status: "undetermined", note: "the command cannot start at this version" }),
          finding("F3", { ...old, status: "deferred", lastChecked: "{{head}}", note: "the author deferred it to T-20" }),
          finding("F4", { section: "missed", origin: `fails at the previous reviewed version ${previous} too` }),
          finding("F5"),
        ],
        workLog: "Round 2 of T-1.",
      }),
    });
    const dir = onlyRun(sb);
    const record = runJson(dir);

    expect(run.exitCode).toBe(0);
    const w = writes(sb.nodCalls());
    expect(w.map((c) => c.argv.slice(1, 3).join(" "))).toEqual(["issue log"]);
    const content = readFileSync(seeded.path, "utf8");
    expect(content.startsWith(`# ${TITLE}\n`)).toBe(true);
    const list = machine(content);
    expect(list.reviewed).toMatchObject({ commit: head, round: 2, runId: record.runId });
    expect(list.rounds.map((r) => [r.round, r.scope, r.head])).toEqual([
      [1, "whole-pr", previous],
      [2, "since-previous", head],
    ]);
    expect(list.findings.map((f) => [f.id, f.status, f.section])).toEqual([
      ["F1", "fixed", "regular"],
      ["F2", "undetermined", "regular"],
      ["F3", "deferred", "regular"],
      ["F4", "open", "missed"],
      ["F5", "open", "regular"],
    ]);
    expect(record.nod).toMatchObject({ mode: "issue", complete: true, document: { id: 100, created: false } });
    expect(record.nod.counts).toMatchObject({ missed: 1, preexisting: 0, new: 2, fixed: 1, open: 2, undetermined: 1, deferred: 1 });
    expect(record.nod.rerun).toMatchObject({ findings: ["F1", "F2", "F3"], withinRun: true });
    expect(record.nod.rerun!.durationMs).toBeGreaterThanOrEqual(0);
    const text = w[0]!.argv[6]!;
    for (const part of ["前回のレビューが見逃した指摘: 1 件", "PR より前からある問題: 0 件", "既出の指摘の再実行: 3 件", "Round 2 of T-1."]) expect(text).toContain(part);

    const pr = readFileSync(record.outputs.prReport, "utf8");
    for (const part of ["**F2**", "undetermined", "**F3**", "deferred", "**F4**", "**F5**", "Missed by the previous review", previous]) expect(pr).toContain(part);
    expect(pr).not.toContain("**F1**");
    expect(pr).toContain("Fixed since the previous review: F1");
    // 欄ごとに見出しの行と空行の後に指摘を並べ、行を区切り文字で繋がない（Markdown として読める）
    expect(pr).toContain("\n### Findings\n\n- **F2** [undetermined]");
    expect(pr).toContain("\n### Missed by the previous review\n\n- **F4** [open]");
    expect(pr).toContain("\n### Pre-existing problems (before this PR)\n\nNone.\n");
    expect(pr).not.toMatch(/^### .*,/m);
  });

  test("PR 全体を見直した回の PR の本文用の報告に、範囲とその理由を書く", async () => {
    const sb = sandbox();
    const previous = sb.head;
    withPrevious(sb, { commit: previous, baseRef: "develop" }, []);
    sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix");
    await sb.start(["--issue", ISSUE], { scenario: complete({ findings: [finding("F1")] }) });
    const record = runJson(onlyRun(sb));

    const pr = readFileSync(record.outputs.prReport, "utf8");
    expect(pr).toContain("the whole PR");
    expect(pr).toContain("the base branch changed");
    expect(pr).toContain("**F1**");
  });

  test("Issue のないレビューでも PR より前からある問題を Triage に起票し、Document と作業ログは書かない", async () => {
    const sb = sandbox();
    const run = await sb.start([], {
      scenario: complete({
        findings: [finding("F1", { section: "preexisting", origin: "fails at the base" })],
        triage: [{ finding: "F1", action: "create", title: "古い不具合", description: "基点でも失敗する", duplicateCheck: "none in known-issues.json" }],
      }),
    });
    const record = runJson(onlyRun(sb));

    expect(run.exitCode).toBe(0);
    const w = writes(sb.nodCalls());
    expect(w.map((c) => c.argv)).toEqual([["--json", "issue", "create", "--description=基点でも失敗する", "--", "古い不具合"]]);
    expect(w[0]!.cwd).toBe(realpathSync(sb.repo));
    expect(record.nod).toMatchObject({ mode: "no-issue", document: null, workLog: null, triage: [{ finding: "F1", action: "create", issue: "TRI-1" }] });
    expect(machine(readFileSync(record.outputs.findings, "utf8")).findings[0]!.linkedIssues).toEqual(["TRI-1"]);
  });

  test("--no-nod-write（評価の実行）では nod に書かず、書く予定の操作と本文を実行の記録に残す", async () => {
    const sb = sandbox();
    sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([]) });
    const run = await sb.start(["--issue", ISSUE, "--no-nod-write"], {
      scenario: complete({
        findings: [finding("F1", { section: "preexisting", origin: "fails at the base" })],
        triage: [{ finding: "F1", action: "create", title: "古い不具合", description: "基点でも失敗する", duplicateCheck: "none" }],
        workLog: "Round 1.",
      }),
    });
    const record = runJson(onlyRun(sb));

    expect(run.exitCode).toBe(0);
    expect(writes(sb.nodCalls())).toEqual([]);
    expect(record.args.nodWrite).toBe(false);
    expect(record.nod.mode).toBe("off");
    expect(record.nod.operations.map((o) => [o.op, o.status])).toEqual([
      ["issue-create", "skipped"],
      ["doc-create", "skipped"],
      ["issue-log", "skipped"],
    ]);
    expect(record.nod.operations[0]!.argv).toContain("--description=基点でも失敗する");
    expect(record.nod.operations[1]!.body).toBe(readFileSync(record.outputs.findings, "utf8").slice(`# ${TITLE}\n\n`.length));
    expect(record.nod.operations[2]!.argv.join(" ")).toContain("Round 1.");
    expect(existsSync(record.outputs.prReport)).toBe(true);
    // 書かなかった Document と前回レビューした版を、作れなかった・進めたと伝えない
    expect(run.stdout).toContain(`指摘の一覧: ${record.outputs.findings}（nod の Document には書いていません）`);
    expect(run.stdout).not.toContain("作れませんでした");
    expect(run.stdout).not.toContain("前回レビューした版をこの回の head に進めました");
    expect(run.stdout).toContain("この回は揃いましたが、nod に書かないので、指摘の一覧と前回レビューした版を変えていません。");
  });

  test("round three: dry-run records the existing Issue link without writing it", async () => {
    const sb = sandbox();
    sb.nod({ [`--json issue show ${ISSUE}`]: issueShow([]) });
    const run = await sb.start(["--issue", ISSUE, "--no-nod-write"], {
      scenario: complete({
        findings: [finding("F1", { section: "preexisting", origin: "fails at the base" })],
        triage: [{ finding: "F1", action: "link", issue: "T-9", duplicateCheck: "Matches T-9." }],
      }),
    });
    const record = runJson(onlyRun(sb));
    expect(run.exitCode).toBe(0);
    expect(writes(sb.nodCalls())).toEqual([]);
    expect(machine(readFileSync(record.outputs.findings, "utf8")).findings[0]!.linkedIssues).toEqual(["T-9"]);
    expect(record.nod.triage).toEqual([{ finding: "F1", action: "link", issue: "T-9" }]);
    expect(record.nod.operations[0]).toMatchObject({ op: "issue-relate", status: "skipped", id: null });
    expect(record.nod.workLog?.text).toContain("既存の Issue にリンク予定 T-9");
    expect(record.nod.workLog?.id).toBeNull();
  });

  test.each([
    ["既出の指摘を落とした", [finding("F2")], [], "F1"],
    ["PR より前からある問題の重複の判断が無い", [finding("F1", { status: "fixed" }), finding("F2", { section: "preexisting", origin: "fails at the base" })], [], "F2"],
    ["前回の見逃しに、前回の版での実行も未確認の記録も無い", [finding("F1"), finding("F2", { section: "missed" })], [], "F2"],
  ])("親の予定が決まりに合わない（%s）なら nod に書かず、理由を記録して 1 で終わる", async (_label, findings, triage, id) => {
    const sb = sandbox();
    const previous = sb.head;
    const seeded = withPrevious(sb, { commit: previous }, [finding("F1", { firstFound: previous, lastChecked: previous })]);
    const before = readFileSync(seeded.path, "utf8");
    sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix");
    const run = await sb.start(["--issue", ISSUE], { scenario: complete({ rerun: { startedAt: "{{now}}", finishedAt: "{{now}}", findings: ["F1"] }, findings, triage }) });
    const record = runJson(onlyRun(sb));

    expect(run.exitCode).toBe(1);
    expect(writes(sb.nodCalls())).toEqual([]);
    expect(readFileSync(seeded.path, "utf8")).toBe(before);
    expect(record.nod.outbox!.errors.join("\n")).toContain(id);
    expect(record.problems.join("\n")).toContain("nod の予定");
  });

  test("担当が使えずに止まった回は、作業ログだけを書き、指摘の一覧と前回レビューした版を変えない", async () => {
    const sb = sandbox();
    const previous = sb.head;
    const seeded = withPrevious(sb, { commit: previous }, [finding("F1", { firstFound: previous, lastChecked: previous })]);
    const before = readFileSync(seeded.path, "utf8");
    sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix");
    const run = await sb.start(["--issue", ISSUE], {
      scenario: { seats: { astra: { error: "usage limit reached" } }, outbox: { status: "stopped", head: "{{head}}", workLog: "Stopped: astra unusable (usage limit reached)." } },
    });
    const record = runJson(onlyRun(sb));

    expect(run.exitCode).toBe(1);
    expect(writes(sb.nodCalls()).map((c) => c.argv.slice(1, 3).join(" "))).toEqual(["issue log"]);
    expect(writes(sb.nodCalls())[0]!.argv[6]).toContain("Stopped: astra unusable");
    expect(readFileSync(seeded.path, "utf8")).toBe(before);
    expect(record.nod.complete).toBe(false);
  });

  test("既出の指摘の再実行の時刻が実行の外なら、人が見るべきことに書く", async () => {
    const sb = sandbox();
    const previous = sb.head;
    withPrevious(sb, { commit: previous }, [finding("F1", { firstFound: previous, lastChecked: previous })]);
    sb.commit({ "math.js": "export const fixed = 1;\n" }, "fix");
    const run = await sb.start(["--issue", ISSUE], {
      scenario: complete({
        rerun: { startedAt: "2020-01-01T00:00:00.000Z", finishedAt: "2020-01-01T00:01:00.000Z", findings: ["F1"] },
        findings: [finding("F1", { firstFound: previous, status: "open" })],
      }),
    });
    const record = runJson(onlyRun(sb));

    expect(run.exitCode).toBe(1);
    expect(record.nod.rerun).toMatchObject({ withinRun: false, durationMs: 60000 });
    expect(record.problems.join("\n")).toContain("再実行");
  });
});
