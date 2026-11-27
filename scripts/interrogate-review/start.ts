// start: レビューの1回を、別の omp プロセスの親（Claude Opus 5.5、high）で動かす。resume: 止まった（中断を含む）前の実行を、同じ対象で新しい実行として再開する。
// 1. 確かめる: 生成済みの pstack のスキルの manifest の pin が固定の記録と一致し、OMP の版が固定の記録の版であること。範囲に差分があること。
//    置き場の根が nod のデータ置き場・対象のリポジトリの外にあること。どれかが違えば置き場を作らずに止める。
// 2. 実行ごとの置き場を作り、harness（版管理の写し・生成済みのスキル・verify スキル・オーバーレイ config.yml、書き込み不可、sha256 の一覧）、
//    禁止操作の止め方の記録（guardrails.ts。nod の拡張を harness の写しから読み込んで確かめる）、入力（意図の材料）、
//    担当ごとの seats/<名前>/ と親の rerun/（clone・データの置き場・ポート・環境）、担当の割り当て、親への依頼（brief）を作り、
//    sandbox-exec の書き込み拒否を合成ファイルで確かめ、起動直前に harness の sha256 を照合する。失敗時は not-started と理由を記録する。
//    resume では、担当の置き場を作る前に、前の実行と対象のコミット・ハーネスの版・依頼の入力を比べ、使い直す担当・起動する担当・人が外した担当を
//    決める（resume.ts）。担当の置き場は起動する担当だけに作り、使い直す担当の最終返答は brief で親に渡す。
//    検査の実行（--fault <名前>）だけ、障害の注入の設定と検査用の拡張を harness に写してオーバーレイに足す（fault.ts）。通常の実行には入らない。
// 3. 検査と同じ sandbox-exec プロファイルの中で、omp -p --mode json --wait-async --no-title --model anthropic/claude-opus-5-5 --thinking high --config <run>/harness/config.yml
//    --no-extensions -e <harness/omp/content> -e <harness/omp/review/guard.ts>（オーバーレイの extensions と同じ。利用者の拡張の自動の探索を止める）
//    --cwd <run>/parent（リポジトリの外の空のディレクトリ）--no-context-files --no-rules --session-dir <run>/sessions
//    --append-system-prompt <harness の親の手順の本文> <brief>。brief の最初の文で、harness の親の手順のファイルを read させる（読んだ証拠が
//    セッション記録に残る）。親のセッションの環境（PI_SESSION_*・OMPCODE・CLAUDECODE・ORCA_*・NOD_*・VERIFY_* など）は渡さない。
// 4. 仕上げ: 親の終了（中断を含む）の後に、harness の sha256 を取り直し、担当と親の照合（check-seats と同じ）、親の手順を読んだか、時間とトークン、
//    報告・nod の予定のファイルの有無、担当の結果（再開で使い直すもの）を run.json に書き、標準出力に結果の場所を出す。
//    使えなかった担当があれば、代わりのモデルや別の担当で補わずに止まったとして、使えなかった担当・理由・回復の見込み時刻と再開のコマンドを
//    記録して出す（outcome.ts）。人が選んだ外の構成の回は、担当ごとの指定と実際・欠けた担当・理由・認めた人を出す。
//    最後に、親の nod の予定（out/nod-outbox.json）を確かめて nod に書き、指摘の一覧（Document と同じ本文）と PR の本文用の報告を out/ に書く（nod.ts）。
//    Issue のないレビューは Triage への起票だけ、--no-nod-write（評価の実行）は何も書かずに書く予定を記録に残す。
// 評価の実行（evaluate.ts の run が start --case <事例> --no-nod-write --verify-skill <固定した写し> で起動する）も、同じ1〜4を通る。違いは入力の作り方だけで、
// 対象（基点の指定・head）と要求を評価用の事例の写しから作り（target.ts、case.ts）、nod と gh を読まず、brief に対象リポジトリのパスを書かない。
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { checkOmpVersion, loadContext } from "../pstack-omp/context";
import { parseFrontmatter } from "../pstack-omp/frontmatter";
import { generatedDir, readManifest, samePin } from "../pstack-omp/generate";
import { agentSettings } from "../pstack-omp/places";
import { applyFault, copyFault } from "./fault";
import { guardrailsText, loadGuardrails } from "./guardrails";
import { copySources, HARNESS, recheck, seal } from "./harness";
import { protectHarness } from "./harness-sandbox";
import { finishNod, nodMode, nodNote } from "./nod";
import { fillActual, seatResults, stopRecord } from "./outcome";
import { checkRoot, loadPlaces, newRunId, type Places, ReviewError } from "./places";
import {
  type FaultRecord,
  type LaunchArgs,
  PARENT_MODEL,
  PARENT_THINKING,
  type Place,
  type RunRecord,
  readRecord,
  recordPath,
  SEAT_NAMES,
  type SeatRecord,
  type SeatSpec,
  type Target,
  writeRecord,
} from "./record";
import { inputSums, OUTSIDE_LABEL, type OutsideChoice, planSeats } from "./resume";
import { freePorts, makePlace, planDeps, prepareVerifySkills, seatRecord, withScratch } from "./seats";
import { procedureRead, runCheckSeats } from "./sessions";
import { KNOWN_ISSUES, readPullRequest, resolveTarget, writeInputs } from "./target";
import { readCase } from "./case";

