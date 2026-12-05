import type { FileSink } from "bun";
import { setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace, openDb } from "@nod/core";

// Bun 1.3.5 は bunfig.toml の [test] timeout を読まないため、ここで既定のタイムアウトを延ばす
setDefaultTimeout(30000);

const MAIN = join(import.meta.dir, "../src/main.ts");

// macOS の一時ディレクトリは /var が /private/var へのシンボリックリンクなので、実体のパスにそろえる
export function tempDir(prefix = "nod-cli-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function tempDb(): string {
  return join(tempDir("nod-db-"), "nod.db");
}

// 利用者の git の設定（署名、フック）に左右されないようにする
export function git(cwd: string, ...args: string[]): void {
  const p = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=nod",
      "-c",
      "user.email=nod@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${p.stderr.toString()}`);
}

export function makeRepo(name = "api-server"): string {
  const dir = join(tempDir(), name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  return dir;
}

export function addWorktree(repo: string, branch: string): string {
  const wt = join(tempDir("nod-wt-"), branch);
  git(repo, "worktree", "add", "-q", wt, "-b", branch);
  return realpathSync(wt);
}

// nod init は Task 10 で作るため、core で直接登録する
export function registerRepo(db: string, repo: string, key?: string): void {
  const d = openDb(db);
  initWorkspace(d, { path: repo, key });
  d.close();
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  json: any;
}

// 標準入力。省くと空（/dev/null）で、文字列・バイト列は渡して閉じる。{ open } はそのバイト列を書いたあと閉じずに開いたままにする
// （nod が終わりまで読もうとすると待ち続けるので、読まずに・読み切らずに終わることを確かめるのに使う。待ち続けたら 10 秒で止める）。
// { nonblocking } は O_NONBLOCK を付けたパイプにし、バイト列を 1 秒ずつ間を置いて書いてから閉じる（入力が途切れると読み取りが EAGAIN になる）。
// "tty" は擬似端末にする（script で起動するので、nod の標準エラーも stdout に入る）
export type NodStdin = string | Uint8Array | { open: Uint8Array } | { nonblocking: Uint8Array[] } | "tty";

// fd 0 に O_NONBLOCK を付けてから引数のコマンドを exec する前段（perl は macOS と Linux の両方に入っている）
const NONBLOCKING_STDIN = ["perl", "-MFcntl", "-e", "fcntl(STDIN, F_SETFL, fcntl(STDIN, F_GETFL, 0) | O_NONBLOCK) or die $!; exec @ARGV or die $!"];

// 擬似端末の中で動かす。script の引数は macOS（BSD）と Linux（util-linux）で違う。
// script 自身の標準入力は /dev/null にする（macOS の script は socket の標準入力では端末の設定を読めずに失敗する）。
// script は /dev/null の終わりを端末の EOF として送るので、nod が端末を読んでも待ち続けずに 0 バイトで終わる
export function inTerminal(argv: string[]): string[] {
  if (process.platform === "linux") return ["script", "-qec", argv.map((s) => `'${s.replaceAll("'", `'\\''`)}'`).join(" "), "/dev/null"];
  return ["script", "-q", "/dev/null", ...argv];
}

export async function runNod(
  args: string[],
  opts: { cwd: string; db: string; actor?: string; env?: Record<string, string>; stdin?: NodStdin },
): Promise<RunResult> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    OMPCODE: undefined,
    CLAUDECODE: undefined,
    CODEX_THREAD_ID: undefined,
    NOD_ACTOR: opts.actor,
    NOD_DB: opts.db,
    NOD_ORCA: "0",
    ...opts.env,
  };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const argv = ["bun", MAIN, ...args];
  const stdin = opts.stdin;
  const piped = typeof stdin === "object" && !(stdin instanceof Uint8Array) ? stdin : undefined;
  const nonblocking = piped !== undefined && "nonblocking" in piped;
  const writes = piped === undefined ? undefined : "open" in piped ? [piped.open] : piped.nonblocking;
  const proc = Bun.spawn(stdin === "tty" ? inTerminal(argv) : nonblocking ? [...NONBLOCKING_STDIN, ...argv] : argv, {
    cwd: opts.cwd,
    env,
    stdin: writes ? "pipe" : stdin === undefined || stdin === "tty" ? "ignore" : typeof stdin === "string" ? Buffer.from(stdin) : (stdin as Uint8Array),
    stdout: "pipe",
    stderr: "pipe",
    ...(writes || stdin === "tty" ? { timeout: 10_000 } : {}),
  });
  const sink = writes ? (proc.stdin as FileSink) : undefined;
  const feeding = (async () => {
    if (!sink || !writes) return;
    for (const [i, bytes] of writes.entries()) {
      if (i > 0) await Bun.sleep(1000);
      sink.write(bytes);
      sink.flush();
    }
    if (nonblocking) sink.end();
  })();
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
    feeding,
  ]);
  if (!nonblocking) sink?.end();
  let json: any;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = undefined;
  }
  return { stdout, stderr, exitCode, json };
}
