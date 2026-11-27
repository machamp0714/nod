// レビューの対象（範囲）と、意図の材料（入力）を決めて書き出す。
// PR 全体: 基点（--base。既定は --pr の基点、無ければ対象のリポジトリのデフォルトブランチ）と head（--head。既定は HEAD）の merge-base から head まで。
// 範囲: Issue のないレビューは毎回1回目として PR 全体を範囲にする（前回の記録を引き継がない）。Issue のあるレビューは、その Issue の指摘の一覧の
//   Document（findings.ts）にある前回レビューした版から head までを範囲にする。前回の版が無ければ1回目として PR 全体。前回の版を取り出せない、
//   head の祖先でない、マージ先（基点のブランチ）や merge-base が変わった、人が --whole-pr で全体を指定した、のどれかなら PR 全体にし、理由を残す。
// 入力: 依頼文（--request・--request-file）、PR 全体のコミット、範囲の差分の統計、PR の説明（gh）、Issue の本文と spec・plan の Document（nod）、
//   既出の指摘の一覧（previous-findings.json）、重複の確認に使う完了・中止を含む Issue の一覧（known-issues.json）。ここでは nod を読むだけで書かない。
// 評価の実行（start --case）: 依頼文・PR・Issue・Document・Issue の一覧を nod と gh から読まず、事例の target.md（先頭の項目と要求の写しの節）と
//   requirements/・standards/ の写しを入力にし、既出の指摘と重複確認用の Issue の一覧は空にする（毎回1回目）。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git } from "../pstack-omp/context";
import type { Case } from "./case";
import { documentTitle, type Finding, type FindingsList, parseList } from "./findings";
import { type Places, ReviewError, runTool, sha256, type ToolResult } from "./places";
import type { Target } from "./record";

export interface TargetArgs {
  repo: string;
  base: string | null;
  head: string | null;
  pr: number | null;
  issue: string | null;
}

export interface PullRequest {
  number: number;
  title: string;
  body: string;
  url: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
}

// 起動の前に読んだ指摘の一覧（inputs/previous-findings.json。1回目と Issue のないレビューは document が null で findings が空）
export interface PreviousFindings {
  issue: string | null;
  document: { id: number; path: string; sha256: string } | null;
  reviewed: FindingsList["reviewed"];
  rounds: FindingsList["rounds"];
  findings: Finding[];
}

// 入力のファイルの名前（resume は重複確認用の Issue の一覧を比べない。担当の結果に効かず、Issue が増えるたびに変わるため）
export const KNOWN_ISSUES = "known-issues.json";
export const PREVIOUS_FINDINGS = "previous-findings.json";
const DUPLICATE_CHECK_STATUSES = "triage,backlog,needs_clarification,todo,in_progress,in_review,done,canceled";

function gitOr(what: string, cwd: string, ...args: string[]): string {
  const result = git(cwd, ...args);
  if (!result.ok) throw new ReviewError(`${what}: ${result.stderr || `git ${args.join(" ")} が失敗しました`}`);
  return result.stdout;
}

function commitOf(repo: string, ref: string): string {
  return gitOr(`${ref} をコミットに解決できません`, repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
}

// 外の道具（gh・nod）を起動して標準出力を JSON として返す。失敗したら止める
function readJson(bin: string, args: string[], cwd: string, what: string): unknown {
  let result: ToolResult;
  try {
    result = runTool(bin, args, cwd);
  } catch (e) {
    throw new ReviewError(`${what}を読めません（${bin} を起動できない）: ${(e as Error).message}`);
  }
  if (result.exitCode !== 0) throw new ReviewError(`${what}を読めません（${bin} ${args.join(" ")} が ${result.exitCode} で終了）: ${(result.stderr || result.stdout).trim()}`);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new ReviewError(`${what}の ${bin} の出力を JSON として読めません`);
  }
}

export function readPullRequest(places: Places, repo: string, pr: number): PullRequest {
  return readJson(places.ghBin, ["pr", "view", String(pr), "--json", "number,title,body,url,baseRefName,headRefName,headRefOid"], repo, `PR #${pr} `) as PullRequest;
}

