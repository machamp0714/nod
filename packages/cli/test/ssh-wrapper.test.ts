import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { buildProgram } from "../src/main";
import { git, inTerminal, makeRepo, tempDir } from "./helpers";

// Studio から Air の nod を SSH で呼ぶラッパーの候補。
// 本物の ssh・rsync・Air の nod の代わりに偽物を PATH と HOME に置き、本番の DB やネットワークには触れない。
// 偽の ssh は受け取ったリモートのコマンドを手元の bash で実行し、偽の nod が受け取った引数・cwd・環境変数・標準入力を記録する。
const WRAPPER = join(import.meta.dir, "../../../scripts/nod-ssh-wrapper.sh");
const LOCALE = Bun.which("locale");
const LOCALES = LOCALE ? Bun.spawnSync([LOCALE, "-a"]).stdout.toString().split(/\s+/) : [];
const SJIS_LOCALE = LOCALES.find((locale) => /^ja_JP\.SJIS$/i.test(locale)) ?? "";
const UTF8_LOCALE = LOCALES.find((locale) => /\.utf-?8$/i.test(locale)) ?? "";

const FAKE_SSH = `#!/bin/bash
echo call >> "$HOME/ssh-calls"
printf '%s\\0' "$@" > "$HOME/ssh-argv"
exec /bin/bash -c "\${!#}"
`;

const FAKE_RSYNC = `#!/bin/bash
echo call >> "$HOME/rsync-calls"
exit 1
`;

const FAKE_NOD = `#!/bin/bash
# nod 本体のように、受け取った argv をロケールで再解釈しない
LC_ALL=C
out=$HOME/nod-call
mkdir -p "$out"
printf '%s\\0' "$@" > "$out/argv"
pwd -P > "$out/cwd"
for v in NOD_WORKTREE NOD_BRANCH NOD_ORCA NOD_ACTOR; do
  if [[ -n \${!v+x} ]]; then printf '%s' "\${!v}" > "$out/$v"; fi
done
cat > "$out/stdin"
`;

interface Sandbox {
  home: string;
  bin: string;
  docs: string;
}

function sandbox(): Sandbox {
  const home = tempDir("nod-ssh-home-");
  const bin = join(home, "fake-bin");
  mkdirSync(bin);
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(join(bin, "ssh"), FAKE_SSH, { mode: 0o755 });
  writeFileSync(join(bin, "rsync"), FAKE_RSYNC, { mode: 0o755 });
  writeFileSync(join(home, ".local", "bin", "nod"), FAKE_NOD, { mode: 0o755 });
  return { home, bin, docs: join(home, ".local", "share", "nod", "documents") };
}

function readIfExists(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

interface NodCall {
  argv: string[];
  argvBytes: Buffer;
  cwd: string;
  worktree?: string;
  branch?: string;
  orca?: string;
  actor?: string;
  // 受け取った標準入力のバイト列
  stdin?: Buffer;
}

interface WrapperResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  sshCalls: number;
  sshArgv: string[];
  rsyncCalls: number;
  // Air の nod が呼ばれなければ null
  nod: NodCall | null;
}

// 標準入力。省くと空（/dev/null）で、文字列・バイト列は渡して閉じる。
// "tty" は擬似端末にする（script で起動するので、ラッパーの標準エラーも stdout に入る。script は /dev/null の終わりを端末の EOF として送る）
type WrapperStdin = string | Uint8Array | "tty";

async function runWrapper(
  sb: Sandbox,
  args: string[],
  opts: { cwd: string; stdin?: WrapperStdin; env?: Record<string, string> },
): Promise<WrapperResult> {
  return runInSandbox(sb, ["/bin/bash", WRAPPER, ...args], opts);
}

