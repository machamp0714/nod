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
  // harness の写しの全ファイル（SKILL.md・参照文書・付属スクリプト。スキルのディレクトリからの相対パス）の sha256 と、その一覧（`<sha256>  <パス>` の行）の
  // sha256（スキルの版。評価の実行は、固定した写しの値と全事例で同じであることを確かめる）
  files: { path: string; sha256: string }[];
  sha256: string;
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
  // レビューの範囲: 1回目と PR 全体を見直す回は merge-base から head、2回目以降は前回レビューした版から head
  range: string;
  // PR 全体（merge-base から head）。コミットの説明（意図の材料）はこちらから読む
  prRange: string;
  // Issue のないレビューは毎回1回目で、PR 全体を範囲にする。Issue のあるレビューは指摘の一覧の Document の回の次
  round: number;
  scope: "whole-pr" | "since-previous";
  // 指摘の一覧の Document にある前回レビューした版（3体の結果と親の確認が揃った直近の版）。無ければ null
  previous: { commit: string; baseRef: string; base: string; mergeBase: string; runId: string; round: number } | null;
  // PR 全体を範囲にした理由（since-previous なら空）。launcher が機械的に判定し、親は報告に写す（brief と報告にそのまま載るので英語）
  scopeReasons: string[];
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
    // 親プロセスと子孫に対する macOS の実行時の書き込み制御
    harnessSandbox: { trees: string[]; checksum: string };
    // bash.patterns の deny の match
    bashDeny: string[];
    // tools.approval で deny にしたツール
    toolDeny: string[];
    // nod の拡張と、セッションごとに許すツールの名前
    guard: { file: string; seatAgents: string[]; seatTools: string[]; parentTools: string[]; remotePrefix: string };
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
  // 人が PR 全体のレビューを指定した（--whole-pr）。前の版の記録には無い（false として取り直す）
  wholePr: boolean;
  // nod に書く（既定）。評価の実行は --no-nod-write で false にし、書く予定を記録だけに残す。前の版の記録には無い（true として取り直す）
  nodWrite: boolean;
  // 評価の実行（evaluate.ts）の評価用の事例のディレクトリ（start --case）。対象と要求を nod ではなく事例から作る。通常の実行と前の版の記録は null
  case: string | null;
}

// launcher が仕上げで nod に書いた（書かなかった）操作の1つ
export interface NodOperation {
  // issue-create: Triage への起票、issue-relate: 既存の Issue との関連付け、triage-link: Issue のないレビューで既存の Issue を一覧に記録しただけ、
  // doc-create・doc-update: 指摘の一覧の Document の作成（Issue にリンク）・本文の書き換え、issue-log: 作業ログ
  op: "issue-create" | "issue-relate" | "triage-link" | "doc-create" | "doc-update" | "issue-log";
  // nod の引数（doc-update は書き換えた Document のファイル）
  argv: string[];
  // 標準入力で渡した本文・ファイルに書いた本文（無ければ null）
  body: string | null;
  // written: 書いた。skipped: 書かなかった（detail に理由）。failed: nod が失敗した。recorded: nod を呼ばずに記録だけした
  status: "written" | "skipped" | "failed" | "recorded";
  // 書いてできた ID（Issue の ID、Document と作業ログの数の ID）
  id: string | number | null;
  detail: string | null;
}

// nod への書き込みの記録（仕上げで埋める）。nod の呼び出しは places.ts の NOD_INTERROGATE_REVIEW_NOD_BIN で差し替えられる
export interface NodRecord {
  // issue: Issue のあるレビュー（指摘の一覧の Document・Triage・作業ログ）。no-issue: Triage への起票だけ。off: --no-nod-write（何も書かない）
  mode: "issue" | "no-issue" | "off";
  note: string;
  // 起動の前に読んだ指摘の一覧の Document（Issue のないレビューと1回目は documentId が null）
  previous: { documentId: number | null; path: string | null; reviewed: string | null; findings: number };
  // 親の予定を確かめた結果（親が書かなければ valid は false）
  outbox: { path: string; valid: boolean; errors: string[] } | null;
  // 3体の結果と親の確認が揃い、前回レビューした版をこの回の head に進めた
  complete: boolean | null;
  document: { id: number | null; path: string | null; created: boolean } | null;
  triage: { finding: string; action: "link" | "create"; issue: string | null }[];
  workLog: { id: number | null; text: string } | null;
  // new はこの回に新しく見つけた指摘、missed・preexisting はそのうちの欄ごと。open などは一覧の全体の状態ごと
  counts: { new: number; missed: number; preexisting: number; open: number; fixed: number; undetermined: number; deferred: number } | null;
  // 既出の指摘の再実行（親の予定の時刻）と、それが実行の時間（親の起動から終了まで）に含まれるか
  rerun: { findings: string[]; startedAt: string; finishedAt: string; durationMs: number; withinRun: boolean } | null;
  operations: NodOperation[];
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
  // report・outbox は親が書く。findings（指摘の一覧の Document の本文）と prReport（PR の本文に載せる報告）は launcher が親の予定から書く
  outputs: {
    report: string;
    findings: string;
    outbox: string;
    prReport: string;
    checks: string;
    present: { report: boolean; findings: boolean; outbox: boolean; prReport: boolean } | null;
  };
  check: SeatCheck | null;
  procedureRead: ProcedureRead | null;
  // 担当の結果（仕上げで書く）
  results: SeatResult[];
  // 担当が使えなかったので止まった（仕上げで書く。止まらなければ null）
  stop: StopRecord | null;
  // nod への書き込み（起動の前に previous と mode を書き、仕上げで埋める）
  nod: NodRecord;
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
