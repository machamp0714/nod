// コードレビューを /interrogate と3体の担当で行う launcher（受入評価の前で、採用されていない）。入口のスキル omp/content/skills/interrogate-review から使う。
// 使い方:
//   bun scripts/interrogate-review/cli.ts start [--repo <dir>] [--base <ref>] [--head <ref>] [--pr <番号>] [--issue <ID>]
//                                              [--request <文> | --request-file <ファイル>] [--verify-skill <dir>]... [--deps auto|none] [--whole-pr] [--no-nod-write]
//     レビューの1回を、実行ごとの置き場を作ってから別の omp プロセスの親（Claude Opus 5.5、high）で動かし、終わるまで待つ（start.ts）。
//     終わったら（中断を含む）実行の記録を残し、標準出力に報告・指摘の一覧・実行の記録の場所を出す。結果をそのまま使えれば 0、人が見るべきことがあれば 1。
//     担当が使えなかったときは、代わりのモデルに替えずに止まり、使えなかった担当・理由・回復の見込み時刻と再開のコマンドを出して 1。
//     起動の前に止めたら理由を標準エラーに出して 1。
//     --issue があれば、その Issue の指摘の一覧の Document から前回レビューした版を読み、2回目以降は前回の版からの差分を範囲にする。--whole-pr は
//     人が PR 全体のレビューを指定したとき。仕上げで、親の nod の予定から指摘の一覧の Document・Triage への起票と関連付け・作業ログを nod に書く
//     （Issue が無ければ Triage への起票だけ）。--no-nod-write（評価の実行）は nod に書かず、書く予定を記録に残す（nod.ts）。
//     --fault <名前> は検査の実行だけに使う（入口のスキルは使わない）: 版管理の omp/review/fault/<名前>.yml の障害の注入（オーバーレイに重ねる設定と
//     検査用の拡張）をその実行の harness とオーバーレイに足す（fault.ts）。通常の実行には入らない。
//   bun scripts/interrogate-review/cli.ts start --case <評価用の事例のディレクトリ> --no-nod-write [--repo <dir>] [--verify-skill <dir>]... [--deps auto|none]
//     評価の実行（evaluate.ts の run が使う）。同じ start で、対象（基点の指定・head）と要求を事例の case.md・requirements/ から作り、nod と gh を
//     読まず、nod に書かない（case.ts、target.ts）。--repo が無ければ case.md の対象リポジトリ。
//   bun scripts/interrogate-review/cli.ts resume <前の実行の置き場> [--substitute <担当>=<provider/model>[:<effort>]]... [--without <担当>]...
//                                              [--approved-by <認めた人> --reason <理由>]
//     前の実行を、同じ引数と依頼文で新しい実行として再開する（start.ts の resume、resume.ts）。対象のコミット・ハーネスの版・依頼の入力が前の実行と
//     同じなら、完了済みの担当の結果を使い直して欠けた担当だけを起動し、どれかが違えば3体とも取り直す。
//     --substitute（代わりのモデルで続ける）と --without（残りの2体で続ける）は、人がそう選んだときだけ使い、認めた人と理由が要る。
//     その回は受入評価の外の構成（outside the acceptance-evaluated configuration）として記録と報告に残る。終了コードは start と同じ。
//   bun scripts/interrogate-review/cli.ts check-seats <実行の置き場>
//     その実行のセッション記録から、親と3体の実際のモデル・effort・途中の切り替え・失敗の終わり方を指定と照合し、<実行の置き場>/out/seat-check.json に
//     書いて表を出す（sessions.ts）。親が3体の終了後に、harness の launcher の写しから実行する。
// 引数の誤りは 2。置き場と実行ファイルを差し替える環境変数は places.ts。
// check-seats は harness の launcher の写し（scripts/pstack-omp が無い）からも動くので、静的に読み込むのは scripts/ のほかを読まないものだけにする。
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { readRecord, SEAT_NAMES } from "./record";
import { runCheckSeats } from "./sessions";

const USAGE = [
  "使い方:",
  "  bun scripts/interrogate-review/cli.ts start [--repo <dir>] [--base <ref>] [--head <ref>] [--pr <番号>] [--issue <ID>] [--request <文> | --request-file <ファイル>] [--verify-skill <dir>]... [--deps auto|none] [--whole-pr] [--no-nod-write] [--fault <注入の名前>（検査の実行だけ）]",
  "  bun scripts/interrogate-review/cli.ts start --case <評価用の事例の写し> --no-nod-write [--repo <dir>] [--verify-skill <dir>]... [--deps auto|none]（評価の実行。evaluate.ts の run が使う）",
  "  bun scripts/interrogate-review/cli.ts resume <前の実行の置き場> [--substitute <担当>=<provider/model>[:<effort>]]... [--without <担当>]... [--approved-by <認めた人> --reason <理由>]",
  "  bun scripts/interrogate-review/cli.ts check-seats <実行の置き場>",
].join("\n");

// --substitute の値: <担当>=<provider/model>[:<effort>]
const SUBSTITUTE = /^([a-z]+)=([^\s/:]+\/[^\s:]+)(?::(off|minimal|low|medium|high|xhigh|max))?$/;

// --fault の値: omp/review/fault の <名前>.yml の名前
const FAULT = /^[a-z0-9][a-z0-9-]*$/;

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}

