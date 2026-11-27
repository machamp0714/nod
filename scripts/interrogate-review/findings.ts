// Issue ごとの指摘の一覧（nod の Document の本文）と、親が書く nod の予定（out/nod-outbox.json）と、PR の本文に載せる報告の形。
// 指摘の一覧の Document は、人が読む Markdown と、次の回の launcher が読む JSON の部分（```json interrogate-findings の区切り）を持つ。
// launcher が起動の前に JSON の部分を読み（既出の指摘と前回レビューした版）、親の予定を確かめてから、新しい版を同じ形で書く。
// 親は nod を使わない。ここで決まりに合わない予定は nod に書かない（start.ts の仕上げが理由を記録する）。

export const FINDING_STATUSES = ["open", "fixed", "undetermined", "deferred"] as const;
export const FINDING_SECTIONS = ["regular", "missed", "preexisting"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];
export type FindingSection = (typeof FINDING_SECTIONS)[number];

// 1つの指摘。親が nod の予定に書き、launcher が Document に残す
export interface Finding {
  // F1, F2, … 回をまたいで同じ指摘は同じ ID
  id: string;
  title: string;
  // 原因（同じ原因の指摘は1つにまとめ、次の回も新しい指摘にしない）
  cause: string;
  // 再現の正確なコマンド（rerun の clone の根から動くもの）
  command: string;
  // 元の失敗の条件（どの出力・終了コードが失敗を示すか）。「直った」はこの条件を今も確かめられて、失敗しなくなったときだけ
  failureCondition: string;
  // open（残っている）、fixed（直った）、undetermined（判定できない）、deferred（見送り。人が決める）
  status: FindingStatus;
  // regular（通常）、missed（前回のレビューが見逃した指摘）、preexisting（PR より前からある問題）
  section: FindingSection;
  // 最初に見つけた版と、最後に確かめた版（コミット）
  firstFound: string;
  lastChecked: string;
  // リンクした Issue（PR より前からある問題の既存の Issue、Triage に起票した Issue）
  linkedIssues: string[];
  // missed は前回の版で、preexisting は基点の版で失敗することを実行で示した記録。missed で確かめられなければ "unverified: <理由>"
  origin: string | null;
  note: string;
}

// 前回レビューした版（3体の結果と親の確認が揃った直近の版）
export interface Reviewed {
  commit: string;
  baseRef: string;
  base: string;
  mergeBase: string;
  runId: string;
  round: number;
  at: string;
}

export interface Round {
  round: number;
  runId: string;
  head: string;
  scope: "whole-pr" | "since-previous";
  range: string;
  reasons: string[];
  at: string;
  // 3体の結果と親の確認が揃った回（前回レビューした版になる）
  complete: boolean;
}

// Document の JSON の部分
export interface FindingsList {
  version: 1;
  issue: string | null;
  reviewed: Reviewed | null;
  rounds: Round[];
  findings: Finding[];
}

// PR より前からある問題の重複の判断: 既存の Issue にリンクするか、Triage に起票するか
export interface TriagePlan {
  finding: string;
  action: "link" | "create";
  // link の Issue
  issue?: string;
  // create のタイトルと本文
  title?: string;
  description?: string;
  // 重複を確かめた結果（どの Issue と比べて、なぜ同じ・違うと判断したか）
  duplicateCheck: string;
}

export interface UnverifiedCheck {
  id: string;
  title: string;
  condition: string | null;
  behavior: string | null;
  reason: string;
}

// 親が書く nod の予定（out/nod-outbox.json）
export interface Outbox {
  // complete: 3体の結果と親の確認が揃った。stopped: 担当が使えずに止まった。incomplete: それ以外で終われなかった
  status: "complete" | "stopped" | "incomplete";
  // レビューした版（この回の head）
  head: string;
  // 既出の指摘の再実行（担当の起動の前）。既出の指摘が無ければ null
  rerun: { startedAt: string; finishedAt: string; findings: string[] } | null;
  findings: Finding[];
  unverified?: UnverifiedCheck[];
  triage: TriagePlan[];
  workLog: string;
}

const TITLE_SUFFIX = "interrogate review findings";
const BLOCK_OPEN = "```json interrogate-findings";

export function documentTitle(issue: string): string {
  return `${issue} ${TITLE_SUFFIX}`;
}

export function documentName(issue: string): string {
  return `${issue.toLowerCase()}-interrogate-findings.md`;
}

