// 実行ごとの harness: レビューのプロセスが読む版管理の写し（omp/content の3体の定義と入口、omp/review の親の手順・担当の割り当て・オーバーレイの雛形・
// nod の拡張、launcher）と生成済みの pstack のスキル、verify スキル、実行ごとのオーバーレイ（config.yml）を、実行の置き場の harness/ に写し、
// 全ファイルの sha256 の一覧（ハーネスの版）を harness の外に書いてから、書き込み不可にする。写せない・読めないときは ReviewError で止める
// （レビューを起動しない）。起動の直前と終了後に sha256 を取り直して、改変の有無を返す。
import { chmodSync, cpSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { ReviewError, sha256 } from "./places";

// nod のリポジトリ
export const NOD_REPO = join(import.meta.dir, "..", "..");

// harness の中の置き場
export const HARNESS = {
  content: "omp/content",
  review: "omp/review",
  pstack: "pstack",
  verifySkills: "verify-skills",
  // レビューのプロセスに omp --config で渡すオーバーレイ（launcher が omp/review/overlay.yml から作る）
  config: "config.yml",
  launcher: "launcher",
} as const;

// 版管理の写しと生成済みのスキルを harness に写す（verify スキルは呼び出し側が harness/verify-skills に写す）。omp/review の検査用の注入
// （omp/review/fault）は写さない（検査の実行だけが、使う注入を fault.ts の copyFault で写す）
export function copySources(harness: string, generated: string): void {
  const sources: [string, string, string?][] = [
    [join(NOD_REPO, "omp/content"), HARNESS.content],
    [join(NOD_REPO, "omp/review"), HARNESS.review, join(NOD_REPO, HARNESS.review, "fault")],
    [generated, HARNESS.pstack],
    [import.meta.dir, HARNESS.launcher],
  ];
  for (const [from, to, skip] of sources) copy(from, join(harness, to), skip);
}

// ディレクトリ（かファイル）を丸ごと写す。skip のディレクトリは写さない。リンクは指す先の中身で写す（harness の外を指したままにしない）
export function copy(from: string, to: string, skip?: string): void {
  try {
    cpSync(from, to, {
      recursive: true,
      dereference: true,
      errorOnExist: true,
      force: false,
      filter: (src) => skip === undefined || (src !== skip && !src.startsWith(`${skip}${sep}`)),
    });
  } catch (e) {
    throw new ReviewError(`harness を作れません（${from} を ${to} に写せない）: ${(e as Error).message}`);
  }
}

// harness の全ファイルの相対パス（ディレクトリごとに名前の順、深さ優先）
function listFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (rel: string): void => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const path = rel === "" ? name : `${rel}/${name}`;
      if (lstatSync(join(dir, path)).isDirectory()) visit(path);
      else out.push(path);
    }
  };
  visit("");
  return out;
}

// 全ファイルの sha256 の一覧（`<sha256>  <相対パス>` の行）
export function sums(harness: string): string {
  return listFiles(harness)
    .map((path) => `${sha256(readFileSync(join(harness, path)))}  ${path}`)
    .join("\n")
    .concat("\n");
}

// ディレクトリの全ファイルの sha256 と、その一覧の sha256（verify スキルの版）
export function digest(dir: string): { files: { path: string; sha256: string }[]; sha256: string } {
  const list = sums(dir);
  const files = list
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ path: line.slice(66), sha256: line.slice(0, 64) }));
  return { files, sha256: sha256(list) };
}

// ハーネスの版: sha256 の一覧から、実行ごとのオーバーレイ（config.yml）の行を除いたものの sha256。config.yml は版管理の雛形（omp/review/overlay.yml）と
// harness の中身（生成済みのスキルの manifest、verify スキル）から作り、違うのは実行の置き場のパスと人が選んだ外の構成（run.json の outsideConfig）だけなので、
// 版から除くと、同じ版管理の写しと生成物の harness は実行ごとに同じ版になる（再開で比べる）。改変の確かめは config.yml を含む一覧の全体で行う
export function harnessVersion(list: string): string {
  return sha256(
    list
      .split("\n")
      .filter((line) => line !== "" && line.slice(66) !== HARNESS.config)
      .join("\n")
      .concat("\n"),
  );
}

// sha256 の一覧を sumsPath に書き、harness を書き込み不可にして、読み直した一覧が同じかを確かめる。ハーネスの版とファイルの数を返す
export function seal(harness: string, sumsPath: string): { version: string; files: number } {
  let list: string;
  try {
    list = sums(harness);
  } catch (e) {
    throw new ReviewError(`harness を読めません（${harness}）: ${(e as Error).message}`);
  }
  writeFileSync(sumsPath, list);
  readOnly(harness);
  let again: string;
  try {
    again = sums(harness);
  } catch (e) {
    throw new ReviewError(`書き込み不可にした harness を読めません（${harness}）: ${(e as Error).message}`);
  }
  if (again !== list) throw new ReviewError(`書き込み不可にした harness の sha256 が写した直後と違います（${harness}）`);
  return { version: harnessVersion(list), files: list.split("\n").filter(Boolean).length };
}

function readOnly(path: string): void {
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) readOnly(join(path, name));
    chmodSync(path, 0o555);
  } else chmodSync(path, stat.mode & 0o555);
}

// 終了後の改変: 記録した一覧と取り直した一覧の、増えた・消えた・中身の変わったファイル
export function recheck(harness: string, sumsPath: string): { intact: boolean; changed: string[] } {
  const parse = (list: string) => new Map(list.split("\n").filter(Boolean).map((line) => [line.slice(66), line.slice(0, 64)]));
  const before = parse(readFileSync(sumsPath, "utf8"));
  let after: Map<string, string>;
  try {
    after = parse(sums(harness));
  } catch (e) {
    return { intact: false, changed: [`（harness を読めない: ${(e as Error).message}）`] };
  }
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).sort();
  return { intact: changed.length === 0, changed };
}