export interface StartArgs extends LaunchArgs {
  request: string | null;
  requestFile: string | null;
}

// resume の前の実行と、人が選んだ外の構成
interface Resuming {
  previous: RunRecord;
  outside: OutsideChoice | null;
}

// 親のプロセスに渡さない環境変数: 親のセッション（OMP の PI_SESSION_*・PI_TOOL_CALL_ID・PI_TERMINAL_*）、nod の書き手の判定（OMPCODE・CLAUDECODE・
// CODEX_THREAD_ID）、Claude Code と Orca の連携（CLAUDE_CODE_*・ORCA_*）、nod と verify スキルの置き場（NOD_*・VERIFY_*）、
// 呼び出し元の Git の設定（GIT_*）。認証の置き場などほかは渡す
const PARENT_ENV_DROP = /^(PI_SESSION|PI_TOOL_CALL|PI_TERMINAL|OMPCODE$|CLAUDECODE$|CLAUDE_CODE_|CODEX_THREAD_ID$|ORCA_|NOD_|VERIFY_|GIT_)/;

// harness のエージェント定義から、担当の指定（モデル1つと effort）を読む
function seatAgent(harness: string, name: string): SeatSpec {
  const agent = `interrogate-${name}`;
  const path = join(harness, HARNESS.content, "agents", `${agent}.md`);
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = parseFrontmatter(readFileSync(path, "utf8"));
  } catch (e) {
    throw new ReviewError(`harness の担当の定義 ${path} を読めません: ${(e as Error).message}`);
  }
  const settings = agentSettings(frontmatter);
  if (frontmatter.name !== agent) throw new ReviewError(`harness の担当の定義 ${path} の name が ${agent} ではありません`);
  if (settings.models?.length !== 1 || settings.effort === undefined) {
    throw new ReviewError(`harness の担当の定義 ${path} が、モデル1つと effort（thinking-level）を持っていません`);
  }
  return { name, agent, model: settings.models[0]!, effort: settings.effort };
}