// Document の本文（タイトルの見出しの有無を問わない）から JSON の部分を読む。区切りが無い・JSON として読めない・形が違えば理由を投げる
export function parseList(content: string): FindingsList {
  // The generated machine block is last; evidence may quote the same opening line.
  const lines = content.trimEnd().split("\n");
  const start = lines.lastIndexOf(BLOCK_OPEN);
  if (start === -1) throw new Error(`the "${BLOCK_OPEN}" block is missing`);
  if (lines.at(-1) !== "```") throw new Error(`the "${BLOCK_OPEN}" block is not closed`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(lines.slice(start + 1, -1).join("\n"));
  } catch (e) {
    throw new Error(`the "${BLOCK_OPEN}" block is not JSON: ${(e as Error).message}`);
  }
  const list = parsed as FindingsList;
  if (typeof parsed !== "object" || parsed === null || list.version !== 1 || !Array.isArray(list.findings) || !Array.isArray(list.rounds)) {
    throw new Error(`the "${BLOCK_OPEN}" block is not a version 1 findings list`);
  }
  const errors = list.findings.flatMap((f, i) => findingErrors(f, `findings[${i}]`));
  if (list.reviewed !== null && (typeof list.reviewed?.commit !== "string" || typeof list.reviewed.baseRef !== "string" || typeof list.reviewed.mergeBase !== "string")) {
    errors.push("reviewed must be null or have commit, baseRef, and mergeBase");
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
  return list;
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function findingErrors(value: unknown, where: string): string[] {
  if (typeof value !== "object" || value === null) return [`${where} is not an object`];
  const f = value as Record<string, unknown>;
  const errors: string[] = [];
  const name = text(f.id) ? f.id : where;
  if (!text(f.id) || !/^F[1-9]\d*$/.test(f.id)) errors.push(`${where}: id must be F1, F2, …`);
  for (const key of ["title", "cause", "command", "failureCondition", "firstFound", "lastChecked"]) if (!text(f[key])) errors.push(`${name}: ${key} is empty`);
  if (!(FINDING_STATUSES as readonly unknown[]).includes(f.status)) errors.push(`${name}: status must be one of ${FINDING_STATUSES.join(", ")}`);
  if (!(FINDING_SECTIONS as readonly unknown[]).includes(f.section)) errors.push(`${name}: section must be one of ${FINDING_SECTIONS.join(", ")}`);
  if (!Array.isArray(f.linkedIssues) || !f.linkedIssues.every(text)) errors.push(`${name}: linkedIssues must be a list of Issue IDs`);
  if (f.origin !== null && typeof f.origin !== "string") errors.push(`${name}: origin must be a string or null`);
  if (typeof f.note !== "string") errors.push(`${name}: note must be a string`);
  if ((f.section === "missed" || f.section === "preexisting") && !text(f.origin)) {
    errors.push(
      f.section === "missed"
        ? `${name}: a finding missed by the previous review needs origin: the run that shows it also fails at the previous reviewed version, or "unverified: <why>"`
        : `${name}: a pre-existing problem needs origin: the run that shows it also fails at the base`,
    );
  }
  return errors;
}

export interface OutboxContext {
  head: string;
  issue: string | null;
  // 前回までの指摘（1回目は空）。round は今回の回
  previous: Finding[];
  round: number;
}

// 親の予定を読み、決まりに合うか確かめる。合わなければ errors に理由（指摘の ID を含む）を入れる
export function readOutbox(raw: string, ctx: OutboxContext): { outbox: Outbox | null; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { outbox: null, errors: [`not JSON: ${(e as Error).message}`] };
  }
  if (typeof parsed !== "object" || parsed === null) return { outbox: null, errors: ["not a JSON object"] };
  const o = parsed as Outbox;
  const errors: string[] = [];
  if (!["complete", "stopped", "incomplete"].includes(o.status)) errors.push("status must be complete, stopped, or incomplete");
  if (o.head !== ctx.head) errors.push(`head must be the head of this run (${ctx.head}), not ${String(o.head)}`);
  if (!text(o.workLog)) errors.push("workLog is empty");
  const rerun = o.rerun;
  const required = o.status === "complete" ? ctx.previous.map((f) => f.id) : [];
  if (rerun == null) {
    if (required.length > 0) errors.push(`rerun must account for known findings: ${required.join(", ")}`);
    else if (o.status === "complete" && rerun === undefined) errors.push("rerun must be null when there are no known findings");
  } else if (!text(rerun.startedAt) || !text(rerun.finishedAt) || !Array.isArray(rerun.findings) || !rerun.findings.every(text)) {
    errors.push("rerun must give startedAt, finishedAt, and a list of finding IDs");
  } else {
    const start = Date.parse(rerun.startedAt);
    const end = Date.parse(rerun.finishedAt);
    if (Number.isNaN(start) || Number.isNaN(end) || end < start) errors.push("rerun startedAt and finishedAt must be ISO times, finishedAt not before startedAt");
    for (const id of required) if (!rerun.findings.includes(id)) errors.push(`${id}: a known finding was not accounted for in rerun`);
  }
  // 止まった回は作業ログだけを書く（指摘を結論しない）
  if (o.status !== "complete") return { outbox: errors.length === 0 ? { ...o, rerun: o.rerun ?? null, findings: [], triage: [] } : null, errors };

  if (!Array.isArray(o.findings)) return { outbox: null, errors: [...errors, "findings must be a list"] };
  if (!Array.isArray(o.triage)) return { outbox: null, errors: [...errors, "triage must be a list"] };
  o.findings.forEach((f, i) => errors.push(...findingErrors(f, `findings[${i}]`)));
  for (const [i, t] of o.triage.entries()) {
    if (t === null || typeof t !== "object" || Array.isArray(t)) errors.push(`triage[${i}] is not an object`);
  }
  if (o.unverified !== undefined) {
    if (!Array.isArray(o.unverified)) errors.push("unverified must be a list");
    else {
      const ids = new Set<string>();
      for (const [i, u] of o.unverified.entries()) {
        if (u === null || typeof u !== "object" || !text(u.id) || !/^U[1-9][0-9]*$/.test(u.id) || !text(u.title) || !text(u.reason)
            || (u.condition !== null && !text(u.condition)) || (u.behavior !== null && !text(u.behavior))) {
          errors.push(`unverified[${i}] must have a U ID, a title, a reason, and a condition and behavior (text or null)`);
        } else if (ids.has(u.id)) errors.push(`${u.id}: the ID is used twice`);
        else ids.add(u.id);
      }
    }
  }
  if (errors.length > 0) return { outbox: null, errors };
  const ids = o.findings.map((f) => f.id);
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) errors.push(`${id}: the ID is used twice`);
  for (const prev of ctx.previous) {
    const now = o.findings.find((f) => f.id === prev.id);
    if (now === undefined) {
      errors.push(`${prev.id}: a known finding is missing; keep every known finding and update only its status`);
      continue;
    }
    if (now.firstFound !== prev.firstFound) errors.push(`${prev.id}: firstFound changed (${prev.firstFound} -> ${now.firstFound})`);
    for (const linked of prev.linkedIssues) if (!(now.linkedIssues ?? []).includes(linked)) errors.push(`${prev.id}: the linked Issue ${linked} was dropped`);
  }
  for (const f of o.findings.filter((f) => !ctx.previous.some((p) => p.id === f.id))) {
    if (f.firstFound !== ctx.head) errors.push(`${f.id}: a new finding must have firstFound ${ctx.head}`);
    if (f.status === "fixed" || f.status === "deferred") errors.push(`${f.id}: a new finding cannot be ${f.status}`);
    if (f.section === "missed" && ctx.round === 1) errors.push(`${f.id}: round 1 has no previous review to have missed it`);
  }
  // PR より前からある問題: まだ Issue にリンクしていないものは、どれも重複の判断（リンクか起票）が要る
  const triage = o.triage;
  for (const f of o.findings.filter((f) => f.section === "preexisting" && (f.linkedIssues ?? []).length === 0)) {
    const plans = triage.filter((t) => t.finding === f.id);
    if (plans.length !== 1) errors.push(`${f.id}: a pre-existing problem needs exactly one triage entry (link to an existing Issue or create one in Triage)`);
  }
  for (const [i, t] of triage.entries()) {
    const f = o.findings.find((x) => x.id === t.finding);
    const where = `triage[${i}] (${String(t.finding)})`;
    if (f === undefined || f.section !== "preexisting") errors.push(`${where}: only a pre-existing problem is triaged`);
    else if ((f.linkedIssues ?? []).length > 0) errors.push(`${where}: ${f.id} is already linked to ${f.linkedIssues.join(", ")}`);
    if (!text(t.duplicateCheck)) errors.push(`${where}: duplicateCheck is empty`);
    if (t.action === "link") {
      if (!text(t.issue) || !/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(t.issue)) errors.push(`${where}: link needs the Issue ID`);
    } else if (t.action === "create") {
      if (!text(t.title) || !text(t.description)) errors.push(`${where}: create needs a title and a description`);
    } else errors.push(`${where}: action must be link or create`);
  }
  return { outbox: errors.length === 0 ? o : null, errors };
}

