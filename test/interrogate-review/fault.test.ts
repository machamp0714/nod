// 障害の注入（NOD-125 Task 5）の入り口を、launcher をプロセスとして起動して外から確かめる。検査用の設定と拡張（omp/review/fault/）は、
// start --fault <名前> の検査の実行だけに渡り、通常の起動の harness・オーバーレイ・-e の一覧・入口には入らない。
// 注入が実 OMP で起こす失敗と親の止まり方は probe-nod125/task5-fault の記録（自動テストにしない）。
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { files, overlay, REPO, releaseSandboxes, runJson, sandbox } from "./helpers";

afterAll(releaseSandboxes);

function onlyRun(dirs: string[]): string {
  expect(dirs.length).toBe(1);
  return dirs[0]!;
}

function explicitExtensions(argv: string[]): string[] {
  return argv.flatMap((arg, i) => (arg === "-e" ? [argv[i + 1]!] : []));
}

describe("通常の起動", () => {
  test("通常の起動のオーバーレイと extensions に検査用のものが無く、harness にも写さない", async () => {
    const sb = sandbox();
    const run = await sb.start();
    const dir = onlyRun(sb.runDirs());
    const harness = join(dir, "harness");
    const config = overlay(dir);
    const argv = sb.record()!.argv;

    expect(config.extensions).toEqual([join(harness, "omp/content"), join(harness, "omp/review/guard.ts")]);
    expect(explicitExtensions(argv)).toEqual(config.extensions);
    expect(config.task).toBeUndefined();
    // 検査用の注入の置き場（omp/review/fault）を写さない（launcher/ は launcher の写し）
    expect(files(harness).filter((path) => path.startsWith("omp/review/fault"))).toEqual([]);
    expect(readFileSync(join(dir, "harness.sha256"), "utf8")).not.toContain("omp/review/fault");
    expect(runJson(dir).fault).toBeNull();
    expect(runJson(dir).args.fault).toBeNull();
    expect(readFileSync(join(dir, "inputs/brief.md"), "utf8")).not.toContain("omp/review/fault");
    expect(run.stdout).not.toContain("障害の注入");
  });

  test("入口のスキルは検査用の引数を使わない", () => {
    const entry = readFileSync(join(REPO, "omp/content/skills/interrogate-review/SKILL.md"), "utf8");
    expect(entry).not.toContain("--fault");
    expect(entry).not.toContain("omp/review/fault");
  });
});

describe("検査の実行（start --fault）", () => {
  test("usage-limit: 検査用の拡張を harness に写し、オーバーレイの extensions と -e の一覧の最後に足す", async () => {
    const sb = sandbox();
    const run = await sb.start(["--fault", "usage-limit"]);
    const dir = onlyRun(sb.runDirs());
    const harness = join(dir, "harness");
    const config = overlay(dir);
    const extension = join(harness, "omp/review/fault/usage-limit.ts");

    expect(config.extensions).toEqual([join(harness, "omp/content"), join(harness, "omp/review/guard.ts"), extension]);
    expect(explicitExtensions(sb.record()!.argv)).toEqual(config.extensions);
    expect(config.task).toBeUndefined();
    expect(config.retry.modelFallback).toBe(false);
    // 版管理の写しで、書き込み不可の harness の中にあり、sha256 の一覧に入る。使わない注入の設定は写さない
    expect(readFileSync(extension, "utf8")).toBe(readFileSync(join(REPO, "omp/review/fault/usage-limit.ts"), "utf8"));
    expect(statSync(extension).mode & 0o222).toBe(0);
    expect(files(join(harness, "omp/review/fault"))).toEqual(["usage-limit.ts", "usage-limit.yml"]);
    expect(readFileSync(join(dir, "harness.sha256"), "utf8")).toContain("  omp/review/fault/usage-limit.ts\n");
    // 記録と標準出力に、検査の実行と注入の名前を残す
    expect(runJson(dir).fault).toEqual({
      name: "usage-limit",
      fragment: join(harness, "omp/review/fault/usage-limit.yml"),
      extensions: [extension],
      settings: {},
    });
    expect(runJson(dir).args.fault).toBe("usage-limit");
    expect(run.stdout).toContain("障害の注入 usage-limit");
  });

  test("no-credentials: 1体（interrogate-astra）の provider のアカウントプールを空にし、拡張は足さない", async () => {
    const sb = sandbox();
    await sb.start(["--fault", "no-credentials"]);
    const dir = onlyRun(sb.runDirs());
    const harness = join(dir, "harness");
    const config = overlay(dir);

    expect(config.task).toEqual({ agentAccountPools: { "interrogate-astra": { "openai-codex": [] } } });
    expect(config.extensions).toEqual([join(harness, "omp/content"), join(harness, "omp/review/guard.ts")]);
    expect(config.retry.modelFallback).toBe(false);
    expect(files(join(harness, "omp/review/fault"))).toEqual(["no-credentials.yml"]);
    expect(runJson(dir).fault).toEqual({
      name: "no-credentials",
      fragment: join(harness, "omp/review/fault/no-credentials.yml"),
      extensions: [],
      settings: { task: { agentAccountPools: { "interrogate-astra": { "openai-codex": [] } } } },
    });
  });

  test("止まった検査の実行を再開すると、同じ注入で取り直す", async () => {
    const sb = sandbox();
    await sb.start(["--fault", "no-credentials"], { scenario: { seats: { astra: { error: "No API key for provider: openai-codex" } } } });
    const first = onlyRun(sb.runDirs());
    await sb.resume(first);
    const second = onlyRun(sb.runDirs().filter((d) => d !== first));

    expect(runJson(second).fault?.name).toBe("no-credentials");
    expect(overlay(second).task).toEqual({ agentAccountPools: { "interrogate-astra": { "openai-codex": [] } } });
  });

  test("無い注入の名前なら、omp を起動せず理由と使える名前を記録に残す", async () => {
    const sb = sandbox();
    const run = await sb.start(["--fault", "nothing"]);
    const dir = onlyRun(sb.runDirs());

    expect(run.exitCode).toBe(1);
    expect(sb.record()).toBeUndefined();
    expect(runJson(dir).status).toBe("not-started");
    expect(runJson(dir).reason).toContain("nothing");
    expect(runJson(dir).reason).toContain("no-credentials");
    expect(runJson(dir).reason).toContain("usage-limit");
    expect(existsSync(join(dir, "harness/config.yml"))).toBe(false);
  });

  test("注入の名前の形が違えば引数の誤り（2）", async () => {
    const sb = sandbox();
    const run = await sb.start(["--fault", "../overlay"]);

    expect(run.exitCode).toBe(2);
    expect(sb.runDirs()).toEqual([]);
  });
});
