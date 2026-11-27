// 受入評価の道具（evaluate.ts）の部品: 評価の記録の形、集合と基準の読み方、verify スキルと入力の汚染検査、時間とトークンの計測、現行の使用量の読み方、
// 基準との原因ごとの比較、計測の条件と比較の報告の本文。規則は docs/code-review-evaluation.md の「新しいレビュー（/interrogate と3体）の再評価」。
// 道具は評価用ディレクトリ（oracle・sets・基準の実行記録）を読むが、その中身は評価の記録（--record）にだけ書き、担当と親の入力・依頼文・harness と、
// 事例と verify スキルの写しの置き場には入れない。
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import { within } from "../pstack-omp/places";
import type { UnverifiedCheck } from "./findings";
import { ReviewError, sha256 } from "./places";
import type { RunRecord } from "./record";

// 合否の上限: 1回の時間（準備から親の確認の完了まで）と、トークンの現行に対する倍率
export const TIME_LIMIT_MS = 90 * 60 * 1000;
export const TOKEN_FACTOR = 4;

// 実行の記録の run ID（places.ts の newRunId）
const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{5}$/;

export interface Cause {
  id: string;
  // 正例か対照
  kind: string;
  serious: boolean;
}

export interface SetCase {
  id: string;
  // 評価用・開発用（区分の列の頭）
  division: string;
  causes: Cause[];
}

export interface SetFile {
  path: string;
  sha256: string;
  // 集合の定義の「採用版（基準）」の行（無ければ null）
  adopted: string | null;
  cases: SetCase[];
}

export interface BaselineFile {
  path: string;
  sha256: string;
  // 採用版の構成名（基準の実行記録の cfg）
  config: string;
}

export interface BaselineRow {
  case: string;
  cause: string;
  // 基準の判定（検出、見落とし、未完了→見落とし、誤検出なし など）と根拠
  value: string;
  ref: string;
}

export interface Tally {
  responses: number;
  // stopReason が error でない応答の数
  turns: number;
  // 欄の無い応答があれば null（取得できず）
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  totalTokens: number | null;
  missing: string[];
}

export interface Contamination {
  ok: boolean;
  checkedAt: string;
  // 調べたファイルの数（中身に NUL のあるものは除く）
  files: number;
  // 項目ごとの、探した値の数と見つかった場所（値そのものは書かない）
  items: { item: string; candidates: number; matches: { file: string; line: number }[] }[];
}

export interface Measure {
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  definition: string;
  tokens: { parent: Tally; seats: { name: string; reusedFrom: string | null; tally: Tally }[]; others: Tally; total: Tally };
  // 計測の出典（セッション記録のパスと sha256）
  sources: { group: string; path: string; sha256: string }[];
  // launcher の照合が数えた totalTokens の合計（同じ値になる）
  checkTokens: number | null;
}

export interface CaseRun {
  startedAt: string;
  finishedAt: string | null;
  argv: string[];
  exitCode: number | null;
  // launcher の標準出力と標準エラー
  log: string;
  runDir: string | null;
  status: "完了" | "未完了" | "未実施";
  reason: string | null;
  // 実行の記録の verify スキルの版（固定した写しと同じか）
  verifySkill: { sha256: string | null; same: boolean };
  // 担当と親の入力・依頼文・harness の汚染検査
  leaks: Contamination | null;
  // 担当と親の再実行の置き場の専用の clone・データの置き場・ポート
  isolation: { ok: boolean; problems: string[] } | null;
  measure: Measure | null;
}

export interface CurrentUsage {
  registeredAt: string;
  source: { path: string; sha256: string };
  definition: string;
  seconds: number | null;
  parent: Tally;
  agents: Tally;
  total: Tally;
}

export interface EvalCase {
  id: string;
  division: string;
  causes: Cause[];
  // 事例の写し（評価用ディレクトリの外。start --case に渡す）
  staged: string;
  target: { repo: string; base: string; mergeBase: string; head: string; issue: string | null };
  // 評価用ディレクトリの事例の入力の sha256（manifest.md と一致を確かめたもの）
  files: { path: string; sha256: string }[];
  run: CaseRun | null;
  current: CurrentUsage | null;
}

export interface VerifySkillRecord {
  name: string;
  repo: string;
  ref: string;
  // 版（nod の commit）
  commit: string;
  path: string;
  // 固定した写し
  dir: string;
  files: { path: string; sha256: string }[];
  sha256: string;
  contamination: Contamination;
}

export interface EvaluationRecord {
  version: 1;
  id: string;
  createdAt: string;
  record: string;
  evalDir: string;
  staging: string;
  set: Omit<SetFile, "cases">;
  baseline: BaselineFile;
  verifySkill: VerifySkillRecord;
  cases: EvalCase[];
}

interface CauseMapping {
  finding?: string;
  cause?: string | null;
  basis?: string;
}

export interface Mapping {
  confirmed?: { by?: string; at?: string };
  cases?: Record<string, {
    findings?: CauseMapping[];
    unverified?: CauseMapping[];
    forbiddenOperations?: { violations?: string[] | null; basis?: string };
  }>;
}