// start と resume が ReviewError・PstackOmpError で止まったら、理由を標準エラーに出して 1。places.ts と pstack-omp は harness の launcher の写しでは
// 解決できない（scripts/pstack-omp が無い）ので、check-seats が読み込まないよう start・resume のときだけ読み込む
async function stopping(run: () => Promise<number>): Promise<number> {
  const { ReviewError } = await import("./places");
  const { PstackOmpError } = await import("../pstack-omp/context");
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof ReviewError) && !(e instanceof PstackOmpError)) throw e;
    console.error(`止めました: ${e.message}`);
    return 1;
  }
}

async function startCommand(argv: string[]): Promise<number> {
  let values: Record<string, string | boolean | (string | boolean)[] | undefined>;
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
        fault: { type: "string" },
        "whole-pr": { type: "boolean" },
        "no-nod-write": { type: "boolean" },
        case: { type: "string" },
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
  const fault = one("fault");
  if (fault !== null && !FAULT.test(fault)) usage(`--fault は omp/review/fault の注入の名前です: ${fault}`);
  const verify = values["verify-skill"];
  const kase = one("case") === null ? null : resolve(one("case")!);
  if (kase !== null) {
    const others = ["base", "head", "pr", "issue", "request", "request-file", "whole-pr"].filter((key) => values[key] !== undefined);
    if (others.length > 0) usage(`--case（評価の実行）は対象と要求を事例から作るので、${others.map((key) => `--${key}`).join("・")} と一緒に使えません`);
    if (values["no-nod-write"] !== true) usage("--case（評価の実行）は nod に書かないので、--no-nod-write と一緒に使います");
  }
  // start と case.ts の部品は scripts/pstack-omp を読み込み、harness の写しでは解決できないので、start のときだけ読み込む
  const { start } = await import("./start");
  const { readCase } = await import("./case");
  return stopping(async () =>
    start({
      // 評価の実行の対象リポジトリは、--repo が無ければ事例の case.md のもの
      repo: resolve(one("repo") ?? (kase === null ? "." : readCase(kase).repo)),
      base: one("base"),
      head: one("head"),
      pr: pr === null ? null : Number(pr),
      issue: one("issue"),
      fault,
      request: one("request"),
      requestFile: one("request-file") === null ? null : resolve(one("request-file")!),
      verifySkills: (Array.isArray(verify) ? verify : []).filter((dir) => typeof dir === "string").map((dir) => resolve(dir)),
      deps,
      wholePr: values["whole-pr"] === true,
      nodWrite: values["no-nod-write"] !== true,
      case: kase,
    }),
  );
}

async function resumeCommand(argv: string[]): Promise<number> {
  let values: Record<string, string | string[] | undefined>;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: {
        substitute: { type: "string", multiple: true },
        without: { type: "string", multiple: true },
        "approved-by": { type: "string" },
        reason: { type: "string" },
      },
      strict: true,
      allowPositionals: true,
    }));
  } catch (e) {
    usage((e as Error).message);
  }
  if (positionals.length !== 1) usage("resume には前の実行の置き場を1つ渡します");
  const seats: readonly string[] = SEAT_NAMES;
  const substitutes = ((values.substitute as string[] | undefined) ?? []).map((value) => {
    const match = value.match(SUBSTITUTE);
    if (match === null || !seats.includes(match[1]!)) usage(`--substitute は <担当（${SEAT_NAMES.join("・")}）>=<provider/model>[:<effort>] です: ${value}`);
    return { name: match[1]!, model: match[2]!, effort: match[3] ?? null };
  });
  const without = (values.without as string[] | undefined) ?? [];
  for (const name of without) if (!seats.includes(name)) usage(`--without は担当の名前（${SEAT_NAMES.join("・")}）です: ${name}`);
  const named = [...substitutes.map((s) => s.name), ...without];
  if (new Set(named).size !== named.length) usage("同じ担当を --substitute と --without に重ねて渡せません");
  if (without.length === SEAT_NAMES.length) usage("3体とも外すことはできません");
  const approvedBy = typeof values["approved-by"] === "string" ? values["approved-by"].trim() : "";
  const reason = typeof values.reason === "string" ? values.reason.trim() : "";
  if (named.length === 0 && (approvedBy !== "" || reason !== "")) usage("--approved-by と --reason は、人が --substitute か --without を選んだときだけ渡します");
  if (named.length > 0 && (approvedBy === "" || reason === "")) {
    usage("--substitute と --without は、人がそう選んだときだけ使います。認めた人（--approved-by）と理由（--reason）を渡してください");
  }
  // start.ts は scripts/pstack-omp を読み込むので、resume のときだけ読み込む（harness の写しの check-seats のため）
  const { resume } = await import("./start");
  return stopping(() => resume(resolve(positionals[0]!), named.length === 0 ? null : { substitutes, without, approvedBy, reason }));
}

async function checkSeatsCommand(argv: string[]): Promise<number> {
  if (argv.length !== 1) usage();
  const run = readRecord(argv[0]!);
  const { check, table } = runCheckSeats(run);
  console.log(table);
  console.log(`\nRecorded: ${run.outputs.checks}`);
  return [check.parent, ...check.seats].every((v) => v.verdict !== "unusable") ? 0 : 1;
}

const [name, ...rest] = process.argv.slice(2);
if (name === "start") process.exit(await startCommand(rest));
else if (name === "resume") process.exit(await resumeCommand(rest));
else if (name === "check-seats") process.exit(await checkSeatsCommand(rest));
else usage();
