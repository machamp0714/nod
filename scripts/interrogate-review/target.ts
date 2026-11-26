// レビューの対象（範囲）と、意図の材料（入力）を決めて書き出す。
// 範囲: 基点（--base。既定は --pr の基点、無ければ対象のリポジトリのデフォルトブランチ）と head（--head。既定は HEAD）の merge-base から head まで。
// Issue のないレビューは毎回1回目として PR 全体を範囲にする（前回の記録を引き継がない）。
// 入力: 依頼文（--request・--request-file）、コミット、差分の統計、PR の説明（gh）、Issue の本文と spec・plan の Document（nod）。nod は読むだけで書かない。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../pstack-omp/context";
import { type Places, ReviewError } from "./places";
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

function gitOr(what: string, cwd: string, ...args: string[]): string {
  const result = git(cwd, ...args);
  if (!result.ok) throw new ReviewError(`${what}: ${result.stderr || `git ${args.join(" ")} が失敗しました`}`);
  return result.stdout;
}

function commitOf(repo: string, ref: string): string {
  return gitOr(`${ref} をコミットに解決できません`, repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
}

// 外の道具（gh・nod）を起動して標準出力を返す。失敗したら止める
function tool(bin: string, args: string[], cwd: string, what: string): string {
  let result: { exitCode: number; stdout: string; stderr: string };
  try {
    const proc = Bun.spawnSync([bin, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
    result = { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
  } catch (e) {
    throw new ReviewError(`${what}を読めません（${bin} を起動できない）: ${(e as Error).message}`);
  }
  if (result.exitCode !== 0) throw new ReviewError(`${what}を読めません（${bin} ${args.join(" ")} が ${result.exitCode} で終了）: ${result.stderr.trim()}`);
  return result.stdout;
}

export function readPullRequest(places: Places, repo: string, pr: number): PullRequest {
  const out = tool(places.ghBin, ["pr", "view", String(pr), "--json", "number,title,body,url,baseRefName,headRefName,headRefOid"], repo, `PR #${pr} `);
  try {
    return JSON.parse(out) as PullRequest;
  } catch {
    throw new ReviewError(`PR #${pr} の gh の出力を JSON として読めません`);
  }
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

export function resolveTarget(args: TargetArgs, pr: PullRequest | null): Target {
  const repo = gitOr(`${args.repo} は git のリポジトリではありません`, args.repo, "rev-parse", "--show-toplevel");
  const headRef = args.head ?? "HEAD";
  const head = commitOf(repo, headRef);
  const baseRef = args.base ?? (pr !== null ? prBase(repo, pr.baseRefName) : defaultBranch(repo));
  const base = commitOf(repo, baseRef);
  const mergeBase = gitOr(`${baseRef} と ${headRef} の merge-base がありません`, repo, "merge-base", base, head);
  if (mergeBase === head) throw new ReviewError(`範囲 ${mergeBase}..${head}（${baseRef} と ${headRef} の merge-base から head）に差分がありません。レビューするものが無いので起動しません`);
  const uncommitted = gitOr("対象のリポジトリの状態を読めません", repo, "status", "--porcelain", "--untracked-files=no") !== "";
  return { repo, baseRef, base, headRef, head, mergeBase, range: `${mergeBase}..${head}`, round: 1, scope: "whole-pr", pr: args.pr, issue: args.issue, uncommitted };
}

export interface InputArgs {
  request: string | null;
  requestFile: string | null;
}

// 意図の材料を <実行の置き場>/inputs に書き、書いたファイルを返す
export function writeInputs(dir: string, target: Target, args: InputArgs, pr: PullRequest | null, places: Places): string[] {
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  const put = (name: string, text: string): void => {
    writeFileSync(join(dir, name), text.endsWith("\n") ? text : `${text}\n`);
    written.push(join(dir, name));
  };
  if (args.requestFile !== null) {
    try {
      put("request.md", readFileSync(args.requestFile, "utf8"));
    } catch (e) {
      throw new ReviewError(`依頼文のファイル ${args.requestFile} を読めません: ${(e as Error).message}`);
    }
  } else if (args.request !== null) put("request.md", args.request);
  put("commits.md", gitOr("コミットを読めません", target.repo, "log", "--reverse", "--format=commit %H%nAuthor: %an%nDate: %aI%n%n%B", target.range));
  put("diffstat.txt", gitOr("差分の統計を読めません", target.repo, "diff", "--stat", target.mergeBase, target.head));
  if (pr !== null) {
    put("pr.md", [`# PR #${pr.number}: ${pr.title}`, "", `- URL: ${pr.url}`, `- Base: ${pr.baseRefName}`, `- Head: ${pr.headRefName} (${pr.headRefOid})`, "", pr.body].join("\n"));
  }
  if (target.issue !== null) {
    const raw = tool(places.nodBin, ["--json", "issue", "show", target.issue], target.repo, `Issue ${target.issue} `);
    let issue: { title?: string; description?: string; documents?: { id: number; kind: string; title: string }[] };
    try {
      issue = JSON.parse(raw);
    } catch {
      throw new ReviewError(`Issue ${target.issue} の nod の出力を JSON として読めません`);
    }
    put("issue.json", raw);
    put("issue.md", [`# ${target.issue}: ${issue.title ?? ""}`, "", issue.description ?? ""].join("\n"));
    for (const doc of (issue.documents ?? []).filter((d) => d.kind === "spec" || d.kind === "plan")) {
      const shown = tool(places.nodBin, ["--json", "doc", "show", String(doc.id)], target.repo, `Document ${doc.id} `);
      let parsed: unknown;
      try {
        parsed = JSON.parse(shown);
      } catch {
        throw new ReviewError(`Document ${doc.id} の nod の出力を JSON として読めません`);
      }
      const content = parsed !== null && typeof parsed === "object" && "content" in parsed && typeof parsed.content === "string" ? parsed.content : "";
      put(`doc-${doc.id}-${doc.kind}.md`, content);
    }
  }
  return written;
}
