// 担当ごとの置き場（seats/<名前>/）と、親が指摘を再実行する置き場（rerun/）を作る。どちらも、専用の clone・データの置き場・ポート・環境のファイルを持つ。
// clone: 対象のリポジトリから head（とその祖先。merge-base を含む）だけを fetch した独立した clone。元の object DB を参照せず（alternates なし）、
//   remote・FETCH_HEAD を持たず、head に detach する（現行のレビューの限定 clone と同じ取り方。そのスクリプトは呼ばない）。
// 依存: head の根に bun の lockfile があれば、各 clone で lockfile どおりに、スクリプトを実行せず、bun の手元の cache だけから入れる
//   （bun install --frozen-lockfile --ignore-scripts --offline）。ネットワークに頼らないので、どの担当にも同じ依存が揃い、取得の失敗やレジストリの変化に
//   左右されない。cache に無ければ入れられないので、起動しない（--deps none で入れずに起動できる）。bun 以外の lockfile・lockfile が無いときは入れず、
//   担当の割り当てに理由を書く。
// verify スキル: head の .omp/skills・.agents/skills・.claude/skills にある verify-* のスキルを harness に写し（--verify-skill で渡せばそれを使う）、
//   担当に名指して読ませる。渡したスキルが head に無ければ、各 clone の .omp/skills/<名前> に置いて .git/info/exclude で git から外す。
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { git } from "../pstack-omp/context";
import { parseFrontmatter } from "../pstack-omp/frontmatter";
import { HARNESS, copy } from "./harness";
import { ReviewError, shellQuote } from "./places";
import type { Deps, Place, SeatRecord, Target, VerifySkill } from "./record";

// OMP のプロジェクトのスキルの置き場（対象のリポジトリの根から）
const SKILL_DIRS = [".omp/skills", ".agents/skills", ".claude/skills"];
// 予約されたポート（利用者の nod）
const RESERVED_PORTS = new Set([4700]);

function gitOr(what: string, cwd: string, ...args: string[]): string {
  const result = git(cwd, ...args);
  if (!result.ok) throw new ReviewError(`${what}: ${result.stderr || `git ${args.join(" ")} が失敗しました`}`);
  return result.stdout;
}

