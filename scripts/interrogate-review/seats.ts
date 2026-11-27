// 担当ごとの置き場（seats/<名前>/）と、親が指摘を再実行する置き場（rerun/）を作る。どちらも、専用の clone・データの置き場・ポート・環境のファイルを持つ。
// clone: 対象のリポジトリから head（とその祖先。merge-base を含む）と、基点の版と前回レビューした版（取り出せれば）だけを fetch した独立した clone。
//   担当は基点・前回の版を取り出して、指摘が PR より前からあるか・前回の版でも失敗するかを実行で確かめる。元の object DB を参照せず（alternates なし）、
//   remote・FETCH_HEAD を持たず、head に detach する（現行のレビューの限定 clone と同じ取り方。そのスクリプトは呼ばない）。
// 依存: head の根に bun の lockfile があれば、各 clone で lockfile どおりに、スクリプトを実行せず、bun の手元の cache だけから入れる
//   （bun install --frozen-lockfile --ignore-scripts --offline）。ネットワークに頼らないので、どの担当にも同じ依存が揃い、取得の失敗やレジストリの変化に
//   左右されない。cache に無ければ入れられないので、起動しない（--deps none で入れずに起動できる）。bun 以外の lockfile・lockfile が無いときは入れず、
//   担当の割り当てに理由を書く。
// verify スキル: head の .omp/skills・.agents/skills・.claude/skills にある verify-* のスキルを harness に写し（--verify-skill で渡せばそれを使う）、
//   担当に名指して読ませる。渡したスキルが head に無ければ、各 clone の .omp/skills/<名前> に置いて .git/info/exclude で git から外す。
//   写したスキルの全ファイルの sha256 とスキルの版（一覧の sha256）を記録する（評価の実行は全事例で固定した版と同じことを確かめる）。渡したスキルの手順が
//   head のコードで使えなければ、対象のコードを置き換えず未確認に残すよう担当の割り当てに書く。
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { git } from "../pstack-omp/context";
import { HARNESS, copy, digest } from "./harness";
import { ReviewError, shellQuote } from "./places";
import type { Finding } from "./findings";
import type { Deps, Place, SeatRecord, Target, VerifySkill } from "./record";
import { checkVerifyTree, verifySkillName } from "./verify-input";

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

function rootEnv(name: string): string {
  return `${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_ROOT`;
}

// verify スキルを決めて harness/verify-skills に写す。explicit は --verify-skill のディレクトリ
export function prepareVerifySkills(target: Target, harness: string, explicit: string[], scratch: string): VerifySkill[] {
  const out = join(harness, HARNESS.verifySkills);
  mkdirSync(out, { recursive: true });
  const skills: VerifySkill[] = [];
  for (const dir of explicit) {
    const name = verifySkillName(dir, basename(dir));
    if (skills.some((s) => s.name === name)) throw new ReviewError(`--verify-skill に同じ名前 ${name} のスキルが2つあります`);
    const path = `.omp/skills/${name}`;
    const tracked = gitOr("head のファイルを読めません", target.repo, "ls-tree", "-r", "--name-only", target.head, "--", path);
    if (tracked !== "") {
      // head に同じ場所のスキルがあれば、渡したものと同じでなければならない（違えば clone の追跡しているファイルを書き換えることになる）
      const atHead = join(scratch, `head-${name}`);
      extract(target.repo, target.head, path, atHead);
      checkVerifyTree(join(atHead, path));
      const same = Bun.spawnSync(["diff", "-r", "-q", join(atHead, path), dir], { stdout: "pipe", stderr: "pipe" }).exitCode === 0;
      if (!same) throw new ReviewError(`--verify-skill ${dir} と、head の ${path} が違います。head が持つスキルを差し替えると担当の clone の追跡するファイルが変わるので起動しません`);
    }
    copy(dir, join(out, name));
    skills.push({ name, source: dir, path, harness: join(out, name), rootEnv: rootEnv(name), ...digest(join(out, name)) });
  }
  for (const base of SKILL_DIRS) {
    const listed = git(target.repo, "ls-tree", "-d", "--name-only", target.head, "--", `${base}/`);
    if (!listed.ok || listed.stdout === "") continue;
    for (const path of listed.stdout.split("\n")) {
      if (!basename(path).startsWith("verify-")) continue;
      if (!git(target.repo, "cat-file", "-e", `${target.head}:${path}/SKILL.md`).ok) continue;
      const tree = join(scratch, `discovered-${skills.length}`);
      extract(target.repo, target.head, path, tree);
      const name = verifySkillName(join(tree, path), basename(path));
      if (skills.some((s) => s.name === name)) continue;
      copy(join(tree, path), join(out, name));
      skills.push({ name, source: "head", path, harness: join(out, name), rootEnv: rootEnv(name), ...digest(join(out, name)) });
    }
  }
  return skills;
}