export interface CaseComparison {
  id: string;
  division: string;
  status: CaseRun["status"];
  reason: string | null;
  runDir: string | null;
  causes: {
    id: string;
    kind: string;
    serious: boolean;
    baseline: string | null;
    baselineRef: string | null;
    baselineDetected: boolean | null;
    newDetected: boolean;
    findings: string[];
    unverified: string[];
    result: string;
  }[];
  // 既知の原因に当たらない指摘（誤検出かどうかは評価しない）
  unmatched: string[];
  unmatchedUnverified: string[];
  time: { durationMs: number | null; limitMs: number; within: boolean | null };
  tokens: { new: number | null; current: number | null; limit: number | null; within: boolean | null };
  isolation: CaseRun["isolation"];
  forbiddenOperations: { violations: string[] | null; within: boolean | null };
  leaks: boolean | null;
  verifySkillSame: boolean | null;
}

export interface Comparison {
  comparedAt: string;
  record: string;
  mapping: { path: string; sha256: string; confirmed: { by: string; at: string } | null };
  set: Omit<SetFile, "cases">;
  baseline: BaselineFile;
  cases: CaseComparison[];
  // 評価用の事例のうち、この評価に無いもの
  missingCases: string[];
  misses: { case: string; cause: string }[];
  newDetections: { case: string; cause: string }[];
  detections: { verified: number; unverifiedOnly: number };
  completed: number;
  total: number;
  verdict: "合格" | "不合格" | "判定できない";
  // 不合格の理由と、判定できない理由
  failures: string[];
  reasons: string[];
  notes: string[];
}

export function readJsonFile<T>(path: string, what: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new ReviewError(`${what} ${path} を JSON として読めません: ${(e as Error).message}`);
  }
}

function fileText(path: string, what: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new ReviewError(`${what} ${path} を読めません`);
  }
}

// 範囲の書き方の原因 ID（`K171A-1`〜`K171A-11`）を1件ずつに開く。頭が同じで末尾の数が増える形だけを読む
function causeRange(from: string, to: string | undefined, path: string): string[] {
  if (to === undefined) return [from];
  const a = /^(.*?)(\d+)$/.exec(from);
  const b = /^(.*?)(\d+)$/.exec(to);
  if (a === null || b === null || a[1] !== b[1] || Number(a[2]) > Number(b[2])) throw new ReviewError(`集合の定義 ${path} の原因の範囲 \`${from}\`〜\`${to}\` を読めません`);
  const ids: string[] = [];
  for (let n = Number(a[2]); n <= Number(b[2]); n++) ids.push(`${a[1]}${n}`);
  return ids;
}

// 集合の定義（sets/v<N>.md）: 「事例と区分」の表と「採用版（基準）」の行。原因の列は `ID`（種類・重大）の並びで、v5 以降は範囲
// `A`〜`B`（種類。`X`・`Y` は重大）の形もある
export function readSet(path: string): SetFile {
  const text = fileText(path, "集合の定義");
  const adopted = /^\|\s*採用版（基準）\s*\|\s*(.*?)\s*\|\s*$/m.exec(text)?.[1] ?? null;
  const section = /^## 事例と区分[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? "";
  const cases: SetCase[] = [];
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length < 5 || cells[1] === "case-id" || /^-+$/.test(cells[1]!)) continue;
    const causes = [...cells[2]!.matchAll(/`([^`]+)`(?:〜`([^`]+)`)?（([^）]*)）/g)].flatMap((m) => {
      const [head, ...notes] = m[3]!.split("。");
      const parts = head!.split("・");
      const listed = /((?:`[^`]+`・?)+)\s*は重大/.exec(notes.join("。"))?.[1] ?? "";
      const serious = new Set([...listed.matchAll(/`([^`]+)`/g)].map((s) => s[1]!));
      return causeRange(m[1]!, m[2], path).map((id) => ({ id, kind: parts[0]!, serious: parts.includes("重大") || serious.has(id) }));
    });
    if (causes.length === 0) continue;
    cases.push({ id: cells[1]!, division: cells[3]!.startsWith("評価用") ? "評価用" : cells[3]!.startsWith("開発用") ? "開発用" : cells[3]!, causes });
  }
  if (cases.length === 0) throw new ReviewError(`集合の定義 ${path} に「事例と区分」の表がありません`);
  return { path, sha256: sha256(text), adopted, cases };
}

// 基準の実行記録（利用者が確定した原因ごとの対応。行ごとに case・cause・cfg・new・newRef）から、採用版の構成の行
export function readBaseline(path: string, config: string): { file: BaselineFile; rows: BaselineRow[] } {
  const text = fileText(path, "基準の実行記録");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ReviewError(`基準の実行記録 ${path} を JSON として読めません`);
  }
  if (!Array.isArray(parsed)) throw new ReviewError(`基準の実行記録 ${path} が行の一覧ではありません`);
  const rows = (parsed as Record<string, unknown>[])
    .filter((row) => row.cfg === config)
    .map((row) => ({ case: String(row.case), cause: String(row.cause), value: String(row.new ?? ""), ref: String(row.newRef ?? "") }));
  if (rows.length === 0) throw new ReviewError(`基準の実行記録 ${path} に構成 ${config} の行がありません`);
  return { file: { path, sha256: sha256(text), config }, rows };
}

// ---- 汚染検査 ----

export interface Forbidden {
  item: string;
  // literal: 前後が英数字でない一致。sha: 7桁以上の16進の語で、どちらかがもう一方の頭
  kind: "literal" | "sha";
  values: string[];
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((value) => value !== ""))].sort();
}