// オーバーレイ: 雛形（harness の写し）に、harness の中のパスの extensions・skills と、人が選んだ代わりのモデル（task.agentModelOverrides）を足し、
// 検査の実行なら障害の注入（fault.ts）を重ねたもの
function overlay(harness: string, manifestNames: string[], verifyNames: string[], overrides: Record<string, string>, fault: FaultRecord | null): string {
  const templatePath = join(harness, HARNESS.review, "overlay.yml");
  let template: Record<string, unknown>;
  try {
    const parsed: unknown = Bun.YAML.parse(readFileSync(templatePath, "utf8"));
    template = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch (e) {
    throw new ReviewError(`オーバーレイの雛形 ${templatePath} を読めません: ${(e as Error).message}`);
  }
  const extra = Array.isArray(template.extensions) ? template.extensions.filter((e): e is string => typeof e === "string") : [];
  const skills = typeof template.skills === "object" && template.skills !== null ? template.skills : {};
  const names = [...manifestNames, "interrogate-review", ...verifyNames];
  const task = typeof template.task === "object" && template.task !== null ? template.task : {};
  const config = {
    ...template,
    extensions: [join(harness, HARNESS.content), ...extra.map((e) => resolve(harness, HARNESS.review, e))],
    skills: {
      ...skills,
      customDirectories: [join(harness, HARNESS.pstack, "pstack/skills"), join(harness, HARNESS.pstack, "cursor-team-kit/skills"), join(harness, HARNESS.verifySkills)],
      manualSkills: names,
      includeSkills: names,
    },
    ...(Object.keys(overrides).length === 0 ? {} : { task: { ...task, agentModelOverrides: overrides } }),
  };
  return `# interrogate-review の実行ごとのオーバーレイ（launcher が harness の omp/review/overlay.yml から作った。omp --config で渡す）\n${Bun.YAML.stringify(applyFault(config, fault), null, 2)}`;
}

// 再開と外の構成の節（無ければ空）
function resumeText(run: RunRecord): string[] {
  const out: string[] = [];
  const r = run.resume;
  if (r !== null) {
    const c = r.compared;
    out.push(
      "## Resume",
      "",
      `This run resumes run \`${r.from.runId}\` (\`${r.from.runDir}\`). Decision: \`${r.decision}\`: ${r.reason}.`,
      "",
      `- Head: previous \`${c.head.previous}\`, now \`${c.head.current}\` (${c.head.same ? "same" : "changed"})`,
      `- Merge base: previous \`${c.mergeBase.previous}\`, now \`${c.mergeBase.current}\` (${c.mergeBase.same ? "same" : "changed"})`,
      `- Harness version: previous \`${c.harness.previous ?? "none"}\`, now \`${c.harness.current}\` (${c.harness.same ? "same" : "changed"})`,
      `- Inputs: ${c.inputs.same ? "same" : `changed (${c.inputs.changed.join(", ")})`}`,
      "",
    );
  }
  if (run.reused.length > 0) {
    out.push(
      "## Reused seats",
      "",
      "These seats completed in the previous run with a usable model check. Do not start them. Read each result file in full and treat it as that seat's report.",
      "",
      "| seat | agent | model | effort | result file | from run |",
      "| --- | --- | --- | --- | --- | --- |",
      ...run.reused.map((s) => `| ${s.name} | \`${s.agent}\` | \`${s.model}\` | ${s.effort} | \`${s.reply}\` | \`${s.result.runId}\` |`),
      "",
    );
  }
  const o = run.outsideConfig;
  if (o !== null) {
    out.push(
      "## Outside the acceptance-evaluated configuration",
      "",
      `A person explicitly chose to continue with the seats below: a substitute model where "this run" differs from the definition, and without the missing seats. This run is ${OUTSIDE_LABEL}. Copy this section into the report.`,
      "",
      `- Approved by: ${o.approvedBy}`,
      `- Reason: ${o.reason}`,
      `- Missing seats: ${o.missing.length === 0 ? "none" : o.missing.join(", ")}`,
      "",
      "| seat | agent | specified (definition) | this run | plan |",
      "| --- | --- | --- | --- | --- |",
      ...o.seats.map((s) => `| ${s.name} | \`${s.agent}\` | \`${s.specified.model}\` ${s.specified.effort} | ${s.run === null ? "omitted" : `\`${s.run.model}\` ${s.run.effort}`} | ${s.plan} |`),
      "",
    );
  }
  return out;
}

function brief(run: RunRecord, procedure: string, checkCommand: string): string {
  const t = run.target;
  const seat = (s: SeatRecord) => `| ${s.name} | \`${s.agent}\` | \`${s.assignment}\` | \`${s.repo}\` | \`${s.data}\` | ${s.port} |`;
  const rerun = run.rerun!;
  const inputs = run.inputs.map((path) => `- \`${path}\``);
  const seats =
    run.seats.length === 0
      ? ["- none: every seat's result is reused or the seat is omitted. Do not call `task`."]
      : [
          "Start exactly these seats, each once, in one `task` call.",
          "",
          "| seat | agent | assignment file | clone | data directory | port |",
          "| --- | --- | --- | --- | --- | --- |",
          ...run.seats.map(seat),
        ];
  return [
    `Read \`${procedure}\` with the \`read\` tool now, before anything else, and follow it. It is the review procedure that is also appended to your system prompt.`,
    "",
    `# Run brief: interrogate review ${run.runId}`,
    "",
    "Not yet adopted: acceptance evaluation pending.",
    "",
    `- Run directory: \`${run.runDir}\``,
    "",
    "## Scope",
    "",
    run.args.case === null ? `- Target repository: \`${t.repo}\` (do not open it; use the clones)` : "- Target repository: not named (an evaluation run of a fixed past case; use the clones)",
    `- Base: \`${t.baseRef}\` (\`${t.base}\`)`,
    `- Merge base: \`${t.mergeBase}\``,
    `- Head: \`${t.headRef}\` (\`${t.head}\`)`,
    `- Range: \`${t.range}\``,
    `- Whole PR: \`${t.prRange}\``,
    t.scope === "whole-pr"
      ? `- Round: ${t.round}, the whole PR. Why the whole PR (copy into the report): ${t.scopeReasons.join("; ")}`
      : `- Round: ${t.round}, the changes since the previous reviewed version. The seats run the whole tree; a failure the changes cause counts wherever it shows`,
    `- Previous reviewed version: ${t.previous === null ? "none" : `\`${t.previous.commit}\` (round ${t.previous.round}, run ${t.previous.runId}; base \`${t.previous.baseRef}\`, merge-base \`${t.previous.mergeBase}\`)`}`,
    `- Issue: ${t.issue ?? "none"}`,
    `- PR: ${t.pr === null ? "none" : `#${t.pr}`}`,
    "",
    "## Input files",
    "",
    ...inputs,
    "",
    "## Seats to start",
    "",
    ...seats,
    "",
    ...resumeText(run),
    "## Rerun workspace (yours, for verifying findings)",
    "",
    `- Clone: \`${rerun.repo}\``,
    `- Environment file: \`${rerun.env}\``,
    `- Data directory: \`${rerun.data}\``,
    `- Port: ${rerun.port}`,
    "",
    "## Verification skills",
    "",
    ...(run.verifySkills.length === 0
      ? ["- none: the target repository has none, and the seats' assignment files say so"]
      : run.verifySkills.map((s) => `- \`skill://${s.name}\` (in each clone at \`${s.path}\`; named in each assignment file${s.source === "head" ? "" : "; given by the launcher, not taken from the head"})`)),
    "",
    ...guardrailsText(run.guardrails!),
    "## Check command",
    "",
    "```sh",
    checkCommand,
    "```",
    "",
    "## Output files",
    "",
    `- Report: \`${run.outputs.report}\``,
    `- nod outbox (JSON): \`${run.outputs.outbox}\``,
    `- Written by the launcher from your outbox, not by you: the findings list \`${run.outputs.findings}\` and the PR body report \`${run.outputs.prReport}\``,
    "",
    "## nod",
    "",
    run.nod.mode === "off"
      ? "This run writes nothing to nod (an evaluation run, `--no-nod-write`). Write the outbox the same way; the launcher keeps the planned writes as the record."
      : run.nod.mode === "no-issue"
        ? "Issue: none. After you exit, the launcher creates a Triage Issue in the target repository's workspace for each `create` triage entry, and records each `link` entry. Nothing else goes to nod."
        : `After you exit, the launcher writes your outbox to nod: the Triage Issues for the pre-existing problems (related to ${t.issue}), the links to existing Issues, the findings list Document of ${t.issue} (${run.nod.previous.documentId === null ? "created in this run" : `Document ${run.nod.previous.documentId}, rewritten`}), and one work log.`,
    "",
  ].join("\n");
}

function parentEnv(): { env: Record<string, string | undefined>; removed: string[] } {
  const env: Record<string, string | undefined> = { ...process.env };
  const removed = Object.keys(env)
    .filter((key) => PARENT_ENV_DROP.test(key))
    .sort();
  for (const key of removed) delete env[key];
  return { env, removed };
}

function present(path: string): boolean {
  return existsSync(path) && readFileSync(path, "utf8").trim() !== "";
}

function minutes(ms: number): string {
  return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`;
}

// 仕上げ: 記録を埋め、結果の場所を出す。結果をそのまま使えれば 0、人が見るべきことがあれば 1
function finish(run: RunRecord, places: { sums: string; nodBin: string }): number {
  run.finishedAt = new Date().toISOString();
  run.durationMs = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  run.harness!.afterRun = recheck(run.harness!.dir, places.sums);
  const { check } = runCheckSeats(run);
  run.check = check;
  run.procedureRead = procedureRead(run);
  const parentWrote = { report: present(run.outputs.report), outbox: present(run.outputs.outbox) };
  const problems: string[] = [];
  if (run.status === "interrupted") problems.push("launcher が中断されました（親を止めました）");
  if (run.parent!.exitCode !== 0) problems.push(`親の omp が ${run.parent!.exitCode ?? run.parent!.signal} で終了しました（ログ ${run.logs.parentStderr}）`);
  if (!parentWrote.report) problems.push(`報告 ${run.outputs.report} が書かれていません`);
  if (!parentWrote.outbox) problems.push(`nod の予定 ${run.outputs.outbox} が書かれていません`);
  if (!run.procedureRead.ok) problems.push(`親が親の手順を読んだことを記録から確かめられません: ${run.procedureRead.detail}`);
  if (!run.harness!.afterRun.intact) problems.push(`実行中に harness が変わりました: ${run.harness!.afterRun.changed.join("、")}`);
  for (const v of [check.parent, ...check.seats]) {
    if (v.verdict === "unusable") problems.push(`使えなかった担当: ${v.name}（${v.reasons.join("; ")}）`);
    if (v.assignmentDelivered === false) problems.push(`担当 ${v.name} の依頼文に、割り当てのファイルがそのまま入っていません`);
  }
  run.results = seatResults(run, check);
  run.stop = stopRecord(run, check, run.results);
  const outside = run.outsideConfig;
  if (outside !== null) {
    fillActual(outside, check);
    if (parentWrote.report && !readFileSync(run.outputs.report, "utf8").toLowerCase().includes(OUTSIDE_LABEL)) {
      problems.push(`報告 ${run.outputs.report} に「${OUTSIDE_LABEL}」と書かれていません`);
    }
  }
  // nod への書き込みは、ここまでに人が見るべきことが無く、親の予定が complete の回だけ指摘の一覧を進める（nod.ts）
  problems.push(...finishNod(run, places.nodBin, [...problems]));
  run.outputs.present = { ...parentWrote, findings: present(run.outputs.findings), prReport: present(run.outputs.prReport) };
  run.problems = problems;
  writeRecord(run);

  const nod = run.nod;
  const written = nod.operations.map((o) => `${o.op} ${o.status}${o.id === null ? "" : ` ${o.id}`}`);
  const documentWritten = nod.operations.some((o) => (o.op === "doc-create" || o.op === "doc-update") && o.status === "written" && o.id !== null);
  const history = documentWritten
    ? "前回レビューした版をこの回の head に進めました。"
    : nod.complete === true && nod.mode === "off"
      ? "この回は揃いましたが、nod に書かないので、指摘の一覧と前回レビューした版を変えていません。"
      : nod.complete === false || nod.mode === "issue" ? "前回レビューした版を進めていません。" : "";
  const out = [
    `レビューの実行の置き場: ${run.runDir}`,
    `報告: ${run.outputs.report}${run.outputs.present.report ? "" : "（書かれていません）"}`,
    `nod の予定: ${run.outputs.outbox}${run.outputs.present.outbox ? "" : "（書かれていません）"}`,
    `指摘の一覧: ${run.outputs.findings}${run.outputs.present.findings ? `（${nod.document === null || nod.mode === "off" ? "nod の Document には書いていません" : `nod の Document ${nod.document.id ?? "（作れませんでした）"}`}）` : "（書かれていません）"}`,
    `PR の本文用の報告: ${run.outputs.prReport}${run.outputs.present.prReport ? "" : "（書かれていません）"}`,
    `nod: ${nod.note}。${history}操作: ${written.join("、") || "なし"}`,
    `実行の記録: ${join(run.runDir, "run.json")}`,
    `担当の照合: ${[check.parent, ...check.seats].map((v) => `${v.name} ${v.verdict}`).join("、")}（${run.outputs.checks}）`,
    `時間: ${minutes(run.durationMs)}（準備から親の終了まで）、トークン: ${check.tokens.total}（親 ${check.tokens.parent}、3体 ${check.tokens.seats}、ほかの子 ${check.tokens.others}）`,
    `ハーネスの版: ${run.harness!.version}（${run.harness!.afterRun.intact ? "実行中の改変なし" : "実行中に改変あり"}）`,
    `禁止操作: 仕組みで止めるもの（bash の deny ${run.guardrails!.enforced.bashDeny.length} 件、ツールの deny ${run.guardrails!.enforced.toolDeny.join("・")}、nod の拡張）と、止めず依頼文と専用の置き場に頼るもの ${run.guardrails!.notEnforced.length} 件（run.json の guardrails）`,
    "このレビューは受入評価の前で、採用されていません。",
  ];
  if (run.fault !== null) out.push(`検査の実行です（障害の注入 ${run.fault.name}: ${run.fault.fragment}）。レビューの結果としては使いません。`);
  const r = run.resume;
  if (r !== null) {
    if (r.decision === "retake-all") out.push(`前の実行 ${r.from.runId} と比べて変わったので、3体とも取り直しました: ${r.reason}`);
    else if (r.reused.length > 0) out.push(`前の実行の結果を使い直しました: ${r.reused.join("、")}（前の実行 ${r.from.runId} と head・merge-base・ハーネスの版・入力が同じ）。この回に起動した担当: ${r.started.join("、") || "なし"}`);
    else out.push(`前の実行 ${r.from.runId} と同じ対象ですが、使い直せる結果はありませんでした。この回に起動した担当: ${r.started.join("、") || "なし"}`);
  }
  if (outside !== null) {
    out.push(
      `受入評価の外の構成（${OUTSIDE_LABEL}）: 人が選んだ回です。認めた人: ${outside.approvedBy}、理由: ${outside.reason}`,
      ...outside.seats.map(
        (s) =>
          `  ${s.name}: 指定 ${s.specified.model} ${s.specified.effort}、この回 ${s.run === null ? "外した" : `${s.run.model} ${s.run.effort}`}${s.actual === null ? "" : `、実際 ${s.actual.models.join(", ") || "-"} ${s.actual.efforts.join(", ") || "-"}`}${s.plan === "reuse" ? "（前の実行の結果を使い直し）" : ""}`,
      ),
      `欠けた担当: ${outside.missing.join("、") || "なし"}`,
    );
  }
  const stop = run.stop;
  if (stop !== null) {
    out.push(
      "止まりました（代わりのモデルには替えていません）。使えなかった担当:",
      ...stop.unusable.map((u) => `  - ${u.name}: ${u.reasons.join("; ")}。回復の見込み: ${u.recovery.at ?? `不明（${u.recovery.detail}）`}`),
      `結果を残した担当: ${stop.completed.join("、") || "なし"}（同じ対象・ハーネス・入力で再開すれば使い直します）`,
      `再開: ${stop.resume}`,
      `人が代わりのモデルか残りの2体で続けると選んだときだけ: ${stop.resume} --substitute <担当>=<provider/model>[:<effort>] か --without <担当> と、--approved-by <認めた人> --reason <理由>（受入評価の外の構成として記録します）`,
    );
  }
  console.log(out.join("\n"));
  if (problems.length > 0) console.log(["人が見るべきこと:", ...problems.map((p) => `  - ${p}`)].join("\n"));
  return problems.length === 0 ? 0 : 1;
}

export async function start(args: StartArgs): Promise<number> {
  return launch(args, null);
}

// resume: 前の実行の記録から同じ引数と依頼文で取り直し、対象のコミット・ハーネスの版・依頼の入力を比べて、使い直す担当と起動する担当を決める
export async function resume(previousDir: string, outside: OutsideChoice | null): Promise<number> {
  let previous: RunRecord;
  try {
    previous = readRecord(previousDir);
  } catch (e) {
    throw new ReviewError(`前の実行の記録 ${recordPath(previousDir)} を読めません: ${(e as Error).message}`);
  }
  if (previous.status === "preparing" || previous.status === "running") {
    throw new ReviewError(`前の実行 ${previousDir} は ${previous.status} のままです（launcher が動いているか、途中で落ちました）。終わった実行だけを再開できます`);
  }
  if (previous.args === undefined) throw new ReviewError(`前の実行の記録 ${recordPath(previousDir)} に起動の引数（args）がありません。この版より前の実行は再開できません`);
  const request = join(previousDir, "inputs", "request.md");
  // 前の版の記録の args には wholePr・nodWrite が無い（全体の指定なし、nod に書く、として取り直す）
  const prev = previous.args;
  return launch(
    { ...prev, wholePr: prev.wholePr ?? false, nodWrite: prev.nodWrite ?? true, case: prev.case ?? null, request: null, requestFile: existsSync(request) ? request : null },
    { previous, outside },
  );
}

async function launch(args: StartArgs, resuming: Resuming | null): Promise<number> {
  const startedAt = new Date().toISOString();
  const places: Places = loadPlaces();
  const ctx = loadContext();
  const generated = generatedDir(ctx);
  const manifest = readManifest(generated);
  if (manifest === undefined) throw new ReviewError(`生成済みの pstack のスキル（${generated}）の manifest を読めません。bun scripts/pstack-omp/cli.ts sync をしてください`);
  if (!samePin(manifest.pin, ctx.pin)) {
    throw new ReviewError(`生成済みの pstack のスキル（${generated}）の pin（${manifest.pin.commit}、OMP ${manifest.pin.ompVersion}）が固定の記録 ${ctx.pinPath}（${ctx.pin.commit}、OMP ${ctx.pin.ompVersion}）と違います。bun scripts/pstack-omp/cli.ts sync をやり直してください`);
  }
  const ompVersion = checkOmpVersion({ ...ctx, ompBin: places.ompBin });
  const pr = args.pr === null ? null : readPullRequest(places, resolve(args.repo), args.pr);
  // 評価の実行: 事例の入力が manifest.md と一致し、事例の merge-base が対象のリポジトリで求めたものと同じであること
  const kase = args.case === null ? null : readCase(args.case);
  if (kase !== null && args.nodWrite) throw new ReviewError("評価の実行（--case）は nod に書きません。--no-nod-write と一緒に使います");
  const target: Target = resolveTarget(kase === null ? args : { ...args, base: kase.base, head: kase.head, issue: kase.issue }, pr);
  if (kase !== null && target.mergeBase !== kase.mergeBase) {
    throw new ReviewError(`評価用の事例 ${kase.dir} の merge-base ${kase.mergeBase} が、対象のリポジトリで求めた ${target.mergeBase} と違います。事例の入力を固定できないので起動しません`);
  }
  if (kase !== null) {
    if (target.head !== kase.head) throw new ReviewError(`評価用の事例 ${kase.dir} の head は解決済みのコミット ID で固定してください`);
    // The original base ref is used only to cross-check the recorded merge base.
    target.base = kase.mergeBase;
    target.baseRef = kase.mergeBase;
  }
  const root = checkRoot(places.root, [join(homedir(), ".local", "share", "nod"), resolve(ctx.workDir, ".."), target.repo]);

  const runId = newRunId();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const runDir = join(root, runId);
  mkdirSync(runDir, { mode: 0o700 });
  if (realpathSync(runDir) !== runDir) throw new ReviewError("実行の置き場の実体が準備中に変わったため起動しません");
  const harness = join(runDir, "harness");
  const sumsPath = join(runDir, "harness.sha256");
  const out = join(runDir, "out");
  const mode = nodMode({ target, args });
  const run: RunRecord = {
    runId,
    runDir,
    status: "preparing",
    reason: null,
    startedAt,
    launchedAt: null,
    finishedAt: null,
    durationMs: null,
    target,
    harness: null,
    guardrails: null,
    verifySkills: [],
    deps: null,
    seats: [],
    reused: [],
    omitted: [],
    rerun: null,
    inputs: [],
    inputSums: {},
    // 前の版の記録の args には fault が無い（通常の実行として取り直す）
    args: {
      repo: args.repo,
      base: args.base,
      head: args.head,
      pr: args.pr,
      issue: args.issue,
      fault: args.fault ?? null,
      verifySkills: args.verifySkills,
      deps: args.deps,
      wholePr: args.wholePr,
      nodWrite: args.nodWrite,
      case: args.case,
    },
    resume: null,
    outsideConfig: null,
    fault: null,
    parent: null,
    outputs: {
      report: join(out, "report.md"),
      findings: join(out, "findings.md"),
      outbox: join(out, "nod-outbox.json"),
      prReport: join(out, "pr-report.md"),
      checks: join(out, "seat-check.json"),
      present: null,
    },
    check: null,
    procedureRead: null,
    results: [],
    stop: null,
    nod: {
      mode,
      note: nodNote(mode, target.issue),
      previous: { documentId: null, path: null, reviewed: null, findings: 0 },
      outbox: null,
      complete: null,
      document: null,
      triage: [],
      workLog: null,
      counts: null,
      rerun: null,
      operations: [],
    },
    logs: { parentStdout: join(runDir, "logs/parent.jsonl"), parentStderr: join(runDir, "logs/parent.stderr.log"), sessions: join(runDir, "sessions") },
    problems: [],
  };
  writeRecord(run);

  let procedure: string;
  let prompt: string;
  let sandboxPrefix: string[];
  try {
    mkdirSync(harness);
    copySources(harness, generated);
    // 検査の実行だけ、障害の注入の設定と拡張を harness に写す（通常の実行は omp/review/fault を写さない）
    if (run.args.fault !== null) run.fault = copyFault(harness, run.args.fault);
    const definitions = SEAT_NAMES.map((name) => seatAgent(harness, name));
    // 人が選んだ代わりのモデルは、その担当だけにオーバーレイの task.agentModelOverrides で効かせる（定義のファイルは版管理の写しのまま）
    const overrides = Object.fromEntries(
      (resuming?.outside?.substitutes ?? []).map((sub) => {
        const def = definitions.find((d) => d.name === sub.name)!;
        return [def.agent, `${sub.model}:${sub.effort ?? def.effort}`];
      }),
    );
    run.verifySkills = withScratch(runDir, (scratch) => prepareVerifySkills(target, harness, args.verifySkills, scratch));
    writeFileSync(join(harness, HARNESS.config), overlay(harness, manifest.names, run.verifySkills.map((s) => s.name), overrides, run.fault));
    const sealed = seal(harness, sumsPath);
    run.harness = { dir: harness, sums: sumsPath, version: sealed.version, files: sealed.files, pin: { ...manifest.pin }, ompVersion, afterRun: null };
    const runtimeCopies = [harness];
    procedure = join(harness, HARNESS.review, "parent.md");
    const template = readFileSync(join(harness, HARNESS.review, "seat.md"), "utf8");

    const inputDir = join(runDir, "inputs");
    const inputs = writeInputs(inputDir, target, { ...args, case: kase }, pr, places);
    run.inputs = inputs.files;
    run.nod.previous = { documentId: inputs.previous.document?.id ?? null, path: inputs.previous.document?.path ?? null, reviewed: inputs.previous.reviewed?.commit ?? null, findings: inputs.previous.findings.length };
    writeRecord(run);
    // 重複確認用の Issue の一覧は再開で比べない（担当の結果に効かず、Issue が増えるたびに変わる）
    run.inputSums = inputSums(inputDir, run.inputs.filter((path) => path !== join(inputDir, KNOWN_ISSUES)));
    const plan = planSeats(run, definitions, resuming?.previous ?? null, resuming?.outside ?? null);
    run.reused = plan.reused;
    run.omitted = plan.omitted;
    run.resume = plan.resume;
    run.outsideConfig = plan.outsideConfig;
    const deps = planDeps(target, args.deps);
    run.deps = deps;
    const ports = freePorts(plan.start.length + 1);
    const seatPlaces: Place[] = plan.start.map((spec, i) => makePlace(join(runDir, "seats", spec.name), spec.name, runId, ports[i]!, target, run.verifySkills, deps, runtimeCopies));
    run.rerun = makePlace(join(runDir, "rerun"), "rerun", runId, ports[plan.start.length]!, target, run.verifySkills, deps, runtimeCopies);
    deps.prepared = deps.command !== null;
    run.seats = plan.start.map((spec, i) =>
      seatRecord(spec.name, { name: spec.agent, model: spec.model, effort: spec.effort }, seatPlaces[i]!, template, { runId, target, skills: run.verifySkills, deps, known: inputs.previous.findings }),
    );

    mkdirSync(out);
    mkdirSync(join(runDir, "parent"));
    mkdirSync(join(runDir, "sessions"));
    mkdirSync(join(runDir, "logs"));
    sandboxPrefix = protectHarness(runDir, run.rerun.data, runtimeCopies, [sumsPath]);
    run.guardrails = await loadGuardrails(harness, runtimeCopies, sumsPath);
    const checkCommand = `${process.execPath} ${join(harness, HARNESS.launcher, "cli.ts")} check-seats ${runDir}`;
    prompt = brief(run, procedure, checkCommand);
    writeFileSync(join(runDir, "inputs", "brief.md"), prompt);
    // 起動の直前: 準備の間に harness が書き換えられていれば起動しない
    const now = recheck(harness, sumsPath);
    if (!now.intact) throw new ReviewError(`harness の sha256 が一覧 ${sumsPath} と合いません（${now.changed.join("、")}）。書き込み不可にした後で書き換えられたので起動しません`);
  } catch (e) {
    if (!(e instanceof ReviewError)) throw e;
    run.status = "not-started";
    run.reason = e.message;
    writeRecord(run);
    console.error(`止めました: ${e.message}`);
    console.error(`実行の記録: ${join(runDir, "run.json")}`);
    return 1;
  }

  const procedureText = readFileSync(procedure, "utf8");
  const parentDir = join(runDir, "parent");
  const argv = [
    ...sandboxPrefix,
    places.ompBin,
    "-p",
    "--mode",
    "json",
    "--wait-async",
    "--no-title",
    "--model",
    PARENT_MODEL,
    "--thinking",
    PARENT_THINKING,
    "--config",
    run.guardrails!.config,
    "--no-extensions",
    ...run.guardrails!.enforced.extensions.flatMap((path) => ["-e", path]),
    "--cwd",
    parentDir,
    "--no-context-files",
    "--no-rules",
    "--session-dir",
    run.logs.sessions,
    "--append-system-prompt",
    procedureText,
    prompt,
  ];
  const { env, removed } = parentEnv();
  run.parent = {
    model: PARENT_MODEL,
    thinking: PARENT_THINKING,
    cwd: parentDir,
    procedure,
    // 本文の代わりにファイルを書く（親の手順は harness の写し、依頼は inputs/brief.md）
    argv: [...argv.slice(0, -2), `<${procedure} の本文>`, `<${join(runDir, "inputs", "brief.md")} の本文>`],
    envRemoved: removed,
    exitCode: null,
    signal: null,
    stdout: run.logs.parentStdout,
    stderr: run.logs.parentStderr,
  };
  run.status = "running";
  run.launchedAt = new Date().toISOString();
  writeRecord(run);
  let proc;
  try {
    proc = Bun.spawn(argv, { cwd: parentDir, env, stdin: "ignore", stdout: Bun.file(run.logs.parentStdout), stderr: Bun.file(run.logs.parentStderr) });
  } catch (e) {
    run.status = "not-started";
    run.launchedAt = null;
    run.reason = `sandbox-exec でレビューの親を起動できません: ${(e as Error).message}`;
    writeRecord(run);
    console.error(`止めました: ${run.reason}\n実行の記録: ${recordPath(runDir)}`);
    return 1;
  }
  console.log(`親の omp を sandbox-exec 内で起動しました（${PARENT_MODEL}、${PARENT_THINKING}）。実行の置き場: ${runDir}`);
  const interrupt = (signal: NodeJS.Signals) => {
    run.status = "interrupted";
    proc.kill(signal);
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  await proc.exited;
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
  run.parent.exitCode = proc.exitCode;
  run.parent.signal = proc.signalCode;
  if (run.status === "running") run.status = "finished";
  return finish(run, { sums: sumsPath, nodBin: places.nodBin });
}
