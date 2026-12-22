// 状態の表示。読むだけで、OMP の設定の置き場にもデータ置き場にも何も書かない。OMP の版が違っても・確かめられなくても、生成物や設定が無くても・読めなくても、
// 例外で終わらずに表示する（OMP の設定の置き場を決められないとき（context.ts の userAgentDir）だけは、理由を出して止まる）。出すのは次のとおり。
// - 生成物（固定の生成先 <データ置き場>/pstack-omp/generated の manifest.json）の元にした pin が、上流の3項目（repository・commit・pstackVersion）で
//   固定の記録と一致するか（違えば、違う項目ごとに項目の名前と両方の値。ompVersion は生成物の中身に関わらないので比べない）と、元にした変換の入力
//   （rules.yml・denylist.yml・forks.yml と全文差し替えの各項目の本文）の manifest に記録した指紋が、今の変換の入力と一致するか（ファイルごとに比べ、違えば、
//   違うファイルの名前。記録が無い・形が正しくない・今の入力を読めないファイルと、今の forks.yml が宣言する差し替えのうち manifest に項目の記録が無いものは、
//   一致とも違うとも言わずに理由を出す。分かるのは記録した入力との差だけで、変換のプログラムの
//   変更や生成物を手で書き換えたことは分からない）と、OMP の版（手元の版と、固定の記録の ompVersion の確かめた版。違えば、読み込みの判定が
//   確かめた版の規則によるものだと添える。手元の版を確かめられなければ理由だけを出す）。
// - OMP が global の設定として読むファイル（config.yml、無ければ config.yaml）に、利用者が一度だけ手で登録する3つの読み込みの設定が揃っているか:
//   extensions に OMP 向けのディレクトリ（既定は nod のリポジトリの omp/content）、skills.customDirectories に生成先の pstack/skills と
//   cursor-team-kit/skills、skills.manualSkills に読み込む全スキルの名前（生成物の manifest の、生成したスキルの名前だけ）。
//   パスは ~ を展開し別名を解いて比べ、名前は OMP 19.4.1 と同じく skills.manualSkills の各項目を Bun.Glob のパターンとして当てる。
//   欠けていれば、欠けているものと、一度だけ登録する値（そのまま貼れる YAML）を出す。
// - 通常の omp でどの tdd が使われるか（OMP 19.4.1 が実行したディレクトリで読むスキルの置き場・読み込み条件・優先順を
//   omp-skills.ts の normalOmpSkills でたどり、
//   裸の名前 tdd を取るものを選ぶ。それが生成先の pstack の tdd なら、生成先と OMP 向けのディレクトリを除いて選んだ利用者・プロジェクトの
//   tdd が名前空間つきになることも出す。
//   生成物の manifest に pstack の tdd の改名（rules.yml の rename）があれば、pstack の tdd を呼ぶ改名の後の名前と、その名前を通常の omp で
//   生成先の pstack の tdd が取るかも出す。
//   設定は OMP が読むファイルの値で決め、そのファイルを読めないか値の形が正しくなければ、OMP の既定の設定で選んだことを添える。
//   プロジェクトの設定の層は見ない。プラグインの登録などの中を調べない読み込み元が、選んだものより先に tdd を取りうるなら、そのことを添える）。
// - プロジェクトの pstack 設定、global の設定にある席と専用ロールの値・形の問題（モデルの解決はしない）、task.maxRecursionDepth が許す起動の範囲。
// - 実行したディレクトリのプロジェクトの置き場（スキルは通常の omp がプロジェクトの置き場として読むもの（omp-skills.ts。git の外ではホームの
//   手前までの祖先も読む）、エージェント定義は OMP と同じく実行したディレクトリから遡って最も近い .omp/agents（places.ts の projectAgents））
//   にある、OMP 向けのディレクトリのエージェント定義（poteto-agent）や生成したスキルと同じ名前のもの。置き場の定義やスキルのファイルが在るのに
//   読めなければ、名前を確かめられないことをそのファイルごとに出す。
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { inspect } from "node:util";
import { INTERROGATE_ROUTES, parseInterrogateRoleValue } from "../../omp/content/interrogate/roles";
import { readConfiguredRoleValue, readProjectConfig } from "../../omp/content/pstack/config";
import { globalConfigPath, isMapping, type OmpConfig, readConfig, stringList, valueAt, yamlConfigPath } from "./config";
import { type Context, type Pin, readOmpVersion, userAgentDir } from "./context";
import { generatedDir, readManifest, skillDirs } from "./generate";
import { bareSkill, findRepoRoot, normalOmpSkills, type OmpSkills } from "./omp-skills";
import { type Definition, expand, packageAgents, projectAgents, real, within } from "./places";
import { readTransform, sha256 } from "./transform";

