// launcher のテストで omp の代わりに起動される偽物（NOD_INTERROGATE_REVIEW_OMP_BIN が指す sh から呼ばれる）。モデルは呼ばない。
// --version には FAKE_OMP_VERSION（既定 19.2.1）を返す。それ以外の起動では、受け取った引数・cwd・環境変数・cwd の中身を FAKE_OMP_RECORD に書き、
// FAKE_OMP_SCENARIO（JSON の Scenario）があれば、--session-dir の親（実行の置き場）の run.json に従ってセッション記録と親の出力を書く。
import { chmodSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type RunJson, type Scenario, waitForFile, writeOutputs, writeSessions } from "./fixture";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log(`omp/${process.env.FAKE_OMP_VERSION ?? "19.2.1"}`);
  process.exit(0);
}
const value = (flag: string): string | undefined => {
  const at = argv.indexOf(flag);
  return at === -1 ? undefined : argv[at + 1];
};
if (process.env.FAKE_OMP_RECORD) {
  const env: Record<string, string | undefined> = { ...process.env };
  writeFileSync(process.env.FAKE_OMP_RECORD, JSON.stringify({ argv, cwd: process.cwd(), env, cwdEntries: readdirSync(process.cwd()) }));
}
const raw = process.env.FAKE_OMP_SCENARIO;
if (raw) {
  const scenario = JSON.parse(raw) as Scenario;
  const runDir = dirname(value("--session-dir")!);
  const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")) as RunJson;
  writeSessions(value("--session-dir")!, run, scenario);
  if (scenario.outputs !== false) writeOutputs(run, scenario);
  if (scenario.gitEnvProbe) {
    const child = Bun.spawnSync([
      process.execPath, "-e", 'console.log(JSON.stringify(Object.keys(process.env).filter((key) => key.startsWith("GIT_"))))',
    ], { cwd: join(runDir, "seats/fable/repo") });
    if (child.exitCode !== 0) throw new Error("Could not read the synthetic seat environment");
    writeFileSync(scenario.gitEnvProbe, child.stdout);
  }
  if (scenario.editFindingsDocument) {
    const { path, content } = scenario.editFindingsDocument;
    writeFileSync(path, content);
  }
  if (scenario.pause) {
    const { started, release } = scenario.pause;
    writeFileSync(started, "");
    await waitForFile(release);
  }
  if (scenario.harnessProbe) {
    const h = run.harness.dir;
    const denied = (act: () => void) => {
      try {
        act();
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    const canary = (name: string) => join(h, "omp/review", `${name}.canary`);
    const parent = {
      write: denied(() => writeFileSync(canary("write"), "changed")),
      remove: denied(() => unlinkSync(canary("remove"))),
      rename: denied(() => renameSync(canary("rename"), `${canary("rename")}.moved`)),
      chmod: denied(() => chmodSync(canary("chmod"), 0o644)),
      chflags: Bun.spawnSync(["/usr/bin/chflags", "hidden", canary("chflags")], { stderr: "pipe" }).stderr.toString().includes("Operation not permitted"),
      xattr: Bun.spawnSync(["/usr/bin/xattr", "-w", "nod.test", "test", canary("xattr")], { stderr: "pipe" }).stderr.toString().includes("Operation not permitted"),
    };
    const child = Bun.spawnSync([process.execPath, "-e", `
      const fs = require("node:fs");
      const [protectedFile, data] = process.argv.slice(1);
      try { fs.chmodSync(protectedFile, 0o644); process.exit(2); }
      catch (e) { if (e.code !== "EPERM") throw e; }
      fs.writeFileSync(data, "child data");
    `, canary("child"), join(run.runDir, "rerun/data/child.txt")]);
    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const port = server.port;
    server.stop(true);
    writeFileSync(join(run.runDir, "rerun/repo/allowed.txt"), "workspace");
    const verifyCopies = [...run.seats.map((s) => s.name), "rerun"].map((name) => {
      const dir = name === "rerun" ? "rerun" : `seats/${name}`;
      return denied(() => writeFileSync(join(run.runDir, dir, "repo/.omp/skills/verify-fixture/probe.txt"), "changed"));
    });
    writeFileSync(scenario.harnessProbe.result, JSON.stringify({ parent, childExit: child.exitCode, port, verifyCopies }));
  }
  console.log(JSON.stringify({ type: "agent_end" }));
  process.exit(scenario.exit ?? 0);
}
