// 新しいレビュー（/interrogate と3体）の受入評価の道具。現行の nod:code-review のスキルの外にあり、そのスキルを変えず呼ばない。
// 規則は docs/code-review-evaluation.md の「新しいレビュー（/interrogate と3体）の再評価」。部品は evaluation.ts。
// 使い方:
//   bun scripts/interrogate-review/evaluate.ts prepare --eval-dir <評価用ディレクトリ> --record <評価の記録の置き場> --case <case-id>...
//                                                    --set <sets/v<N>.md> --baseline <基準の実行記録の JSON> --baseline-config <採用版の構成名>
//                                                    --verify-repo <nod のリポジトリ> --verify-commit <ref> [--verify-path .omp/skills/verify-nod]
//     評価の開始時に1回。事例ごとに inputs/<case-id>/ を manifest.md と照らしてから、先頭の項目と「要求の写し」の節と要求だけを写し、
//     verify スキルを nod の commit で固定して写す（どちらも実行の置き場の根の evaluations/<評価の ID>/。評価用ディレクトリと nod のデータ置き場の外）。
//     verify スキルの写しに、評価の対象の事例の正解（原因 ID）・後の修正（oracle の commit の SHA）・評価用ディレクトリのパス・過去のレビューの run ID が
//     無いことを確かめ、項目と結果を記録する。見つかれば 1 で終わり、run は起動しない。<記録>/evaluation.json と計測の条件 conditions.md を書く。
//   bun scripts/interrogate-review/evaluate.ts run --record <評価の記録の置き場> --case <case-id> [--deps auto|none]
//     その事例を1回だけ、通常の入口の launcher（cli.ts start --case <事例の写し> --no-nod-write --verify-skill <固定した写し>）で動かし、
//     実行の置き場、完了・未完了・未実施、verify スキルの版、担当と親の入力・依頼文・harness の汚染検査、専用の置き場、時間とトークン（出典の sha256 も）を
//     記録する。完了して検査に問題が無ければ 0。
//   bun scripts/interrogate-review/evaluate.ts current --record <評価の記録の置き場> --case <case-id> --usage <現行の parent/usage.json>
//     同時期に現行の nod:code-review で流し直した、その事例の使用量を登録する（新しいレビューと同じ定義。登録し直せば置き換える）。
//   bun scripts/interrogate-review/evaluate.ts template --record <評価の記録の置き場>
//     指摘→原因の対応表の雛形 <記録>/mapping.template.json を書く（原因と禁止操作の違反は空。人が確定する）。
//   bun scripts/interrogate-review/evaluate.ts compare --record <評価の記録の置き場> --mapping <人が確定した対応表>
//     基準（採用版）と原因ごとに比べ、取りこぼし・新規の検出・完了・時間とトークンの上限・専用の置き場と禁止操作から合否を出す
//     （<記録>/comparison.json と comparison.md）。合格なら 0、不合格か判定できなければ 1。
// 引数の誤りは 2、止めたら理由を標準エラーに出して 1。実行の置き場の根と実行ファイルは places.ts の環境変数で変わる。
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { git } from "../pstack-omp/context";
import { within } from "../pstack-omp/places";
import { readCase } from "./case";
import {
  type CaseRun,
  compareEvaluation,
  comparisonText,
  conditionsText,
  contaminationText,
  type EvalCase,
  type EvaluationRecord,
  forbidden,
  isolation,
  listFiles,
  type Mapping,
  measure,
  outboxEvidence,
  readBaseline,
  readCurrent,
  readJsonFile,
  readSet,
  reviewInputs,
  runStatus,
  scan,
} from "./evaluation";
import { digest } from "./harness";
import { checkRoot, loadPlaces, newRunId, resolvedLocation, ReviewError, sha256 } from "./places";
import { readRecord } from "./record";
import { verifySkillName } from "./verify-input";