// 基点の版と前回レビューした版のうち、head の祖先かどうかに関わらず clone に含めるもの（対象のリポジトリで取り出せるもの）
function olderVersions(target: Target): string[] {
  const commits = [target.base, target.previous?.commit].filter((sha): sha is string => sha !== undefined && sha !== target.head);
  return [...new Set(commits)].filter((sha) => git(target.repo, "cat-file", "-e", `${sha}^{commit}`).ok);
}

// 対象のリポジトリから head と基点・前回の版だけを持つ独立した clone を作る
function makeClone(target: Target, dest: string, skills: VerifySkill[], runtimeCopies: string[]): void {
  mkdirSync(dest, { recursive: true });
  gitOr("clone を作れません（git init）", dest, "init", "-q");
  gitOr(
    "clone に head と基点・前回レビューした版を取得できません",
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
    ...olderVersions(target),
  );
  gitOr("clone を head にできません", dest, "checkout", "-q", "--detach", target.head);
  for (const skill of skills.filter((s) => s.source !== "head")) {
    const path = join(dest, skill.path);
    for (const relative of [".omp", ".omp/skills"]) {
      const parent = join(dest, relative);
      const entry = lstatSync(parent, { throwIfNoEntry: false });
      if (entry !== undefined && !entry.isDirectory()) {
        throw new ReviewError(`verify スキルのコピー先 ${parent} は通常のディレクトリではありません`);
      }
    }
    if (existsSync(path)) continue;
    cpSync(skill.harness, path, { recursive: true });
    runtimeCopies.push(path);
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
export function makePlace(dir: string, name: string, runId: string, port: number, target: Target, skills: VerifySkill[], deps: Deps, runtimeCopies: string[]): Place {
  const place: Place = { dir, repo: join(dir, "repo"), data: join(dir, "data"), port, env: join(dir, "env.sh") };
  makeClone(target, place.repo, skills, runtimeCopies);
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
        `\`$${skill.rootEnv}\` points its run root at \`${join(place.data, skill.name)}\`.` +
        (skill.source === "head"
          ? ""
          : " The launcher gave you this version of the skill; it is not taken from the head, so a step may need a script, a command, or a feature that the code at the head does not have. " +
            "Never replace or add code from another version to make such a step work: list the step under Unverified with what it needed."),
    )
    .join("\n\n");
}

function depsText(deps: Deps): string {
  return deps.prepared
    ? `installed in your clone from the head's ${deps.lockfile} before the run (\`${deps.command}\`). Do not reinstall them unless a check needs it.`
    : `not installed by the launcher: ${deps.reason}. If a check needs them, install them inside your clone from the lockfile, and give the command in your report.`;
}

function versionsText(target: Target): string {
  const previous = target.previous;
  const available = olderVersions(target);
  return [
    `the base \`${target.base}\` (\`${target.baseRef}\`)`,
    previous === null
      ? "no previous reviewed version (round 1)."
      : available.includes(previous.commit) || previous.commit === target.head
        ? `the previous reviewed version \`${previous.commit}\` (round ${previous.round}).`
        : `no previous reviewed version: \`${previous.commit}\` cannot be retrieved.`,
  ].join(", and ");
}

function scopeText(target: Target): string {
  return target.scope === "whole-pr"
    ? `the whole PR, \`${target.range}\`. Why the whole PR: ${target.scopeReasons.join("; ")}.`
    : `the changes since the previous reviewed version, \`${target.range}\` (the whole PR is \`${target.prRange}\`). You can run the whole tree: a failure these changes cause is a finding wherever it shows.`;
}

function knownText(known: Finding[]): string {
  if (known.length === 0) return "Known findings: none. No earlier review of this target has recorded findings.";
  return [
    "Known findings from earlier reviews. The status is the one recorded at the previous review; the parent tells you each one's status at this version after this file. Never report a failure with the same cause as a known finding as a new finding: name the known finding it matches instead.",
    "",
    ...known.flatMap((f) => [`- ${f.id} (${f.status}, ${f.section}): ${f.title}. Cause: ${f.cause}`, "", "  ```sh", ...f.command.split("\n").map((l) => `  ${l}`), "  ```", ""]),
  ].join("\n");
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
  values: { runId: string; target: Target; skills: VerifySkill[]; deps: Deps; known: Finding[] },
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
      versions: versionsText(values.target),
      scope: scopeText(values.target),
      known: knownText(values.known),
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
