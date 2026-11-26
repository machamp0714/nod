// 評価用の事例（評価用ディレクトリの inputs/<case-id>/）を読む。評価の実行（start --case、evaluate.ts）が、nod を読まずに対象と要求をここから作る。
// case.md の先頭の項目（最初の「## 」見出しより前）から、対象リポジトリ・基点の指定・merge-base・head・mode（commit だけ）・Issue を読み、
// manifest.md の表（ファイルの相対パスごとの sha256）と、case.md・requirements/・standards/ の中身が一致することを確かめる。一致しなければ止める
// （事例の入力を固定できない）。担当と親の入力に写すのは、先頭の項目（対象リポジトリのパスは伏せる）と「要求の写し」の節と requirements/・standards/
// の中身だけ（ほかの節は元のリポジトリのパスや過去の評価資料のパスを含みうる。docs/code-review-evaluation.md の「レビュー担当に読ませない」）。
// harness の launcher の写しからも読み込まれうるので、scripts/ のほかは places.ts だけを読み込む。
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ReviewError, sha256 } from "./places";

export interface Case {
  dir: string;
  id: string;
  repo: string;
  base: string;
  mergeBase: string;
  head: string;
  issue: string | null;
  // 担当と親に渡す target.md の本文（先頭の項目の対象リポジトリのパスを伏せたものと「要求の写し」の節）
  target: string;
  // 評価の道具が写す case.md の本文（先頭の項目と「要求の写し」の節だけ。ほかの節は写さない）
  essentials: string;
  // 事例の入力のファイル（case.md・manifest.md と requirements/・standards/ の中身。事例のディレクトリからの相対パス）と sha256
  files: { path: string; sha256: string }[];
  // 担当と親に写す要求（requirements/・standards/ の中身。事例のディレクトリからの相対パス）
  requirements: string[];
}

// dir の下の全ファイルの相対パス（名前の順、深さ優先）。通常のファイルでないもの（リンクなど）は止める
function walk(root: string, rel: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(join(root, rel)).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const path = `${rel}/${name}`;
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) out.push(...walk(root, path));
    else if (stat.isFile()) out.push(path);
    else throw new ReviewError(`事例の入力 ${join(root, path)} が通常のファイルではありません`);
  }
  return out;
}

export function readCase(dir: string): Case {
  let text: string;
  let manifest: string;
  try {
    text = readFileSync(join(dir, "case.md"), "utf8");
    manifest = readFileSync(join(dir, "manifest.md"), "utf8");
  } catch {
    throw new ReviewError(`評価用の事例 ${dir} に case.md と manifest.md がありません`);
  }
  const [lead = "", ...rest] = text.split(/^(?=## )/m);
  const field = (name: string): string | null => new RegExp(`^- ${name}: \`([^\`]+)\``, "m").exec(lead)?.[1] ?? null;
  const repo = field("対象リポジトリ");
  const base = field("基点の指定");
  const mergeBase = field("merge-base");
  const head = field("head");
  if (repo === null || base === null || mergeBase === null || head === null || field("mode") !== "commit") {
    throw new ReviewError(`${join(dir, "case.md")} の先頭の項目から、対象リポジトリ・基点の指定・merge-base・head・mode: commit を読めません`);
  }
  const issue = /^- Issue: `?([A-Za-z][A-Za-z0-9]*-\d+)`?\s*$/m.exec(lead)?.[1] ?? null;
  const requirementsSection = rest.find((section) => /^## 要求の写し\s*$/m.test(section.split("\n")[0] ?? "")) ?? "";
  const hidden = lead.replace(/^- 対象リポジトリ: .*$/m, "- 対象リポジトリ: `<target repository>`（評価の実行では伏せる。担当と親は clone を使う）");
  const target = `${hidden.trimEnd()}\n\n${requirementsSection.trimEnd()}\n`;
  const essentials = `${lead.trimEnd()}\n\n${requirementsSection.trimEnd()}\n`;

  const hashes = new Map<string, string>();
  for (const m of manifest.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([0-9a-f]{64})`/gm)) hashes.set(m[1]!, m[2]!);
  const requirements = ["requirements", "standards"].flatMap((sub) => walk(dir, sub));
  const mismatches: string[] = [];
  const files: Case["files"] = [];
  for (const path of ["case.md", ...requirements]) {
    const got = sha256(readFileSync(join(dir, path)));
    files.push({ path, sha256: got });
    if (hashes.get(path) !== got) mismatches.push(`${path}（manifest.md: ${hashes.get(path) ?? "記載なし"}、実物: ${got}）`);
  }
  for (const path of hashes.keys()) if (/^(requirements|standards)\//.test(path) && !requirements.includes(path)) mismatches.push(`${path}（manifest.md にあるが事例に無い）`);
  if (mismatches.length > 0) throw new ReviewError(`評価用の事例 ${dir} の入力を固定できません（sha256 が manifest.md と一致しない: ${mismatches.join("、")}）`);
  files.push({ path: "manifest.md", sha256: sha256(manifest) });
  return { dir, id: basename(dir), repo, base, mergeBase, head, issue, target, essentials, files, requirements };
}
