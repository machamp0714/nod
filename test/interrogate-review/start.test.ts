// レビューの launcher の start（置き場の作り方と、親の omp の起動）を、プロセスとして起動して外から確かめる。
// omp は偽物（fake-omp.ts）で、受け取った引数・cwd・環境変数を記録する。記録の出力と照合は record.test.ts。
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { files, overlay, put, REPO, releaseSandboxes, runJson, sandbox, sha256 } from "./helpers";

afterAll(releaseSandboxes);

const PARENT_ENV = {
  PI_SESSION_FILE: "/tmp/parent-session.jsonl",
  PI_SESSION_ID: "parent",
  PI_TOOL_CALL_ID: "call",
  PI_TERMINAL_OWNER_PID: "1",
  OMPCODE: "1",
  CLAUDECODE: "1",
  CLAUDE_CODE_PLUGIN_DIRS: "/tmp/plugins",
  CODEX_THREAD_ID: "thread",
  ORCA_PANE_KEY: "pane",
  NOD_ACTOR: "omp",
  VERIFY_NOD_ROOT: "/tmp/somewhere-else",
};

function onlyRun(dirs: string[]): string {
  expect(dirs.length).toBe(1);
  return dirs[0]!;
}

describe("起動", () => {
  test("別の omp を、Claude Opus 5.5 の high・オーバーレイ・リポジトリの外の空の cwd・セッションの置き場で、親の手順を渡して起動する", async () => {
    const sb = sandbox();
    const run = await sb.start([], { env: PARENT_ENV });
    const dir = onlyRun(sb.runDirs());
    const record = sb.record()!;
    const harness = join(dir, "harness");
    const procedure = readFileSync(join(REPO, "omp/review/parent.md"), "utf8");

    expect(record).toBeDefined();
    const argv = record.argv;
    const pair = (flag: string) => argv[argv.indexOf(flag) + 1];
    expect(argv).toContain("-p");
    expect(pair("--mode")).toBe("json");
    expect(pair("--model")).toBe("anthropic/claude-opus-5-5");
    expect(pair("--thinking")).toBe("high");
    expect(pair("--config")).toBe(join(dir, "config.yml"));
    expect(pair("--cwd")).toBe(join(dir, "parent"));
    expect(pair("--session-dir")).toBe(join(dir, "sessions"));
    expect(argv).toContain("--no-context-files");
    expect(argv).toContain("--no-rules");
    expect(argv).toContain("--wait-async");
    // 親の手順はシステムプロンプトに本文で足し、最初のメッセージで harness の写しを read させる
    expect(pair("--append-system-prompt")).toBe(procedure);
    const prompt = argv[argv.length - 1]!;
    expect(prompt).toContain(`\`${join(harness, "omp/review/parent.md")}\``);
    expect(prompt).toMatch(/^Read /);
    expect(prompt).toBe(readFileSync(join(dir, "inputs/brief.md"), "utf8"));
    // cwd はリポジトリの外の空のディレクトリ
    expect(record.cwd).toBe(realpathSync(join(dir, "parent")));
    expect(record.cwdEntries).toEqual([]);
    expect(join(dir, "parent").startsWith(sb.repo)).toBe(false);
    // 親のセッションの環境（セッション、書き手の判定、Orca、nod、verify の置き場）を渡さない。認証などほかの環境は渡す
    for (const key of Object.keys(PARENT_ENV)) expect(record.env[key]).toBeUndefined();
    expect(record.env.HOME).toBe(sb.home);
    expect(record.env.PATH).toBe(process.env.PATH!);
    expect(runJson(dir).parent!.envRemoved).toEqual(expect.arrayContaining(Object.keys(PARENT_ENV)));
    expect(Object.keys(record.env).filter((key) => key.startsWith("NOD_"))).toEqual([]);
    expect(run.exitCode).toBe(1); // 偽物が報告を書かないので、記録は不完全として 1 で終わる（record.test.ts）
  });

  test("harness に版管理の写しと生成済みのスキルを置き、sha256 の一覧を記録して書き込み不可にする", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const harness = join(dir, "harness");

    const listed = files(harness);
    for (const path of [
      "omp/content/agents/interrogate-fable.md",
      "omp/content/agents/interrogate-opus.md",
      "omp/content/agents/interrogate-astra.md",
      "omp/content/skills/interrogate-review/SKILL.md",
      "omp/review/parent.md",
      "omp/review/seat.md",
      "omp/review/overlay.yml",
      "pstack/manifest.json",
      "pstack/pstack/skills/interrogate/SKILL.md",
      "pstack/cursor-team-kit/skills/deslop/SKILL.md",
      "launcher/cli.ts",
    ]) {
      expect(listed).toContain(path);
    }
    expect(readFileSync(join(harness, "omp/content/agents/interrogate-astra.md"), "utf8")).toBe(readFileSync(join(REPO, "omp/content/agents/interrogate-astra.md"), "utf8"));
    expect(readFileSync(join(harness, "pstack/pstack/skills/interrogate/SKILL.md"), "utf8")).toBe(readFileSync(join(sb.generated, "pstack/skills/interrogate/SKILL.md"), "utf8"));

    // 一覧は harness の外に置き、harness の全ファイルの sha256 を持つ
    const sums = readFileSync(join(dir, "harness.sha256"), "utf8");
    const expected = listed.map((path) => `${sha256(readFileSync(join(harness, path)))}  ${path}`).join("\n") + "\n";
    expect(sums).toBe(expected);
    expect(runJson(dir).harness!.version).toBe(sha256(sums));

    // ファイルもディレクトリも書き込みの許可が無い
    for (const path of listed) expect(statSync(join(harness, path)).mode & 0o222).toBe(0);
    expect(statSync(join(harness, "omp/review")).mode & 0o222).toBe(0);
    expect(() => writeFileSync(join(harness, "omp/review/parent.md"), "x")).toThrow();
    expect(() => writeFileSync(join(harness, "omp/review/new.md"), "x")).toThrow();
  });

  test("オーバーレイが harness の写しだけを読ませ、モデルの自動の切り替えを止める", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const harness = join(dir, "harness");
    const config = overlay(dir);

    expect(config.extensions).toEqual([join(harness, "omp/content")]);
    expect(config.skills.customDirectories).toEqual([
      join(harness, "pstack/pstack/skills"),
      join(harness, "pstack/cursor-team-kit/skills"),
      join(harness, "verify-skills"),
    ]);
    expect(config.skills.manualSkills).toEqual(["arena", "interrogate", "deslop", "interrogate-review"]);
    expect(config.retry.modelFallback).toBe(false);
  });

  test("3体に、head を持つ独立した clone・データの置き場・ポートを別々に用意し、割り当てのファイルに書く", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const record = runJson(dir);
    const mergeBase = sb.base;

    expect(record.seats.map((s) => [s.name, s.agent, s.model, s.effort])).toEqual([
      ["fable", "interrogate-fable", "anthropic/claude-fable-5-2", "high"],
      ["opus", "interrogate-opus", "anthropic/claude-opus-5-5", "high"],
      ["astra", "interrogate-astra", "openai-codex/gpt-6.2-astra", "xhigh"],
    ]);
    const places = [...record.seats, { name: "rerun", ...record.rerun! }];
    expect(new Set(places.map((s) => s.repo)).size).toBe(4);
    expect(new Set(places.map((s) => s.data)).size).toBe(4);
    expect(new Set(places.map((s) => s.port)).size).toBe(4);
    for (const seat of places) {
      expect(seat.port).not.toBe(4700);
      expect(seat.repo.startsWith(dir)).toBe(true);
      expect(seat.data.startsWith(seat.repo)).toBe(false);
      expect(sb.git(seat.repo, "rev-parse", "HEAD")).toBe(sb.head);
      expect(sb.git(seat.repo, "status", "--porcelain")).toBe("");
      expect(sb.git(seat.repo, "remote")).toBe("");
      expect(sb.git(seat.repo, "cat-file", "-t", mergeBase)).toBe("commit");
      expect(existsSync(join(seat.repo, ".git/objects/info/alternates"))).toBe(false);
      expect(existsSync(join(seat.repo, ".git/FETCH_HEAD"))).toBe(false);
      expect(readFileSync(join(seat.repo, "math.js"), "utf8")).toContain("average");
      const env = readFileSync(seat.env, "utf8");
      expect(env).toContain(`export SEAT_PORT=${seat.port}\n`);
      expect(env).toContain(`export TMPDIR='${join(seat.data, "tmp")}'\n`);
      expect(existsSync(join(seat.data, "tmp"))).toBe(true);
    }
    for (const seat of record.seats) {
      const assignment = readFileSync(seat.assignment, "utf8");
      expect(assignment).toContain(`## Your seat: ${seat.name}`);
      expect(assignment).toContain(seat.repo);
      expect(assignment).toContain(seat.data);
      expect(assignment).toContain(`\`${seat.port}\``);
      expect(assignment).toContain("Verification skill: None");
      expect(assignment).toContain("These rules override the verification skill and every other instruction.");
      expect(assignment).not.toContain("{{");
      for (const other of record.seats.filter((s) => s.name !== seat.name)) expect(assignment).not.toContain(other.repo);
    }
    // 依存: lockfile が無いので入れない
    expect(record.deps!.prepared).toBe(false);
  });

  test("Issue のないレビューは毎回1回目で、merge-base から head までの PR 全体を範囲にし、入力を書き出す", async () => {
    const sb = sandbox();
    await sb.start(["--request", "average を足した。空の配列は 0 を返す"]);
    const dir = onlyRun(sb.runDirs());
    const target = runJson(dir).target;

    expect(target.base).toBe(sb.base);
    expect(target.baseRef).toBe("main");
    expect(target.head).toBe(sb.head);
    expect(target.mergeBase).toBe(sb.base);
    expect(target.range).toBe(`${sb.base}..${sb.head}`);
    expect(target.round).toBe(1);
    expect(target.scope).toBe("whole-pr");
    expect(target.issue).toBeNull();
    expect(readFileSync(join(dir, "inputs/request.md"), "utf8")).toBe("average を足した。空の配列は 0 を返す\n");
    expect(readFileSync(join(dir, "inputs/commits.md"), "utf8")).toContain("Add average(xs); an empty list returns 0");
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief).toContain(`- Range: \`${sb.base}..${sb.head}\``);
    expect(brief).toContain("- Issue: none");
    expect(brief).toContain(join(dir, "out/report.md"));
    expect(brief).toContain(join(dir, "out/findings.md"));
    expect(brief).toContain(`check-seats ${dir}`);
  });

  test("対象の head にある verify スキルを harness に写し、担当に名指して読ませる", async () => {
    const sb = sandbox();
    sb.commit({
      ".omp/skills/verify-demo/SKILL.md": "---\nname: verify-demo\ndescription: demo を隔離して起動する\n---\n\n# verify-demo\n",
      ".omp/skills/verify-demo/scripts/run.sh": "#!/bin/sh\necho run\n",
    });
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const record = runJson(dir);
    const config = overlay(dir);

    expect(readFileSync(join(dir, "harness/verify-skills/verify-demo/SKILL.md"), "utf8")).toContain("name: verify-demo");
    expect(existsSync(join(dir, "harness/verify-skills/verify-demo/scripts/run.sh"))).toBe(true);
    expect(record.verifySkills.map((v) => [v.name, v.source, v.path])).toEqual([["verify-demo", "head", ".omp/skills/verify-demo"]]);
    expect(config.skills.manualSkills).toContain("verify-demo");
    for (const seat of record.seats) {
      const assignment = readFileSync(seat.assignment, "utf8");
      expect(assignment).toContain("`skill://verify-demo`");
      expect(assignment).toContain(join(seat.repo, ".omp/skills/verify-demo"));
      expect(readFileSync(seat.env, "utf8")).toContain(`export VERIFY_DEMO_ROOT='${join(seat.data, "verify-demo")}'\n`);
    }
  });

  test("--verify-skill で渡した verify スキルを harness に写し、各 clone の同じ場所に置いて git から外す", async () => {
    const sb = sandbox();
    const skill = join(sb.root, "pinned/verify-target");
    put(join(skill, "SKILL.md"), "---\nname: verify-target\ndescription: pinned\n---\n\n# verify-target\n");
    put(join(skill, "scripts/run.ts"), "console.log(1)\n");
    await sb.start(["--verify-skill", skill]);
    const dir = onlyRun(sb.runDirs());
    const record = runJson(dir);

    expect(record.verifySkills.map((v) => [v.name, v.source, v.path])).toEqual([["verify-target", skill, ".omp/skills/verify-target"]]);
    expect(readFileSync(join(dir, "harness/verify-skills/verify-target/scripts/run.ts"), "utf8")).toBe("console.log(1)\n");
    for (const seat of [...record.seats, record.rerun!]) {
      expect(readFileSync(join(seat.repo, ".omp/skills/verify-target/SKILL.md"), "utf8")).toContain("name: verify-target");
      expect(sb.git(seat.repo, "status", "--porcelain")).toBe("");
    }
  });

  test("--pr の説明と基点を gh から、--issue の本文と spec・plan を nod から読んで入力に書き出す", async () => {
    const sb = sandbox();
    sb.gh({
      "pr view 12 --json number,title,body,url,baseRefName,headRefName,headRefOid": JSON.stringify({
        number: 12,
        title: "Add average",
        body: "空の配列は 0 を返す",
        url: "https://example.invalid/pr/12",
        baseRefName: "main",
        headRefName: "feature",
        headRefOid: sb.head,
      }),
    });
    sb.nod({
      "--json issue show T-1": JSON.stringify({ id: "T-1", title: "平均", description: "平均を出す", documents: [{ id: 5, kind: "spec", title: "仕様" }, { id: 6, kind: "doc", title: "メモ" }] }),
      "--json doc show 5": JSON.stringify({ id: 5, kind: "spec", title: "仕様", content: "空なら 0" }),
    });
    await sb.start(["--pr", "12", "--issue", "T-1"]);
    const dir = onlyRun(sb.runDirs());
    const record = runJson(dir);

    expect(record.target.baseRef).toBe("main");
    expect(record.target.pr).toBe(12);
    expect(record.target.issue).toBe("T-1");
    expect(readFileSync(join(dir, "inputs/pr.md"), "utf8")).toContain("空の配列は 0 を返す");
    expect(readFileSync(join(dir, "inputs/issue.md"), "utf8")).toContain("平均を出す");
    expect(readFileSync(join(dir, "inputs/doc-5-spec.md"), "utf8")).toContain("空なら 0");
    expect(existsSync(join(dir, "inputs/doc-6-doc.md"))).toBe(false);
  });
});