// 偽の ssh・Air の nod を置いた環境で argv を起動し、SSH と Air の nod の呼び出しを記録する
async function runInSandbox(
  sb: Sandbox,
  argv: string[],
  opts: { cwd: string; stdin?: WrapperStdin; env?: Record<string, string> },
): Promise<WrapperResult> {
  const out = join(sb.home, "nod-call");
  for (const record of ["ssh-calls", "ssh-argv", "rsync-calls", "nod-call"]) rmSync(join(sb.home, record), { recursive: true, force: true });
  // 呼び出し元の nod・git の設定を持ち込まない。HOME は偽の nod と Documents を置いた一時ディレクトリにする
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("NOD_") && !k.startsWith("GIT_") && !["CLAUDECODE", "OMPCODE", "CODEX_THREAD_ID"].includes(k)) env[k] = v;
  }
  Object.assign(env, { HOME: sb.home, PATH: `${sb.bin}:${process.env.PATH}` }, opts.env);
  const tty = opts.stdin === "tty";
  const proc = Bun.spawn(tty ? inTerminal(argv) : argv, {
    cwd: opts.cwd,
    env,
    stdin: opts.stdin === undefined || tty ? "ignore" : typeof opts.stdin === "string" ? Buffer.from(opts.stdin) : opts.stdin,
    stdout: "pipe",
    stderr: "pipe",
    // 端末の入力を待ち続けたら 10 秒で止める
    ...(tty ? { timeout: 10_000 } : {}),
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const argvPath = join(out, "argv");
  const nodArgv = existsSync(argvPath) ? readFileSync(argvPath) : undefined;
  return {
    exitCode,
    stdout,
    stderr,
    sshCalls: (readIfExists(join(sb.home, "ssh-calls")) ?? "").split("\n").filter(Boolean).length,
    sshArgv: (readIfExists(join(sb.home, "ssh-argv")) ?? "").split("\0").slice(0, -1),
    rsyncCalls: (readIfExists(join(sb.home, "rsync-calls")) ?? "").split("\n").filter(Boolean).length,
    nod:
      nodArgv === undefined
        ? null
        : {
            argv: nodArgv.toString("utf8").split("\0").slice(0, -1),
            argvBytes: nodArgv,
            cwd: (readIfExists(join(out, "cwd")) ?? "").trim(),
            worktree: readIfExists(join(out, "NOD_WORKTREE")),
            branch: readIfExists(join(out, "NOD_BRANCH")),
            orca: readIfExists(join(out, "NOD_ORCA")),
            actor: readIfExists(join(out, "NOD_ACTOR")),
            stdin: existsSync(join(out, "stdin")) ? readFileSync(join(out, "stdin")) : undefined,
          },
  };
}

// Air の nod へ引数を変えずに1回だけ SSH で渡し、ファイルを転送していない
function expectPassedThrough(r: WrapperResult, args: string[]): void {
  expect(r.stderr).toBe("");
  expect(r.exitCode).toBe(0);
  expect(r.sshCalls).toBe(1);
  expect(r.sshArgv.slice(0, 3)).toEqual(["-o", "BatchMode=yes", "air"]);
  expect(r.sshArgv).toHaveLength(4);
  expect(r.rsyncCalls).toBe(0);
  expect(r.nod?.argv).toEqual(args);
}

// SSH を呼ばずに止め、理由を出している
function expectRejected(r: WrapperResult): void {
  expect(r.exitCode).toBe(1);
  expect(r.sshCalls).toBe(0);
  expect(r.rsyncCalls).toBe(0);
  expect(r.nod).toBeNull();
  expect(r.stderr).toContain("エラー（LOCAL_PATH_REJECTED）");
}

// git リポジトリの外での従来の受け渡しだけを、検査を挟まず同じ /bin/bash と偽 ssh で実行する
const LEGACY_FORWARD = `envs="NOD_ORCA=0 NOD_WORKTREE='' NOD_BRANCH=''"
if [[ -n \${NOD_ACTOR:-} ]]; then envs+=" NOD_ACTOR=$(printf %q "$NOD_ACTOR")"; fi
cmd="cd $(printf %q "$HOME") && $envs exec ~/.local/bin/nod"
for a in "$@"; do cmd+=" $(printf %q "$a")"; done
exec ssh -o BatchMode=yes air "$cmd"
`;

function expectSjisRejected(r: WrapperResult, json: boolean): void {
  expect(r.exitCode).toBe(1);
  expect(r.sshCalls).toBe(0);
  expect(r.nod).toBeNull();
  if (json) {
    expect(r.stderr).toBe("");
    const { error } = JSON.parse(r.stdout);
    expect(error.code).toBe("INVALID_ARGS");
    expect(error.message).toContain("UTF-8");
  } else {
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("エラー（INVALID_ARGS）");
    expect(r.stderr).toContain("UTF-8");
  }
}

async function expectUnchangedSjisOrRejected(
  sb: Sandbox, args: string[], { json, actor }: { json: boolean; actor?: string },
): Promise<boolean> {
  const env = { LC_ALL: SJIS_LOCALE, ...(actor === undefined ? {} : { NOD_ACTOR: actor }) };
  const opts = { cwd: sb.home, env };
  const legacy = await runInSandbox(sb, ["/bin/bash", "-c", LEGACY_FORWARD, "--", ...args], opts);
  expect(legacy.exitCode).toBe(0);
  expect(legacy.sshCalls).toBe(1);
  if (!legacy.nod) throw new Error("従来のコマンドが偽の Air nod に届かなかった");
  const original = Buffer.from(`${args.join("\0")}\0`);
  const unchanged = legacy.nod.argvBytes.equals(original) && legacy.nod.actor === actor;
  const r = await runWrapper(sb, args, opts);
  if (unchanged) {
    expectPassedThrough(r, args);
    expect(r.sshArgv).toEqual(legacy.sshArgv);
    expect(r.nod?.argvBytes).toEqual(original);
    expect(r.nod?.actor).toBe(actor);
  } else {
    expectSjisRejected(r, json);
  }
  return unchanged;
}

// attach add を止めたときに案内する、標準入力で添付するコマンド
function alternativeCommand(message: string): string {
  const command = /代わりに: (.*) で内容を標準入力から渡して添付してください/.exec(message)?.[1];
  expect(command).toBeDefined();
  return command as string;
}

describe("実行元の受け渡し", () => {
  test("空白を含む worktree から呼ぶと、本体のリポジトリで worktree とブランチを渡し、Orca を止める", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const wt = join(tempDir("nod-wt-"), "my work tree");
    git(repo, "worktree", "add", "-q", "-b", "feat/space", wt);
    const args = ["issue", "start", "NOD-1", "--json"];

    const r = await runWrapper(sb, args, { cwd: wt });

    expectPassedThrough(r, args);
    expect(r.nod?.cwd).toBe(repo);
    expect(r.nod?.worktree).toBe(wt);
    expect(r.nod?.branch).toBe("feat/space");
    expect(r.nod?.orca).toBe("0");
    expect(r.nod?.actor).toBeUndefined();
  });

  test("detached HEAD の worktree では NOD_BRANCH を HEAD にする（nod はブランチなしとして記録する）", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const wt = join(tempDir("nod-wt-"), "detached");
    git(repo, "worktree", "add", "-q", "--detach", wt);

    const r = await runWrapper(sb, ["issue", "next"], { cwd: wt });

    expectPassedThrough(r, ["issue", "next"]);
    expect(r.nod?.cwd).toBe(repo);
    expect(r.nod?.worktree).toBe(wt);
    expect(r.nod?.branch).toBe("HEAD");
  });

  test("git リポジトリの外から呼ぶと、従来どおり Air のホームで実行し、実行元は空で渡す", async () => {
    const sb = sandbox();
    const outside = tempDir("nod-outside-");

    const r = await runWrapper(sb, ["workspace", "list"], { cwd: outside });

    expectPassedThrough(r, ["workspace", "list"]);
    expect(r.nod?.cwd).toBe(sb.home);
    expect(r.nod?.worktree).toBe("");
    expect(r.nod?.branch).toBe("");
    expect(r.nod?.orca).toBe("0");
  });

  const actorCases: { env: Record<string, string>; actor: string | undefined }[] = [
    { env: { NOD_ACTOR: "me", OMPCODE: "1", CLAUDECODE: "1", CODEX_THREAD_ID: "thread" }, actor: "me" },
    { env: { OMPCODE: "1", CLAUDECODE: "1", CODEX_THREAD_ID: "thread" }, actor: "omp" },
    { env: { CLAUDECODE: "1", CODEX_THREAD_ID: "thread" }, actor: "claude-code" },
    { env: { CODEX_THREAD_ID: "thread" }, actor: "codex" },
    { env: {}, actor: undefined },
  ];
  for (const { env, actor } of actorCases) test(`実行元の書き手を優先順で判定して渡す: ${actor ?? "未指定"}`, async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const r = await runWrapper(sb, ["issue", "list"], { cwd: repo, env });
    expectPassedThrough(r, ["issue", "list"]);
    expect(r.nod?.actor).toBe(actor);
  });
});

