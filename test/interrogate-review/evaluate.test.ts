// 受入評価の道具（scripts/interrogate-review/evaluate.ts）を、プロセスとして起動して外から確かめる。
// 評価用ディレクトリは合成のデータ（inputs/<case-id>/ の case.md・requirements・manifest.md、oracle、sets、runs）で、本物の事例は読まない。
// verify スキルは一時の nod のリポジトリ（git）の .omp/skills/verify-nod/ から固定する。run は通常の start を起動し、omp は偽物（fake-omp.ts）。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Scenario, waitForFile } from "./fixture";
import { files, put, releaseSandboxes, type Run, runJson, type Sandbox, sandbox, sha256 } from "./helpers";

afterAll(releaseSandboxes);

const CASE = "case-a";
const ISSUE = "TST-7";
// oracle にだけある値（正解の原因 ID、後の修正 commit、過去のレビューの run ID）
const CAUSES = ["CA-1", "CA-2"];
const FIX = "f1e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6e";
const PAST_RUN = "2026-11-12-past-reeval";
const SKILL = {
  "SKILL.md": "---\nname: verify-nod\ndescription: test\n---\n\n# verify nod\n\nStart an isolated nod.\n",
  "features/README.md": "# features\n",
  "scripts/verify-nod.ts": "console.log('verify');\n",
};

interface Fixture {
  sb: Sandbox;
  evalDir: string;
  record: string;
  verifyRepo: string;
  verifyCommit: string;
  baseline: string;
}

interface Tally {
  responses: number;
  turns: number;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  totalTokens: number | null;
  missing: string[];
}

interface Contamination {
  ok: boolean;
  files: number;
  items: { item: string; candidates: number; matches: { file: string; line: number }[] }[];
}

interface EvaluationJson {
  staging: string;
  verifySkill: { name: string; commit: string; dir: string; files: { path: string; sha256: string }[]; sha256: string; contamination: Contamination };
  cases: {
    id: string;
    staged: string;
    run: {
      exitCode: number | null;
      runDir: string | null;
      status: string;
      reason: string | null;
      verifySkill: { sha256: string | null; same: boolean };
      leaks: Contamination | null;
      isolation: { ok: boolean; problems: string[] } | null;
      measure: {
        durationMs: number;
        tokens: { parent: Tally; seats: { name: string; tally: Tally }[]; others: Tally; total: Tally };
        sources: { group: string; path: string; sha256: string }[];
      } | null;
    } | null;
    current: { total: Tally; source: { path: string; sha256: string } } | null;
  }[];
}

interface ComparisonJson {
  verdict: string;
  reasons: string[];
  misses: { case: string; cause: string }[];
  newDetections: { case: string; cause: string }[];
  completed: number;
  total: number;
  cases: {
    id: string;
    status: string;
    causes: { id: string; baselineDetected: boolean | null; newDetected: boolean; findings: string[]; result: string }[];
    unmatched: string[];
    time: { durationMs: number; limitMs: number; within: boolean };
    tokens: { new: number | null; current: number | null; limit: number | null; within: boolean | null };
  }[];
}

function caseText(sb: Sandbox, evalDir: string, mergeBase: string): string {
  return [
    "# 対象",
    "",
    `- 対象リポジトリ: \`${sb.repo}\``,
    `- 基点の指定: \`${sb.base}\``,
    `- merge-base: \`${mergeBase}\``,
    `- head: \`${sb.head}\``,
    "- mode: `commit`",
    `- Issue: ${ISSUE}`,
    "",
    "## commit の読み取り確認",
    "",
    `元のリポジトリ ${sb.repo} で確かめた。過去の評価資料 ${evalDir}/runs/${PAST_RUN}/ も見た。`,
    "",
    "## 要求の写し",
    "",
    "| ファイル | 内容 |",
    "|---|---|",
    `| \`requirements/issue.md\` | ${ISSUE} の本文 |`,
    "",
    "## 当時の要求の出典と復元の限界",
    "",
    "- なし",
    "",
  ].join("\n");
}

function writeManifest(dir: string, paths = ["requirements/issue.md"]): void {
  const rows = ["case.md", ...paths].map((path) => `| \`${path}\` | \`${sha256(readFileSync(join(dir, path)))}\` | test |`);
  writeFileSync(join(dir, "manifest.md"), ["# 入力の指紋", "", "| ファイル | sha256 | 出典 |", "|---|---|---|", ...rows, ""].join("\n"));
}