// Markdown のコードの区切り（中身の最も長い ` の並びより長くする）
function fenced(lang: string, body: string): string[] {
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [`${fence}${lang}`, body, fence];
}

const SECTION_LABEL: Record<FindingSection, string> = {
  regular: "regular",
  missed: "missed by the previous review",
  preexisting: "pre-existing before this PR",
};

export function counts(findings: Finding[]): Record<FindingStatus, number> {
  return Object.fromEntries(FINDING_STATUSES.map((s) => [s, findings.filter((f) => f.status === s).length])) as Record<FindingStatus, number>;
}

// Document の本文（タイトルの見出しと空行の後。改行で終わる）。nod の doc create は「# <タイトル>\n\n」の後にこれを置く
export function renderList(list: FindingsList): string {
  const c = counts(list.findings);
  const r = list.reviewed;
  const lines = [
    `Not yet adopted: acceptance evaluation pending. The interrogate review launcher (scripts/interrogate-review) rewrites this list after each review${list.issue === null ? "" : ` of ${list.issue}`}. The next review reads the JSON block at the end: the known findings and the last reviewed version. To defer a finding, a person sets its "status" to "deferred" in that block and says why in "note".`,
    "",
    `- Issue: ${list.issue ?? "none"}`,
    `- Last reviewed version: ${r === null ? "none yet" : `\`${r.commit}\` (round ${r.round}, run ${r.runId}, ${r.at}); base \`${r.baseRef}\` (\`${r.base}\`), merge-base \`${r.mergeBase}\``}`,
    `- Findings: ${c.open} open, ${c.undetermined} undetermined, ${c.deferred} deferred, ${c.fixed} fixed`,
    "",
    "## Rounds",
    "",
    "| round | run | head | scope | why the whole PR | complete |",
    "| --- | --- | --- | --- | --- | --- |",
    ...list.rounds.map((x) => `| ${x.round} | ${x.runId} | \`${x.head.slice(0, 12)}\` | ${x.scope === "whole-pr" ? "whole PR" : "since the previous reviewed version"} (\`${x.range}\`) | ${x.reasons.join("; ") || "-"} | ${x.complete ? "yes" : "no"} |`),
    "",
    "## Findings",
    "",
  ];
  if (list.findings.length === 0) lines.push("No verified findings.", "");
  for (const f of list.findings) {
    lines.push(
      `### ${f.id}: ${f.title}`,
      "",
      `- Status: ${f.status}`,
      `- Section: ${SECTION_LABEL[f.section]}`,
      `- Cause: ${f.cause}`,
      "- Reproduce:",
      "",
      ...fenced("sh", f.command).map((l) => `  ${l}`),
      "",
      `- Failure condition: ${f.failureCondition}`,
      ...(f.origin === null ? [] : [`- When it appeared: ${f.origin}`]),
      `- First found: \`${f.firstFound}\`; last checked: \`${f.lastChecked}\``,
      `- Linked Issues: ${f.linkedIssues.join(", ") || "none"}`,
      ...(f.note === "" ? [] : [`- Note: ${f.note}`]),
      "",
    );
  }
  lines.push("## Machine-readable list", "", BLOCK_OPEN, JSON.stringify(list, null, 2), "```", "");
  return lines.join("\n");
}