const SYNC = "bun scripts/pstack-omp/cli.ts sync";
// 上流の pstack の tdd のディレクトリ（manifest の改名の元）
const PSTACK_TDD = "pstack/skills/tdd";
// 生成物の pin と固定の記録を比べる項目（sync が取得して生成する上流）。ompVersion は生成物の中身に関わらないので比べない
const UPSTREAM_PIN: (keyof Pin)[] = ["repository", "commit", "pstackVersion"];

// 利用者が一度だけ登録する3つの読み込みの設定の値
interface Loading {
  extensions: string[];
  customDirectories: string[];
  manualSkills: string[];
}

export function status(ctx: Context, cwd: string): string[] {
  const agentDir = userAgentDir(ctx);
  const generated = generatedDir(ctx);
  const lines: string[] = ["生成物と OMP の版:"];

  const manifest = readManifest(generated);
  if (manifest === undefined) {
    lines.push(`  生成物 ${generated}: ありません（${SYNC} で作ります）`);
  } else {
    const differences = UPSTREAM_PIN.filter((key) => manifest.pin[key] !== ctx.pin[key]).map(
      (key) => `${key}: 生成物 ${manifest.pin[key]}、固定の記録 ${ctx.pin[key]}`,
    );
    if (differences.length > 0) {
      lines.push(`  生成物 ${generated}: 元にした pin が固定の記録と違います（${differences.join("。")}）。${SYNC} をやり直してください`);
    } else {
      lines.push(`  生成物 ${generated}: 元にした pin は固定の記録と一致しています（${ctx.pin.commit}）`);
    }
    // 元にした変換の入力の指紋と、今の変換の入力。同じファイルの記録が複数あれば（同じ本文を使う差し替え）、それぞれを比べ、名前は一度だけ出す
    const changed = new Set<string>();
    const uncompared = [...manifest.unrecorded];
    const current = new Map<string, string | undefined>();
    for (const { path, sha256: recorded } of manifest.inputs) {
      if (!current.has(path)) {
        try {
          current.set(path, sha256(readFileSync(join(ctx.transformDir, path))));
        } catch (e) {
          current.set(path, undefined);
          uncompared.push(`${path} を読めません: ${(e as Error).message}`);
        }
      }
      const now = current.get(path);
      if (now !== undefined && now !== recorded) changed.add(path);
    }
    // 今の forks.yml が宣言する差し替えのうち、manifest に項目の記録が無いもの（forks の記録そのものが無ければ、その理由は既にある）
    if (manifest.forked !== undefined) {
      for (const fork of readTransform(ctx.transformDir).forks ?? []) {
        if (!manifest.forked.has(fork.path)) {
          uncompared.push(`manifest.json に全文差し替え ${fork.path} の本文${fork.body === undefined ? "" : `（${fork.body.path}）`}の指紋がありません`);
        }
      }
    }
    const input = `  変換の入力 ${ctx.transformDir}: 生成物の元にした入力と`;
    if (changed.size > 0) lines.push(`${input}違います（${[...changed].join("、")}）。${SYNC} をやり直してください`);
    if (uncompared.length > 0) lines.push(`${input}比べられません（${uncompared.join("。")}）`);
    if (changed.size === 0 && uncompared.length === 0) lines.push(`${input}一致しています`);
  }

  // 手元の OMP の版と、固定の記録の ompVersion（読み込みの判定と変換の規則を確かめた版）。読み込みの判定は手元の OMP に問い合わせず、
  // 確かめた版の規則をまねたものなので、版が違えばそのことを添える。確かめられなければ理由だけを出し、違うとは言わない
  const checked = ctx.pin.ompVersion;
  try {
    const version = readOmpVersion(ctx);
    lines.push(
      `  OMP の版: ${version}（確かめた版 ${checked}）${version === checked ? "" : `。確かめた版と違います。読み込みの判定は確かめた版 ${checked} の規則によるものです`}`,
    );
  } catch (e) {
    lines.push(`  OMP の版: 確かめられません（${(e as Error).message}）`);
  }

  // 読み込む全スキルの名前は、生成したスキル（生成物の manifest）の名前だけ
  const generatedNames = manifest?.names ?? [];
  const loading: Loading = { extensions: [ctx.packageDir], customDirectories: skillDirs(generated), manualSkills: generatedNames };

  lines.push("読み込みの設定:");
  // OMP がいま global の設定として読むファイル
  const settingsPath = globalConfigPath(agentDir);
  if (settingsPath === yamlConfigPath(agentDir)) lines.push(`  OMP の設定 ${settingsPath}: config.yml が無いので、OMP はこのファイルを読みます`);
  let settings: OmpConfig | undefined;
  let gaps: string[] | undefined;
  // skills.manualSkills の、裸の名前 tdd に合うパターン（以前に pstack の tdd のために登録した tdd など）
  let hidingTdd: string[] = [];
  try {
    settings = readConfig(settingsPath);
    gaps = loadingGaps(settings, loading, ctx.home);
    hidingTdd = (stringList(settings, "skills.manualSkills") ?? []).filter((pattern) => new Bun.Glob(pattern).match("tdd"));
  } catch (e) {
    gaps = undefined;
    lines.push(`  OMP の設定 ${settingsPath}: 読めません（${(e as Error).message}）`);
  }
  const howTo =
    "一度だけ、次の3つを手で登録してください。既にある値は残し、skills.customDirectories の2つは先頭に置きます（生成したスキルと同じ名前の利用者のスキルより、生成したスキルを優先するため）。status は設定を書き換えません" +
    (manifest === undefined ? `（生成物がまだ無いので、skills.manualSkills の生成したスキルの名前は ${SYNC} の後に出ます）` : "");
  if (gaps === undefined) {
    lines.push(`  → OMP の設定を読めないので、揃っているかを確かめられません。${howTo}`, ...registration(loading));
  } else if (gaps.length > 0) {
    lines.push(`  OMP の設定 ${settingsPath}: 読み込みの設定が欠けています（${gaps.join("、")}）`, `  → ${howTo}`, ...registration(loading));
  } else {
    lines.push(
      `  OMP の設定 ${settingsPath}: 3つの読み込みの設定が揃っています（extensions に ${ctx.packageDir}、skills.customDirectories に ` +
        `${loading.customDirectories.join(", ")}、skills.manualSkills に ${loading.manualSkills.length} 個のスキル）`,
      manifest === undefined
        ? `  → 読み込みの設定は揃っていますが、生成物が無いので、${SYNC} するまで pstack の生成したスキルは読み込まれません`
        : "  → 揃っています。通常の omp の新しく始めるセッションが pstack の生成したスキルと poteto-agent を読み込みます",
    );
  }

  // 通常の omp のセッションが実行したディレクトリで読むスキル（生成先と OMP 向けのディレクトリの項目も数えたものと、それらを除いたもの）。
  // OMP が読むファイルを読めないか値の形が正しくなければ、OMP の既定の設定で集め（読めないことは上の「OMP の設定」の行で報告している）、
  // tdd の行にそのことを添える
  let normal: OmpSkills;
  let user: OmpSkills;
  let assumed = "";
  try {
    if (settings === undefined || gaps === undefined) throw new Error("OMP の設定を読めません");
    normal = normalOmpSkills(agentDir, ctx.home, settings, [], cwd);
    user = normalOmpSkills(agentDir, ctx.home, settings, [generated, ctx.packageDir], cwd);
  } catch {
    normal = normalOmpSkills(agentDir, ctx.home, { path: settingsPath, data: {} }, [], cwd);
    user = normal;
    assumed = "（OMP の設定を読めないので、OMP の既定の設定で選びました）";
  }
  lines.push("どの tdd が使われるか:");
  const describe = (skill: { path: string; project: boolean }, name: string) => `${skill.project ? "プロジェクトの置き場" : "利用者の置き場"}の ${name}（${skill.path}）`;
  // 中を調べない読み込み元が、選んだものより先に name を取りうるなら、そのことを添える
  const caveat = (picked: { unexamined: string[] }, name: string) =>
    (picked.unexamined.length === 0 ? "" : `。ただし、OMP は ${picked.unexamined.join("、")} からもスキルを読み、その中は調べていないので、そこに ${name} があればそちらが使われます`) +
    assumed;
  // 通常の omp で裸の名前 tdd を取るもの
  const bare = bareSkill(normal, "tdd");
  if (bare.skill !== undefined && within(bare.skill.path, generated)) {
    lines.push(`  通常の omp のセッション: pstack の tdd（${bare.skill.path}）が使われます（生成先のスキルの置き場が skills.customDirectories にあるため）${caveat(bare, "tdd")}`);
    const shadowed = bareSkill(user, "tdd").skill;
    if (shadowed !== undefined) lines.push(`    ${describe(shadowed, "tdd")}は、名前空間つきの <名前空間>/tdd の名前になります`);
  } else if (bare.skill !== undefined) {
    lines.push(`  通常の omp のセッション: ${describe(bare.skill, "tdd")}が使われます${caveat(bare, "tdd")}`);
    if (hidingTdd.length > 0) {
      lines.push(
        `    skills.manualSkills の ${hidingTdd.join(", ")} が tdd に合うので、この tdd はスキルの一覧から外れます（名前で呼べば使えます）。` +
          "以前に pstack の tdd のために登録した tdd なら、手で外してください",
      );
    }
  } else {
    lines.push(`  通常の omp のセッション: tdd は読み込まれません（${bare.reason ?? "通常の omp が読む置き場に tdd はありません"}）${caveat(bare, "tdd")}`);
  }
  // 改名した pstack の tdd を呼ぶ名前と、その名前を通常の omp で取るもの
  const renamed = manifest?.rename.find(({ from }) => from === PSTACK_TDD);
  if (renamed !== undefined) {
    const name = basename(renamed.to);
    const own = bareSkill(normal, name);
    if (own.skill !== undefined && within(own.skill.path, generated)) {
      lines.push(`  pstack の tdd: ${name} の名前で使えます（${own.skill.path}。skill://${name}・/skill:${name} で呼びます）${caveat(own, name)}`);
    } else if (own.skill !== undefined) {
      lines.push(`  pstack の tdd: ${name} の名前で生成していますが、通常の omp のセッションでは${describe(own.skill, name)}が使われます${caveat(own, name)}`);
    } else {
      lines.push(`  pstack の tdd: ${name} の名前で生成していますが、通常の omp は読み込みません（${own.reason ?? `通常の omp が読む置き場に ${name} はありません`}）${caveat(own, name)}`);
    }
  }
  // 利用者の置き場の読めないファイル（生成先と OMP 向けのディレクトリの中は除く）。プロジェクトの置き場の読めないファイルは下のプロジェクトの節で出す
  for (const { path } of user.unreadable.filter((u) => !u.project)) lines.push(`  利用者の置き場の ${path} は読めないので、名前（tdd か）を確かめられません`);

  showTaskSettings(lines, settingsPath, settings);
  showProjectRoutes(lines, cwd, settings);

  // プロジェクトの根（git の作業ツリーの根。git の外なら実行したディレクトリ）と、そのエージェント定義と、通常の omp がプロジェクトの置き場として読むスキル
  const root = real(findRepoRoot(resolve(cwd)) ?? cwd);
  const agents = projectAgents(cwd);
  const project: Definition[] = [...agents.definitions, ...user.skills.filter((s) => s.project).map((s): Definition => ({ kind: "skill", name: s.name, path: s.path }))];
  const unreadable = [...agents.unreadable, ...user.unreadable.filter((u) => u.project).map((u) => u.path)];
  const agentNames = new Set(packageAgents(ctx.packageDir).definitions.map((d) => d.name));
  const generatedSet = new Set(generatedNames);
  const clashes = project.filter((d) => (d.kind === "agent" ? agentNames : generatedSet).has(d.name));
  lines.push(
    `プロジェクト（${root}）の置き場（エージェント定義は、実行したディレクトリから遡って最も近い .omp/agents。根の外やホームにあっても OMP が読む）にある、` +
      "今回の定義やスキルと同じ名前のもの（通常の omp で効く）:",
  );
  if (clashes.length === 0 && unreadable.length === 0) lines.push("  ありません");
  for (const d of clashes) lines.push(`  ${d.path}: ${explain(d)}`);
  for (const path of unreadable) lines.push(`  ${path}: 読めないので、今回の定義やスキルと同じ名前かを確かめられません`);
  return lines;
}