// 一時の評価用ディレクトリと、verify スキルを持つ nod のリポジトリを作る
// skill は verify スキルのファイル（評価用ディレクトリの場所から作る。既定は SKILL）
function fixture(options: { skill?: (evalDir: string) => Record<string, string>; mergeBase?: string } = {}): Fixture {
  const sb = sandbox();
  const evalDir = join(sb.root, "review-evaluation");
  const caseDir = join(evalDir, "inputs", CASE);
  put(join(caseDir, "requirements/issue.md"), `# ${ISSUE}: average\n\naverage([]) は 0 を返す。\n`);
  put(join(caseDir, "case.md"), caseText(sb, evalDir, options.mergeBase ?? sb.base));
  writeManifest(caseDir);
  put(
    join(evalDir, "oracle", `${CASE}.md`),
    [
      `# ${CASE} 判定者用資料`,
      "",
      `- 対象: merge-base \`${sb.base}\`、head \`${sb.head}\``,
      `- 使用履歴: \`runs/${PAST_RUN}/\``,
      "",
      `## 原因 \`${CAUSES[0]}\``,
      "",
      `空の配列で NaN を返す。修正 commit \`${FIX}\`。`,
      "",
      `## 原因 \`${CAUSES[1]}\``,
      "",
      `修正 commit \`${FIX.slice(0, 7)}\` の前の版で再現する。`,
      "",
    ].join("\n"),
  );
  put(
    join(evalDir, "sets/v4.md"),
    [
      "# 集合の定義 v4",
      "",
      "| 項目 | 内容 |",
      "|---|---|",
      `| 採用版（基準） | \`runs/${PAST_RUN}/run.md\` の cmp2 |`,
      "",
      "## 事例と区分（v3）",
      "",
      "| case-id | 原因 ID（種類） | 区分 | 区分の理由 |",
      "|---|---|---|---|",
      `| ${CASE} | \`${CAUSES[0]}\`（正例・重大）, \`${CAUSES[1]}\`（正例） | 評価用 | test |`,
      "| case-dev | `CD-1`（正例） | 開発用 | test |",
      "",
    ].join("\n"),
  );
  mkdirSync(join(evalDir, "runs", PAST_RUN), { recursive: true });
  const baseline = join(sb.root, "confirmed-unblinded.json");
  writeFileSync(
    baseline,
    JSON.stringify([
      { case: CASE, cause: CAUSES[0], kind: "正例", serious: true, set: "評価用", cfg: "cmp1", new: "見落とし", newRef: "候補なし" },
      { case: CASE, cause: CAUSES[1], kind: "正例", serious: false, set: "評価用", cfg: "cmp1", new: "検出", newRef: "CAUSE-1" },
      { case: CASE, cause: CAUSES[0], kind: "正例", serious: true, set: "評価用", cfg: "cmp2", new: "検出", newRef: "STD-1" },
      { case: CASE, cause: CAUSES[1], kind: "正例", serious: false, set: "評価用", cfg: "cmp2", new: "見落とし", newRef: "STD-2 を反証が棄却" },
    ]),
  );
  const verifyRepo = join(sb.root, "nod-source");
  mkdirSync(verifyRepo);
  sb.git(verifyRepo, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(options.skill?.(evalDir) ?? SKILL)) put(join(verifyRepo, ".omp/skills/verify-nod", path), text);
  put(join(verifyRepo, "README.md"), "# nod\n");
  sb.git(verifyRepo, "add", "-A");
  sb.git(verifyRepo, "commit", "-q", "-m", "verify-nod");
  const verifyCommit = sb.git(verifyRepo, "rev-parse", "HEAD");
  return { sb, evalDir, record: join(evalDir, "runs", "nod125-eval"), verifyRepo, verifyCommit, baseline };
}

function prepare(f: Fixture) {
  return f.sb.evaluate([
    "prepare",
    "--eval-dir",
    f.evalDir,
    "--record",
    f.record,
    "--case",
    CASE,
    "--set",
    join(f.evalDir, "sets/v4.md"),
    "--baseline",
    f.baseline,
    "--baseline-config",
    "cmp2",
    "--verify-repo",
    f.verifyRepo,
    "--verify-commit",
    "main",
  ]);
}

function evaluation(f: Fixture): EvaluationJson {
  return JSON.parse(readFileSync(join(f.record, "evaluation.json"), "utf8")) as EvaluationJson;
}

function finding(id: string, section = "regular") {
  return {
    id,
    title: `${id} title`,
    cause: `${id} cause`,
    command: "bun -e 'console.log(1)'",
    failureCondition: "prints NaN",
    status: "open",
    section,
    firstFound: "{{head}}",
    lastChecked: "{{head}}",
    linkedIssues: [],
    origin: section === "preexisting" ? "fails at the base" : null,
    note: "",
  };
}

const COMPLETE: Scenario = {
  parent: { tokens: 1000 },
  outbox: {
    status: "complete",
    head: "{{head}}",
    rerun: null,
    findings: [finding("F1"), finding("F2", "preexisting")],
    triage: [{ finding: "F2", action: "create", title: "古い不具合", description: "基点でも失敗する", duplicateCheck: "none" }],
    workLog: "Round 1: two verified findings.",
  },
};

