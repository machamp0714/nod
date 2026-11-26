// 検査の実行の障害の注入（start --fault <名前>。NOD-125 Task 5）。版管理の omp/review/fault/<名前>.yml は、オーバーレイに重ねる設定と、
// 足す検査用の拡張（extensions: 同じディレクトリのファイルの名前）を持つ。launcher はその設定と拡張だけを実行ごとの harness の omp/review/fault/ に写し
// （書き込み不可にして sha256 の一覧に入る）、オーバーレイの extensions の後ろに拡張を足し（-e の一覧にも入る）、ほかの設定を重ねる。
// 通常の実行は harness に omp/review/fault/ を写さず（harness.ts の copySources）、オーバーレイにも何も足さない。
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copy, HARNESS, NOD_REPO } from "./harness";
import { ReviewError } from "./places";
import type { FaultRecord } from "./record";

// harness とリポジトリの中の、注入の置き場
export const FAULT_DIR = join(HARNESS.review, "fault");

// 注入の設定が名指せる拡張のファイルの名前（同じディレクトリの中だけ）
const EXTENSION_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(ts|js)$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 注入の設定と拡張を harness に写し、記録を返す。無い・読めないなら ReviewError（レビューを起動しない）
export function copyFault(harness: string, name: string): FaultRecord {
  const source = join(NOD_REPO, FAULT_DIR);
  const fragmentSource = join(source, `${name}.yml`);
  if (!existsSync(fragmentSource)) {
    const names = existsSync(source)
      ? readdirSync(source)
          .filter((file) => file.endsWith(".yml"))
          .map((file) => file.slice(0, -".yml".length))
          .sort()
      : [];
    throw new ReviewError(`障害の注入 ${name} がありません（${fragmentSource}）。使える名前: ${names.join("、") || "なし"}`);
  }
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(readFileSync(fragmentSource, "utf8"));
  } catch (e) {
    throw new ReviewError(`障害の注入の設定 ${fragmentSource} を読めません: ${(e as Error).message}`);
  }
  if (!isObject(parsed)) throw new ReviewError(`障害の注入の設定 ${fragmentSource} が、オーバーレイに重ねる設定の object ではありません`);
  const { extensions = [], ...settings } = parsed;
  if (!Array.isArray(extensions) || !extensions.every((file): file is string => typeof file === "string" && EXTENSION_FILE.test(file))) {
    throw new ReviewError(`障害の注入の設定 ${fragmentSource} の extensions は、同じディレクトリの拡張のファイルの名前の一覧です`);
  }
  const target = join(harness, FAULT_DIR);
  mkdirSync(target, { recursive: true });
  for (const file of [`${name}.yml`, ...extensions]) {
    if (!existsSync(join(source, file))) throw new ReviewError(`障害の注入 ${name} の拡張 ${join(source, file)} がありません`);
    copy(join(source, file), join(target, file));
  }
  return { name, fragment: join(target, `${name}.yml`), extensions: extensions.map((file) => join(target, file)), settings };
}

// object は項目ごとに重ね、ほか（配列を含む）は置き換える
function merge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] = isObject(value) && isObject(current) ? merge(current, value) : value;
  }
  return out;
}

// 実行ごとのオーバーレイに注入を重ねる（拡張は extensions の後ろに足す）
export function applyFault(config: Record<string, unknown> & { extensions: string[] }, fault: FaultRecord | null): Record<string, unknown> {
  if (fault === null) return config;
  return { ...merge(config, fault.settings), extensions: [...config.extensions, ...fault.extensions] };
}