function displayRoleValue(value: unknown): string {
  // YAML anchors can make an invalid array or mapping refer to itself.
  return value !== null && typeof value === "object"
    ? inspect(value, { breakLength: Infinity, depth: 1 })
    : JSON.stringify(value);
}

function showProjectRoutes(lines: string[], cwd: string, settings: OmpConfig | undefined): void {
  const config = readProjectConfig(cwd);
  lines.push(`プロジェクトの pstack 設定: ${config.path ?? (config.problems.length === 0 ? "ありません" : "特定できません")}`);
  if (config.path !== null) {
    lines.push("  global の値の形のみを確認します（モデルの解決や対応する effort は確認しません）。");
    if (settings === undefined) lines.push("  OMP の global の設定を読めないため、キーの値を確かめられません。");
  }
  for (const problem of config.problems) lines.push(`  ${problem}`);
  if (config.path === null) return;

  const rawRoles = settings?.data.modelRoles;
  const modelRoles = isMapping(rawRoles) ? rawRoles : undefined;
  for (const [role, group] of config.roles) {
    for (const { number, keys } of group.lines) {
      lines.push(`  ${number}行目 ${role}: ${keys.join(", ")}`);
      if (settings === undefined) continue;
      for (const key of keys) {
        if (!key) continue;
        const { value, problem: keyProblem } = readConfiguredRoleValue(key, modelRoles);
        const problem = keyProblem ?? parseInterrogateRoleValue(value).problem;
        const display = value === undefined ? "未設定" : displayRoleValue(value);
        lines.push(`    modelRoles.${key}: ${display}${problem === undefined ? "" : `（${problem}）`}`);
      }
    }
    for (const problem of group.problems) lines.push(`  ${problem}`);
  }
}