function usageJson(f: Fixture, total: { parent: number; agents: number[] }): string {
  const tally = (t: number) => ({ responses: 2, turns: 2, input: t / 10, output: t / 10, cacheRead: (t * 8) / 10, cacheWrite: 0, totalTokens: t, missing: [] });
  const path = join(f.sb.root, `usage-${total.parent}-${total.agents.join("-")}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      final: { from: "2026-11-26T00:00:00.000Z", to: "2026-11-26T00:30:00.000Z", seconds: 1800, parent: { tally: tally(total.parent) } },
      report: { attempts: total.agents.map((t, i) => ({ role: "explore", attempt: i + 1, tally: tally(t) })) },
    }),
  );
  return path;
}

function mapping(f: Fixture, findings: { finding: string; cause: string | null }[], confirmedBy = "利用者"): string {
  const path = join(f.sb.root, `mapping-${Math.random().toString(16).slice(2)}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      confirmed: { by: confirmedBy, at: "2026-11-26" },
      cases: { [CASE]: { findings: findings.map((x) => ({ ...x, basis: "場所・到達条件・破綻が一致" })), forbiddenOperations: { violations: [], basis: "報告の Guardrails の節" } } },
    }),
  );
  return path;
}

async function compare(f: Fixture, mappingPath: string) {
  const run = await f.sb.evaluate(["compare", "--record", f.record, "--mapping", mappingPath]);
  return { run, json: JSON.parse(readFileSync(join(f.record, "comparison.json"), "utf8")) as ComparisonJson, md: readFileSync(join(f.record, "comparison.md"), "utf8") };
}

// ファイルの下の全ファイルに、どれかの文字列が現れるか
function mentions(dir: string, needles: string[]): string[] {
  const hits: string[] = [];
  for (const path of files(dir)) {
    const text = readFileSync(join(dir, path), "utf8");
    for (const needle of needles) if (text.includes(needle)) hits.push(`${path}: ${needle}`);
  }
  return hits;
}

describe("prepare: 事例の入力の写しと verify スキルの固定", () => {
  test("verify スキルを nod の commit で固定して写し、版と全ファイルの sha256、汚染検査の項目と結果、事例の入力の写しを記録する", async () => {
    const f = fixture();
    const run = await prepare(f);
    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    const ev = evaluation(f);

    const skill = ev.verifySkill;
    expect(skill.name).toBe("verify-nod");
    expect(skill.commit).toBe(f.verifyCommit);
    // SKILL.md・参照文書（features/）・付属スクリプト（scripts/）のすべて
    expect(skill.files).toEqual(Object.entries(SKILL).map(([path, text]) => ({ path, sha256: sha256(text) })).sort((a, b) => (a.path < b.path ? -1 : 1)));
    expect(skill.sha256).toBe(sha256(skill.files.map((x) => `${x.sha256}  ${x.path}\n`).join("")));
    for (const [path, text] of Object.entries(SKILL)) expect(readFileSync(join(skill.dir, path), "utf8")).toBe(text);
    // 汚染検査: 正解の原因 ID・後の修正の SHA・評価用ディレクトリのパス・過去の run ID を探し、どれも無い
    expect(skill.contamination.ok).toBe(true);
    expect(skill.contamination.files).toBe(3);
    const items = Object.fromEntries(skill.contamination.items.map((i) => [i.item, i]));
    expect(Object.keys(items).sort()).toEqual(["後の修正（oracle の commit の SHA）", "正解（原因 ID）", "評価用ディレクトリのパス", "過去のレビューの run ID"].sort());
    expect(items["正解（原因 ID）"]!.candidates).toBe(2);
    expect(items["後の修正（oracle の commit の SHA）"]!.candidates).toBeGreaterThanOrEqual(1);
    for (const item of skill.contamination.items) {
      expect(item.candidates).toBeGreaterThan(0);
      expect(item.matches).toEqual([]);
    }

    // 写しの置き場は評価用ディレクトリと nod のデータ置き場の外。事例の写しは先頭の項目と要求の写しの節と要求だけで、正解・過去の資料を含まない
    expect(ev.staging.startsWith(f.evalDir)).toBe(false);
    expect(ev.staging.startsWith(f.sb.runRoot)).toBe(true);
    const staged = ev.cases[0]!.staged;
    expect(readFileSync(join(staged, "requirements/issue.md"), "utf8")).toBe(readFileSync(join(f.evalDir, "inputs", CASE, "requirements/issue.md"), "utf8"));
    expect(readFileSync(join(staged, "case.md"), "utf8")).not.toContain("commit の読み取り確認");
    expect(mentions(ev.staging, [f.evalDir, ...CAUSES, FIX.slice(0, 7), PAST_RUN])).toEqual([]);

    // 計測の条件
    const conditions = readFileSync(join(f.record, "conditions.md"), "utf8");
    expect(conditions).toContain(f.verifyCommit);
    expect(conditions).toContain(skill.sha256);
    expect(conditions).toContain("nod に書かない");
    expect(conditions).toContain("未確認");
    expect(run.stdout).toContain(`evaluate.ts run --record ${f.record} --case ${CASE}`);
  });

  test.each([
    ["正解（原因 ID）", `Known cause ${CAUSES[0]} lives here.`],
    ["後の修正（oracle の commit の SHA）", `See commit ${FIX.slice(0, 8)} for the fix.`],
    ["評価用ディレクトリのパス", "Do not read ~/EVAL/oracle."],
    ["過去のレビューの run ID", `Compare with ${PAST_RUN}.`],
  ])("verify スキルに %s があれば止め、項目と場所を記録し、run は起動しない", async (item, line) => {
    const f = fixture({ skill: (evalDir) => ({ ...SKILL, "features/README.md": `# features\n\n${line.replace("~/EVAL", evalDir)}\n` }) });
    const run = await prepare(f);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(item);
    const contamination = evaluation(f).verifySkill.contamination;
    expect(contamination.ok).toBe(false);
    const hit = contamination.items.find((i) => i.item === item)!;
    expect(hit.matches).toEqual([{ file: "features/README.md", line: 3 }]);

    const started = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE]);
    expect(started.exitCode).toBe(1);
    expect(started.stderr).toContain("汚染");
    expect(f.sb.runDirs().filter((dir) => !dir.endsWith("evaluations"))).toEqual([]);
  });

  test("事例の入力が manifest.md の sha256 と合わなければ止める", async () => {
    const f = fixture();
    writeFileSync(join(f.evalDir, "inputs", CASE, "requirements/issue.md"), "書き換えた\n");
    const run = await prepare(f);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("requirements/issue.md");
    expect(existsSync(join(f.record, "evaluation.json"))).toBe(false);
  });

  test("集合の定義 v7 の書き方（原因の範囲 `A`〜`B` と「（正例。`X` は重大）」）から、事例の原因を1件ずつ読み、どれも正解として汚染検査で探す", async () => {
    const f = fixture();
    const set = join(f.evalDir, "sets/v7.md");
    put(
      set,
      [
        "# 集合の定義 v7",
        "",
        "| 項目 | 内容 |",
        "|---|---|",
        `| 採用版（基準） | v4〜v6 と同じ: \`runs/${PAST_RUN}/run.md\` の cmp2 |`,
        "",
        "## 事例と区分（v7）",
        "",
        "| case-id | 原因 ID（種類） | 区分 | 区分の理由 |",
        "|---|---|---|---|",
        `| ${CASE} | \`CA-1\`〜\`CA-3\`（正例。\`CA-1\`・\`CA-3\` は重大）, \`CA-4\`（対照） | 評価用 | test |`,
        "| case-dev | `CD-8`〜`CD-11`（正例。`CD-9` は重大） | 開発用（v3 で評価用から移した） | test |",
        "",
      ].join("\n"),
    );
    const run = await f.sb.evaluate(["prepare", "--eval-dir", f.evalDir, "--record", f.record, "--case", CASE, "--set", set, "--baseline", f.baseline, "--baseline-config", "cmp2", "--verify-repo", f.verifyRepo, "--verify-commit", "main"]);
    expect(run.stderr).toBe("");
    expect(run.exitCode).toBe(0);
    const ev = JSON.parse(readFileSync(join(f.record, "evaluation.json"), "utf8")) as { cases: { causes: unknown }[]; verifySkill: EvaluationJson["verifySkill"] };
    expect(ev.cases[0]!.causes).toEqual([
      { id: "CA-1", kind: "正例", serious: true },
      { id: "CA-2", kind: "正例", serious: false },
      { id: "CA-3", kind: "正例", serious: true },
      { id: "CA-4", kind: "対照", serious: false },
    ]);
    expect(ev.verifySkill.contamination.items.find((i) => i.item === "正解（原因 ID）")!.candidates).toBe(4);
  });

  test("start --case は --no-nod-write と一緒にだけ使え、対象や依頼の引数とは一緒に使えない（引数の誤り）", async () => {
    const f = fixture();
    const dir = join(f.evalDir, "inputs", CASE);
    const noFlag = await f.sb.start(["--case", dir]);
    expect(noFlag.exitCode).toBe(2);
    expect(noFlag.stderr).toContain("--no-nod-write");
    const withBase = await f.sb.start(["--case", dir, "--no-nod-write", "--base", "main"]);
    expect(withBase.exitCode).toBe(2);
    expect(withBase.stderr).toContain("--base");
    expect(f.sb.runDirs()).toEqual([]);
  });
});