describe("ファイル入力でない値", () => {
  test("手元のファイルと同じ名前のタイトルや本文、PR 内のパス、作成先は書き換えずに渡す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    writeFileSync(join(repo, "notes.md"), "# 手元のメモ\n");
    const cases = [
      ["issue", "create", "notes.md", "-d", "notes.md"],
      ["issue", "log", "NOD-1", "notes.md"],
      ["issue", "pr-diff", "NOD-1", "--file", "notes.md"],
      ["issue", "pr-diff", "NOD-1", "--file=notes.md"],
      ["doc", "create", "notes.md", "--title", "notes.md"],
      ["issue", "doc", "add", "NOD-1", join(sb.docs, "specs", "a.md"), "--title", "notes.md"],
      ["stats", "--from", "2026-01-01"],
      ["-w", "NOD", "issue", "list"],
      ["--workspace", repo, "issue", "list"],
    ];
    for (const args of cases) {
      const r = await runWrapper(sb, args, { cwd: repo });
      expectPassedThrough(r, args);
      expect(r.nod?.cwd).toBe(repo);
    }
  });
});

describe("Air の Documents の絶対パス", () => {
  test("nod doc create が返す Documents ディレクトリの絶対パスは、手元に同名の写しがあっても転送せずそのまま渡す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const doc = join(sb.docs, "plans", "example.md");
    mkdirSync(join(sb.docs, "plans"), { recursive: true });
    writeFileSync(doc, "# Studio の写し\n");
    const cases = [
      ["issue", "doc", "add", "NOD-1", doc],
      ["project", "doc", "remove", "nod", doc],
      ["issue", "plan", "NOD-1", "--from", doc],
      ["issue", "plan", "NOD-1", `--from=${doc}`],
      ["template", "add", "bug", "--from", doc],
      ["workspace", "rules", "set", "--from", doc],
      ["issue", "publish", "NOD-1", "--body-file", doc],
      ["sprint", "create", "--input", doc],
    ];
    for (const args of cases) {
      const r = await runWrapper(sb, args, { cwd: repo });
      expectPassedThrough(r, args);
    }
  });
});