export interface PrReportContext {
  runId: string;
  issue: string | null;
  head: string;
  round: Round;
  seats: string;
  findingsFile: string;
  report: string;
}

// PR の本文に載せる報告: 残っている・判定できない・見送りの指摘を欄ごとに、直った指摘は ID だけ
export function renderPrReport(findings: Finding[], ctx: PrReportContext): string {
  const r = ctx.round;
  const live = findings.filter((f) => f.status !== "fixed");
  const item = (f: Finding): string[] => [
    `- **${f.id}** [${f.status}] ${f.title}: ${f.cause}${f.linkedIssues.length > 0 ? ` (Issue: ${f.linkedIssues.join(", ")})` : ""}`,
    ...fenced("sh", f.command).map((l) => `  ${l}`),
    ...(f.origin === null ? [] : [`  When it appeared: ${f.origin}`]),
    ...(f.note === "" ? [] : [`  Note: ${f.note}`]),
  ];
  const section = (heading: string, s: FindingSection): string[] => {
    const list = live.filter((f) => f.section === s);
    return [`### ${heading}`, "", ...(list.length === 0 ? ["None."] : list.flatMap(item)), ""];
  };
  const fixed = findings.filter((f) => f.status === "fixed").map((f) => f.id);
  return [
    "## Interrogate review",
    "",
    "Not yet adopted: acceptance evaluation pending.",
    "",
    `- Issue: ${ctx.issue ?? "none"}`,
    `- Reviewed: \`${ctx.head}\` (round ${r.round}, run ${ctx.runId})`,
    `- Scope: ${r.scope === "whole-pr" ? `the whole PR (\`${r.range}\`). Why: ${r.reasons.join("; ")}` : `the changes since the previous reviewed version (\`${r.range}\`)`}`,
    `- Seats: ${ctx.seats}`,
    `- Fixed since the previous review: ${fixed.join(", ") || "none"}`,
    "",
    ...section("Findings", "regular"),
    ...section("Missed by the previous review", "missed"),
    ...section("Pre-existing problems (before this PR)", "preexisting"),
    `Findings list: \`${ctx.findingsFile}\`. Full report: \`${ctx.report}\`.`,
    "",
  ].join("\n");
}
