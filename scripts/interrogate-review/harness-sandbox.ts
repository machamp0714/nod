// macOS Seatbelt: protect the runtime copies without restricting the review's working data or network.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ReviewError } from "./places";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

// Run only on a writable synthetic canary: a normal filesystem mode must not be the reason an operation fails.
const PROBE = String.raw`
const fs = require("node:fs");
const [file, output] = process.argv.slice(1);
function denied(name, act) {
  try { act(); }
  catch (err) { if (err.code === "EPERM") return; throw err; }
  throw new Error(name + " was not denied");
}
function denyChild(tool, args) {
  const result = Bun.spawnSync([tool, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (result.exitCode === 0 || !result.stderr.toString().includes("Operation not permitted")) {
    throw new Error(tool + " was not denied by the sandbox: " + result.stderr.toString().trim());
  }
}
if (fs.readFileSync(file, "utf8") !== "nod sandbox check") throw new Error("cannot read the protected canary");
denied("write", () => fs.writeFileSync(file, "changed"));
denied("unlink", () => fs.unlinkSync(file));
denied("rename", () => fs.renameSync(file, file + ".moved"));
denied("chmod", () => fs.chmodSync(file, 0o600));
denied("link", () => fs.linkSync(file, output + ".link"));
denyChild("/usr/bin/chflags", ["hidden", file]);
denyChild("/usr/bin/xattr", ["-w", "nod.sandbox-check", "test", file]);
fs.writeFileSync(output, "workspace writable");
`;

export function protectHarness(runDir: string, writableDir: string, trees: string[], files: string[]): string[] {
  if (process.platform !== "darwin") throw new ReviewError("harness の保護には macOS の sandbox-exec が必要です。レビューを起動しません");
  let scratch: string | undefined;
  try {
    scratch = mkdtempSync(join(runDir, ".harness-check-"));
    const probeDir = realpathSync(scratch);
    const canary = join(probeDir, "canary");
    const output = join(realpathSync(writableDir), ".harness-check");
    writeFileSync(canary, "nod sandbox check", { flag: "wx", mode: 0o644 });
    const protectedTrees = new Set([...trees.map((path) => realpathSync(path)), probeDir]);
    const literalPaths = new Set(files.map((path) => realpathSync(path)));
    // Protect the directory entries through which the copies are reached as well as their contents.
    for (const path of [...protectedTrees, ...literalPaths]) {
      for (let parent = dirname(path); parent !== dirname(parent); parent = dirname(parent)) literalPaths.add(parent);
    }
    const filters = [
      ...[...protectedTrees].map((path) => `(subpath ${JSON.stringify(path)})`),
      ...[...literalPaths].map((path) => `(literal ${JSON.stringify(path)})`),
    ];
    const profile = `(version 1)\n(allow default)\n(deny file-write* ${filters.join(" ")})`;
    const prefix = [SANDBOX_EXEC, "-p", profile];
    try {
      const result = Bun.spawnSync([...prefix, process.execPath, "-e", PROBE, canary, output], {
        cwd: writableDir, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 5000,
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || `終了コード ${result.exitCode}、シグナル ${result.signalCode ?? "なし"}`);
      if (readFileSync(canary, "utf8") !== "nod sandbox check" || readFileSync(output, "utf8") !== "workspace writable") throw new Error("検査ファイルが期待した状態と違います");
    } finally {
      rmSync(output, { force: true });
      rmSync(`${output}.link`, { force: true });
    }
    return prefix;
  } catch (e) {
    throw new ReviewError(`sandbox-exec で harness の書き込み拒否を確認できません。レビューを起動しません: ${(e as Error).message}`);
  } finally {
    if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  }
}
