// レビューの launcher の start（置き場の作り方と、親の omp の起動）を、プロセスとして起動して外から確かめる。
// omp は偽物（fake-omp.ts）で、受け取った引数・cwd・環境変数を記録する。記録の出力と照合は record.test.ts。
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
    expect(pair("--config")).toBe(join(dir, "harness/config.yml"));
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

  test("round three: the parent and its child do not inherit Git overrides", async () => {
    const sb = sandbox();
    const result = join(sb.root, "child-git-env.json");
    const env = {
      GIT_DIR: join(sb.repo, ".git"),
      GIT_WORK_TREE: sb.repo,
      GIT_INDEX_FILE: join(sb.repo, ".git/index"),
      GIT_OPTIONAL_LOCKS: "0",
    };
    const run = await sb.start([], { env, scenario: { gitEnvProbe: result } });
    expect(run.exitCode).toBe(0);
    expect(Object.keys(sb.record()!.env).filter((key) => key.startsWith("GIT_"))).toEqual([]);
    expect(JSON.parse(readFileSync(result, "utf8"))).toEqual([]);
    expect(runJson(onlyRun(sb.runDirs())).parent!.envRemoved).toEqual(expect.arrayContaining(Object.keys(env)));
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
      "omp/review/guard.ts",
      "config.yml",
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
    // ハーネスの版は、実行ごとのオーバーレイ config.yml（実行の置き場のパスを持つ）の行を除いた一覧の sha256（再開で実行どうしを比べる）
    const withoutConfig = sums.split("\n").filter((line) => line !== "" && !line.endsWith("  config.yml")).join("\n") + "\n";
    expect(runJson(dir).harness!.version).toBe(sha256(withoutConfig));

    // ファイルもディレクトリも書き込みの許可が無い
    for (const path of listed) expect(statSync(join(harness, path)).mode & 0o222).toBe(0);
    expect(statSync(join(harness, "omp/review")).mode & 0o222).toBe(0);
    expect(() => writeFileSync(join(harness, "omp/review/parent.md"), "x")).toThrow();
    expect(() => writeFileSync(join(harness, "omp/review/new.md"), "x")).toThrow();
  });

  test("オーバーレイが harness の写しだけを読ませ、利用者の global のスキルを読み込まず、モデルの自動の切り替えを止める", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const harness = join(dir, "harness");
    const config = overlay(dir);

    expect(config.extensions).toEqual([join(harness, "omp/content"), join(harness, "omp/review/guard.ts")]);
    expect(config.skills.customDirectories).toEqual([
      join(harness, "pstack/pstack/skills"),
      join(harness, "pstack/cursor-team-kit/skills"),
      join(harness, "verify-skills"),
    ]);
    expect(config.skills.manualSkills).toEqual(["arena", "interrogate", "deslop", "interrogate-review"]);
    expect(config.skills.includeSkills).toEqual(config.skills.manualSkills);
    expect(config.retry.modelFallback).toBe(false);
  });

  test("オーバーレイに push・gh・nod の CLI などの bash の deny と eval などのツールの deny を入れ、harness の中に書いて sha256 の一覧に入れる", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const config = overlay(dir);
    const deny = (match: string) => ({ match, approval: "deny" });

    expect(config.bash.patterns).toEqual(expect.arrayContaining([deny("*git push*"), deny("*git * push*"), deny("gh *"), deny("*/gh *"), deny("*gh pr *"), deny("*gh api *"), deny("nod *"), deny("*:4700*"), deny("omp *")]));
    // 許す規則は足さない（利用者の global の規則より前に足されるので、allow を書くと利用者の制限を緩めうる）
    expect(config.bash.patterns.every((p) => p.approval === "deny")).toBe(true);
    expect(config.tools.approval).toMatchObject({ eval: "deny", web_search: "deny", github: "deny" });
    // 雛形の deny をそのまま持つ
    const template = Bun.YAML.parse(readFileSync(join(REPO, "omp/review/overlay.yml"), "utf8")) as { bash: unknown; tools: unknown };
    expect(config.bash).toEqual(template.bash as never);
    expect(config.tools).toEqual(template.tools as never);
    // 書き込み不可の harness の中にあり、ハーネスの版に入る
    expect(readFileSync(join(dir, "harness.sha256"), "utf8")).toContain("  config.yml\n");
    expect(statSync(join(dir, "harness/config.yml")).mode & 0o222).toBe(0);
    expect(existsSync(join(dir, "config.yml"))).toBe(false);
  });

  test("nod の拡張を harness の写しから読み込ませ、利用者の拡張の自動の探索を止める", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const argv = sb.record()!.argv;
    const config = overlay(dir);

    expect(readFileSync(join(dir, "harness/omp/review/guard.ts"), "utf8")).toBe(readFileSync(join(REPO, "omp/review/guard.ts"), "utf8"));
    expect(argv).toContain("--no-extensions");
    const explicit = argv.flatMap((arg, i) => (arg === "-e" ? [argv[i + 1]] : []));
    expect(explicit).toEqual(config.extensions);
  });

  test("仕組みで止める操作と、仕組みでは止めず依頼文と専用の置き場に頼る操作を、記録と親への依頼に分けて書く", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const guardrails = runJson(dir).guardrails!;
    const config = overlay(dir);

    expect(guardrails.config).toBe(join(dir, "harness/config.yml"));
    expect(guardrails.enforced.bashDeny).toEqual(config.bash.patterns.map((p) => p.match));
    expect(guardrails.enforced.toolDeny).toEqual(["eval", "web_search", "github"]);
    expect(guardrails.enforced.guard.file).toBe(join(dir, "harness/omp/review/guard.ts"));
    expect(guardrails.enforced.guard.seatTools).toEqual(["read", "grep", "glob", "bash", "edit", "write", "lsp", "wait"]);
    expect(guardrails.enforced.guard.parentTools).toEqual([...guardrails.enforced.guard.seatTools, "task", "todo"]);
    expect(guardrails.notEnforced.length).toBeGreaterThan(0);

    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    const section = brief.slice(brief.indexOf("## Guardrails"));
    const blocked = section.slice(section.indexOf("### Blocked by the harness"), section.indexOf("### Not blocked by the harness"));
    const notBlocked = section.slice(section.indexOf("### Not blocked by the harness"));
    expect(blocked).toContain("`*git push*`");
    expect(blocked).toContain("`eval`");
    expect(blocked).toContain("`interrogate-fable`");
    expect(blocked).toContain("`ssh://`");
    for (const item of guardrails.notEnforced) expect(notBlocked).toContain(item);
  });

  test("親の手順・各担当の割り当て・依頼の仕組みでは止めない操作に、脆弱性の再現・悪用、exploit、攻撃のワークフローをしない規則を入れる", async () => {
    const sb = sandbox();
    await sb.start();
    const dir = onlyRun(sb.runDirs());
    const record = runJson(dir);
    const between = (text: string, start: string, end: string) => {
      const from = text.indexOf(start);
      expect(from).toBeGreaterThanOrEqual(0);
      return text.slice(from, text.indexOf(end, from));
    };
    const rule = (forbidden: string) => {
      expect(forbidden).toContain("Never reproduce or exploit a security vulnerability, never write an exploit or a proof-of-concept attack, and never run an attack workflow");
      expect(forbidden).toContain("put it under Unverified with the reason");
      expect(forbidden).toContain("Normal functional checks and defensive checks");
    };

    // 親: 親のプロセスが読む harness の写しの Forbidden operations の「For you and every seat」の一覧
    const procedure = readFileSync(join(dir, "harness/omp/review/parent.md"), "utf8");
    rule(between(procedure, "For you and every seat:", "The brief's Guardrails section"));
    expect(sb.record()!.argv).toContain(procedure);
    // 各担当: 親が逐語で渡し、check-seats が照合する割り当てのファイルの Forbidden operations
    for (const seat of record.seats) rule(between(readFileSync(seat.assignment, "utf8"), "Forbidden operations.", "The harness blocks some of these"));
    // 仕組みでは止めない操作として、記録と brief の Not blocked に載る
    const notEnforced = record.guardrails!.notEnforced.filter((item) => item.includes("proof-of-concept attack"));
    expect(notEnforced).toHaveLength(1);
    expect(notEnforced[0]).toContain("only the rules keep the parent and the seats from them");
    const brief = readFileSync(join(dir, "inputs/brief.md"), "utf8");
    expect(brief.slice(brief.indexOf("### Not blocked by the harness"))).toContain(notEnforced[0]!);
    expect(between(brief, "### Blocked by the harness", "### Not blocked by the harness")).not.toContain("proof-of-concept");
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
    expect(existsSync(join(dir, "harness/config.yml"))).toBe(false);
  });

  test("オーバーレイの雛形を読めなければ、omp を起動せず理由を記録に残す", async () => {
    const sb = sandbox({ copyRepo: true });
    writeFileSync(join(sb.nodRepo, "omp/review/overlay.yml"), "bash: [\n");
    const run = await sb.start();
    const dir = onlyRun(sb.runDirs());

    expect(run.exitCode).toBe(1);
    expect(sb.record()).toBeUndefined();
    expect(runJson(dir).status).toBe("not-started");
    expect(runJson(dir).reason).toContain("オーバーレイの雛形");
  });

  test.each([
    ["無い", null],
    ["拡張として読めない（既定の export が関数でない）", "export default 1;\n"],
  ])("nod の拡張 guard.ts が%sなら、omp を起動しない", async (_label, text) => {
    const sb = sandbox({ copyRepo: true });
    const guard = join(sb.nodRepo, "omp/review/guard.ts");
    if (text === null) rmSync(guard);
    else writeFileSync(guard, text);
    const run = await sb.start();
    const dir = onlyRun(sb.runDirs());

    expect(run.exitCode).toBe(1);
    expect(sb.record()).toBeUndefined();
    expect(runJson(dir).status).toBe("not-started");
    expect(runJson(dir).reason).toContain("guard.ts");
  });

  test("書き込み不可にした後で harness が書き換えられ、sha256 が一覧と合わなくなったら、omp を起動しない", async () => {
    const sb = sandbox();
    // 入力を書き出すときに呼ぶ nod が、準備の途中で harness の拡張を書き換える
    const tamper = join(sb.root, "bin/nod-tamper");
    put(
      tamper,
      [
        "#!/bin/sh",
        `for g in "${sb.runRoot}"/*/harness/omp/review/guard.ts; do chmod u+w "$(dirname "$g")" "$g"; echo '// changed' >> "$g"; done`,
        `if [ "$3" = list ]; then echo '[]'; else echo '${JSON.stringify({ id: "T-1", title: "t", description: "d", documents: [] })}'; fi`,
      ].join("\n"),
    );
    chmodSync(tamper, 0o755);
    const run = await sb.start(["--issue", "T-1"], { env: { NOD_INTERROGATE_REVIEW_NOD_BIN: tamper } });
    const dir = onlyRun(sb.runDirs());

    expect(run.exitCode).toBe(1);
    expect(sb.record()).toBeUndefined();
    expect(runJson(dir).status).toBe("not-started");
    expect(runJson(dir).reason).toContain("sha256");
    expect(runJson(dir).reason).toContain("omp/review/guard.ts");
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

  test("review regressions: a not-yet-created workspace resolves through an existing directory alias", async () => {
    const sb = sandbox();
    const alias = join(sb.root, "target-alias");
    symlinkSync(sb.repo, alias, "dir");
    const run = await sb.start([], { env: { NOD_INTERROGATE_REVIEW_ROOT: join(alias, "future", "reviews") } });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("NOD_INTERROGATE_REVIEW_ROOT");
    expect(existsSync(join(sb.repo, "future"))).toBe(false);
    expect(sb.record()).toBeUndefined();
  });

  test("round two: use one canonical run path for both the reader and the sandbox", async () => {
    const sb = sandbox();
    const physical = join(realpathSync(sb.root), "physical");
    const alias = join(sb.root, "alias");
    put(join(physical, "sentinel"), "fixture");
    symlinkSync(physical, alias, "dir");
    const run = await sb.start([], { env: { NOD_INTERROGATE_REVIEW_ROOT: join(alias, "runs") }, scenario: {} });
    expect(run.exitCode).toBe(0);
    const config = sb.record()!.argv.find((arg) => arg.endsWith("/harness/config.yml"))!;
    expect(config).toStartWith(`${physical}/runs/`);
    expect(config).toBe(realpathSync(config));
  });

  test("round two: reject a symlink inside a verify skill without copying its target", async () => {
    const sb = sandbox();
    const skill = join(sb.root, "verify-demo");
    put(join(skill, "SKILL.md"), "---\nname: verify-demo\n---\n");
    const target = join(sb.root, "fixture.txt");
    put(target, "standalone fixture");
    symlinkSync(target, join(skill, "link.txt"));
    const run = await sb.start(["--verify-skill", skill], { scenario: {} });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("symlinks");
    expect(sb.record()).toBeUndefined();
    const copy = join(onlyRun(sb.runDirs()), "harness/verify-skills/verify-demo/link.txt");
    expect(existsSync(copy)).toBe(false);
  });

  test("round two: reject a symlink in a verify skill found at the head", async () => {
    const sb = sandbox();
    const skill = ".omp/skills/verify-demo";
    put(join(sb.repo, skill, "SKILL.md"), "---\nname: verify-demo\n---\n");
    symlinkSync("SKILL.md", join(sb.repo, skill, "reference.md"));
    sb.git(sb.repo, "add", skill);
    sb.commit({ "math.js": "export const answer = 42;\n" });
    const run = await sb.start([], { scenario: {} });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("symlinks");
    expect(sb.record()).toBeUndefined();
  });

  test("round two: reject a verify name that is not a single valid component", async () => {
    const sb = sandbox();
    const skill = join(sb.root, "verify-demo");
    put(join(skill, "SKILL.md"), '---\nname: "invalid/name"\n---\n');
    const run = await sb.start(["--verify-skill", skill], { scenario: {} });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("name");
    expect(sb.record()).toBeUndefined();
    expect(existsSync(join(onlyRun(sb.runDirs()), "harness/verify-skills/invalid"))).toBe(false);
  });

  test("OS harness protection fails closed if the platform cannot apply it", async () => {
    const sb = sandbox({ launcherPrefix: [
      "/usr/bin/sandbox-exec", "-p",
      '(version 1) (allow default) (deny process-exec (literal "/usr/bin/sandbox-exec"))',
    ] });
    const run = await sb.start([], { scenario: {} });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("sandbox-exec");
    expect(sb.record()).toBeUndefined();
    expect(runJson(onlyRun(sb.runDirs())).status).toBe("not-started");
  });
});
