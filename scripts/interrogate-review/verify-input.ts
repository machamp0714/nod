import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../pstack-omp/frontmatter";
import { ReviewError } from "./places";

// Verify inputs are data from another checkout; never read or copy a link's target.
export function checkVerifyTree(dir: string): void {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ReviewError(`verify スキル ${dir} は通常のディレクトリではありません（symlinks は使えません）`);
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) checkVerifyTree(path);
    else if (!entry.isFile()) throw new ReviewError(`verify スキルに通常のファイルではない項目があります: ${path}（symlinks は使えません）`);
  }
}

export function verifySkillName(dir: string, fallback: string): string {
  checkVerifyTree(dir);
  const file = join(dir, "SKILL.md");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new ReviewError(`verify スキル ${dir} に通常の SKILL.md がありません`);
  const raw = parseFrontmatter(readFileSync(file, "utf8")).name;
  const name = typeof raw === "string" ? raw.trim() : raw === undefined ? fallback : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
    throw new ReviewError(`${file} の name は、英数字で始まる英数字・ハイフン・アンダースコアの名前にしてください`);
  }
  return name;
}
