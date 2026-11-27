// 仕上げの nod への書き込み。レビューのプロセス（親と3体）は nod を使わず（Task 3 の deny）、親が書いた nod の予定（out/nod-outbox.json）を
// launcher がここで確かめてから、プロセスの外で nod に書く。nod は places.ts の nodBin（NOD_INTERROGATE_REVIEW_NOD_BIN）を対象のリポジトリで起動する。
// - 予定が決まりに合わなければ（findings.ts の readOutbox）何も書かず、理由を記録する。
// - 3体の結果と親の確認が揃った回（予定が complete で、ほかに人が見るべきことが無い）だけ、PR より前からある問題を Triage に起票（Issue があれば
//   --discovered-from で関連付け）・既存の Issue にリンク（Issue があれば issue relate --related）し、指摘の一覧の Document を作る（Issue に
//   リンク）か本文を書き換え、前回レビューした版をこの回の head に進める。止まった回などは一覧を変えない。
// - Issue のあるレビューは、予定が読めれば作業ログを1件書く（件数・再実行の時間・親の文）。
// - Issue のないレビューは Document と作業ログを書かず、Triage への起票だけを書く。--no-nod-write（評価の実行）は何も書かず、同じ操作と本文を記録に残す。
// 書いた ID と操作は run.json の nod に、指摘の一覧（Document と同じ本文）と PR の本文用の報告は out/ に残す。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { counts, documentName, documentTitle, type Finding, type FindingsList, type Outbox, readOutbox, renderList, renderPrReport, type Round } from "./findings";
import { runTool, sha256, type ToolResult } from "./places";
import type { NodOperation, NodRecord, RunRecord } from "./record";
import { PREVIOUS_FINDINGS, type PreviousFindings } from "./target";

// nod の作業ログの上限（packages/core/src/work-log.ts の WORK_LOG_MAX_LENGTH。コードポイントで数える）
const WORK_LOG_MAX = 4000;

export function nodMode(run: Pick<RunRecord, "target" | "args">): NodRecord["mode"] {
  if (!run.args.nodWrite) return "off";
  return run.target.issue === null ? "no-issue" : "issue";
}

export function nodNote(mode: NodRecord["mode"], issue: string | null): string {
  if (mode === "off") return "--no-nod-write: nod に書かず、書く予定の操作と本文を run.json の nod.operations と out/ のファイルに残します";
  if (mode === "no-issue") return "Issue のないレビューなので、指摘の一覧の Document と作業ログは書かず（out/ のファイルを記録として残します）、PR より前からある問題の Triage への起票だけを書きます";
  return `Issue ${issue} の指摘の一覧の Document、PR より前からある問題の Triage への起票と関連付け、作業ログを、親の予定から launcher が書きます`;
}

// nod の --json の失敗（標準出力の {"error": …}）か標準エラーの末尾
function failure(exitCode: number, stdout: string, stderr: string): string {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {}
  const error = parsed !== null && typeof parsed === "object" && "error" in parsed ? parsed.error : null;
  if (error !== null && typeof error === "object" && "message" in error && typeof error.message === "string") {
    return `終了コード ${exitCode}: ${"code" in error && typeof error.code === "string" ? `${error.code}: ` : ""}${error.message}`;
  }
  return `終了コード ${exitCode}: ${stderr.trim().split("\n").slice(-3).join(" ") || "出力なし"}`;
}

class Writer {
  readonly operations: NodOperation[] = [];
  readonly problems: string[] = [];
  constructor(
    private readonly bin: string,
    private readonly cwd: string,
    private readonly off: boolean,
  ) {}

