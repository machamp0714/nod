// レビューの1回の実行の記録（<実行の置き場>/run.json）の形。launcher（start）が起動の前に書き、終わったら仕上げで埋める。
// 担当の照合（check-seats）もこれを読む。harness の launcher の写しからも動くよう、このファイルと sessions.ts は scripts/ のほかのファイルを読み込まない。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// レビューの親のモデルと effort（版管理する固定の値）
export const PARENT_MODEL = "anthropic/claude-opus-5-5";
export const PARENT_THINKING = "high";

// 担当とその定義の名前（omp/content/agents/interrogate-<name>.md）。この順に起動し、記録する
export const SEAT_NAMES = ["fable", "opus", "astra"] as const;

// 担当や、親が指摘を再実行する置き場の、clone・データの置き場・ポート・環境のファイル
export interface Place {
  dir: string;
  repo: string;
  data: string;
  port: number;
  env: string;
}

export interface SeatRecord extends Place {
  name: string;
  agent: string;
  // 定義の frontmatter の model と thinking-level（照合の指定）
  model: string;
  effort: string;
  // 親が依頼文の先頭にそのまま入れる割り当て
  assignment: string;
}

export interface VerifySkill {
  name: string;
  // head（対象の head にあった）か、--verify-skill で渡したディレクトリ
  source: string;
  // clone の中の置き場（リポジトリの根からの相対パス）
  path: string;
  // harness の写し
  harness: string;
  // 担当の置き場の中の、verify スキルの実行の置き場を指す環境変数
  rootEnv: string;
}

export interface Deps {
  prepared: boolean;
  lockfile: string | null;
  command: string | null;
  // 入れなかった理由（担当の割り当てにもそのまま書くので英語）
  reason: string | null;
  logs: string[];
}

export interface Target {
  repo: string;
  baseRef: string;
  base: string;
  headRef: string;
  head: string;
  mergeBase: string;
  range: string;
  // Issue のないレビューは毎回1回目で、PR 全体（merge-base から head）を範囲にする
  round: number;
  scope: "whole-pr";
  pr: number | null;
  issue: string | null;
  // 対象のリポジトリに未コミットの変更があった（範囲に入れない）
  uncommitted: boolean;
}

export interface HarnessRecord {
  dir: string;
  // sha256 の一覧（harness の外）と、ハーネスの版（一覧から実行ごとのオーバーレイ config.yml の行を除いたものの sha256。harness.ts の seal）
  sums: string;
  version: string;
  files: number;
  pin: Record<string, string>;
  ompVersion: string;
  // 終了後に sha256 を取り直した結果
  afterRun: { intact: boolean; changed: string[] } | null;
}

// 禁止操作の止め方（guardrails.ts）。仕組みで止める操作と、仕組みでは止めず依頼文と専用の置き場に頼る操作を分けて持つ
export interface Guardrails {
  // レビューのプロセスに渡したオーバーレイ（harness の中）
  config: string;
  enforced: {
    // bash.patterns の deny の match
    bashDeny: string[];
    // tools.approval で deny にしたツール
    toolDeny: string[];
    // nod の拡張と、セッションごとに許すツールの名前
    guard: { file: string; seatAgents: string[]; seatTools: string[]; parentTools: string[] };
    // --no-extensions と -e で読み込ませる拡張（オーバーレイの extensions と同じ）
    extensions: string[];
    // 読み込むスキル（skills.includeSkills）
    includeSkills: string[];
  };
  // 仕組みでは止めない操作（brief と報告にそのまま載るので英語）
  notEnforced: string[];
}