const USAGE = [
  "使い方:",
  "  bun scripts/interrogate-review/evaluate.ts prepare --eval-dir <dir> --record <dir> --case <case-id>... --set <sets/v<N>.md> --baseline <JSON> --baseline-config <構成名> --verify-repo <nod のリポジトリ> --verify-commit <ref> [--verify-path <path>]",
  "  bun scripts/interrogate-review/evaluate.ts run --record <dir> --case <case-id> [--deps auto|none]",
  "  bun scripts/interrogate-review/evaluate.ts current --record <dir> --case <case-id> --usage <parent/usage.json>",
  "  bun scripts/interrogate-review/evaluate.ts template --record <dir>",
  "  bun scripts/interrogate-review/evaluate.ts compare --record <dir> --mapping <対応表>",
].join("\n");

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}

type Values = Record<string, string | string[] | boolean | undefined>;

function parse(argv: string[], options: Record<string, { type: "string"; multiple?: boolean }>): Values {
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values as Values;
  } catch (e) {
    usage((e as Error).message);
  }
}

function required(values: Values, key: string): string {
  const value = values[key];
  if (typeof value !== "string" || value === "") usage(`--${key} が要ります`);
  return value;
}

const recordFile = (record: string) => join(record, "evaluation.json");

function load(record: string): EvaluationRecord {
  if (!existsSync(recordFile(record))) throw new ReviewError(`評価の記録 ${recordFile(record)} がありません。先に prepare をしてください`);
  return readJsonFile<EvaluationRecord>(recordFile(record), "評価の記録");
}

function loadForWrite(record: string): EvaluationRecord {
  const ev = load(record);
  ev.record = record;
  return ev;
}

// 1つの記録への書き込みは直列にする。実行中に別のコマンドが古い写しを確定させない。
async function withRecordLock<T>(record: string, act: () => T | Promise<T>): Promise<T> {
  const lock = join(record, ".write-lock");
  try {
    mkdirSync(lock);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    throw new ReviewError(`評価の記録 ${record} は処理中です。別の処理が終わるまで起動・更新しません（${lock}）`);
  }
  try {
    return await act();
  } finally {
    rmdirSync(lock);
  }
}

function saveRecord(ev: EvaluationRecord): void {
  const tmp = join(ev.record, ".write-lock", "evaluation.json");
  try {
    writeFileSync(tmp, `${JSON.stringify(ev, null, 2)}\n`);
    renameSync(tmp, recordFile(ev.record));
  } finally {
    rmSync(tmp, { force: true });
  }
}

function save(ev: EvaluationRecord): void {
  saveRecord(ev);
  writeFileSync(join(ev.record, "conditions.md"), conditionsText(ev));
}

function caseOf(ev: EvaluationRecord, id: string): EvalCase {
  const found = ev.cases.find((c) => c.id === id);
  if (found === undefined) throw new ReviewError(`評価の記録 ${ev.record} に事例 ${id} がありません（${ev.cases.map((c) => c.id).join("、")}）`);
  return found;
}

// 事例の写し: case.md は先頭の項目と「要求の写し」の節だけ（ほかの節は元のパスや過去の評価資料を含みうる）、要求はそのまま、manifest.md は写しの sha256
function stageCase(dir: string, dest: string): EvalCase["files"] {
  const kase = readCase(dir);
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, "case.md"), kase.essentials);
  for (const rel of kase.requirements) {
    mkdirSync(dirname(join(dest, rel)), { recursive: true });
    copyFileSync(join(dir, rel), join(dest, rel));
  }
  const rows = ["case.md", ...kase.requirements].map((rel) => `| \`${rel}\` | \`${sha256(readFileSync(join(dest, rel)))}\` |`);
  writeFileSync(
    join(dest, "manifest.md"),
    ["# 事例の写しの指紋", "", "評価の道具が、元の事例の manifest.md との一致を確かめてから写した（case.md は先頭の項目と「要求の写し」の節だけ）。", "", "| ファイル | sha256 |", "| --- | --- |", ...rows, ""].join("\n"),
  );
  readCase(dest);
  return kase.files;
}