describe("手元のファイル入力の拒否", () => {
  test("相対パス・絶対パス・等号の形・-- の後ろのファイル入力は SSH を呼ばずに止め、代わりの方法を示す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    writeFileSync(join(repo, "notes.md"), "# 手元のメモ\n");
    const cases: { args: string[]; hint: string }[] = [
      { args: ["issue", "doc", "add", "NOD-1", "notes.md"], hint: "--body - --issue" },
      { args: ["issue", "doc", "add", "NOD-1", "missing.md"], hint: "--body - --issue" },
      { args: ["issue", "doc", "add", "NOD-1", join(repo, "notes.md")], hint: "--body - --issue" },
      { args: ["issue", "doc", "add", "--title", "t", "--", "NOD-1", "notes.md"], hint: "--body - --issue" },
      { args: ["project", "doc", "add", "nod", "notes.md"], hint: "--body - --project" },
      { args: ["issue", "doc", "remove", "NOD-1", "notes.md"], hint: "nod doc unlink" },
      { args: ["issue", "plan", "NOD-1", "--from=notes.md"], hint: "--body -" },
      { args: ["template", "add", "bug", "--from", join(repo, "notes.md")], hint: "--body -" },
      { args: ["workspace", "rules", "set", "--from=notes.md"], hint: "--text" },
      { args: ["issue", "attach", "add", "NOD-1", "--file", "shot.png"], hint: "--url" },
      { args: ["issue", "attach", "add", "NOD-1", "--file", "shot.png"], hint: "--file - --name='shot.png' < 'shot.png'" },
      { args: ["issue", "attach", "add", "NOD-1", `--file=${join(repo, "logs", "run.log")}`], hint: `--file - --name='run.log' < '${join(repo, "logs", "run.log")}'` },
      { args: ["issue", "publish", "NOD-1", "--body-file", "notes.md"], hint: "--body -" },
      { args: ["sprint", "create", "--input", "sprint.json"], hint: "--input -" },
      { args: ["ui", "--web-dir", "dist"], hint: "--web-dir を省いて" },
    ];
    for (const { args, hint } of cases) {
      const r = await runWrapper(sb, args, { cwd: repo });
      expectRejected(r);
      expect(r.stderr).toContain(hint);
    }
  });

  test("Documents ディレクトリの外へ抜けるパスや、名前が似た別のディレクトリは止める", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const cases = [
      join(sb.docs, "..", "nod.db"),
      `${sb.docs}/plans/../../attachments/x.md`,
      `${sb.docs}-evil/a.md`,
      `${sb.docs}/`,
      "~/.local/share/nod/documents/a.md",
    ];
    for (const path of cases) {
      const r = await runWrapper(sb, ["issue", "plan", "NOD-1", "--from", path], { cwd: repo });
      expectRejected(r);
    }
  });

  test("-w と workspace remove の相対パスは、Air で別の場所を基準に解決されるので止める", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const cases = [
      ["-w", "../other", "issue", "list"],
      ["-w./other", "issue", "list"],
      ["issue", "list", "--workspace=.", "--json"],
      ["-w", "packages/cli", "issue", "list"],
      ["workspace", "remove", "./api-server", "--yes"],
    ];
    for (const args of cases) {
      const r = await runWrapper(sb, args, { cwd: repo });
      expect(r.exitCode).toBe(1);
      expect(r.sshCalls).toBe(0);
      expect(r.nod).toBeNull();
    }
    const r = await runWrapper(sb, ["-w", "../other", "issue", "list"], { cwd: repo });
    expect(r.stderr).toContain("Workspace のキー");
  });

  test("--json を付けると、nod と同じ形の JSON で標準出力にエラーを返す", async () => {
    const sb = sandbox();
    const repo = makeRepo();

    const r = await runWrapper(sb, ["--json", "issue", "doc", "add", "NOD-1", 'say "hi".md'], { cwd: repo });

    expect(r.exitCode).toBe(1);
    expect(r.sshCalls).toBe(0);
    expect(r.stderr).toBe("");
    const body = JSON.parse(r.stdout);
    expect(body.error.code).toBe("LOCAL_PATH_REJECTED");
    expect(body.error.message).toContain('say "hi".md');
  });

  test.skipIf(!SJIS_LOCALE)("SJIS ロケールでも、相対 Workspace パスは元の値を含む JSON エラーになる", async () => {
    const sb = sandbox();
    const path = "./あ\\logs";
    const r = await runWrapper(sb, ["--json", "-w", path, "issue", "list"], {
      cwd: sb.home,
      env: { LC_ALL: SJIS_LOCALE },
    });

    expect(r.exitCode).toBe(1);
    expect(r.sshCalls).toBe(0);
    expect(r.stderr).toBe("");
    const { error } = JSON.parse(r.stdout);
    expect(error.code).toBe("LOCAL_PATH_REJECTED");
    expect(error.message).toContain(`'${path}'`);
  });

  test.skipIf(!SJIS_LOCALE)("SJIS の添付案内は ~ を展開せず、指定された相対パスを開く", async () => {
    const sb = sandbox();
    const cwd = makeRepo();
    const name = "receipt.txt";
    const path = `~/${name}`;
    mkdirSync(join(cwd, "~"));
    writeFileSync(join(cwd, path), "original\n");
    writeFileSync(join(sb.home, name), "another file\n");

    const env = { LC_ALL: SJIS_LOCALE, WRAPPER };
    const r = await runWrapper(sb, ["--json", "issue", "attach", "add", "NOD-42", `--file=${path}`], { cwd, env });
    expect(r.exitCode).toBe(1);
    expect(r.sshCalls).toBe(0);
    const command = alternativeCommand(JSON.parse(r.stdout).error.message).replace("<Issue の ID>", "NOD-42");
    const script = `nod() { /bin/bash "$WRAPPER" "$@"; }\n${command}\n`;
    const run = await runInSandbox(sb, ["/bin/bash", "-c", script], { cwd, env });
    expectPassedThrough(run, ["issue", "attach", "add", "NOD-42", "--file", "-", "--name=receipt.txt"]);
    expect(run.nod?.stdin?.toString()).toBe("original\n");
  });

  test.skipIf(!SJIS_LOCALE)("LANG が SJIS でも、添付案内で日本語のファイル名を変えずに送る", async () => {
    const sb = sandbox();
    const name = "控え";
    const content = "original receipt\n";
    writeFileSync(join(sb.home, name), content);
    const prefix = ["env", "-u", "LC_ALL", "-u", "LC_CTYPE", `LANG=${SJIS_LOCALE}`, "/bin/bash"];
    const opts = { cwd: sb.home, env: { WRAPPER } };
    const r = await runInSandbox(sb, [...prefix, WRAPPER, "issue", "attach", "add", "NOD-42", `--file=${name}`], opts);
    expectRejected(r);
    const command = alternativeCommand(r.stderr).replace("<Issue の ID>", "NOD-42");
    const script = `nod() { /bin/bash "$WRAPPER" "$@"; }\n${command}\n`;
    const run = await runInSandbox(sb, [...prefix, "-c", script], opts);
    expectPassedThrough(run, ["issue", "attach", "add", "NOD-42", "--file", "-", `--name=${name}`]);
    expect(run.nod?.stdin?.toString()).toBe(content);
  });

  for (const [label, locale] of [["SJIS", SJIS_LOCALE], ["UTF-8", UTF8_LOCALE]] as const) {
    test.skipIf(!locale)(`${label} で変化しない引数は従来と同じ SSH コマンドになる`, async () => {
      const sb = sandbox();
      const env = { LC_ALL: locale, NOD_ACTOR: "test" };
      const args = ["issue", "create", "--title", "plain title", "--json"];
      const r = await runWrapper(sb, args, { cwd: sb.home, env });
      expectPassedThrough(r, args);
      const quotedHome = Bun.spawnSync(["/bin/bash", "-c", 'printf %q "$1"', "--", sb.home], { env }).stdout.toString();
      expect(r.sshArgv).toEqual([
        "-o", "BatchMode=yes", "air",
        `cd ${quotedHome} && NOD_ORCA=0 NOD_WORKTREE='' NOD_BRANCH='' NOD_ACTOR=test exec ~/.local/bin/nod issue create --title plain\\ title --json`,
      ]);

      const japanese = ["issue", "create", "--title", "日本", "--json"];
      expectPassedThrough(await runWrapper(sb, japanese, { cwd: sb.home, env }), japanese);
    });
  }

  test.skipIf(!SJIS_LOCALE)("SJIS で結合・分割される引数を拒否し、変わらない引数は従来どおり渡す", async () => {
    const sb = sandbox();
    const diagnostic = Bun.spawnSync([
      "/bin/bash", "-c", 'printf "/bin/bash %s, charmap=" "$BASH_VERSION"; "$1" charmap', "--", LOCALE!,
    ], { env: { LC_ALL: SJIS_LOCALE } });
    expect(diagnostic.exitCode).toBe(0);
    const outcomes: string[] = [];
    for (const title of ["え", "予 メモ", "日本"]) {
      for (const json of [false, true]) {
        const args = [...(json ? ["--json"] : []), "issue", "create", "--title", title, "--description", "memo"];
        const unchanged = await expectUnchangedSjisOrRejected(sb, args, { json });
        outcomes.push(unchanged ? "unchanged" : "rejected");
      }
    }
    console.info(`SJIS SSH reference: ${diagnostic.stdout.toString().trim()}, LC_ALL=${SJIS_LOCALE}: ${outcomes.join(", ")}`);
  });

  test.skipIf(!SJIS_LOCALE)("同じ SJIS の Bash で末尾のタイトルをそのまま渡せない場合は拒否する", async () => {
    const sb = sandbox();
    for (const title of ["え", "確認"]) {
      await expectUnchangedSjisOrRejected(sb, ["--json", "issue", "create", "--title", title], { json: true });
    }
  });

  test.skipIf(!SJIS_LOCALE)("SJIS で安全に照合できない非 ASCII の値は SSH 前に拒否する", async () => {
    const sb = sandbox();
    for (const title of ["予定;メモ", "予定$(下書き)"]) {
      const r = await runWrapper(sb, ["--json", "issue", "create", "--title", title], {
        cwd: sb.home, env: { LC_ALL: SJIS_LOCALE },
      });
      expectSjisRejected(r, true);
    }
  });

  test.skipIf(!SJIS_LOCALE)("同じ SJIS の Bash で呼び出し元の情報をそのまま渡せない場合は拒否する", async () => {
    await expectUnchangedSjisOrRejected(sandbox(), ["issue", "list"], { json: false, actor: "テスト" });
  });

  test("attach add の代わりの方法は、' を含む名前やパスでも、そのまま貼ればそのファイルをその名前で標準入力に渡す bash のコマンドになる", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const cases = [
      { dir: "Sam's notes", name: "run.log" },
      { dir: "shots", name: "x'; touch INJECTED; '.png" },
    ];
    for (const { dir, name } of cases) {
      mkdirSync(join(repo, dir), { recursive: true });
      const content = `content of ${dir}/${name}\n`;
      writeFileSync(join(repo, dir, name), content);
      for (const json of [false, true]) {
        const r = await runWrapper(sb, ["issue", "attach", "add", "NOD-1", "--file", `${dir}/${name}`, ...(json ? ["--json"] : [])], { cwd: repo });
        expect(r.exitCode).toBe(1);
        expect(r.sshCalls).toBe(0);
        const message: string = json ? JSON.parse(r.stdout).error.message : r.stderr;
        const command = alternativeCommand(message);
        // 案内のコマンドを貼ったときと同じく bash に解釈させ、nod に渡る引数と標準入力を記録する
        const script = `nod() { printf '%s\\0' "$@" > "$OUT/argv"; cat > "$OUT/stdin"; }\n${command.replace("<Issue の ID>", "NOD-1")}\n`;
        const out = tempDir("nod-alt-");
        const p = Bun.spawnSync(["/bin/bash", "-c", script], { cwd: repo, env: { ...process.env, OUT: out }, stdout: "pipe", stderr: "pipe" });
        expect({ exitCode: p.exitCode, stderr: p.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
        expect(readFileSync(join(out, "argv"), "utf8").split("\0").slice(0, -1)).toEqual(["issue", "attach", "add", "NOD-1", "--file", "-", `--name=${name}`]);
        expect(readFileSync(join(out, "stdin"), "utf8")).toBe(content);
        expect(existsSync(join(repo, "INJECTED"))).toBe(false);
      }
    }
  });

  test("attach add の代わりの方法は、- で始まる名前でも、ラッパーでそのまま実行すれば止められずにその名前と内容が Air の nod へ渡る", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    for (const name of ["-weekly's.log", "-w.png", "--x.png", "-V.log", "-h.png", "-.png"]) {
      const content = `content of ${name}\n`;
      writeFileSync(join(repo, name), content);
      const r = await runWrapper(sb, ["issue", "attach", "add", "NOD-42", `--file=./${name}`], { cwd: repo });
      expectRejected(r);
      // 案内のコマンドを貼ったときと同じく bash に解釈させ、nod をこのラッパーにして実行する
      const command = alternativeCommand(r.stderr).replace("<Issue の ID>", "NOD-42");
      const script = `nod() { /bin/bash "$WRAPPER" "$@"; }\n${command}\n`;
      const run = await runInSandbox(sb, ["/bin/bash", "-c", script], { cwd: repo, env: { WRAPPER } });
      expectPassedThrough(run, ["issue", "attach", "add", "NOD-42", "--file", "-", `--name=${name}`]);
      expect(run.nod?.stdin?.toString()).toBe(content);
    }
  });

  for (const [label, locale] of [["SJIS", SJIS_LOCALE], ["UTF-8", UTF8_LOCALE]] as const) {
    test.skipIf(!locale)(`${label} ロケールで、テキストと JSON の添付案内から元のファイルを開ける`, async () => {
      const sb = sandbox();
      const dir = "あ\\tmp\t控え\x01\x7f";
      const path = `${dir}/receipt.txt`;
      const content = "original receipt\n";
      mkdirSync(join(sb.home, dir));
      writeFileSync(join(sb.home, path), content);
      const env = { LC_ALL: locale };

      for (const json of [false, true]) {
        const r = await runWrapper(sb, ["issue", "attach", "add", "NOD-42", `--file=${path}`, ...(json ? ["--json"] : [])], { cwd: sb.home, env });
        expect(r.sshCalls).toBe(0);
        expect(r.exitCode).toBe(1);
        const message: string = json ? JSON.parse(r.stdout).error.message : r.stderr;
        if (json) expect(r.stdout).toContain("あ\\\\tmp\\u0009控え\\u0001\\u007f/receipt.txt");
        expect(message).toContain(`'${path}'`);
        const command = alternativeCommand(message).replace("<Issue の ID>", "NOD-42");
        if (label === "UTF-8") expect(command).toContain("控え");
        const script = `nod() { /bin/bash "$WRAPPER" "$@"; }\n${command}\n`;
        const run = await runInSandbox(sb, ["/bin/bash", "-c", script], { cwd: sb.home, env: { ...env, WRAPPER } });
        expectPassedThrough(run, ["issue", "attach", "add", "NOD-42", "--file", "-", "--name=receipt.txt"]);
        expect(run.nod?.stdin?.toString()).toBe(content);
      }
    });
  }

  test("attach add の代わりの方法は、パスに制御文字があっても、--json の message を decode したものでも端末に出したものでも、そのファイルを開くコマンドになる", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const dirs = ["Sam's\fnotes", "line\nfeed\ttab\rcr\x7fdel\x1b[31mesc", "back\\slash'\x01x"];
    for (const dir of dirs) {
      mkdirSync(join(repo, dir));
      const path = `${dir}/receipt.txt`;
      const content = `content of ${JSON.stringify(path)}\n`;
      writeFileSync(join(repo, path), content);
      for (const json of [false, true]) {
        const r = await runWrapper(sb, ["issue", "attach", "add", "NOD-42", `--file=${path}`, ...(json ? ["--json"] : [])], { cwd: repo });
        expect(r.exitCode).toBe(1);
        expect(r.sshCalls).toBe(0);
        const message: string = json ? JSON.parse(r.stdout).error.message : r.stderr;
        // JSON の message は指定されたパスを失わずに返す
        if (json) expect(message).toContain(`'${path}'`);
        const command = alternativeCommand(message);
        // 端末に出しても表示を崩さないよう、案内のコマンドには制御文字をそのまま入れない
        expect(command).not.toMatch(/\p{Cc}/u);
        const script = `nod() { printf '%s\\0' "$@" > "$OUT/argv"; cat > "$OUT/stdin"; }\n${command.replace("<Issue の ID>", "NOD-42")}\n`;
        const out = tempDir("nod-alt-");
        const p = Bun.spawnSync(["/bin/bash", "-c", script], { cwd: repo, env: { ...process.env, OUT: out }, stdout: "pipe", stderr: "pipe" });
        expect({ exitCode: p.exitCode, stderr: p.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
        expect(readFileSync(join(out, "argv"), "utf8").split("\0").slice(0, -1)).toEqual(["issue", "attach", "add", "NOD-42", "--file", "-", "--name=receipt.txt"]);
        expect(readFileSync(join(out, "stdin"), "utf8")).toBe(content);
      }
    }
  });
});

