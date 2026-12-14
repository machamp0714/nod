// pstack を OMP 向けに使う道具の入口。
// 使い方: bun scripts/pstack-omp/cli.ts <サブコマンド>
//   sync    固定の記録（pin.json）どおりに上流を nod のデータ置き場へ取得し、続けて OMP 向けに変換したコピーを固定の生成先
//           （<データ置き場>/pstack-omp/generated）に生成する（generate.ts）。OMP の版は確かめず、omp を起動しない（生成物の中身は OMP の版で
//           変わらない）。固定の記録の ompVersion は、status の読み込みの判定と変換の規則を確かめた OMP の版の記録で、何も止めない。
//           成功したら改名したスキルのディレクトリと規則ごとの一致数と全文差し替えの一覧を出す。変換に失敗したら理由をまとめて出し、生成先を変えない
//   status  生成物の pin と変換の入力、OMP の版、OMP が読む設定ファイルの3つの読み込みの設定（欠けていれば一度だけ登録する値）、通常の omp でどの tdd が
//           使われるかと pstack の tdd を呼ぶ名前、global の専用ロールと task.maxRecursionDepth、実行したディレクトリのプロジェクトの
//           置き場の名前のぶつかりを表示する（status.ts）。読むだけで何も書かない
// 読み込みの設定は、利用者が docs/agents.md（pstack を OMP で使う）のとおり一度だけ手で登録し、手で外す。
// 止まったときは理由を標準エラーに出して 1 で終わる。サブコマンドの誤りは 2。
// 置き場と実行ファイルを差し替える環境変数は context.ts を参照。
import { loadContext, PstackOmpError } from "./context";
import { generate } from "./generate";
import { status } from "./status";
import { fetchUpstream } from "./upstream";

const USAGE = "使い方: bun scripts/pstack-omp/cli.ts <sync|status>";

function sync(): void {
  const ctx = loadContext();
  const upstream = fetchUpstream(ctx);
  const how = upstream.cloned ? "新しく clone" : "既存の clone を再利用";
  console.log(`上流を取得しました（${how}）: ${ctx.pin.repository} ${ctx.pin.commit}（pstack ${ctx.pin.pstackVersion}）→ ${upstream.dir}`);
  const generated = generate(ctx, upstream.dir);
  console.log(
    `OMP 向けのコピーを生成しました: ${generated.dir}（pstack ${generated.skills.pstack.length} 個、cursor-team-kit ${generated.skills["cursor-team-kit"].length} 個）`,
  );
  if (generated.rename.length === 0) console.log("スキルの改名: ありません");
  else console.log(["スキルの改名:", ...generated.rename.map(({ from, to }) => `  ${from} → ${to}`)].join("\n"));
  if (generated.rules.length === 0) console.log("規則ごとの一致数: 規則はありません");
  else console.log(["規則ごとの一致数:", ...generated.rules.map(({ id, matches }) => `  ${id}: ${matches} か所`)].join("\n"));
  if (generated.forks.length === 0) console.log("全文差し替え: ありません");
  else console.log(["全文差し替え:", ...generated.forks.map(({ path, body }) => `  ${path}（本文 ${body}）`)].join("\n"));
  console.log("読み込みの設定は docs/agents.md（pstack を OMP で使う）のとおり一度だけ手で登録します。揃っているかは bun scripts/pstack-omp/cli.ts status で確かめられます");
}

function statusCommand(): void {
  for (const line of status(loadContext(), process.cwd())) console.log(line);
}

const commands: Record<string, () => void> = { sync, status: statusCommand };

const [name, ...rest] = process.argv.slice(2);
// 自分のプロパティだけを引く（toString などの継承されたものをサブコマンドとみなさない）
const command = name !== undefined && Object.hasOwn(commands, name) ? commands[name] : undefined;
if (command === undefined || rest.length > 0) {
  console.error(USAGE);
  process.exit(2);
}
try {
  command();
} catch (e) {
  if (!(e instanceof PstackOmpError)) throw e;
  console.error(`止めました: ${e.message}`);
  process.exit(1);
}