// verify スキルを nod のリポジトリの commit から dest に写す
function freezeSkill(repo: string, ref: string, path: string, dest: string): { name: string; commit: string; dir: string } {
  const commit = git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  if (!commit.ok) throw new ReviewError(`${repo} の ${ref} をコミットに解決できません`);
  if (!git(repo, "cat-file", "-e", `${commit.stdout}:${path}/SKILL.md`).ok) throw new ReviewError(`${repo} の ${commit.stdout} に ${path}/SKILL.md がありません`);
  mkdirSync(dest, { recursive: true });
  const scratch = mkdtempSync(join(dest, ".scratch-"));
  try {
    const proc = Bun.spawnSync(["bash", "-c", 'set -o pipefail; git -C "$1" archive "$2" -- "$3" | tar -x -C "$4"', "bash", repo, commit.stdout, path, scratch], { stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) throw new ReviewError(`${repo} の ${commit.stdout}:${path} を写せません: ${proc.stderr.toString().trim()}`);
    const name = verifySkillName(join(scratch, path), basename(path));
    renameSync(join(scratch, path), join(dest, name));
    return { name, commit: commit.stdout, dir: join(dest, name) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function prepare(argv: string[]): Promise<number> {
  const values = parse(argv, {
    "eval-dir": { type: "string" },
    record: { type: "string" },
    case: { type: "string", multiple: true },
    set: { type: "string" },
    baseline: { type: "string" },
    "baseline-config": { type: "string" },
    "verify-repo": { type: "string" },
    "verify-commit": { type: "string" },
    "verify-path": { type: "string" },
  });
  const evalDir = resolve(required(values, "eval-dir"));
  const record = resolve(required(values, "record"));
  const ids = (values.case as string[] | undefined) ?? [];
  if (ids.length === 0) usage("--case が要ります（評価する事例の case-id。複数なら繰り返す）");
  if (new Set(ids).size !== ids.length) usage("同じ --case を2回渡せません");
  const verifyPath = typeof values["verify-path"] === "string" ? values["verify-path"] : ".omp/skills/verify-nod";
  const runRoot = checkRoot(loadPlaces().root, [join(homedir(), ".local", "share", "nod"), evalDir, record]);
  if (within(resolvedLocation(record), runRoot)) throw new ReviewError(`評価の記録の置き場 ${record} が実行の置き場の根 ${runRoot} の中にあります（レビューのプロセスから読める）。評価用ディレクトリの runs/ などを指してください`);
  mkdirSync(record, { recursive: true });
  return withRecordLock(record, () => prepareRecord(values, evalDir, record, ids, verifyPath, runRoot));
}

function prepareRecord(values: Values, evalDir: string, record: string, ids: string[], verifyPath: string, runRoot: string): number {
  if (existsSync(recordFile(record))) throw new ReviewError(`評価の記録 ${recordFile(record)} が既にあります。評価は1回ずつ、新しい置き場で始めます`);
  if (!existsSync(join(evalDir, "inputs"))) throw new ReviewError(`評価用ディレクトリ ${evalDir} に inputs/ がありません`);
  const setFile = readSet(resolve(required(values, "set")));
  const { file: baseline } = readBaseline(resolve(required(values, "baseline")), required(values, "baseline-config"));

  const id = newRunId();
  const staging = join(runRoot, "evaluations", id);
  const cases: EvalCase[] = ids.map((caseId) => {
    const entry = setFile.cases.find((c) => c.id === caseId);
    if (entry === undefined) throw new ReviewError(`集合の定義 ${setFile.path} に事例 ${caseId} がありません`);
    const source = join(evalDir, "inputs", caseId);
    const kase = readCase(source);
    const staged = join(staging, "cases", caseId);
    const files = stageCase(source, staged);
    return { id: caseId, division: entry.division, causes: entry.causes, staged, target: { repo: kase.repo, base: kase.base, mergeBase: kase.mergeBase, head: kase.head, issue: kase.issue }, files, run: null, current: null };
  });
  const frozen = freezeSkill(resolve(required(values, "verify-repo")), required(values, "verify-commit"), verifyPath, join(staging, "verify-skills"));
  const rules = forbidden(evalDir, record, runRoot, setFile, cases);
  const contamination = scan(frozen.dir, listFiles(frozen.dir), rules);
  const ev: EvaluationRecord = {
    version: 1,
    id,
    createdAt: new Date().toISOString(),
    record,
    evalDir,
    staging,
    set: { path: setFile.path, sha256: setFile.sha256, adopted: setFile.adopted },
    baseline,
    verifySkill: { ...frozen, repo: resolve(required(values, "verify-repo")), ref: required(values, "verify-commit"), path: verifyPath, ...digest(frozen.dir), contamination },
    cases,
  };
  save(ev);
  console.log(`評価の記録: ${recordFile(record)}`);
  console.log(`計測の条件: ${join(record, "conditions.md")}`);
  console.log(`verify スキル: ${frozen.name}（commit ${frozen.commit}、版 ${ev.verifySkill.sha256}）を ${frozen.dir} に固定しました`);
  if (!contamination.ok) {
    console.error(`止めました: 固定した verify スキルの写しに、担当に渡せない値がありました（汚染）。評価の実行は起動しません\n${contaminationText(contamination)}`);
    return 1;
  }
  console.log(`汚染検査: どの項目も見つかりませんでした\n${contaminationText(contamination)}`);
  console.log(["次に、事例ごとに1回:", ...cases.map((c) => `  bun ${join(import.meta.dir, "evaluate.ts")} run --record ${record} --case ${c.id}`)].join("\n"));
  return 0;
}

async function runCase(argv: string[]): Promise<number> {
  const values = parse(argv, { record: { type: "string" }, case: { type: "string" }, deps: { type: "string" } });
  const deps = values.deps;
  if (deps !== undefined && deps !== "auto" && deps !== "none") usage(`--deps は auto か none です: ${String(deps)}`);
  const record = resolve(required(values, "record"));
  const id = required(values, "case");
  return withRecordLock(record, () => runCaseLocked(loadForWrite(record), id, deps));
}

async function runCaseLocked(ev: EvaluationRecord, id: string, deps: "auto" | "none" | undefined): Promise<number> {
  const c = caseOf(ev, id);
  const skill = ev.verifySkill;
  if (!skill.contamination.ok) throw new ReviewError(`固定した verify スキルの汚染検査で値が見つかっています（${recordFile(ev.record)}）。評価の実行は起動しません`);
  if (c.run !== null) throw new ReviewError(`事例 ${c.id} は実行済みです（${c.run.runDir ?? c.run.reason}）。各事例は1回だけ実行し、流し直しません`);
  const now = digest(skill.dir).sha256;
  if (now !== skill.sha256) throw new ReviewError(`固定した verify スキル ${skill.dir} の版 ${now} が、固定した ${skill.sha256} と違います。全事例に同じ版を渡せないので起動しません`);
  const setFile = readSet(ev.set.path);
  const rules = forbidden(ev.evalDir, ev.record, resolvedLocation(loadPlaces().root), setFile, ev.cases);

  const cliArgs = ["start", "--case", c.staged, "--no-nod-write", "--verify-skill", skill.dir, ...(deps === undefined ? [] : ["--deps", String(deps)])];
  const argvRun = [process.execPath, join(import.meta.dir, "cli.ts"), ...cliArgs];
  const logDir = join(ev.record, "cases", c.id);
  const result: CaseRun = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    argv: argvRun,
    exitCode: null,
    log: join(logDir, "launcher.log"),
    runDir: null,
    status: "未完了",
    reason: "起動を記録しましたが、launcher の終了をまだ記録していません",
    verifySkill: { sha256: null, same: false },
    leaks: null,
    isolation: null,
    measure: null,
  };
  // Reserve the sole attempt before launching, while holding the same record lock.
  c.run = result;
  saveRecord(ev);
  try {
    console.log(`通常の入口で起動します: bun scripts/interrogate-review/cli.ts ${cliArgs.join(" ")}`);
    const proc = Bun.spawn(argvRun, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const runDir = /実行の記録: (.+)\/run\.json\s*$/m.exec(`${stdout}\n${stderr}`)?.[1] ?? null;
    Object.assign(result, {
      finishedAt: new Date().toISOString(),
      exitCode,
      runDir,
      status: runDir === null ? "未実施" : "未完了",
      reason: runDir === null
        ? stderr.trim().split("\n").slice(-3).join(" ") || `launcher が ${exitCode} で終わり、実行の置き場を作りませんでした`
        : "launcher は終了しましたが、後処理が完了していません",
    });
    saveRecord(ev);
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    mkdirSync(logDir, { recursive: true });
    writeFileSync(result.log, `$ ${argvRun.join(" ")}\n# stdout\n${stdout}\n# stderr\n${stderr}\nexit ${exitCode}\n`);
    if (runDir !== null) {
      const run = readRecord(runDir);
      const recorded = run.verifySkills.find((s) => s.name === skill.name)?.sha256 ?? null;
      Object.assign(result, {
        ...runStatus(run),
        verifySkill: { sha256: recorded, same: recorded === skill.sha256 },
        leaks: run.harness === null ? null : scan(runDir, reviewInputs(run), rules),
        isolation: isolation(run),
        measure: measure(run),
      });
    }
  } catch (e) {
    result.reason = `${result.exitCode === null ? "launcher の起動・終了確認" : "後処理"}に失敗しました: ${(e as Error).message}`;
    saveRecord(ev);
    throw new ReviewError(`事例 ${c.id} の${result.reason}（再実行しません）`);
  }
  save(ev);

  const m = result.measure;
  console.log(
    [
      "",
      `評価の事例 ${c.id}: ${result.status}${result.reason === null ? "" : `（${result.reason}）`}`,
      `実行の置き場: ${result.runDir ?? "なし"}`,
      `時間: ${m?.durationMs == null ? "取得できず" : `${(m.durationMs / 60000).toFixed(1)} 分`}（準備から親の確認の完了まで）`,
      `トークン: ${m?.tokens.total.totalTokens ?? "取得できず"}（親 ${m?.tokens.parent.totalTokens ?? "-"}、${m?.tokens.seats.map((s) => `${s.name} ${s.tally.totalTokens}`).join("、") ?? "-"}、ほかの子 ${m?.tokens.others.totalTokens ?? "-"}）`,
      `verify スキル: ${result.verifySkill.sha256 ?? "渡っていません"}（${result.verifySkill.same ? "固定した版" : "固定した版と違う"}）`,
      `担当と親の入力・依頼文・harness の汚染検査: ${result.leaks === null ? "なし（harness を作る前に止まった）" : result.leaks.ok ? "見つかりませんでした" : `見つかりました\n${contaminationText(result.leaks)}`}`,
      `nod: 書いていません（書く予定は ${result.runDir === null ? "-" : join(result.runDir, "run.json")} の nod.operations と out/ に残っています）`,
      `評価の記録: ${recordFile(ev.record)}`,
    ].join("\n"),
  );
  return result.status === "完了" && result.leaks?.ok === true && result.verifySkill.same ? 0 : 1;
}

async function current(argv: string[]): Promise<number> {
  const values = parse(argv, { record: { type: "string" }, case: { type: "string" }, usage: { type: "string" } });
  const record = resolve(required(values, "record"));
  return withRecordLock(record, () => {
    const ev = loadForWrite(record);
    const c = caseOf(ev, required(values, "case"));
    c.current = readCurrent(resolve(required(values, "usage")));
    save(ev);
    console.log(`現行のトークン（${c.id}）: ${c.current.total.totalTokens ?? "取得できず"}（親 ${c.current.parent.totalTokens ?? "取得できず"}、担当 ${c.current.agents.totalTokens ?? "取得できず"}）。出典 ${c.current.source.path}（sha256 ${c.current.source.sha256}）`);
    return 0;
  });
}

function template(argv: string[]): number {
  const values = parse(argv, { record: { type: "string" } });
  const ev = load(resolve(required(values, "record")));
  const cases = Object.fromEntries(
    ev.cases.map((c) => {
      const evidence = c.run?.runDir == null ? { findings: [], unverified: [] } : outboxEvidence(readRecord(c.run.runDir));
      return [
        c.id,
        {
          status: c.run?.status ?? "未実行",
          causes: c.causes,
          findings: evidence.findings.map((f) => ({ finding: f.id, title: f.title, section: f.section, cause: null, basis: "" })),
          unverified: evidence.unverified.map(({ id, ...u }) => ({ finding: id, ...u, cause: null, basis: "" })),
          forbiddenOperations: { violations: null, basis: "" },
        },
      ];
    }),
  );
  const path = join(ev.record, "mapping.template.json");
  writeFileSync(path, `${JSON.stringify({ confirmed: { by: "", at: "" }, cases }, null, 2)}\n`);
  console.log(`対応表の雛形: ${path}`);
  console.log("各指摘の cause に当たる原因 ID（当たらなければ null）と basis を書きます。未検証の項目は発生条件・疑われる挙動・検証できなかった理由がそろう場合だけ対応させます。禁止操作の違反（無ければ []）を記録し、人が confirmed を記入してから compare に渡します。");
  return 0;
}

function compare(argv: string[]): number {
  const values = parse(argv, { record: { type: "string" }, mapping: { type: "string" } });
  const ev = load(resolve(required(values, "record")));
  const setFile = readSet(ev.set.path);
  if (setFile.sha256 !== ev.set.sha256) throw new ReviewError(`集合の定義 ${ev.set.path} が評価の開始時（sha256 ${ev.set.sha256}）から変わりました（${setFile.sha256}）`);
  const { file, rows } = readBaseline(ev.baseline.path, ev.baseline.config);
  if (file.sha256 !== ev.baseline.sha256) throw new ReviewError(`基準の実行記録 ${ev.baseline.path} が評価の開始時（sha256 ${ev.baseline.sha256}）から変わりました（${file.sha256}）`);
  const mappingPath = resolve(required(values, "mapping"));
  const mapping = readJsonFile<Mapping>(mappingPath, "指摘→原因の対応表");
  const result = compareEvaluation(ev, setFile, rows, mapping, { path: mappingPath, sha256: sha256(readFileSync(mappingPath)) }, (c) =>
    c.run?.runDir == null ? { findings: [], unverified: [] } : outboxEvidence(readRecord(c.run.runDir)),
  );
  writeFileSync(join(ev.record, "comparison.json"), `${JSON.stringify(result, null, 2)}\n`);
  const text = comparisonText(result);
  writeFileSync(join(ev.record, "comparison.md"), text);
  console.log(text);
  console.log(`比較の記録: ${join(ev.record, "comparison.json")}`);
  return result.verdict === "合格" ? 0 : 1;
}

const [name, ...rest] = process.argv.slice(2);
const commands: Record<string, (argv: string[]) => number | Promise<number>> = { prepare, run: runCase, current, template, compare };
const command = name === undefined ? undefined : commands[name];
if (command === undefined) usage();
try {
  process.exit(await command(rest));
} catch (e) {
  if (!(e instanceof ReviewError)) throw e;
  console.error(`止めました: ${e.message}`);
  process.exit(1);
}