describe("標準入力", () => {
  test("--input - と doc create --body - は標準入力ごと Air の nod へ渡す", async () => {
    const sb = sandbox();
    const repo = makeRepo();

    const input = '{"requestKey":"k1"}\n';
    const r1 = await runWrapper(sb, ["sprint", "create", "--input", "-"], { cwd: repo, stdin: input });
    expectPassedThrough(r1, ["sprint", "create", "--input", "-"]);
    expect(r1.nod?.stdin).toEqual(Buffer.from(input));

    const body = "本文の1行目\n2行目\n";
    const args = ["doc", "create", "specs/example.md", "--body", "-", "--issue", "NOD-1"];
    const r2 = await runWrapper(sb, args, { cwd: repo, stdin: body });
    expectPassedThrough(r2, args);
    expect(r2.nod?.stdin).toEqual(Buffer.from(body));
  });

  test("issue attach add の --file - と --file=- は、改行や NUL を含むバイト列を変えずに標準入力ごと Air の nod へ渡す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    // PNG の先頭（CR LF・0x1a・LF を含む）に NUL・LF・0xff を続けたもの
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x0a, 0xff, 0x00, 0x41, 0x0a]);
    const cases = [
      ["issue", "attach", "add", "NOD-1", "--file", "-", "--name", "shot.png"],
      ["--json", "issue", "attach", "add", "NOD-1", "--file=-", "--name", "画面 2.png", "--title", "修正後の画面"],
    ];
    for (const args of cases) {
      const r = await runWrapper(sb, args, { cwd: repo, stdin: bytes });
      expectPassedThrough(r, args);
      expect(r.nod?.stdin).toEqual(Buffer.from(bytes));
    }
  });

  test("issue attach add の --file - で標準入力が端末なら、入力を待たずに SSH を呼ばずに止め、リダイレクトを促す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const started = Date.now();

    const r = await runWrapper(sb, ["issue", "attach", "add", "NOD-1", "--file", "-", "--name", "a.png"], { cwd: repo, stdin: "tty" });

    expect(Date.now() - started).toBeLessThan(8000);
    expect(r.exitCode).toBe(1);
    expect(r.sshCalls).toBe(0);
    expect(r.nod).toBeNull();
    expect(r.stdout + r.stderr).toContain("エラー（INVALID_ARGS）: 標準入力が端末です");
    expect(r.stdout + r.stderr).toContain("< <手元のファイル>");

    const j = await runWrapper(sb, ["issue", "attach", "add", "NOD-1", "--file=-", "--name", "a.png", "--json"], { cwd: repo, stdin: "tty" });
    expect(j.exitCode).toBe(1);
    expect(j.sshCalls).toBe(0);
    // script は端末の EOF（^D）のエコーを先に出すことがあるので、JSON の始まりから読む
    const body = JSON.parse(j.stdout.slice(j.stdout.indexOf("{")));
    expect(body.error.code).toBe("INVALID_ARGS");
    expect(body.error.message).toContain("標準入力が端末です");
  });

  test("--file - 以外の標準入力の入力は、標準入力が端末でも止めずに渡す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const cases = [
      ["doc", "create", "specs/example.md", "--body", "-", "--issue", "NOD-1"],
      ["sprint", "create", "--input", "-"],
    ];
    for (const args of cases) {
      const r = await runWrapper(sb, args, { cwd: repo, stdin: "tty" });
      expect(r.exitCode).toBe(0);
      expect(r.sshCalls).toBe(1);
      expect(r.nod?.argv).toEqual(args);
    }
  });
});