function showTaskSettings(lines: string[], path: string, settings: OmpConfig | undefined): void {
  lines.push(`interrogate と task の設定（global: ${path}。--config などのオーバーレイは対象外）:`);
  if (settings === undefined) {
    lines.push("  設定ファイルを読めないため、値を確かめられません。");
    return;
  }

  lines.push("  専用ロールは値の形のみを確認します（モデルの解決や対応する effort は確認しません）。");
  for (const { key } of INTERROGATE_ROUTES) {
    const id = `modelRoles.${key}`;
    const value = valueAt(settings.data, id);
    const { problem } = parseInterrogateRoleValue(value);
    const display = value === undefined ? problem : `${displayRoleValue(value)}${problem === undefined ? "" : `（${problem}）`}`;
    lines.push(`  ${id}: ${display}`);
  }

  const id = "task.maxRecursionDepth";
  const configured = valueAt(settings.data, id) ?? undefined;
  const depth = configured ?? 1;
  if (typeof depth !== "number" || !Number.isInteger(depth)) {
    lines.push(`  ${id}: ${JSON.stringify(configured)}。整数で設定してください`);
    return;
  }
  const qualifier = configured === undefined ? "（未設定。OMP 19.4.1 の既定）" : depth === -1 ? "（無制限）" : "";
  const guidance = depth === 0
    ? "子を起動できません"
    : depth === 1
      ? "親から子までは起動できますが、子から孫は起動できません"
      : "子から孫も起動できます";
  lines.push(`  ${id}: ${depth}${qualifier}。${guidance}`);
}