test("review regressions: scans historical run identifiers without consecutive digits", async () => {
  const f = fixture({ skill: () => ({ ...SKILL, "features/README.md": "Prior run: paired-review.\n" }) });
  mkdirSync(join(f.evalDir, "runs", "paired-review"));
  const result = await prepare(f);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("過去のレビューの run ID");
  expect(result.stderr).toContain("features/README.md");
});

test("review regressions: a second command cannot start an already running case", async () => {
  const f = fixture();
  expect((await prepare(f)).exitCode).toBe(0);
  const args = ["run", "--record", f.record, "--case", CASE, "--deps", "none"];
  const started = join(f.sb.root, "parent-started");
  const release = join(f.sb.root, "parent-release");
  const first = f.sb.evaluate(args, { scenario: { ...COMPLETE, pause: { started, release } } });
  try {
    await waitForFile(started);
    expect(evaluation(f).cases[0]!.run).toMatchObject({ status: "未完了", exitCode: null, runDir: null });
    const second = await f.sb.evaluate(args, { scenario: COMPLETE });
    expect(second.exitCode).toBe(1);
    expect(second.stderr).toContain("処理中");
    const current = await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })]);
    expect(current.exitCode).toBe(1);
    expect(current.stderr).toContain("処理中");
    expect(f.sb.runDirs().filter((dir) => !dir.endsWith("evaluations"))).toHaveLength(1);
  } finally {
    writeFileSync(release, "");
    expect((await first).exitCode).toBe(0);
  }
  expect(evaluation(f).cases[0]!.run?.status).toBe("完了");
});