// nod のコマンド定義からパスを受ける入力を集め、ラッパーがすべてを手元のパスとして止めることを確かめる。
// ファイルを読まない（Air で新しく作る・PR の中のパスを指す）ものだけを除く
const NOT_LOCAL_FILES: Record<string, true> = { "issue pr-diff --file": true, "doc create <path>": true };

interface PathInput {
  name: string;
  argv: string[];
}

function pathInputs(): PathInput[] {
  const found: PathInput[] = [];
  const walk = (cmd: Command, path: string[]) => {
    for (const sub of cmd.commands) walk(sub, [...path, sub.name()]);
    if (cmd.commands.length) return;
    const valueOf = (placeholder: string) => (placeholder === "keyOrPath" ? "../other" : "docs/local.md");
    const args = cmd.registeredArguments;
    args.forEach((arg, n) => {
      if (!["path", "keyOrPath"].includes(arg.name())) return;
      const argv = args.map((a, m) => (m === n ? valueOf(a.name()) : `X${m}`));
      found.push({ name: `${path.join(" ")} <${arg.name()}>`, argv: [...path, ...argv] });
    });
    for (const option of cmd.options) {
      const placeholder = /<(path|file|dir|keyOrPath)>/.exec(option.flags)?.[1];
      if (!placeholder || !option.long) continue;
      const argv = [...path, ...args.map((_, k) => `X${k}`), option.long, valueOf(placeholder)];
      found.push({ name: `${path.join(" ")} ${option.long}`, argv });
    }
  };
  walk(buildProgram(), []);
  return found;
}

describe("nod のコマンド定義との対応", () => {
  test("パスを受けるすべての入力で手元のパスを止め、ファイルを読まない入力だけは通す", async () => {
    const sb = sandbox();
    const repo = makeRepo();
    const inputs = pathInputs();
    expect(inputs.map((i) => i.name)).toEqual(
      expect.arrayContaining(["issue doc add <path>", "workspace remove <keyOrPath>", "sprint create --input", ...Object.keys(NOT_LOCAL_FILES)]),
    );
    for (const input of inputs) {
      const r = await runWrapper(sb, input.argv, { cwd: repo });
      if (NOT_LOCAL_FILES[input.name]) {
        expectPassedThrough(r, input.argv);
      } else {
        expect({ name: input.name, exitCode: r.exitCode, sshCalls: r.sshCalls }).toEqual({ name: input.name, exitCode: 1, sshCalls: 0 });
      }
    }
  });
});