// 設定の項目 entry（~ を含みうる）が dir と同じディレクトリか（別名を解いて比べる）
function sameDir(dir: string, entry: string, home: string): boolean {
  return real(expand(entry, home)) === real(dir);
}

// OMP が読む設定ファイルに欠けている読み込みの設定（揃っていれば空）。値の形が正しくなければ例外（呼び出し側が読めないと報告する）
function loadingGaps(settings: OmpConfig, loading: Loading, home: string): string[] {
  const extensions = stringList(settings, "extensions") ?? [];
  const custom = stringList(settings, "skills.customDirectories") ?? [];
  const manual = (stringList(settings, "skills.manualSkills") ?? []).map((pattern) => new Bun.Glob(pattern));
  const names = loading.manualSkills.filter((name) => !manual.some((glob) => glob.match(name)));
  return [
    ...loading.extensions.filter((dir) => !extensions.some((entry) => sameDir(dir, entry, home))).map((dir) => `extensions に ${dir} がありません`),
    ...loading.customDirectories.filter((dir) => !custom.some((entry) => sameDir(dir, entry, home))).map((dir) => `skills.customDirectories に ${dir} がありません`),
    ...(names.length === 0 ? [] : [`skills.manualSkills に ${names.join(", ")} がありません`]),
  ];
}

// 一度だけ登録する値の、そのまま貼れる YAML の行（字下げしない。マッピングの見出しの行末の空白を除く）
function registration(loading: Loading): string[] {
  const yaml = Bun.YAML.stringify({ extensions: loading.extensions, skills: { customDirectories: loading.customDirectories, manualSkills: loading.manualSkills } }, null, 2);
  return yaml.replace(/: +$/gm, ":").replace(/\n$/, "").split("\n");
}

function explain(d: Definition): string {
  if (d.kind === "agent") return `エージェント ${d.name}。プロジェクトの定義が優先されるので、このプロジェクトでは今回の定義が使われません`;
  return `スキル ${d.name}。生成したスキル（skills.customDirectories）が優先され、このスキルは <名前空間>/${d.name} の名前になります`;
}
