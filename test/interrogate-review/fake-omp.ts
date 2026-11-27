// launcher のテストで omp の代わりに起動される偽物（NOD_INTERROGATE_REVIEW_OMP_BIN が指す sh から呼ばれる）。モデルは呼ばない。
// --version には FAKE_OMP_VERSION（既定 19.2.1）を返す。それ以外の起動では、受け取った引数・cwd・環境変数・cwd の中身を FAKE_OMP_RECORD に書き、
// FAKE_OMP_SCENARIO（JSON の Scenario）があれば、--session-dir の親（実行の置き場）の run.json に従ってセッション記録と親の出力を書く。
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
  if (scenario.editFindingsDocument) {
    const { path, content } = scenario.editFindingsDocument;
    writeFileSync(path, content);
  }
  if (scenario.pause) {
    const { started, release } = scenario.pause;
    writeFileSync(started, "");
    await waitForFile(release);
  }
  if (scenario.tamper) {
    const target = join(run.harness.dir, "omp/review/parent.md");
    chmodSync(target, 0o644);
    writeFileSync(target, "書き換えた\n");
  }
  console.log(JSON.stringify({ type: "agent_end" }));
  process.exit(scenario.exit ?? 0);
}
