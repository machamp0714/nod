// レビューの launcher（scripts/interrogate-review/cli.ts）のテストの共通の部品。
// 一時ディレクトリに、対象の git リポジトリ（main と、変更を1つ入れた feature）、nod のデータ置き場の生成済みの pstack のスキル（manifest と固定の記録）、
// 実行ごとの置き場の根、利用者のホーム、omp の偽物（fake-omp.ts）、gh の偽物、nod の偽物（fake-nod.ts）を作り、環境変数で launcher に渡す。
// ネットワークとモデルの呼び出しはしない。harness は書き込み不可になるので、テストのファイルごとに afterAll(releaseSandboxes) で書き込みを戻し、
// tmpdir-preload が一時ディレクトリを丸ごと消せるようにする。
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readRecord, type RunRecord } from "../../scripts/interrogate-review/record";
import type { FakeNodCall, FakeNodDocument, FakeNodState } from "./fake-nod";
import type { Scenario } from "./fixture";

const FAKE_OMP = join(import.meta.dir, "fake-omp.ts");
const FAKE_NOD = join(import.meta.dir, "fake-nod.ts");
export const REPO = join(import.meta.dir, "../..");

export interface Run {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Pin {
  repository: string;
  commit: string;
  pstackVersion: string;
  ompVersion: string;
}

export interface OmpRecord {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  cwdEntries: string[];
}

const roots: string[] = [];
// 書き込み不可にしたディレクトリに書き込みを戻す
function writable(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return;
  chmodSync(path, stat.isDirectory() ? 0o755 : 0o644);
  if (stat.isDirectory()) for (const name of readdirSync(path)) writable(join(path, name));
}

// これまでに作った sandbox に書き込みを戻す（テストのファイルごとに afterAll で呼ぶ）
export function releaseSandboxes(): void {
  for (const root of roots.splice(0)) if (existsSync(root)) writable(root);
}

// 利用者の git の設定（global・system）に左右されないようにする
function gitEnv(root: string): Record<string, string> {
  const globalConfig = join(root, "gitconfig");
  if (!existsSync(globalConfig)) writeFileSync(globalConfig, "");
  return {
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
}

export function sha256(data: string | Buffer): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

export function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export interface Sandbox {
  root: string;
  // 対象のリポジトリ（HEAD は feature）
  repo: string;
  dataDir: string;
  generated: string;
  pinPath: string;
  pin: Pin;
  runRoot: string;
  home: string;
  // 偽の omp が受け取ったものを書くファイル
  recordPath: string;
  base: string;
  head: string;
  git(cwd: string, ...args: string[]): string;
  // 対象のリポジトリの feature にファイルを足してコミットし、head を進める
  commit(files: Record<string, string>, message?: string): string;
  // 偽の gh の応答（引数を空白で繋いだもの → 標準出力）。登録の無い引数なら 1 で終わる
  gh(responses: Record<string, string>): void;
  // 偽の nod の読み取りの応答（引数を空白で繋いだもの → 標準出力）と、前からある Document（本文はタイトルの見出しの後）。書き込みは偽物が真似る
  // （fake-nod.ts）。前からある Document を、id（100 から）とファイルの場所を付けて返す
  nod(responses: Record<string, string | null>, documents?: { title: string; kind?: string; issues: string[]; body: string }[]): FakeNodDocument[];
  // 偽の nod が受けた呼び出し（順に）と、偽の nod の Document
  nodCalls(): FakeNodCall[];
  nodDocuments(): FakeNodDocument[];
  start(args?: string[], options?: { scenario?: Scenario; env?: Record<string, string | undefined>; cwd?: string }): Promise<Run>;
  // resume <前の実行の置き場> [引数]（前の実行を再開する）
  resume(runDir: string, args?: string[], options?: { scenario?: Scenario; env?: Record<string, string | undefined> }): Promise<Run>;
  checkSeats(runDir: string): Promise<Run>;
  // 評価の道具（evaluate.ts）を、start と同じ環境変数で起動する（run は start を起動するので、偽の omp に scenario を渡す）
  evaluate(args: string[], options?: { scenario?: Scenario; env?: Record<string, string | undefined> }): Promise<Run>;
  // 実行ごとの置き場（根の下のディレクトリ）
  runDirs(): string[];
  record(): OmpRecord | undefined;
  // copyRepo のときの nod のリポジトリの写し（scripts/ と omp/。launcher はこの写しの omp/review・omp/content を harness に写す）
  nodRepo: string;
}

// copyRepo: launcher を nod のリポジトリの写しから起動する（版管理の雛形や拡張を壊して起動しないことを確かめるため）
export function sandbox({ copyRepo = false, launcherPrefix = [] }: { copyRepo?: boolean; launcherPrefix?: string[] } = {}): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "nod-interrogate-review-")));
  roots.push(root);
  const nodRepo = copyRepo ? join(root, "nod") : REPO;
  if (copyRepo) for (const dir of ["scripts", "omp"]) cpSync(join(REPO, dir), join(nodRepo, dir), { recursive: true });
  const cli = join(nodRepo, "scripts/interrogate-review/cli.ts");
  const repo = join(root, "target");
  const dataDir = join(root, "data");
  const generated = join(dataDir, "pstack-omp", "generated");
  const pinPath = join(root, "pin.json");
  const runRoot = join(root, "runs");
  const home = join(root, "home");
  const bin = join(root, "bin");
  const recordPath = join(root, "omp-record.json");
  mkdirSync(home);
  mkdirSync(bin);
  const git = (cwd: string, ...args: string[]): string => {
    const proc = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, ...gitEnv(root) }, stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString()}`);
    return proc.stdout.toString().trim();
  };

  // 対象のリポジトリ: main に add、feature に average（空の配列で NaN になる不具合を含む）
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  put(join(repo, "math.js"), "export function add(a, b) {\n  return a + b;\n}\n");
  put(join(repo, "README.md"), "# target\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "add");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "-b", "feature");
  put(join(repo, "math.js"), "export function add(a, b) {\n  return a + b;\n}\n\nexport function average(xs) {\n  return xs.reduce(add, 0) / xs.length;\n}\n");
  git(repo, "commit", "-q", "-am", "Add average(xs); an empty list returns 0");
  let head = git(repo, "rev-parse", "HEAD");

  // 生成済みの pstack のスキルと、それと一致する固定の記録
  const pin: Pin = { repository: "https://example.invalid/plugins.git", commit: "a".repeat(40), pstackVersion: "0.15.46", ompVersion: "19.2.1" };
  writeFileSync(pinPath, `${JSON.stringify(pin, null, 2)}\n`);
  put(join(generated, "pstack/skills/interrogate/SKILL.md"), "---\nname: interrogate\ndescription: test\n---\n\n# Interrogate\n");
  put(join(generated, "pstack/skills/arena/SKILL.md"), "---\nname: arena\ndescription: test\n---\n\n# Arena\n");
  put(join(generated, "cursor-team-kit/skills/deslop/SKILL.md"), "---\nname: deslop\ndescription: test\n---\n\n# Deslop\n");
  writeFileSync(
    join(generated, "manifest.json"),
    `${JSON.stringify({ pin, skills: { pstack: ["arena", "interrogate"], "cursor-team-kit": ["deslop"] }, rename: [] }, null, 2)}\n`,
  );

  const ompBin = join(bin, "omp");
  writeFileSync(ompBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_OMP}" "$@"\n`);
  chmodSync(ompBin, 0o755);
  // 偽の gh: 応答の表（JSON）を引いて標準出力に出す
  const responder = (name: string, responses: Record<string, string>): string => {
    const table = join(root, `${name}-responses.json`);
    writeFileSync(table, JSON.stringify(responses));
    const script = join(bin, `${name}.ts`);
    writeFileSync(
      script,
      `const table = JSON.parse(await Bun.file(${JSON.stringify(table)}).text());\n` +
        `const key = process.argv.slice(2).join(" ");\n` +
        `if (!(key in table)) { console.error("unexpected: " + key); process.exit(1); }\n` +
        `process.stdout.write(table[key]);\n`,
    );
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(path, 0o755);
    return path;
  };
  let ghBin = join(bin, "gh-missing");
  // 偽の nod: 状態のファイル（応答・Document・採番）を持ち、呼び出しを nod-calls.jsonl に残す
  const nodDir = join(root, "nod");
  const nodStatePath = join(nodDir, "state.json");
  const nodDocsDir = join(nodDir, "documents");
  mkdirSync(nodDocsDir, { recursive: true });
  const setNod = (responses: Record<string, string | null>, documents: { title: string; kind?: string; issues: string[]; body: string }[]): FakeNodDocument[] => {
    const seeded = documents.map((d, i) => {
      const path = join(nodDocsDir, `seeded-${i}.md`);
      writeFileSync(path, `# ${d.title}\n${d.body}`);
      return { id: 100 + i, title: d.title, kind: d.kind ?? "doc", path, issues: d.issues };
    });
    const state: FakeNodState = { responses, docsDir: nodDocsDir, documents: seeded, nextDocument: 200, nextIssue: 1, nextLog: 1 };
    writeFileSync(nodStatePath, JSON.stringify(state));
    return seeded;
  };
  setNod({}, []);
  const nodBin = join(bin, "nod");
  writeFileSync(nodBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_NOD}" "${nodStatePath}" "$@"\n`);
  chmodSync(nodBin, 0o755);

  const spawn = async (argv: string[], cwd: string, extra: Record<string, string | undefined>): Promise<Run> => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      ...gitEnv(root),
      HOME: home,
      NOD_DATA_DIR: dataDir,
      NOD_PSTACK_OMP_PIN: pinPath,
      NOD_INTERROGATE_REVIEW_ROOT: runRoot,
      NOD_INTERROGATE_REVIEW_OMP_BIN: ompBin,
      NOD_INTERROGATE_REVIEW_GH_BIN: ghBin,
      NOD_INTERROGATE_REVIEW_NOD_BIN: nodBin,
      FAKE_OMP_RECORD: recordPath,
    };
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    const proc = Bun.spawn(argv, { cwd, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { exitCode, stdout, stderr };
  };

  return {
    root,
    nodRepo,
    repo,
    dataDir,
    generated,
    pinPath,
    pin,
    runRoot,
    home,
    recordPath,
    base,
    get head() {
      return head;
    },
    git,
    commit(files, message = "change") {
      for (const [path, text] of Object.entries(files)) put(join(repo, path), text);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", message);
      head = git(repo, "rev-parse", "HEAD");
      return head;
    },
    gh(responses) {
      ghBin = responder("gh", responses);
    },
    nod(responses, documents = []) {
      return setNod(responses, documents);
    },
    nodCalls() {
      const path = join(nodDir, "nod-calls.jsonl");
      return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeNodCall) : [];
    },
    nodDocuments() {
      return (JSON.parse(readFileSync(nodStatePath, "utf8")) as FakeNodState).documents;
    },
    start(args = [], { scenario, env = {}, cwd = repo } = {}) {
      return spawn([...launcherPrefix, process.execPath, cli, "start", ...args], cwd, { ...(scenario ? { FAKE_OMP_SCENARIO: JSON.stringify(scenario) } : {}), ...env });
    },
    resume(runDir, args = [], { scenario, env = {} } = {}) {
      return spawn([process.execPath, cli, "resume", runDir, ...args], repo, { ...(scenario ? { FAKE_OMP_SCENARIO: JSON.stringify(scenario) } : {}), ...env });
    },
    checkSeats(runDir) {
      return spawn([process.execPath, cli, "check-seats", runDir], root, {});
    },
    evaluate(args, { scenario, env = {} } = {}) {
      return spawn([process.execPath, join(nodRepo, "scripts/interrogate-review/evaluate.ts"), ...args], root, { ...(scenario ? { FAKE_OMP_SCENARIO: JSON.stringify(scenario) } : {}), ...env });
    },
    runDirs() {
      return existsSync(runRoot) ? readdirSync(runRoot).map((name) => join(runRoot, name)) : [];
    },
    record() {
      return existsSync(recordPath) ? (JSON.parse(readFileSync(recordPath, "utf8")) as OmpRecord) : undefined;
    },
  } as Sandbox;
}

// 実行の記録（run.json）
export function runJson(runDir: string): RunRecord {
  return readRecord(runDir);
}

export interface Overlay {
  extensions: string[];
  skills: { customDirectories: string[]; manualSkills: string[]; includeSkills: string[] };
  retry: { modelFallback: boolean };
  // 人が代わりのモデルで続けると選んだ回（agentModelOverrides）と、検査の実行の注入（start --fault。agentAccountPools など）だけ
  task?: { agentModelOverrides?: Record<string, string>; agentAccountPools?: Record<string, Record<string, string[]>> };
  tools: { approval: Record<string, string> };
  bash: { patterns: { match: string; approval: string }[] };
}

// 実行ごとのオーバーレイ（launcher が harness の中に書いた YAML。形を確かめるのはテストの expect）
export function overlay(runDir: string): Overlay {
  const parsed: unknown = Bun.YAML.parse(readFileSync(join(runDir, "harness/config.yml"), "utf8"));
  return parsed as Overlay;
}

// ディレクトリの下の全ファイルの相対パス（パスの順）
export function files(dir: string): string[] {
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
