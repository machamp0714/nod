// レビューの launcher の置き場・実行ファイルと、止まる理由。置き場と実行ファイルは環境変数で差し替えられる（テストと検証のため）。
//   NOD_INTERROGATE_REVIEW_ROOT     実行ごとの置き場の根（既定 ~/.local/state/nod-interrogate-review）。nod のデータ置き場（~/.local/share/nod と
//                                   NOD_DATA_DIR）の中と、対象のリポジトリの中は拒む（verify-nod は置き場の根が ~/.local/share/nod の中だと拒む）
//   NOD_INTERROGATE_REVIEW_OMP_BIN  レビューのプロセスとして起動する omp（既定は PATH の omp）
//   NOD_INTERROGATE_REVIEW_GH_BIN   --pr の説明と基点を読む gh（既定は PATH の gh）
//   NOD_INTERROGATE_REVIEW_NOD_BIN  --issue の本文と spec・plan を読む nod（既定は PATH の nod。検証では verify-nod の隔離した nod を指す）
// 生成済みの pstack のスキル（NOD_DATA_DIR）と固定の記録（NOD_PSTACK_OMP_PIN）は scripts/pstack-omp と同じ環境変数で決まる。
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { within } from "../pstack-omp/places";

export class ReviewError extends Error {}

export interface Places {
  root: string;
  ompBin: string;
  ghBin: string;
  nodBin: string;
}

export function loadPlaces(env: Record<string, string | undefined> = process.env): Places {
  return {
    root: resolve(env.NOD_INTERROGATE_REVIEW_ROOT || join(homedir(), ".local", "state", "nod-interrogate-review")),
    ompBin: env.NOD_INTERROGATE_REVIEW_OMP_BIN || "omp",
    ghBin: env.NOD_INTERROGATE_REVIEW_GH_BIN || "gh",
    nodBin: env.NOD_INTERROGATE_REVIEW_NOD_BIN || "nod",
  };
}

// 置き場の根が、nod のデータ置き場や対象のリポジトリの中なら止める
export function checkRoot(root: string, forbidden: string[]): void {
  for (const dir of forbidden) {
    if (within(root, dir)) throw new ReviewError(`実行ごとの置き場の根 ${root} が ${dir} の中にあります。NOD_INTERROGATE_REVIEW_ROOT で外の置き場を指してください`);
  }
}

// 実行の ID: UTC の YYYYMMDD-HHMMSS と16進5桁
export function newRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const random = Math.floor(Math.random() * 0x100000)
    .toString(16)
    .padStart(5, "0");
  return `${stamp}-${random}`;
}

// sh の単一引用符で囲む
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function sha256(data: string | Buffer): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}