  // nod を呼んで JSON の結果を返す。--no-nod-write なら呼ばずに記録だけ残して null
  call(op: NodOperation["op"], argv: string[], body: string | null = null): Record<string, unknown> | null {
    const record: NodOperation = { op, argv, body, status: "written", id: null, detail: null };
    this.operations.push(record);
    if (this.off) {
      Object.assign(record, { status: "skipped", detail: "--no-nod-write（評価の実行）なので書きませんでした" });
      return null;
    }
    let result: ToolResult;
    try {
      result = runTool(this.bin, argv, this.cwd, body ?? undefined);
    } catch (e) {
      return this.fail(record, `${this.bin} を起動できません: ${(e as Error).message}`);
    }
    if (result.exitCode !== 0) return this.fail(record, failure(result.exitCode, result.stdout, result.stderr));
    try {
      const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
      record.id = typeof parsed.id === "string" || typeof parsed.id === "number" ? parsed.id : null;
      return parsed;
    } catch {
      return this.fail(record, "nod の出力を JSON として読めません");
    }
  }

  // nod を呼ばない操作（書き換えた Document のファイル、Issue のないレビューのリンク）を記録する
  note(op: NodOperation["op"], argv: string[], body: string | null, status: NodOperation["status"], detail: string | null): NodOperation {
    const record: NodOperation = { op, argv, body, status: this.off && status === "written" ? "skipped" : status, id: null, detail: this.off && status === "written" ? "--no-nod-write（評価の実行）なので書きませんでした" : detail };
    this.operations.push(record);
    return record;
  }

  fail(record: NodOperation, detail: string): null {
    record.status = "failed";
    record.detail = detail;
    this.problems.push(`nod への書き込み（${record.op} ${record.argv.slice(1, 4).join(" ")}）が失敗しました: ${detail}`);
    return null;
  }
}

function workLogText(run: RunRecord, outbox: Outbox, round: Round, nod: NodRecord): string {
  const t = run.target;
  const head = [
    `interrogate review ${run.runId}（受入評価の前で、採用されていない）: ${round.complete ? "完了" : outbox.status === "stopped" ? "止まりました" : "終われませんでした"}`,
    `範囲: ${round.round} 回目、${t.scope === "whole-pr" ? `PR 全体（${t.range}。理由: ${t.scopeReasons.join("; ")}）` : `前回レビューした版からの差分（${t.range}）`}`,
  ];
  if (nod.counts !== null) {
    const c = nod.counts;
    const created = nod.triage.filter((x) => x.action === "create").map((x) => x.issue ?? `${x.finding}（未起票）`);
    const linked = nod.triage.filter((x) => x.action === "link" && x.issue !== null).map((x) => x.issue!);
    head.push(
      `指摘: 残っている ${c.open}、判定できない ${c.undetermined}、見送り ${c.deferred}、直った ${c.fixed}（この回に新しく見つけた ${c.new}）`,
      `前回のレビューが見逃した指摘: ${c.missed} 件`,
      `PR より前からある問題: ${c.preexisting} 件（Triage に起票 ${created.join("、") || "なし"}、既存の Issue に${nod.mode === "off" ? "リンク予定" : "リンク"} ${linked.join("、") || "なし"}）`,
    );
  }
  const r = nod.rerun;
  head.push(
    r === null ? "既出の指摘の再実行: なし" : `既出の指摘の再実行: ${r.findings.length} 件、${Math.round(r.durationMs / 1000)} 秒（1回のレビューの時間 ${Math.round((run.durationMs ?? 0) / 1000)} 秒に含む）`,
    `担当の照合: ${run.check === null ? "なし" : [run.check.parent, ...run.check.seats].map((v) => `${v.name} ${v.verdict}`).join("、")}`,
    `報告: ${run.outputs.report}、指摘の一覧: ${run.outputs.findings}、PR の本文用の報告: ${run.outputs.prReport}`,
    `指摘の一覧の Document: ${nod.document?.id ?? "なし"}`,
    "",
  );
  const text = `${head.join("\n")}\n${outbox.workLog.trim()}`;
  if ([...text].length <= WORK_LOG_MAX) return text;
  const mark = `…（作業ログの上限 ${WORK_LOG_MAX} 字で切りました。全文は ${run.outputs.outbox}）`;
  return [...text].slice(0, WORK_LOG_MAX - [...mark].length).join("") + mark;
}

function checkDocumentUnchanged(doc: NonNullable<PreviousFindings["document"]>): void {
  if (sha256(readFileSync(doc.path)) !== doc.sha256) {
    throw new Error(`指摘の一覧の Document ${doc.id} がレビューの実行中に変わったので、上書きしません`);
  }
}