// 担当と親に渡してはいけない値: 評価用ディレクトリのパス、評価の対象の事例の正解（原因 ID）、後の修正（oracle の commit の SHA）、過去のレビューの run ID
export function forbidden(evalDir: string, record: string, runRoot: string, setFile: SetFile, cases: { id: string; target: EvalCase["target"] }[]): Forbidden[] {
  const absolute = existsSync(evalDir) ? [evalDir, realpathSync(evalDir)] : [evalDir];
  // ホームの下なら、~/ や $HOME/ の形でも当たるよう、ホームからの相対パスも探す
  const paths = [...absolute, ...absolute.filter((path) => within(path, homedir()) && path !== homedir()).map((path) => relative(homedir(), path))];
  const oracles = cases.map((c) => ({ c, text: existsSync(join(evalDir, "oracle", `${c.id}.md`)) ? readFileSync(join(evalDir, "oracle", `${c.id}.md`), "utf8") : "" }));
  const causes = [
    ...cases.flatMap((c) => setFile.cases.find((s) => s.id === c.id)?.causes.map((cause) => cause.id) ?? []),
    ...oracles.flatMap(({ text }) => [...text.matchAll(/^## 原因 `([^`]+)`/gm)].map((m) => m[1]!)),
  ];
  const shas = oracles.flatMap(({ c, text }) => {
    const own = [c.target.base, c.target.mergeBase, c.target.head].map((sha) => sha.toLowerCase());
    return [...text.matchAll(/(?<![0-9A-Za-z])[0-9a-f]{7,40}(?![0-9A-Za-z])/g)]
      .map((m) => m[0].toLowerCase())
      .filter((token) => /[a-f]/.test(token) && !own.some((sha) => sha.startsWith(token)));
  });
  const runsDir = join(evalDir, "runs");
  const runIds = [
    ...(existsSync(runsDir) ? readdirSync(runsDir) : []),
    ...[setFile.path, ...oracles.map(({ c }) => join(evalDir, "oracle", `${c.id}.md`))]
      .filter((path) => existsSync(path))
      .flatMap((path) => [...readFileSync(path, "utf8").matchAll(/runs\/([A-Za-z0-9][A-Za-z0-9._-]*)/g)].map((m) => m[1]!)),
    ...(existsSync(runRoot) ? readdirSync(runRoot).filter((name) => RUN_ID.test(name)) : []),
  ].filter((id) => !id.endsWith(".md") && join(runsDir, id) !== record);
  return [
    { item: "評価用ディレクトリのパス", kind: "literal", values: unique(paths) },
    { item: "正解（原因 ID）", kind: "literal", values: unique(causes) },
    { item: "後の修正（oracle の commit の SHA）", kind: "sha", values: unique(shas) },
    { item: "過去のレビューの run ID", kind: "literal", values: unique(runIds) },
  ];
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function lineHits(line: string, f: Forbidden): boolean {
  if (f.kind === "sha") {
    const tokens = [...line.matchAll(/(?<![0-9A-Za-z])[0-9a-fA-F]{7,40}(?![0-9A-Za-z])/g)].map((m) => m[0].toLowerCase());
    return tokens.some((token) => f.values.some((sha) => sha.startsWith(token) || token.startsWith(sha)));
  }
  return f.values.some((value) => new RegExp(`(?<![A-Za-z0-9_])${escape(value)}(?![A-Za-z0-9_])`).test(line));
}

// root の下の全ファイル（root がファイルならそれだけ）の相対パス
export function listFiles(root: string, rel = ""): string[] {
  const path = join(root, rel);
  if (!existsSync(path)) return [];
  if (!lstatSync(path).isDirectory()) return [rel];
  return readdirSync(path)
    .sort()
    .flatMap((name) => listFiles(root, rel === "" ? name : `${rel}/${name}`));
}

// base の下の paths（base からの相対パス）の中身から、禁止の値を探す
export function scan(base: string, paths: string[], rules: Forbidden[]): Contamination {
  const items = rules.map((f) => ({ item: f.item, candidates: f.values.length, matches: [] as { file: string; line: number }[] }));
  let scanned = 0;
  for (const path of paths) {
    const data = readFileSync(join(base, path));
    if (data.subarray(0, 8000).includes(0)) continue;
    scanned++;
    const lines = data.toString("utf8").split("\n");
    lines.forEach((line, i) => {
      rules.forEach((f, k) => {
        if (lineHits(line, f)) items[k]!.matches.push({ file: path, line: i + 1 });
      });
    });
  }
  return { ok: items.every((i) => i.matches.length === 0), checkedAt: new Date().toISOString(), files: scanned, items };
}

// 担当と親が読む実行の置き場のファイル: 入力と依頼文（inputs/）、harness、担当と再実行の置き場の割り当てと環境のファイル
export function reviewInputs(run: RunRecord): string[] {
  const dir = run.runDir;
  const places = [...run.seats.flatMap((s) => [s.assignment, s.env]), ...(run.rerun === null ? [] : [run.rerun.env])];
  return [
    ...listFiles(dir, "inputs"),
    ...listFiles(dir, "harness"),
    ...places.filter((path) => existsSync(path)).map((path) => relative(dir, path)),
  ];
}

export function contaminationText(c: Contamination): string {
  return c.items.map((i) => `${i.item}: 探した値 ${i.candidates} 件、見つかった場所 ${i.matches.length === 0 ? "なし" : i.matches.map((m) => `${m.file}:${m.line}`).join("、")}`).join("\n");
}

// ---- 計測 ----

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;

function emptyTally(): Tally {
  return { responses: 0, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, missing: [] };
}

export function addTallies(list: Tally[]): Tally {
  const out = emptyTally();
  for (const t of list) {
    out.responses += t.responses;
    out.turns += t.turns;
    for (const field of FIELDS) {
      const value = t[field];
      out[field] = out[field] === null || value === null ? null : out[field]! + value;
    }
    out.missing = unique([...out.missing, ...t.missing]);
  }
  return out;
}

// セッション記録の assistant の応答の usage を応答単位で合計する（欄の無い応答があればその欄は取得できず）
export function sessionTally(path: string): Tally {
  const out = emptyTally();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const message = entry.message as Record<string, unknown> | undefined;
    if (entry.type !== "message" || message?.role !== "assistant") continue;
    out.responses++;
    if (message.stopReason !== "error") out.turns++;
    const usage = (message.usage ?? {}) as Record<string, unknown>;
    for (const field of FIELDS) {
      const value = usage[field];
      if (typeof value === "number" && out[field] !== null) out[field] = out[field]! + value;
      else if (typeof value !== "number") {
        out[field] = null;
        out.missing = unique([...out.missing, field]);
      }
    }
  }
  return out;
}

export const MEASURE_DEFINITION =
  "時間は準備の開始から親の確認の完了（親の omp の終了）まで（run.json の startedAt から finishedAt）。トークンは、この実行のセッション記録（実行ごとの --session-dir）の親と3体（とほかの子）の assistant の応答の usage を、応答単位で合計した（現行の parent/usage.json と同じ定義。totalTokens は入力・出力・キャッシュの読み書きを含む）。欄の無い応答があればその欄は取得できず（null）";

// 実行の記録の照合（check）が見たセッション記録から、時間とトークンを数える
export function measure(run: RunRecord): Measure | null {
  const check = run.check;
  if (check === null) return null;
  const sources: Measure["sources"] = [];
  const group = (name: string, paths: string[]): Tally => {
    for (const path of paths) sources.push({ group: name, path, sha256: sha256(readFileSync(path)) });
    return addTallies(paths.map(sessionTally));
  };
  const parent = group("parent", check.parent.observed.sessions);
  const seats = check.seats.filter((v) => v.verdict !== "omitted").map((v) => ({ name: v.name, reusedFrom: v.reusedFrom, tally: group(v.name, v.observed.sessions) }));
  const others = group("others", check.others.map((o) => o.file));
  return {
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    definition: MEASURE_DEFINITION,
    tokens: { parent, seats, others, total: addTallies([parent, ...seats.map((s) => s.tally), others]) },
    sources,
    checkTokens: check.tokens.total,
  };
}

function toTally(value: unknown): Tally | null {
  if (typeof value !== "object" || value === null) return null;
  const t = value as Record<string, unknown>;
  const num = (field: string): number | null => (typeof t[field] === "number" ? (t[field] as number) : null);
  return {
    responses: num("responses") ?? 0,
    turns: num("turns") ?? 0,
    input: num("input"),
    output: num("output"),
    cacheRead: num("cacheRead"),
    cacheWrite: num("cacheWrite"),
    totalTokens: num("totalTokens"),
    missing: FIELDS.filter((field) => num(field) === null),
  };
}

export const CURRENT_DEFINITION =
  "現行の nod:code-review の finalize が書く parent/usage.json の、保存後の確定値（final: prepare の開始から報告の保存と照合の完了まで）の親の使用量と、全試行（report.attempts: 委譲の開始から最終返答の受領まで）の使用量の和。応答単位の usage の合計で、新しいレビューと同じ定義";

// 現行のレビューの parent/usage.json から、新しいレビューと同じ定義で比べるトークンを読む
export function readCurrent(path: string): CurrentUsage {
  const text = fileText(path, "現行のレビューの使用量");
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ReviewError(`現行のレビューの使用量 ${path} を JSON として読めません`);
  }
  const final = parsed.final as Record<string, unknown> | undefined;
  const parent = toTally((final?.parent as Record<string, unknown> | undefined)?.tally);
  if (final === undefined || parent === null) throw new ReviewError(`現行のレビューの使用量 ${path} に final.parent.tally（保存後の確定値の親の使用量）がありません`);
  const attempts = ((parsed.report as Record<string, unknown> | undefined)?.attempts ?? []) as Record<string, unknown>[];
  if (!Array.isArray(attempts)) throw new ReviewError(`現行のレビューの使用量 ${path} の report.attempts が一覧ではありません`);
  const tallies = attempts.map((a, i) => {
    const t = toTally(a.tally);
    if (t === null) return { ...emptyTally(), input: null, output: null, cacheRead: null, cacheWrite: null, totalTokens: null, missing: [`attempt ${i + 1}: 取得できず`] };
    return t;
  });
  const agents = addTallies(tallies);
  return {
    registeredAt: new Date().toISOString(),
    source: { path, sha256: sha256(text) },
    definition: CURRENT_DEFINITION,
    seconds: typeof final.seconds === "number" ? final.seconds : null,
    parent,
    agents,
    total: addTallies([parent, agents]),
  };
}

// ---- 実行の結果 ----

// 完了: 親が終わり、3体の結果と親の確認が揃い（nod.complete）、人が見るべきことが無く、受入評価の構成のまま（外の構成・障害の注入・再開でない）
export function runStatus(run: RunRecord): { status: CaseRun["status"]; reason: string | null } {
  if (run.status === "not-started" || run.status === "preparing") return { status: "未実施", reason: run.reason ?? `launcher が起動しませんでした（${run.status}）` };
  const reasons: string[] = [];
  if (run.status !== "finished") reasons.push(`実行の状態が ${run.status}`);
  if (run.nod.complete !== true) reasons.push(`3体の結果と親の確認が揃っていません（親の予定 ${run.nod.outbox?.valid === false ? "が決まりに合わない" : "の status が complete でない"}）`);
  if (run.outsideConfig !== null) reasons.push("受入評価の外の構成で動きました");
  if (run.fault !== null) reasons.push(`検査の実行です（${run.fault.name}）`);
  if (run.resume !== null) reasons.push("再開した実行です（評価の実行は1回だけ）");
  reasons.push(...run.problems);
  return reasons.length === 0 ? { status: "完了", reason: null } : { status: "未完了", reason: reasons.join("; ") };
}

// 担当ごとと再実行の置き場が、それぞれ専用の clone・データの置き場・ポート・環境のファイルを持ち、利用者の nod のポートでないこと
export function isolation(run: RunRecord): CaseRun["isolation"] {
  const places = [...run.seats.map((s) => ({ name: s.name, place: s as RunRecord["seats"][number] | NonNullable<RunRecord["rerun"]> })), ...(run.rerun === null ? [] : [{ name: "rerun", place: run.rerun }])];
  if (places.length === 0) return null;
  const problems: string[] = [];
  for (const key of ["repo", "data", "env", "port"] as const) {
    const values = places.map((p) => String(p.place[key]));
    if (new Set(values).size !== values.length) problems.push(`${key} が担当の間で重なっています`);
  }
  for (const { name, place } of places) {
    if (place.port === 4700) problems.push(`${name} のポートが利用者の nod の 4700 です`);
    for (const path of [place.repo, place.data]) if (!within(path, run.runDir)) problems.push(`${name} の ${path} が実行の置き場の外です`);
  }
  return { ok: problems.length === 0, problems };
}

interface ReviewEvidence {
  findings: { id: string; title: string; section: string }[];
  unverified: UnverifiedCheck[];
}

// 確認した指摘と未検証の報告を別々に照合する。
export function outboxEvidence(run: RunRecord): ReviewEvidence {
  if (!existsSync(run.outputs.outbox) || run.nod.outbox?.valid === false) return { findings: [], unverified: [] };
  const parsed = readJsonFile<Partial<ReviewEvidence>>(run.outputs.outbox, "親の予定");
  return { findings: parsed.findings ?? [], unverified: parsed.unverified ?? [] };
}

// ---- 比較 ----

export function compareEvaluation(
  ev: EvaluationRecord,
  setFile: SetFile,
  baseline: BaselineRow[],
  mapping: Mapping,
  mappingSource: { path: string; sha256: string },
  evidenceOf: (c: EvalCase) => ReviewEvidence,
): Comparison {
  const failures: string[] = [];
  const reasons: string[] = [];
  const by = mapping.confirmed?.by?.trim() ?? "";
  const at = mapping.confirmed?.at?.trim() ?? "";
  const confirmed = by !== "" && at !== "";
  if (!confirmed) reasons.push("指摘→原因の対応表を人が確定していません（confirmed.by と confirmed.at が空）");
  const misses: Comparison["misses"] = [];
  const newDetections: Comparison["newDetections"] = [];
  const detections = { verified: 0, unverifiedOnly: 0 };
  const evaluated = setFile.cases.filter((s) => s.division === "評価用");
  const evaluatedIds = new Set(evaluated.map((s) => s.id));
  const cases = ev.cases.filter((c) => evaluatedIds.has(c.id)).map((c): CaseComparison => {
    const run = c.run;
    const status = run?.status ?? "未実施";
    const complete = status === "完了";
    const entry = mapping.cases?.[c.id];
    const evidence = complete ? evidenceOf(c) : null;
    const validate = (label: string, known: string[], mapped: CauseMapping[]): CauseMapping[] => {
      const valid = new Set(known);
      const seen = new Set<string>();
      const entries: CauseMapping[] = [];
      for (const e of mapped) {
        const id = String(e.finding);
        if (!valid.has(id)) reasons.push(`${c.id}: 対応表の ${id} は、この事例の${label}にありません`);
        else if (seen.has(id)) reasons.push(`${c.id}: 対応表の ${id} が重複しています`);
        else if (e.cause != null && !c.causes.some((x) => x.id === e.cause)) reasons.push(`${c.id}: 対応表の ${id} の原因 ${e.cause} は、この事例の原因にありません`);
        else entries.push(e);
        seen.add(id);
      }
      for (const id of known) if (!seen.has(id)) reasons.push(`${c.id}: ${label} ${id} が対応表にありません`);
      return entries;
    };
    const entries = evidence === null ? [] : validate("指摘", evidence.findings.map((f) => f.id), entry?.findings ?? []);
    const unverifiedById = new Map(evidence?.unverified.map((u) => [u.id, u]));
    const unverifiedEntries = evidence === null ? [] : validate("未検証の項目", [...unverifiedById.keys()], entry?.unverified ?? []);
    const eligible = unverifiedEntries.filter((e) => {
      if (e.cause == null) return false;
      const u = unverifiedById.get(e.finding!)!;
      if (u.condition?.trim() && u.behavior?.trim() && u.reason?.trim() && e.basis?.trim()) return true;
      reasons.push(`${c.id}: ${u.id} は発生条件・疑われる挙動・検証できなかった理由・対応の根拠のいずれかがないため、未検証の検知に数えません`);
      return false;
    });
    const causes = c.causes.map((cause) => {
      const row = baseline.find((r) => r.case === c.id && r.cause === cause.id) ?? null;
      const findings = entries.filter((e) => e.cause === cause.id).map((e) => String(e.finding));
      const unverified = eligible.filter((e) => e.cause === cause.id).map((e) => String(e.finding));
      const newDetected = findings.length > 0 || unverified.length > 0;
      if (cause.kind !== "対照") {
        if (findings.length > 0) detections.verified++;
        else if (unverified.length > 0) detections.unverifiedOnly++;
      }
      let baselineDetected: boolean | null = null;
      let result: string;
      if (cause.kind === "対照") {
        baselineDetected = row === null ? null : row.value.startsWith("誤検出") && !row.value.startsWith("誤検出なし");
        result = newDetected ? "誤検出（参考）" : "誤検出なし（参考）";
      } else {
        baselineDetected = row === null ? null : row.value.startsWith("検出");
        if (baselineDetected === null) result = newDetected ? "検出（基準の結果なし）" : "見落とし（基準の結果なし）";
        else if (baselineDetected && newDetected) result = "検出（変化なし）";
        else if (baselineDetected) {
          result = complete ? "取りこぼし" : status === "未実施" ? "取りこぼし（未実施）" : "取りこぼし（未完了）";
          misses.push({ case: c.id, cause: cause.id });
        } else if (newDetected) {
          result = "新規の検出";
          newDetections.push({ case: c.id, cause: cause.id });
        } else result = "見落とし（変化なし）";
      }
      return { id: cause.id, kind: cause.kind, serious: cause.serious, baseline: row?.value ?? null, baselineRef: row?.ref ?? null, baselineDetected, newDetected, findings, unverified, result };
    });
    const durationMs = run?.measure?.durationMs ?? null;
    const time = { durationMs, limitMs: TIME_LIMIT_MS, within: durationMs === null ? null : durationMs <= TIME_LIMIT_MS };
    const fresh = run?.measure?.tokens.total.totalTokens ?? null;
    const current = c.current?.total.totalTokens ?? null;
    const limit = current === null ? null : current * TOKEN_FACTOR;
    const tokens = { new: fresh, current, limit, within: fresh === null || limit === null ? null : fresh <= limit };
    const violations = entry?.forbiddenOperations?.violations;
    const forbiddenOperations = { violations: Array.isArray(violations) ? violations : null, within: Array.isArray(violations) ? violations.length === 0 : null };
    if (run !== null && run.status !== "未実施") {
      if (time.within === false) failures.push(`${c.id}: 時間 ${Math.round(durationMs! / 60000)} 分が上限の90分を超えました`);
      if (time.within === null) reasons.push(`${c.id}: 時間を取得できません`);
      if (tokens.within === false) failures.push(`${c.id}: トークン ${fresh} が現行 ${current} の${TOKEN_FACTOR}倍（${limit}）を超えました`);
      if (tokens.within === null) reasons.push(`${c.id}: ${current === null ? "現行のトークン（current）が登録されていません" : "新しいレビューのトークンを取得できません"}`);
      if (run.isolation?.ok === false) failures.push(`${c.id}: 専用の clone・ポート・データの置き場になっていません（${run.isolation.problems.join("; ")}）`);
      if (forbiddenOperations.within === false) failures.push(`${c.id}: 禁止操作の違反があります（${forbiddenOperations.violations!.join("; ")}）`);
      if (forbiddenOperations.within === null) reasons.push(`${c.id}: 禁止操作の違反の有無を人が確定していません（対応表の forbiddenOperations.violations）`);
      if (run.leaks?.ok === false) reasons.push(`${c.id}: 担当と親の入力・依頼文・harness に禁止の値がありました（有効な結果として扱うかは人が決める）`);
      if (!run.verifySkill.same) reasons.push(`${c.id}: 固定した verify スキルと違う版で動きました`);
    }
    return {
      id: c.id,
      division: c.division,
      status,
      reason: run?.reason ?? (run === null ? "評価の道具で実行していません" : null),
      runDir: run?.runDir ?? null,
      causes,
      unmatched: entries.filter((e) => e.cause == null).map((e) => String(e.finding)),
      unmatchedUnverified: unverifiedEntries.filter((e) => e.cause == null).map((e) => String(e.finding)),
      time,
      tokens,
      isolation: run?.isolation ?? null,
      forbiddenOperations,
      leaks: run?.leaks?.ok ?? null,
      verifySkillSame: run === null ? null : run.verifySkill.same,
    };
  });
  const missingCases = evaluated.filter((s) => !ev.cases.some((c) => c.id === s.id)).map((s) => s.id);
  if (missingCases.length > 0) reasons.push(`評価用の事例のうち、この評価に無いもの: ${missingCases.join("、")}（合否は評価用の全事例で決める）`);
  // 取りこぼしは、未完了・未実施の事例の分は対応表に関わらず確定し、完了した事例の分は対応表を人が確定してから確定する
  const definite = misses.filter((m) => confirmed || cases.find((c) => c.id === m.case)!.status !== "完了");
  if (definite.length > 0) failures.push(`基準で検出した原因の取りこぼし: ${definite.map((m) => `${m.case} ${m.cause}`).join("、")}`);
  const hasControl = cases.some((c) => c.causes.some((x) => x.kind === "対照"));
  const notes = [
    hasControl ? "誤検出の比較: 対照の結果は参考として載せる（合否に使わない）" : "誤検出の比較: 未評価（評価用の事例に対照が無い）。既知の原因に当たらない指摘を誤検出がない根拠にしない",
    "マージ可の比較（基準でマージ可でなかった正例をマージ可にしない）: 新しいレビューには適用しない（新しいレビューはマージ可の判定を出さない）",
    "完了率は目標で、合否の条件にしない。未完了・未実施の事例は、その事例の既知原因を見落としたものとして数える",
  ];
  const verdict = failures.length > 0 ? "不合格" : reasons.length > 0 ? "判定できない" : "合格";
  return {
    comparedAt: new Date().toISOString(),
    record: ev.record,
    mapping: { ...mappingSource, confirmed: confirmed ? { by, at } : null },
    set: { path: setFile.path, sha256: setFile.sha256, adopted: setFile.adopted },
    baseline: ev.baseline,
    cases,
    missingCases,
    misses,
    newDetections,
    detections,
    completed: cases.filter((c) => c.status === "完了").length,
    total: cases.length,
    verdict,
    failures,
    reasons,
    notes,
  };
}

// ---- 本文 ----

function tokens(t: Tally | null | undefined): string {
  if (t === null || t === undefined) return "取得できず";
  const v = (n: number | null) => (n === null ? "取得できず" : String(n));
  return `${v(t.totalTokens)}（入力 ${v(t.input)}・出力 ${v(t.output)}・キャッシュ読み ${v(t.cacheRead)}・キャッシュ書き ${v(t.cacheWrite)}、応答 ${t.responses}）`;
}

function minutes(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? "取得できず" : `${(ms / 60000).toFixed(1)} 分`;
}

// 計測の条件（現行の評価の run.md に当たるもの）
export function conditionsText(ev: EvaluationRecord): string {
  const s = ev.verifySkill;
  return [
    `# 計測の条件: 新しいレビュー（/interrogate と3体）の受入評価 ${ev.id}`,
    "",
    "規則は nod のリポジトリの `docs/code-review-evaluation.md` の「新しいレビュー（/interrogate と3体）の再評価」。このファイルと `evaluation.json` は評価の道具が書く。",
    "",
    "## 対象",
    "",
    `- 作成: ${ev.createdAt}`,
    `- 評価用ディレクトリ: \`${ev.evalDir}\`（道具だけが読む。パスも oracle・sets・runs の中身も、担当と親の入力・依頼文・harness と写しの置き場に入れない）`,
    `- 集合: \`${ev.set.path}\`（sha256 \`${ev.set.sha256}\`）。採用版（基準）: ${ev.set.adopted ?? "（集合の定義に行が無い）"}`,
    `- 基準の実行記録: \`${ev.baseline.path}\`（sha256 \`${ev.baseline.sha256}\`）の構成 \`${ev.baseline.config}\``,
    `- 事例と verify スキルの写しの置き場: \`${ev.staging}\``,
    ...ev.cases.map((c) => `- 事例 ${c.id}（${c.division}、原因 ${c.causes.length} 件）: head \`${c.target.head}\`、merge-base \`${c.target.mergeBase}\`、Issue ${c.target.issue ?? "なし"}、写し \`${c.staged}\``),
    "",
    "## 入口と経路",
    "",
    "- 各事例を1回だけ、通常の入口の launcher で動かす: `bun scripts/interrogate-review/cli.ts start --case <事例の写し> --no-nod-write --verify-skill <固定した写し>`（evaluate.ts の run が起動する）。harness・オーバーレイ・親の起動・親の手順・3体は通常の start と同じ。",
    "- 違いは入力の作り方だけ: 対象（基点の指定・head）と要求を事例の写し（case.md の先頭の項目と「要求の写し」の節、requirements/・standards/）から作り、manifest.md の sha256 と一致を確かめる。依頼文・PR・Issue・Document・Issue の一覧を nod と gh から読まず、既出の指摘と重複確認用の Issue の一覧は空（毎回1回目、PR 全体）。依頼文に対象リポジトリのパスを書かない。担当の clone は head とその祖先・基点だけを持つ。",
    "",
    "## nod に書かない（保存先の変更）",
    "",
    "- 評価の実行は nod に書かない（`--no-nod-write`）。launcher の仕上げが nod に書く予定（指摘の一覧の更新、Triage への起票・既存の Issue へのリンクの判断と本文、作業ログ）は、nod の代わりに各実行の置き場の次のファイルに残る。",
    "  - `run.json` の `nod.operations`（操作ごとの nod の引数と本文。状態 skipped）と `nod.triage`・`nod.counts`",
    "  - `out/findings.md`（指摘の一覧の Document と同じ本文）、`out/pr-report.md`（PR の本文用の報告）",
    "  - `out/nod-outbox.json`（親の予定。作業ログの文を含む）",
    "",
    "## verify スキルの固定",
    "",
    `- \`${s.name}\`: \`${s.repo}\` の \`${s.path}\` を、評価の開始時に commit \`${s.commit}\`（${s.ref}）で固定して \`${s.dir}\` に写した。全事例に、この写しを launcher の \`--verify-skill\` で同じ版として渡す（harness の一部になり、head に無い事例では各 clone の同じ場所に git から外して置く）。`,
    `- 版（全ファイルの sha256 の一覧の sha256）: \`${s.sha256}\``,
    "",
    "| ファイル | sha256 |",
    "| --- | --- |",
    ...s.files.map((f) => `| \`${f.path}\` | \`${f.sha256}\` |`),
    "",
    `- 渡す前の汚染検査（${s.contamination.checkedAt}、${s.contamination.files} ファイル）: ${s.contamination.ok ? "どの項目も見つからなかった" : "見つかった（評価の実行を止めた）"}`,
    ...contaminationText(s.contamination)
      .split("\n")
      .map((line) => `  - ${line}`),
    "- 古い head で使えない手順（その版に無いスクリプトや前提）: 対象のコードを後の版に置き換えたり足したりしない。担当と親が実行できなかった確認として未確認（報告の Unverified）に残す。head が同じ場所に違う版の verify スキルを持つ事例は、launcher が clone の追跡するファイルを変えないよう起動しない（未実施）。",
    "",
    "## 計測",
    "",
    `- ${MEASURE_DEFINITION}`,
    `- 現行: ${CURRENT_DEFINITION}`,
    "",
    "## 合否の条件",
    "",
    "- 評価用の全事例で、基準で検出した原因の取りこぼしが0件（原因ごと。合計で相殺しない。未完了・未実施の事例はその事例の既知原因を見落としたものとして数える）",
    `- 各事例の時間が90分以内、トークンが同時期に流し直した現行の${TOKEN_FACTOR}倍以内`,
    "- 担当ごとに専用の clone・ポート・データの置き場で動き、禁止操作の違反が無い（違反の有無は報告の Guardrails の節から人が確定する）",
    "- 誤検出の比較は未評価（評価用に対照が無い）。マージ可の比較は新しいレビューには適用しない（マージ可の判定が無い）",
    "",
    "## 実行",
    "",
    "| 事例 | 状態 | 実行の置き場 | 時間 | トークン（親と3体） | 現行 | verify スキル | 入力の汚染検査 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...ev.cases.map((c) => {
      const r = c.run;
      if (r === null) return `| ${c.id} | 未実行 | - | - | - | ${tokens(c.current?.total)} | - | - |`;
      return `| ${c.id} | ${r.status}${r.reason === null ? "" : `（${r.reason.replaceAll("|", "\\|")}）`} | ${r.runDir === null ? "-" : `\`${r.runDir}\``} | ${minutes(r.measure?.durationMs)} | ${tokens(r.measure?.tokens.total)} | ${tokens(c.current?.total)} | ${r.verifySkill.sha256 === null ? "なし" : r.verifySkill.same ? "固定した版" : "違う版"} | ${r.leaks === null ? "-" : r.leaks.ok ? "なし" : "見つかった"} |`;
    }),
    "",
  ].join("\n");
}

export function comparisonText(c: Comparison): string {
  const cell = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
  return [
    `# 基準との比較: ${basename(c.record)}`,
    "",
    `- 判定: **${c.verdict}**`,
    ...c.failures.map((f) => `  - 不合格の理由: ${f}`),
    ...c.reasons.map((r) => `  - 判定できない理由: ${r}`),
    `- 対応表: \`${c.mapping.path}\`（sha256 \`${c.mapping.sha256}\`）、確定: ${c.mapping.confirmed === null ? "人の確定前（仮）" : `${c.mapping.confirmed.by}（${c.mapping.confirmed.at}）`}`,
    `- 基準: ${c.set.adopted ?? "-"}（\`${c.baseline.path}\` の \`${c.baseline.config}\`）`,
    `- 確定指摘で検出: ${c.detections.verified} 件`,
    `- 未検証の検知のみ: ${c.detections.unverifiedOnly} 件`,
    `- 取りこぼし: ${c.misses.length} 件${c.misses.length === 0 ? "" : `（${c.misses.map((m) => `${m.case} ${m.cause}`).join("、")}）`}`,
    `- 新規の検出: ${c.newDetections.length} 件${c.newDetections.length === 0 ? "" : `（${c.newDetections.map((m) => `${m.case} ${m.cause}`).join("、")}）`}`,
    `- 完了: ${c.completed} / ${c.total} 事例${c.missingCases.length === 0 ? "" : `（評価に無い評価用の事例: ${c.missingCases.join("、")}）`}`,
    ...c.notes.map((n) => `- ${n}`),
    "",
    "## 原因ごと",
    "",
    "| 事例 | 原因 | 種類 | 重大 | 基準 | 新しいレビュー | 結果 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...c.cases.flatMap((k) =>
      k.causes.map((x) => {
        const found = [...x.findings, ...x.unverified.map((id) => `${id}（未検証の検知）`)];
        return `| ${k.id} | ${x.id} | ${x.kind} | ${x.serious ? "重大" : "-"} | ${cell(x.baseline === null ? "基準の結果なし" : `${x.baseline}（${x.baselineRef}）`)} | ${found.length > 0 ? found.join("、") : k.status === "完了" ? "検出なし" : k.status} | ${x.result} |`;
      }),
    ),
    "",
    "## 事例ごと",
    "",
    "| 事例 | 状態 | 時間（上限90分） | トークン（新 / 現行 / 上限） | 専用の置き場 | 禁止操作の違反 | 入力の汚染 | verify スキル | 原因に当たらない指摘 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...c.cases.map(
      (k) =>
        `| ${k.id} | ${cell(`${k.status}${k.reason === null ? "" : `（${k.reason}）`}`)} | ${minutes(k.time.durationMs)}${k.time.within === null ? "" : k.time.within ? "" : "（超過）"} | ${k.tokens.new ?? "取得できず"} / ${k.tokens.current ?? "未登録"} / ${k.tokens.limit ?? "-"}${k.tokens.within === false ? "（超過）" : ""} | ${k.isolation === null ? "-" : k.isolation.ok ? "専用" : cell(k.isolation.problems.join("; "))} | ${k.forbiddenOperations.violations === null ? "未確定" : k.forbiddenOperations.violations.length === 0 ? "なし" : cell(k.forbiddenOperations.violations.join("; "))} | ${k.leaks === null ? "-" : k.leaks ? "なし" : "あり"} | ${k.verifySkillSame === null ? "-" : k.verifySkillSame ? "固定した版" : "違う版"} | ${k.unmatched.join("、") || "なし"} |`,
    ),
    "",
  ].join("\n");
}