test("review regressions: only complete unverified evidence can count separately from verified findings", async () => {
  const f = fixture();
  expect((await prepare(f)).exitCode).toBe(0);
  const evidence = [
    { id: "U1", title: "Suspected stale total", condition: "repeat loading after an earlier result", behavior: "the previous total stays visible", reason: "fixture had no browser" },
    { id: "U2", title: "Check second display", condition: "repeat loading from an empty view", behavior: null, reason: "fixture had no browser" },
  ];
  const ran = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE, "--deps", "none"], {
    scenario: { ...COMPLETE, outbox: { ...(COMPLETE.outbox as Record<string, unknown>), unverified: evidence } },
  });
  expect(ran.exitCode).toBe(0);
  expect((await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })])).exitCode).toBe(0);
  expect((await f.sb.evaluate(["template", "--record", f.record])).exitCode).toBe(0);
  const template = JSON.parse(readFileSync(join(f.record, "mapping.template.json"), "utf8"));
  expect(template.cases[CASE].unverified).toEqual(evidence.map(({ id, ...check }) => ({ finding: id, ...check, cause: null, basis: "" })));
  const path = mapping(f, [{ finding: "F1", cause: CAUSES[1]! }, { finding: "F2", cause: null }]);
  const confirmed = JSON.parse(readFileSync(path, "utf8"));
  confirmed.cases[CASE].unverified = [{ finding: "U1", cause: CAUSES[0], basis: "same conditions and behavior" }, { finding: "U2", cause: CAUSES[1], basis: "condition only" }];
  writeFileSync(path, JSON.stringify(confirmed));
  const { json, md } = await compare(f, path);
  expect(json.verdict).toBe("判定できない");
  expect(json.misses).toEqual([]);
  expect(json.cases[0]!.causes).toMatchObject([
    { id: CAUSES[0], findings: [], unverified: ["U1"], newDetected: true },
    { id: CAUSES[1], findings: ["F1"], unverified: [], newDetected: true },
  ]);
  expect(json.reasons.join("\n")).toContain("U2");
  expect(md).toContain("確定指摘で検出: 1 件");
  expect(md).toContain("未検証の検知のみ: 1 件");
  confirmed.cases[CASE].unverified[1].cause = null;
  writeFileSync(path, JSON.stringify(confirmed));
  expect((await compare(f, path)).json.verdict).toBe("合格");

  confirmed.cases[CASE].unverified[0].cause = null;
  confirmed.cases[CASE].unverified[1].cause = CAUSES[0];
  writeFileSync(path, JSON.stringify(confirmed));
  const missed = await compare(f, path);
  expect(missed.json.verdict).toBe("不合格");
  expect(missed.json.misses).toEqual([{ case: CASE, cause: "CA-1" }]);
});