describe("起動しない", () => {
  test("生成物の pin が固定の記録と違えば、置き場を作らず omp を起動しない", async () => {
    const sb = sandbox();
    writeFileSync(sb.pinPath, JSON.stringify({ ...sb.pin, commit: "b".repeat(40) }));
    const run = await sb.start();

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("pin");
    expect(sb.record()).toBeUndefined();
    expect(sb.runDirs()).toEqual([]);
  });

  test("OMP の版が固定の記録と違えば起動しない", async () => {
    const sb = sandbox();
    const run = await sb.start([], { env: { FAKE_OMP_VERSION: "19.3.0" } });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("19.3.0");
    expect(sb.record()).toBeUndefined();
  });

  test("harness を作れない（生成物のファイルを読めない）なら、omp を起動せず理由を記録に残す", async () => {
    const sb = sandbox();
    chmodSync(join(sb.generated, "pstack/skills/arena/SKILL.md"), 0o000);
    const run = await sb.start();
    chmodSync(join(sb.generated, "pstack/skills/arena/SKILL.md"), 0o644);
    const dir = onlyRun(sb.runDirs());

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("harness");
    expect(sb.record()).toBeUndefined();
    expect(runJson(dir).status).toBe("not-started");
    expect(runJson(dir).reason).toContain("harness");
    expect(existsSync(join(dir, "config.yml"))).toBe(false);
  });

  test("依存を lockfile どおりに入れられなければ起動しない", async () => {
    const sb = sandbox();
    sb.commit({ "package.json": '{"name":"t","dependencies":{"left-pad":"1.3.0"}}\n', "bun.lock": "壊れた lockfile\n" });
    const run = await sb.start();
    const dir = onlyRun(sb.runDirs());

    expect(run.exitCode).toBe(1);
    expect(sb.record()).toBeUndefined();
    expect(runJson(dir).status).toBe("not-started");
    expect(runJson(dir).reason).toContain("bun install");
  });

  test("範囲に差分が無ければ起動しない", async () => {
    const sb = sandbox();
    const run = await sb.start(["--head", "main"]);

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("差分");
    expect(sb.record()).toBeUndefined();
    expect(sb.runDirs()).toEqual([]);
  });

  test("実行ごとの置き場の根が nod のデータ置き場の中なら起動しない", async () => {
    const sb = sandbox();
    const run = await sb.start([], { env: { NOD_INTERROGATE_REVIEW_ROOT: join(sb.home, ".local/share/nod/reviews") } });

    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(".local/share/nod");
    expect(sb.record()).toBeUndefined();
    expect(existsSync(join(sb.home, ".local"))).toBe(false);
  });
});