// 仕上げで nod に書く。run.nod と out/ の指摘の一覧・PR の本文用の報告を埋め、人が見るべきことを返す。earlier はここまでに見つかった人が見るべきこと
export function finishNod(run: RunRecord, nodBin: string, earlier: string[]): string[] {
  const nod = run.nod;
  const t = run.target;
  if (!existsSync(run.outputs.outbox)) {
    nod.outbox = { path: run.outputs.outbox, valid: false, errors: ["the parent did not write the outbox"] };
    return [];
  }
  // 起動の前に書いた既出の指摘（target.ts の writeInputs）
  const previous = JSON.parse(readFileSync(join(run.runDir, "inputs", PREVIOUS_FINDINGS), "utf8")) as PreviousFindings;
  const { outbox, errors } = readOutbox(readFileSync(run.outputs.outbox, "utf8"), { head: t.head, issue: t.issue, previous: previous.findings, round: t.round });
  if (outbox !== null && outbox.rerun !== null) {
    const startedAt = Date.parse(outbox.rerun.startedAt);
    const finishedAt = Date.parse(outbox.rerun.finishedAt);
    const withinRun = startedAt >= Date.parse(run.launchedAt!) && finishedAt <= Date.parse(run.finishedAt!);
    nod.rerun = { findings: outbox.rerun.findings, startedAt: outbox.rerun.startedAt, finishedAt: outbox.rerun.finishedAt, durationMs: finishedAt - startedAt, withinRun };
    if (!withinRun) errors.push(`rerun (${outbox.rerun.startedAt} to ${outbox.rerun.finishedAt}) is outside this run (${run.launchedAt} to ${run.finishedAt}): the rerun of the known findings must be part of the review`);
  }
  nod.outbox = { path: run.outputs.outbox, valid: errors.length === 0, errors };
  if (outbox === null || errors.length > 0) {
    return [`nod の予定 ${run.outputs.outbox} が決まりに合わないので、nod に書かず指摘の一覧も作りませんでした（既出の指摘の再実行の時刻を含む）: ${errors.join("; ")}`];
  }

  const doc = previous.document;
  const stateProblems: string[] = [];
  if (outbox.status === "incomplete") stateProblems.push(`親の確認が途中で終わりました（${run.outputs.outbox} の workLog を参照）`);
  if (outbox.status === "stopped" && run.stop === null) stateProblems.push(`outbox status is stopped, but no seat failure was recorded（${run.outputs.outbox} の workLog を参照）`);
  if (run.omitted.length !== 0) stateProblems.push("担当3体が揃わないため、指摘の一覧と前回レビューした版を進めません");
  const complete = outbox.status === "complete" && earlier.length === 0 && stateProblems.length === 0;
  nod.complete = complete;
  if (complete && nod.mode === "issue" && doc !== null) {
    try {
      checkDocumentUnchanged(doc);
    } catch (e) {
      nod.complete = false;
      return [`指摘の一覧の Document ${doc.id} の更新を中止しました: ${(e as Error).message}`];
    }
  }
  const writer = new Writer(nodBin, t.repo, nod.mode === "off");
  const issue = t.issue;
  const findings: Finding[] = complete ? outbox.findings.map((f) => ({ ...f, linkedIssues: [...f.linkedIssues] })) : previous.findings;
  if (complete) {
    for (const plan of outbox.triage) {
      const f = findings.find((x) => x.id === plan.finding)!;
      if (plan.action === "create") {
        const created = writer.call("issue-create", ["--json", "issue", "create", `--description=${plan.description}`, ...(issue === null ? [] : [`--discovered-from=${issue}`]), "--", plan.title!]);
        const id = typeof created?.id === "string" ? created.id : null;
        if (id !== null) f.linkedIssues.push(id);
        nod.triage.push({ finding: f.id, action: "create", issue: id });
      } else {
        const id = plan.issue!;
        let recorded = true;
        if (issue === null) writer.note("triage-link", [], null, "recorded", `Issue のないレビューなので関連付けず、${f.id} に ${id} を記録しました`);
        else recorded = writer.call("issue-relate", ["--json", "issue", "relate", issue, `--related=${id}`]) !== null || nod.mode === "off";
        if (recorded) f.linkedIssues.push(id);
        nod.triage.push({ finding: f.id, action: "link", issue: recorded ? id : null });
      }
    }
    const known = new Set(previous.findings.map((f) => f.id));
    const fresh = findings.filter((f) => !known.has(f.id));
    nod.counts = { new: fresh.length, missed: fresh.filter((f) => f.section === "missed").length, preexisting: fresh.filter((f) => f.section === "preexisting").length, ...counts(findings) };
  }

  const round: Round = { round: t.round, runId: run.runId, head: t.head, scope: t.scope, range: t.range, reasons: t.scopeReasons, at: run.finishedAt!, complete };
  const list: FindingsList = {
    version: 1,
    issue,
    reviewed: complete ? { commit: t.head, baseRef: t.baseRef, base: t.base, mergeBase: t.mergeBase, runId: run.runId, round: t.round, at: run.finishedAt! } : previous.reviewed,
    rounds: [...previous.rounds, ...(complete ? [round] : [])],
    findings,
  };
  const body = renderList(list);
  const title = issue === null ? `interrogate review findings ${run.runId}` : documentTitle(issue);
  // nod の doc create が作るファイルと同じ形（タイトルの見出し、空行、本文）
  const content = `# ${title}\n\n${body}`;
  writeFileSync(run.outputs.findings, content);
  const seats = run.check === null ? "not checked" : run.check.seats.map((v) => `${v.name} ${v.verdict}`).join(", ");
  writeFileSync(run.outputs.prReport, renderPrReport(findings, { runId: run.runId, issue, head: t.head, round, seats, findingsFile: run.outputs.findings, report: run.outputs.report }));

  if (issue !== null && complete) {
    if (doc === null) {
      const created = writer.call("doc-create", ["--json", "doc", "create", documentName(issue), "--title", title, "--kind", "doc", "--issue", issue, "--body", "-"], body);
      nod.document = { id: typeof created?.id === "number" ? created.id : null, path: typeof created?.path === "string" ? created.path : null, created: true };
    } else {
      const op = writer.note("doc-update", [doc.path], content, "written", null);
      if (op.status === "written") {
        try {
          if (outbox.triage.length !== 0) checkDocumentUnchanged(doc);
          writeFileSync(doc.path, content);
          op.id = doc.id;
        } catch (e) {
          writer.fail(op, `Document ${doc.id} のファイル ${doc.path} を書き換えられません: ${(e as Error).message}`);
        }
      }
      nod.document = { id: doc.id, path: doc.path, created: false };
    }
    // 書いた Document を nod から読み直し、本文と Issue へのリンクを確かめる
    const id = nod.document.id;
    if (nod.mode === "issue" && id !== null && writer.problems.length === 0) {
      const result = runTool(nodBin, ["--json", "doc", "show", String(id)], t.repo);
      let shown: unknown = null;
      try {
        shown = result.exitCode === 0 ? JSON.parse(result.stdout) : null;
      } catch {}
      const fields = shown !== null && typeof shown === "object" ? shown : {};
      const issues = "issues" in fields && Array.isArray(fields.issues) ? fields.issues : [];
      if (!("content" in fields) || fields.content !== content) writer.problems.push(`指摘の一覧の Document ${id} を nod から読み直した本文が、書いた本文と違います`);
      else if (!issues.some((i: unknown) => i !== null && typeof i === "object" && "id" in i && String(i.id).toUpperCase() === issue.toUpperCase())) {
        writer.problems.push(`指摘の一覧の Document ${id} が Issue ${issue} にリンクされていません`);
      }
    }
  }
  if (issue !== null) {
    const text = workLogText(run, outbox, round, nod);
    const logged = writer.call("issue-log", ["--json", "issue", "log", "--kind=progress", "--", issue, text]);
    nod.workLog = { id: typeof logged?.id === "number" ? logged.id : null, text };
  }
  nod.operations = writer.operations;
  return [...stateProblems, ...writer.problems];
}