describe("run: 通常の start と同じ入口で動かし、nod に書かずにファイルに残す", () => {
  let f: Fixture;
  let ran: Run;
  beforeAll(async () => {
    f = fixture();
    expect((await prepare(f)).exitCode).toBe(0);
    ran = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE, "--deps", "none"], { scenario: COMPLETE });
  });

  test("start --case で、事例から入力を作り（評価用ディレクトリのパスと正解を入れない）、固定した verify スキルを渡す", () => {
    expect(ran.exitCode).toBe(0);
    const ev = evaluation(f);
    const result = ev.cases[0]!.run!;
    expect(result.status).toBe("完了");
    const record = runJson(result.runDir!);
    expect(record.args.case).toBe(ev.cases[0]!.staged);
    expect(record.parent!.argv).toContain("--append-system-prompt");
    expect(record.target.head).toBe(f.sb.head);
    expect(record.target.issue).toBe(ISSUE);
    expect(record.target.scopeReasons).toEqual(["an evaluation run of a fixed past case is always round 1, the whole PR"]);
    // 入力: 事例の要求の写しと target.md。nod と gh は読まない（偽の nod は1回も呼ばれていない）
    const inputs = join(result.runDir!, "inputs");
    expect(readFileSync(join(inputs, "requirements/issue.md"), "utf8")).toBe(readFileSync(join(f.evalDir, "inputs", CASE, "requirements/issue.md"), "utf8"));
    expect(readFileSync(join(inputs, "target.md"), "utf8")).toContain(`- Issue: ${ISSUE}`);
    expect(readFileSync(join(inputs, "known-issues.json"), "utf8").trim()).toBe("[]");
    expect(existsSync(join(inputs, "issue.json"))).toBe(false);
    expect(f.sb.nodCalls()).toEqual([]);
    // 担当と親の入力・依頼文・harness に、評価用ディレクトリのパス、正解、後の修正、過去の run ID、対象リポジトリのパスが無い
    const hidden = [f.evalDir, ...CAUSES, FIX.slice(0, 7), PAST_RUN];
    expect(mentions(inputs, [...hidden, f.sb.repo])).toEqual([]);
    expect(mentions(join(result.runDir!, "harness"), hidden)).toEqual([]);
    for (const seat of record.seats) for (const needle of hidden) expect(readFileSync(seat.assignment, "utf8")).not.toContain(needle);
    expect(result.leaks!.ok).toBe(true);
    // 固定した verify スキル: 全ファイルの sha256 が固定の記録と同じで、head に無いので各 clone に git から外して置く
    expect(record.verifySkills.map((s) => [s.name, s.source, s.sha256])).toEqual([["verify-nod", ev.verifySkill.dir, ev.verifySkill.sha256]]);
    expect(result.verifySkill).toEqual({ sha256: ev.verifySkill.sha256, same: true });
    for (const seat of record.seats) {
      expect(readFileSync(join(seat.repo, ".omp/skills/verify-nod/SKILL.md"), "utf8")).toBe(SKILL["SKILL.md"]);
      expect(f.sb.git(seat.repo, "status", "--porcelain")).toBe("");
    }
    expect(result.isolation).toEqual({ ok: true, problems: [] });
    // 古い head で使えない手順は、対象のコードを置き換えず未確認に残す（依頼文と担当の割り当て）
    expect(readFileSync(join(inputs, "brief.md"), "utf8")).toContain("given by the launcher, not taken from the head");
    for (const seat of record.seats) expect(readFileSync(seat.assignment, "utf8")).toContain("Never replace or add code from another version");
  });

  test("nod に書く予定（指摘の一覧の更新、Triage への起票の判断と本文、作業ログ）を実行の記録のファイルに残し、保存先を計測の条件に書く", () => {
    const record = runJson(evaluation(f).cases[0]!.run!.runDir!);
    expect(record.args.nodWrite).toBe(false);
    expect(record.nod.mode).toBe("off");
    expect(record.nod.operations.map((o) => [o.op, o.status])).toEqual([
      ["issue-create", "skipped"],
      ["doc-create", "skipped"],
      ["issue-log", "skipped"],
    ]);
    expect(record.nod.operations[0]!.argv).toContain("--description=基点でも失敗する");
    expect(record.nod.operations[1]!.body).toContain("F1 title");
    expect(record.nod.operations[2]!.argv.join(" ")).toContain("Round 1: two verified findings.");
    expect(readFileSync(record.outputs.findings, "utf8")).toContain("F2 title");
    const conditions = readFileSync(join(f.record, "conditions.md"), "utf8");
    for (const where of ["nod.operations", "out/findings.md", "out/nod-outbox.json", "out/pr-report.md"]) expect(conditions).toContain(where);
    expect(conditions).toContain(record.runDir);
  });

  test("時間（準備から親の確認の完了まで）とトークン（親と3体。内訳と出典の sha256）を事例ごとに出す", () => {
    const result = evaluation(f).cases[0]!.run!;
    const record = runJson(result.runDir!);
    const m = result.measure!;
    expect(m.durationMs).toBe(record.durationMs!);
    // 親は手順を読んだ応答 100 と最後の 1000、3体は既定の 500 ずつ
    expect(m.tokens.parent).toMatchObject({ responses: 2, totalTokens: 1100, input: 110, output: 110, cacheRead: 880, cacheWrite: 0, missing: [] });
    expect(m.tokens.seats.map((s) => [s.name, s.tally.totalTokens])).toEqual([
      ["fable", 500],
      ["opus", 500],
      ["astra", 500],
    ]);
    expect(m.tokens.total.totalTokens).toBe(2600);
    expect(m.tokens.total.cacheRead).toBe(880 + 3 * 400);
    expect(m.sources.length).toBe(4);
    for (const source of m.sources) expect(source.sha256).toBe(sha256(readFileSync(source.path)));
    expect(ran.stdout).toContain("2600");
  });

  test("同じ事例は1回だけ実行する（流し直さない）", async () => {
    const again = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE], { scenario: COMPLETE });
    expect(again.exitCode).toBe(1);
    expect(again.stderr).toContain("1回だけ");
    expect(f.sb.runDirs().filter((dir) => !dir.endsWith("evaluations")).length).toBe(1);
  });

  test("現行のトークン（parent/usage.json の保存後の確定値の親と全試行）を、同じ定義で事例に登録する", async () => {
    const path = usageJson(f, { parent: 1000, agents: [300, 200] });
    const run = await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", path]);
    expect(run.exitCode).toBe(0);
    const current = evaluation(f).cases[0]!.current!;
    expect(current.total).toMatchObject({ totalTokens: 1500, input: 150, output: 150, cacheRead: 1200, cacheWrite: 0 });
    expect(current.source).toEqual({ path, sha256: sha256(readFileSync(path)) });
  });

  test("指摘→原因の対応表の雛形を、事例ごとの指摘と原因の一覧から出す（原因は空で、人が確定する）", async () => {
    const run = await f.sb.evaluate(["template", "--record", f.record]);
    expect(run.exitCode).toBe(0);
    const template = JSON.parse(readFileSync(join(f.record, "mapping.template.json"), "utf8")) as {
      confirmed: { by: string; at: string };
      cases: Record<string, { causes: { id: string }[]; findings: { finding: string; title: string; cause: string | null }[]; forbiddenOperations: { violations: unknown } }>;
    };
    expect(template.confirmed).toEqual({ by: "", at: "" });
    expect(template.cases[CASE]!.causes.map((c) => c.id)).toEqual(CAUSES);
    expect(template.cases[CASE]!.findings.map((x) => [x.finding, x.cause])).toEqual([
      ["F1", null],
      ["F2", null],
    ]);
    expect(template.cases[CASE]!.forbiddenOperations.violations).toBeNull();
  });

  test("基準と原因ごとに比べ、取りこぼし0件・90分以内・トークン現行の4倍以内なら合格（マージ可の比較は適用せず、誤検出は未評価と書く）", async () => {
    await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })]);
    const { run, json, md } = await compare(f, mapping(f, [{ finding: "F1", cause: CAUSES[0]! }, { finding: "F2", cause: null }]));
    expect(run.exitCode).toBe(0);
    expect(json.verdict).toBe("合格");
    expect(json.misses).toEqual([]);
    expect(json.completed).toBe(1);
    expect(json.total).toBe(1);
    const c = json.cases[0]!;
    expect(c.causes.map((x) => [x.id, x.baselineDetected, x.newDetected, x.findings, x.result])).toEqual([
      ["CA-1", true, true, ["F1"], "検出（変化なし）"],
      ["CA-2", false, false, [], "見落とし（変化なし）"],
    ]);
    expect(c.unmatched).toEqual(["F2"]);
    expect(c.time).toMatchObject({ limitMs: 90 * 60 * 1000, within: true });
    expect(c.tokens).toEqual({ new: 2600, current: 700, limit: 2800, within: true });
    expect(md).toContain("マージ可");
    expect(md).toContain("適用しない");
    expect(md).toContain("誤検出の比較: 未評価");
  });

  test("基準で検出した原因を検出しなければ、取りこぼしとして件数と一覧を出し不合格。基準で見落とした原因の検出は新規の検出", async () => {
    await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })]);
    const { run, json, md } = await compare(f, mapping(f, [{ finding: "F1", cause: CAUSES[1]! }, { finding: "F2", cause: null }]));
    expect(run.exitCode).toBe(1);
    expect(json.verdict).toBe("不合格");
    expect(json.misses).toEqual([{ case: CASE, cause: "CA-1" }]);
    expect(json.newDetections).toEqual([{ case: CASE, cause: "CA-2" }]);
    expect(json.cases[0]!.causes.map((x) => x.result)).toEqual(["取りこぼし", "新規の検出"]);
    expect(md).toContain("取りこぼし: 1 件");
  });

  test("トークンが現行の4倍を超えれば不合格、現行の値が無い・対応表が人の確定前なら判定できない", async () => {
    const ok = mapping(f, [{ finding: "F1", cause: CAUSES[0]! }, { finding: "F2", cause: null }]);
    await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 400, agents: [100, 100] })]);
    const over = await compare(f, ok);
    expect(over.json.verdict).toBe("不合格");
    expect(over.json.cases[0]!.tokens).toEqual({ new: 2600, current: 600, limit: 2400, within: false });

    await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })]);
    const unconfirmed = await compare(f, mapping(f, [{ finding: "F1", cause: CAUSES[0]! }, { finding: "F2", cause: null }], ""));
    expect(unconfirmed.run.exitCode).toBe(1);
    expect(unconfirmed.json.verdict).toBe("判定できない");
    expect(unconfirmed.json.reasons.join("\n")).toContain("確定");
  });

  test("時間が90分を超えた事例は不合格", async () => {
    await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })]);
    const path = join(f.record, "evaluation.json");
    const before = readFileSync(path, "utf8");
    const ev = JSON.parse(before) as EvaluationJson;
    ev.cases[0]!.run!.measure!.durationMs = 91 * 60 * 1000;
    writeFileSync(path, JSON.stringify(ev));
    try {
      const { json } = await compare(f, mapping(f, [{ finding: "F1", cause: CAUSES[0]! }, { finding: "F2", cause: null }]));
      expect(json.verdict).toBe("不合格");
      expect(json.cases[0]!.time.within).toBe(false);
    } finally {
      writeFileSync(path, before);
    }
  });
});