// head のツリーの path を dest に展開する
function extract(repo: string, head: string, path: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  const proc = Bun.spawnSync(["bash", "-c", 'set -o pipefail; git -C "$1" archive "$2" -- "$3" | tar -x -C "$4"', "bash", repo, head, path, dest], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new ReviewError(`${head}:${path} を展開できません: ${proc.stderr.toString().trim()}`);
}

function skillName(skillMd: string, fallback: string): string {
  const name = parseFrontmatter(readFileSync(skillMd, "utf8")).name;
  return typeof name === "string" && name.trim() !== "" ? name.trim() : fallback;
}

function rootEnv(name: string): string {
  return `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_ROOT`;
}

// verify スキルを決めて harness/verify-skills に写す。explicit は --verify-skill のディレクトリ
export function prepareVerifySkills(target: Target, harness: string, explicit: string[], scratch: string): VerifySkill[] {
  const out = join(harness, HARNESS.verifySkills);
  mkdirSync(out, { recursive: true });
  const skills: VerifySkill[] = [];
  for (const dir of explicit) {
    if (!existsSync(join(dir, "SKILL.md"))) throw new ReviewError(`--verify-skill ${dir} に SKILL.md がありません`);
    const name = skillName(join(dir, "SKILL.md"), basename(dir));
    if (skills.some((s) => s.name === name)) throw new ReviewError(`--verify-skill に同じ名前 ${name} のスキルが2つあります`);
    const path = `.omp/skills/${name}`;
    const tracked = gitOr("head のファイルを読めません", target.repo, "ls-tree", "-r", "--name-only", target.head, "--", path);
    if (tracked !== "") {
      // head に同じ場所のスキルがあれば、渡したものと同じでなければならない（違えば clone の追跡しているファイルを書き換えることになる）
      const atHead = join(scratch, `head-${name}`);
      extract(target.repo, target.head, path, atHead);
      const same = Bun.spawnSync(["diff", "-r", "-q", join(atHead, path), dir], { stdout: "pipe", stderr: "pipe" }).exitCode === 0;
      if (!same) throw new ReviewError(`--verify-skill ${dir} と、head の ${path} が違います。head が持つスキルを差し替えると担当の clone の追跡するファイルが変わるので起動しません`);
    }
    copy(dir, join(out, name));
    skills.push({ name, source: dir, path, harness: join(out, name), rootEnv: rootEnv(name) });
  }
  for (const base of SKILL_DIRS) {
    const listed = git(target.repo, "ls-tree", "-d", "--name-only", target.head, "--", `${base}/`);
    if (!listed.ok || listed.stdout === "") continue;
    for (const path of listed.stdout.split("\n")) {
      if (!basename(path).startsWith("verify-")) continue;
      if (!git(target.repo, "cat-file", "-e", `${target.head}:${path}/SKILL.md`).ok) continue;
      const tree = join(scratch, `discovered-${skills.length}`);
      extract(target.repo, target.head, path, tree);
      const name = skillName(join(tree, path, "SKILL.md"), basename(path));
      if (skills.some((s) => s.name === name)) continue;
      copy(join(tree, path), join(out, name));
      skills.push({ name, source: "head", path, harness: join(out, name), rootEnv: rootEnv(name) });
    }
  }
  return skills;
}

// 対象のリポジトリから head だけを持つ独立した clone を作る
function makeClone(target: Target, dest: string, skills: VerifySkill[]): void {
  mkdirSync(dest, { recursive: true });
  gitOr("clone を作れません（git init）", dest, "init", "-q");
  gitOr(
    "clone に head を取得できません",
    dest,
    "-c",
    "gc.auto=0",
    "-c",
    "maintenance.auto=false",
    "fetch",
    "-q",
    "--no-tags",
    "--no-write-fetch-head",
    "--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack",
    target.repo,
    target.head,
  );
  gitOr("clone を head にできません", dest, "checkout", "-q", "--detach", target.head);
  for (const skill of skills.filter((s) => s.source !== "head")) {
    if (existsSync(join(dest, skill.path))) continue;
    cpSync(skill.harness, join(dest, skill.path), { recursive: true });
    appendFileSync(join(dest, ".git/info/exclude"), `/${skill.path}/\n`);
  }
}

// head の根の lockfile から依存の入れ方を決める
export function planDeps(target: Target, mode: "auto" | "none"): Deps {
  const deps: Deps = { prepared: false, lockfile: null, command: null, reason: null, logs: [] };
  if (mode === "none") return { ...deps, reason: "the launcher was started with --deps none" };
  const root = gitOr("head の根を読めません", target.repo, "ls-tree", "--name-only", target.head).split("\n");
  const bun = ["bun.lock", "bun.lockb"].find((name) => root.includes(name));
  const others = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock"].filter((name) => root.includes(name));
  if (bun === undefined) {
    return { ...deps, reason: others.length > 0 ? `the lockfile is not bun's (${others.join(", ")}), so the launcher did not install dependencies` : "the head has no lockfile at its root" };
  }
  return { ...deps, lockfile: bun, command: "bun install --frozen-lockfile --ignore-scripts --offline" };
}

function installDeps(deps: Deps, place: Place): void {
  if (deps.command === null) return;
  const log = join(place.dir, "deps.log");
  const proc = Bun.spawnSync([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts", "--offline"], { cwd: place.repo, stdout: "pipe", stderr: "pipe" });
  writeFileSync(log, `$ ${deps.command}\n${proc.stdout.toString()}${proc.stderr.toString()}exit ${proc.exitCode}\n`);
  deps.logs.push(log);
  if (proc.exitCode !== 0) {
    throw new ReviewError(`依存を入れられません（${place.repo} で bun install --frozen-lockfile --ignore-scripts --offline が ${proc.exitCode} で終了。ログ ${log}）。bun の cache に無い依存があるか、lockfile が壊れています。依存なしで動かすなら --deps none を付けます`);
  }
}

// OS が選んだ空きポート（127.0.0.1）を、重ならず予約されたものでないように count 個とる
export function freePorts(count: number): number[] {
  const ports: number[] = [];
  while (ports.length < count) {
    const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = listener.port;
    listener.stop(true);
    if (!RESERVED_PORTS.has(port) && !ports.includes(port)) ports.push(port);
  }
  return ports;
}

function envFile(name: string, runId: string, place: Place, skills: VerifySkill[]): string {
  return [
    `# Seat environment for interrogate review ${runId}: ${name}. Source it before each command: . ${place.env}`,
    `export INTERROGATE_SEAT=${shellQuote(name)}`,
    `export SEAT_REPO=${shellQuote(place.repo)}`,
    `export SEAT_DATA=${shellQuote(place.data)}`,
    `export SEAT_PORT=${place.port}`,
    `export PORT=${place.port}`,
    `export TMPDIR=${shellQuote(join(place.data, "tmp"))}`,
    ...skills.map((skill) => `export ${skill.rootEnv}=${shellQuote(join(place.data, skill.name))}`),
    "",
  ].join("\n");
}

// 置き場（clone・データの置き場・環境のファイル）を作る
export function makePlace(dir: string, name: string, runId: string, port: number, target: Target, skills: VerifySkill[], deps: Deps): Place {
  const place: Place = { dir, repo: join(dir, "repo"), data: join(dir, "data"), port, env: join(dir, "env.sh") };
  makeClone(target, place.repo, skills);
  mkdirSync(join(place.data, "tmp"), { recursive: true });
  writeFileSync(place.env, envFile(name, runId, place, skills));
  installDeps(deps, place);
  return place;
}

function verifyText(place: Place, skills: VerifySkill[]): string {
  if (skills.length === 0) {
    return "None. The target repository has no verification skill: start the app and run its tests the way the repository documents, inside your clone.";
  }
  return skills
    .map(
      (skill) =>
        `Read \`skill://${skill.name}\` before you start the app, the CLI, or the tests, and follow it wherever it does not conflict with the forbidden operations below. ` +
        `Its files, including its helper scripts, are in your clone at \`${join(place.repo, skill.path)}\`; run them from the clone's root. ` +
        `\`$${skill.rootEnv}\` points its run root at \`${join(place.data, skill.name)}\`.`,
    )
    .join("\n\n");
}

function depsText(deps: Deps): string {
  return deps.prepared
    ? `installed in your clone from the head's ${deps.lockfile} before the run (\`${deps.command}\`). Do not reinstall them unless a check needs it.`
    : `not installed by the launcher: ${deps.reason}. If a check needs them, install them inside your clone from the lockfile, and give the command in your report.`;
}

// 担当の割り当て（harness の omp/review/seat.md の雛形に、担当の置き場を入れたもの）
function renderAssignment(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    const value = values[key];
    if (value === undefined) throw new ReviewError(`担当の割り当ての雛形に、埋められない項目 ${match} があります`);
    return value;
  });
}

export function seatRecord(
  name: string,
  agent: { name: string; model: string; effort: string },
  place: Place,
  template: string,
  values: { runId: string; target: Target; skills: VerifySkill[]; deps: Deps },
): SeatRecord {
  const assignment = join(place.dir, "assignment.md");
  writeFileSync(
    assignment,
    renderAssignment(template, {
      seat: name,
      runId: values.runId,
      repo: place.repo,
      head: values.target.head,
      mergeBase: values.target.mergeBase,
      env: place.env,
      data: place.data,
      port: String(place.port),
      deps: depsText(values.deps),
      verify: verifyText(place, values.skills),
    }),
  );
  return { name, agent: agent.name, model: agent.model, effort: agent.effort, ...place, assignment };
}

// 一時の作業場所（verify スキルの展開）を作り、終わったら消す
export function withScratch<T>(parent: string, work: (dir: string) => T): T {
  const dir = mkdtempSync(join(parent, ".scratch-"));
  try {
    return work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