// 対象のリポジトリのデフォルトブランチ: origin/HEAD が指すもの、無ければ main、master の在るほう
function defaultBranch(repo: string): string {
  const remote = git(repo, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD");
  if (remote.ok && remote.stdout !== "") return remote.stdout;
  for (const name of ["main", "master"]) if (git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`).ok) return name;
  throw new ReviewError(`${repo} のデフォルトブランチを決められません（origin/HEAD・main・master がありません）。--base で基点を指定してください`);
}

// PR の基点の名前を、対象のリポジトリの ref にする（origin/<名前> を優先）
function prBase(repo: string, name: string): string {
  return git(repo, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${name}`).ok ? `origin/${name}` : name;
}

// 範囲は仮に PR 全体の1回目にする（Issue のあるレビューは writeInputs が指摘の一覧を読んで decideScope で決め直す）
export function resolveTarget(args: TargetArgs, pr: PullRequest | null): Target {
  const repo = gitOr(`${args.repo} は git のリポジトリではありません`, args.repo, "rev-parse", "--show-toplevel");
  const headRef = args.head ?? "HEAD";
  const head = commitOf(repo, headRef);
  const baseRef = args.base ?? (pr !== null ? prBase(repo, pr.baseRefName) : defaultBranch(repo));
  const base = commitOf(repo, baseRef);
  const mergeBase = gitOr(`${baseRef} と ${headRef} の merge-base がありません`, repo, "merge-base", base, head);
  if (mergeBase === head) throw new ReviewError(`範囲 ${mergeBase}..${head}（${baseRef} と ${headRef} の merge-base から head）に差分がありません。レビューするものが無いので起動しません`);
  const uncommitted = gitOr("対象のリポジトリの状態を読めません", repo, "status", "--porcelain", "--untracked-files=no") !== "";
  const range = `${mergeBase}..${head}`;
  return {
    repo,
    baseRef,
    base,
    headRef,
    head,
    mergeBase,
    range,
    prRange: range,
    round: 1,
    scope: "whole-pr",
    previous: null,
    scopeReasons: [args.issue === null ? "a review without an Issue is always round 1" : "round 1: this Issue has no reviewed version yet"],
    pr: args.pr,
    issue: args.issue,
    uncommitted,
  };
}

// 基点のブランチの名前（origin/ の有無を同じとみなす）
const branchName = (ref: string): string => ref.replace(/^(refs\/remotes\/)?origin\//, "");

// Issue のあるレビューの範囲を、指摘の一覧の前回レビューした版から決める（target を書き換える）
export function decideScope(target: Target, list: FindingsList | null, wholePr: boolean): void {
  const reviewed = list?.reviewed ?? null;
  if (target.issue === null || list === null || reviewed === null) return;
  const head = target.head;
  const reasons: string[] = [];
  if (wholePr) reasons.push("a person asked for the whole PR (--whole-pr)");
  if (!git(target.repo, "cat-file", "-e", `${reviewed.commit}^{commit}`).ok) reasons.push(`the previous reviewed version ${reviewed.commit} cannot be retrieved from the target repository`);
  else if (!git(target.repo, "merge-base", "--is-ancestor", reviewed.commit, head).ok) reasons.push(`the previous reviewed version ${reviewed.commit} is not an ancestor of the head ${head}`);
  if (branchName(reviewed.baseRef) !== branchName(target.baseRef)) reasons.push(`the base branch changed (${reviewed.baseRef} -> ${target.baseRef})`);
  if (reviewed.mergeBase !== target.mergeBase) reasons.push(`the merge-base changed (${reviewed.mergeBase} -> ${target.mergeBase})`);
  if (reasons.length === 0 && reviewed.commit === head) {
    throw new ReviewError(`前回レビューした版 ${reviewed.commit} が head と同じで、新しい差分がありません。PR 全体を見直すなら --whole-pr を付けてください`);
  }
  target.round = (list.rounds.at(-1)?.round ?? reviewed.round) + 1;
  target.previous = { commit: reviewed.commit, baseRef: reviewed.baseRef, base: reviewed.base, mergeBase: reviewed.mergeBase, runId: reviewed.runId, round: reviewed.round };
  target.scope = reasons.length === 0 ? "since-previous" : "whole-pr";
  target.scopeReasons = reasons;
  target.range = reasons.length === 0 ? `${reviewed.commit}..${head}` : target.prRange;
}

export interface InputArgs {
  request: string | null;
  requestFile: string | null;
  wholePr: boolean;
  // 評価の実行の事例（start --case）。あれば要求を事例から作り、nod を読まない
  case: Case | null;
}

// 評価の実行の範囲の理由（brief と報告にそのまま載るので英語）
export const EVALUATION_SCOPE = "an evaluation run of a fixed past case is always round 1, the whole PR";

// Issue の指摘の一覧の Document（タイトルで探す）を読む。無ければ null
function readFindingsDocument(places: Places, target: Target, issue: string, documents: { id: number; kind: string; title: string }[]): { doc: PreviousFindings["document"]; list: FindingsList | null } {
  const title = documentTitle(issue);
  const found = documents.filter((d) => d.kind === "doc" && d.title.toUpperCase() === title.toUpperCase());
  if (found.length > 1) throw new ReviewError(`Issue ${issue} に指摘の一覧の Document（${title}）が ${found.length} つあります（${found.map((d) => d.id).join("、")}）。1つにしてください`);
  if (found.length === 0) return { doc: null, list: null };
  const id = found[0]!.id;
  const shown = readJson(places.nodBin, ["--json", "doc", "show", String(id)], target.repo, `Document ${id} `) as { path?: unknown; content?: unknown };
  if (typeof shown.content !== "string" || typeof shown.path !== "string") throw new ReviewError(`Issue ${issue} の指摘の一覧の Document ${id} の本文を読めません（ファイルが見つからない）`);
  try {
    return { doc: { id, path: shown.path, sha256: sha256(shown.content) }, list: parseList(shown.content) };
  } catch (e) {
    throw new ReviewError(`Issue ${issue} の指摘の一覧の Document ${id}（${shown.path}）を読めません: ${(e as Error).message}。直してから起動してください`);
  }
}

// 意図の材料・既出の指摘・重複確認用の Issue を <実行の置き場>/inputs に書き、範囲を決める（target を書き換える）。書いたファイルと既出の指摘を返す
export function writeInputs(dir: string, target: Target, args: InputArgs, pr: PullRequest | null, places: Places): { files: string[]; previous: PreviousFindings } {
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  const put = (name: string, text: string): void => {
    writeFileSync(join(dir, name), text.endsWith("\n") ? text : `${text}\n`);
    files.push(join(dir, name));
  };
  if (args.requestFile !== null) {
    try {
      put("request.md", readFileSync(args.requestFile, "utf8"));
    } catch (e) {
      throw new ReviewError(`依頼文のファイル ${args.requestFile} を読めません: ${(e as Error).message}`);
    }
  } else if (args.request !== null) put("request.md", args.request);
  if (pr !== null) {
    put("pr.md", [`# PR #${pr.number}: ${pr.title}`, "", `- URL: ${pr.url}`, `- Base: ${pr.baseRefName}`, `- Head: ${pr.headRefName} (${pr.headRefOid})`, "", pr.body].join("\n"));
  }
  const previous: PreviousFindings = { issue: target.issue, document: null, reviewed: null, rounds: [], findings: [] };
  const kase = args.case;
  if (kase !== null) {
    // 評価の実行: 要求は事例の写しだけから作り、nod を読まない。対象リポジトリのパスは伏せる（case.ts）
    put("target.md", kase.target);
    for (const rel of kase.requirements) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      copyFileSync(join(kase.dir, rel), join(dir, rel));
      files.push(join(dir, rel));
    }
    target.scopeReasons = [EVALUATION_SCOPE];
  } else if (target.issue !== null) {
    const issue = readJson(places.nodBin, ["--json", "issue", "show", target.issue], target.repo, `Issue ${target.issue} `) as {
      id?: string;
      title?: string;
      description?: string;
      documents?: { id: number; kind: string; title: string }[];
    };
    if (typeof issue.id !== "string" || issue.id.toUpperCase() !== target.issue.toUpperCase()) {
      throw new ReviewError(`nod の応答に Issue ${target.issue} の ID がありません`);
    }
    target.issue = issue.id;
    put("issue.md", [`# ${target.issue}: ${issue.title ?? ""}`, "", issue.description ?? ""].join("\n"));
    for (const doc of (issue.documents ?? []).filter((d) => d.kind === "spec" || d.kind === "plan")) {
      const what = `Document ${doc.id}（${doc.kind}）`;
      const shown = readJson(places.nodBin, ["--json", "doc", "show", String(doc.id)], target.repo, what) as { content?: unknown } | null;
      if (typeof shown?.content !== "string" || shown.content.trim() === "") throw new ReviewError(`${what} の本文を取得できません（本文がありません）`);
      put(`doc-${doc.id}-${doc.kind}.md`, shown.content);
    }
    const { doc, list } = readFindingsDocument(places, target, target.issue, issue.documents ?? []);
    decideScope(target, list, args.wholePr);
    Object.assign(previous, { issue: target.issue, document: doc, reviewed: list?.reviewed ?? null, rounds: list?.rounds ?? [], findings: list?.findings ?? [] });
  }
  put(PREVIOUS_FINDINGS, JSON.stringify(previous, null, 2));
  // 評価の実行は、今の nod の Issue の一覧（事例より後の Issue を含む）を読まない
  const listed = kase !== null ? [] : readJson(places.nodBin, ["--json", "issue", "list", "--status", DUPLICATE_CHECK_STATUSES], target.repo, "重複の確認に使う Issue の一覧（対象のリポジトリの Workspace）");
  if (!Array.isArray(listed)) throw new ReviewError("重複の確認に使う Issue の一覧の nod の出力が一覧ではありません");
  const known = (listed as { id: string; title: string; status: string; description?: string | null }[])
    .filter((i) => i.id !== target.issue)
    .map((i) => ({ id: i.id, title: i.title, status: i.status, summary: (i.description ?? "").slice(0, 500) }));
  put(KNOWN_ISSUES, JSON.stringify(known, null, 2));
  put("commits.md", gitOr("コミットを読めません", target.repo, "log", "--reverse", "--format=commit %H%nAuthor: %an%nDate: %aI%n%n%B", target.prRange));
  put("diffstat.txt", gitOr("差分の統計を読めません", target.repo, "diff", "--stat", target.range.split("..")[0]!, target.head));
  return { files, previous };
}