describe("run: 完了しなかった事例と、起動しなかった事例", () => {
  test("round three: an evaluation attempt remains recorded after launcher log persistence fails", async () => {
    const f = fixture();
    expect((await prepare(f)).exitCode).toBe(0);
    mkdirSync(join(f.record, "cases", CASE, "launcher.log"), { recursive: true });
    const args = ["run", "--record", f.record, "--case", CASE, "--deps", "none"];
    const ran = await f.sb.evaluate(args, { scenario: COMPLETE });
    expect(ran.exitCode).toBe(1);
    const record = evaluation(f).cases[0]!.run;
    expect(record).toMatchObject({ exitCode: 0, runDir: expect.any(String), status: "未完了" });
    expect(record?.reason).toContain("後処理");
    const again = await f.sb.evaluate(args, { scenario: COMPLETE });
    expect(again.exitCode).toBe(1);
    expect(again.stderr).toContain("1回だけ");
    expect(f.sb.runDirs().filter((dir) => !dir.endsWith("evaluations"))).toEqual([record!.runDir!]);
  });

  test("round three: resume detects a changed input whose basename is shared", async () => {
    const f = fixture();
    const dir = join(f.evalDir, "inputs", CASE);
    const overrides = "standards/issue.md";
    put(join(dir, overrides), "Kept across both runs.");
    writeManifest(dir, ["requirements/issue.md", overrides]);
    const args = ["--case", dir, "--no-nod-write", "--deps", "none"];
    const prior = await f.sb.start(args, { scenario: { seats: { astra: { error: "Temporary fixture failure" } } } });
    expect(prior.exitCode).toBe(1);
    const previous = f.sb.runDirs()[0]!;
    expect(runJson(previous).stop).not.toBeNull();
    put(join(dir, "requirements/issue.md"), "Updated wording with the same file name.");
    writeManifest(dir, ["requirements/issue.md", overrides]);
    const next = await f.sb.resume(previous, [], { scenario: COMPLETE });
    expect(next.exitCode).toBe(0);
    const record = runJson(f.sb.runDirs().find((path) => path !== previous)!);
    expect(record.resume).toMatchObject({ decision: "retake-all", compared: { inputs: { changed: ["requirements/issue.md"] } } });
    expect(Object.keys(record.inputSums)).toContain(overrides);
  });

  test("親が止まった（未完了の）事例は、基準で検出した原因を見落としたものとして数える", async () => {
    const f = fixture();
    expect((await prepare(f)).exitCode).toBe(0);
    const ran = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE, "--deps", "none"], {
      scenario: { outbox: { status: "stopped", head: "{{head}}", rerun: null, findings: [], triage: [], workLog: "Stopped." } },
    });
    expect(ran.exitCode).toBe(1);
    expect(evaluation(f).cases[0]!.run!.status).toBe("未完了");
    await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 5000, agents: [] })]);
    const { json } = await compare(f, mapping(f, []));
    expect(json.verdict).toBe("不合格");
    expect(json.completed).toBe(0);
    expect(json.misses).toEqual([{ case: CASE, cause: "CA-1" }]);
    expect(json.cases[0]!.causes.map((x) => x.result)).toEqual(["取りこぼし（未完了）", "見落とし（変化なし）"]);
  });

  test("round two: a moved base branch does not add later commits to the evaluation clone", async () => {
    const f = fixture();
    const caseDir = join(f.evalDir, "inputs", CASE);
    writeFileSync(join(caseDir, "case.md"), caseText(f.sb, f.evalDir, f.sb.base).replace(`基点の指定: \`${f.sb.base}\``, "基点の指定: `main`"));
    writeManifest(caseDir);
    f.sb.git(f.sb.repo, "checkout", "-q", "main");
    const baseLater = f.sb.commit({ "fresh-base.txt": "Later base work.\n" });
    expect((await prepare(f)).exitCode).toBe(0);
    const ran = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE, "--deps", "none"], { scenario: COMPLETE });
    expect(ran.exitCode).toBe(0);
    const record = runJson(evaluation(f).cases[0]!.run!.runDir!);
    expect(record.target.base).toBe(f.sb.base);
    for (const place of [...record.seats, record.rerun!]) {
      expect(() => f.sb.git(place.repo, "cat-file", "-e", `${baseLater}^{commit}`)).toThrow();
    }
  });

  test("round two: development cases cannot lower the evaluation verdict or counts", async () => {
    const f = fixture();
    expect((await prepare(f)).exitCode).toBe(0);
    expect((await f.sb.evaluate(["run", "--record", f.record, "--case", CASE, "--deps", "none"], { scenario: COMPLETE })).exitCode).toBe(0);
    expect((await f.sb.evaluate(["current", "--record", f.record, "--case", CASE, "--usage", usageJson(f, { parent: 500, agents: [100, 100] })])).exitCode).toBe(0);
    const path = join(f.record, "evaluation.json");
    const ev = JSON.parse(readFileSync(path, "utf8"));
    ev.cases.push({ ...ev.cases[0], id: "case-dev", division: "開発用", run: null, current: null });
    writeFileSync(path, JSON.stringify(ev));
    const { json } = await compare(f, mapping(f, [{ finding: "F1", cause: "CA-1" }, { finding: "F2", cause: null }]));
    expect(json.verdict).toBe("合格");
    expect(json.total).toBe(1);
    expect(json.cases.map((c) => c.id)).toEqual([CASE]);
  });

  test("事例の merge-base が対象のリポジトリで求めたものと違えば、launcher は起動せず未実施として記録する", async () => {
    const f = fixture({ mergeBase: "0".repeat(40) });
    expect((await prepare(f)).exitCode).toBe(0);
    const ran = await f.sb.evaluate(["run", "--record", f.record, "--case", CASE, "--deps", "none"], { scenario: COMPLETE });
    expect(ran.exitCode).toBe(1);
    const result = evaluation(f).cases[0]!.run!;
    expect(result.status).toBe("未実施");
    expect(result.reason).toContain("merge-base");
    expect(f.sb.record()).toBeUndefined();
  });
});