export interface ParentLaunch {
  model: string;
  thinking: string;
  cwd: string;
  procedure: string;
  argv: string[];
  // 親のプロセスに渡さなかった環境変数の名前（値は記録しない）
  envRemoved: string[];
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

// 担当の指定（この実行で照合に使うモデルと effort）。人が代わりのモデルで続けると選んだ回は、その担当だけ代わりのモデル
export interface SeatSpec {
  name: string;
  agent: string;
  model: string;
  effort: string;
}

export interface Verdict {
  name: string;
  agent: string | null;
  expected: { model: string; effort: string };
  observed: { sessions: string[]; resolvedModels: string[]; models: string[]; efforts: string[]; assistantModels: string[]; fallback: (boolean | null)[] };
  changedMidRun: boolean;
  // 担当の依頼文に割り当てのファイルがそのまま入っていたか（親は null）
  assignmentDelivered: boolean | null;
  // 最後のセッションの最後の assistant のメッセージ（stopReason・errorMessage・時刻）。応答を1つも残さずに失敗した担当は、親が受け取った task の失敗
  // （stopReason error、失敗の文言の最初の行、受け取った時刻）。どちらも無ければ null
  ended: { stopReason: string | null; error: string | null; at: string | null } | null;
  // 使い直した担当は、照合した前の実行の ID（この実行では起動していない）
  reusedFrom: string | null;
  // omitted: 人が残りの2体で続けると選んで外した担当
  verdict: "usable" | "unusable" | "omitted";
  reasons: string[];
  tokens: number;
}

// 担当の結果（再開で使い直すもの）。この実行で起動した担当は仕上げで、使い直した担当は前の実行から写して記録する
export interface SeatResult extends SeatSpec {
  // 結果を作った実行
  runId: string;
  // 最後の応答が stopReason stop で終わり、最終返答がある
  completed: boolean;
  // 照合で usable
  usable: boolean;
  // 最終返答のファイル（<実行の置き場>/seats/<名前>/result.md）とその sha256
  reply: string | null;
  replySha256: string | null;
  // 担当のセッション記録とその sha256
  sessions: { path: string; sha256: string }[];
}

// 再開で使い直した担当
export interface ReusedSeat extends SeatSpec {
  // 再開した前の実行
  from: { runId: string; runDir: string };
  // 前の実行が記録していた結果（作った実行の ID・セッション記録とその sha256。最終返答は写す前のファイル）
  result: SeatResult;
  // この実行の置き場に写した最終返答（seats/<名前>/result.md）
  reply: string;
  replySha256: string;
  // 前の実行の照合
  verdict: Verdict;
}

// 人が残りの2体で続けると選んで外した担当
export interface OmittedSeat extends SeatSpec {
  reason: string;
}

// 担当が使えなかったので止まった（代わりのモデルや別の担当で補わない）
export interface StopRecord {
  unusable: {
    name: string;
    agent: string | null;
    reasons: string[];
    // 最後の応答の失敗の文言（errorMessage）
    error: string | null;
    // 回復の見込み時刻（ISO）。分からなければ at は null で、detail が unknown: とその理由
    recovery: { at: string | null; detail: string };
  }[];
  // 結果を残した（再開で使い直せる）担当
  completed: string[];
  // 再開のコマンド
  resume: string;
}

export interface Compared {
  previous: string | null;
  current: string;
  same: boolean;
}

// 再開: 前の実行と、対象のコミット・ハーネスの版・依頼の入力を比べた値と判断
export interface ResumeRecord {
  from: { runId: string; runDir: string };
  compared: {
    head: Compared;
    mergeBase: Compared;
    harness: Compared;
    // 入力のファイルの名前 → sha256
    inputs: { previous: Record<string, string> | null; current: Record<string, string>; same: boolean; changed: string[] };
  };
  // reuse: 完了済みの担当の結果を使い直し、欠けた担当だけを起動する。retake-all: 3体とも取り直す
  decision: "reuse" | "retake-all";
  reason: string;
  reused: string[];
  started: string[];
  omitted: string[];
}

// 人が代わりのモデルか残りの2体で続けると選んだ回（受入評価の外の構成）
export interface OutsideConfig {
  label: "outside the acceptance-evaluated configuration";
  approvedBy: string;
  reason: string;
  decidedAt: string;
  seats: {
    name: string;
    agent: string;
    // 定義の指定
    specified: { model: string; effort: string };
    // この回の指定（外した担当は null）
    run: { model: string; effort: string } | null;
    plan: "start" | "reuse" | "omit";
    // 照合で見た実際（仕上げで埋める。外した担当は null）
    actual: { models: string[]; efforts: string[] } | null;
  }[];
  // 欠けた担当
  missing: string[];
}

// 検査の実行の障害の注入（start --fault <名前>。omp/review/fault/<名前>.yml を harness に写してオーバーレイに足した）。通常の実行は null
export interface FaultRecord {
  name: string;
  // harness の写しの注入の設定
  fragment: string;
  // オーバーレイの extensions と -e に足した、harness の写しの検査用の拡張
  extensions: string[];
  // extensions のほかに、オーバーレイに重ねた設定
  settings: Record<string, unknown>;
}

// start の引数（resume が同じ対象を取り直すために残す。依頼文は inputs/request.md）
export interface LaunchArgs {
  repo: string;
  base: string | null;
  head: string | null;
  pr: number | null;
  issue: string | null;
  // 検査の実行の障害の注入の名前（通常の実行は null）。resume は同じ注入で取り直す
  fault: string | null;
  verifySkills: string[];
  deps: "auto" | "none";
}

export interface SeatCheck {
  checkedAt: string;
  parent: Verdict;
  seats: Verdict[];
  // 3体のほかに親が起動した子のセッション
  others: { file: string; agent: string | null; tokens: number }[];
  tokens: { parent: number; seats: number; others: number; total: number };
}

export interface ProcedureRead {
  ok: boolean;
  path: string;
  // 親の最初のツールの呼び出しだったか
  first: boolean;
  detail: string;
}

export interface RunRecord {
  runId: string;
  runDir: string;
  status: "preparing" | "not-started" | "running" | "finished" | "interrupted";
  reason: string | null;
  startedAt: string;
  launchedAt: string | null;
  finishedAt: string | null;
  // 準備の始めから親の終了まで
  durationMs: number | null;
  target: Target;
  harness: HarnessRecord | null;
  guardrails: Guardrails | null;
  verifySkills: VerifySkill[];
  deps: Deps | null;
  // この実行で起動する担当（使い直す担当と外した担当は入らない）
  seats: SeatRecord[];
  reused: ReusedSeat[];
  omitted: OmittedSeat[];
  rerun: Place | null;
  inputs: string[];
  // 入力のファイルの名前 → sha256（再開で比べる）
  inputSums: Record<string, string>;
  args: LaunchArgs;
  resume: ResumeRecord | null;
  outsideConfig: OutsideConfig | null;
  // 検査の実行の障害の注入（通常の実行は null）
  fault: FaultRecord | null;
  parent: ParentLaunch | null;
  outputs: { report: string; findings: string; outbox: string; checks: string; present: { report: boolean; findings: boolean; outbox: boolean } | null };
  check: SeatCheck | null;
  procedureRead: ProcedureRead | null;
  // 担当の結果（仕上げで書く）
  results: SeatResult[];
  // 担当が使えなかったので止まった（仕上げで書く。止まらなければ null）
  stop: StopRecord | null;
  // nod への書き込みの扱い
  nod: string;
  logs: { parentStdout: string; parentStderr: string; sessions: string };
  // 結果を使う前に人が見るべきこと（空なら無い）
  problems: string[];
}

export function recordPath(runDir: string): string {
  return join(runDir, "run.json");
}

export function readRecord(runDir: string): RunRecord {
  return JSON.parse(readFileSync(recordPath(runDir), "utf8")) as RunRecord;
}

export function writeRecord(record: RunRecord): void {
  writeFileSync(recordPath(record.runDir), `${JSON.stringify(record, null, 2)}\n`);
}
