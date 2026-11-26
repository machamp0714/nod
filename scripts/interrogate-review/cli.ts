// コードレビューを /interrogate と3体の担当で行う launcher（受入評価の前で、採用されていない）。入口のスキル omp/content/skills/interrogate-review から使う。
// 使い方:
//   bun scripts/interrogate-review/cli.ts start [--repo <dir>] [--base <ref>] [--head <ref>] [--pr <番号>] [--issue <ID>]
//                                              [--request <文> | --request-file <ファイル>] [--verify-skill <dir>]... [--deps auto|none]
//     レビューの1回を、実行ごとの置き場を作ってから別の omp プロセスの親（Claude Opus 5.5、high）で動かし、終わるまで待つ（start.ts）。
//     終わったら（中断を含む）実行の記録を残し、標準出力に報告・指摘の一覧・実行の記録の場所を出す。結果をそのまま使えれば 0、人が見るべきことがあれば 1。
//     起動の前に止めたら理由を標準エラーに出して 1。
//   bun scripts/interrogate-review/cli.ts check-seats <実行の置き場>
//     その実行のセッション記録から、親と3体の実際のモデル・effort・途中の切り替えを指定と照合し、<実行の置き場>/out/seat-check.json に書いて表を出す
//     （sessions.ts）。親が3体の終了後に、harness の launcher の写しから実行する。
// 引数の誤りは 2。置き場と実行ファイルを差し替える環境変数は places.ts。
// check-seats は harness の launcher の写し（scripts/pstack-omp が無い）からも動くので、静的に読み込むのは scripts/ のほかを読まないものだけにする。
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { readRecord } from "./record";
import { runCheckSeats } from "./sessions";

const USAGE = [
  "使い方:",
  "  bun scripts/interrogate-review/cli.ts start [--repo <dir>] [--base <ref>] [--head <ref>] [--pr <番号>] [--issue <ID>] [--request <文> | --request-file <ファイル>] [--verify-skill <dir>]... [--deps auto|none]",
  "  bun scripts/interrogate-review/cli.ts check-seats <実行の置き場>",
].join("\n");

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}

async function startCommand(argv: string[]): Promise<number> {
  let values: Record<string, string | string[] | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        repo: { type: "string" },
        base: { type: "string" },
        head: { type: "string" },
        pr: { type: "string" },
        issue: { type: "string" },
        request: { type: "string" },
        "request-file": { type: "string" },
        "verify-skill": { type: "string", multiple: true },
        deps: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    usage((e as Error).message);
  }
  const one = (key: string): string | null => {
    const value = values[key];
    return typeof value === "string" ? value : null;
  };
  const pr = one("pr");
  if (pr !== null && !/^[1-9]\d*$/.test(pr)) usage(`--pr は PR の番号です: ${pr}`);
  if (one("request") !== null && one("request-file") !== null) usage("--request と --request-file は一緒に使えません");
  const deps = one("deps") ?? "auto";
  if (deps !== "auto" && deps !== "none") usage(`--deps は auto か none です: ${deps}`);
  const verify = values["verify-skill"];
  // start の部品は scripts/pstack-omp を読み込み、harness の写しでは解決できないので、start のときだけ読み込む
  const { start } = await import("./start");
  const { ReviewError } = await import("./places");
  const { PstackOmpError } = await import("../pstack-omp/context");
  try {
    return await start({
      repo: resolve(one("repo") ?? "."),
      base: one("base"),
      head: one("head"),
      pr: pr === null ? null : Number(pr),
      issue: one("issue"),
      request: one("request"),
      requestFile: one("request-file") === null ? null : resolve(one("request-file")!),
      verifySkills: (Array.isArray(verify) ? verify : []).map((dir) => resolve(dir)),
      deps,
    });
  } catch (e) {
    if (!(e instanceof ReviewError) && !(e instanceof PstackOmpError)) throw e;
    console.error(`止めました: ${e.message}`);
    return 1;
  }
}

async function checkSeatsCommand(argv: string[]): Promise<number> {
  if (argv.length !== 1) usage();
  const run = readRecord(argv[0]!);
  const { check, table } = runCheckSeats(run);
  console.log(table);
  console.log(`\nRecorded: ${run.outputs.checks}`);
  return [check.parent, ...check.seats].every((v) => v.verdict === "usable") ? 0 : 1;
}

const [name, ...rest] = process.argv.slice(2);
if (name === "start") process.exit(await startCommand(rest));
else if (name === "check-seats") process.exit(await checkSeatsCommand(rest));
else usage();
