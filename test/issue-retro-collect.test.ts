import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "scripts", "issue-retro-collect.ts");
const TOKEN = `ghp_${"a".repeat(36)}`;

type Record_ = Record<string, unknown>;

function init(id: string, agent: string, task: string): Record_ {
  return { type: "session_init", id, timestamp: `2026-12-01T00:00:0${id}.000Z`, systemPrompt: "外に出さない指示", task, agent };
}

function text(role: string, body: string, extra: Record_ = {}): Record_ {
  return { type: "message", timestamp: "2026-12-01T01:00:00.000Z", message: { role, content: [{ type: "text", text: body }], ...extra } };
}

function setup(options: { ssh?: string; gh?: string; prUrl?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "issue-retro-test-"));
  const home = join(root, "home");
  const studio = join(root, "studio");
  const bin = join(root, "bin");
  for (const dir of [join(home, ".omp/agent/sessions"), join(studio, ".omp/agent/sessions"), bin, join(root, "tmp")]) mkdirSync(dir, { recursive: true });
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const issue = {
    prUrl: options.prUrl ?? null,
    activity: [
      { id: 11, at: "t", kind: "comment", logKind: "blocker", body: `止まった ${TOKEN}` },
      { id: 12, at: "t", kind: "comment", body: "普通のコメント" },
    ],
    documents: [{ id: 21, path: "/docs/NOD-5-interrogate-findings.md" }, { id: 22, path: "/docs/NOD-5-plan.md" }, { id: 23, path: "/docs/nod-5-interrogate-findings-2.md" }],
  };
  writeFileSync(join(root, "issue.json"), JSON.stringify(issue));
  writeFileSync(join(root, "doc.json"), JSON.stringify({ content: "指摘 I1" }));
  stub("nod", `case "$1" in issue) cat ${root}/issue.json;; doc) cat ${root}/doc.json;; workspace) echo '[{"key":"NOD"},{"key":"CAP"}]';; esac`);
  stub("gh", options.gh ?? `echo '${TOKEN}' >&2; exit 4`);
  // 最後の引数がリモートで動かすシェルで、コマンドは標準入力で届く。ホームだけを差し替えて手元で動かす
  stub("ssh", options.ssh ?? `for last; do :; done; HOME=${studio} "$last"`);
  return {
    session(host: "home" | "studio", path: string, rows: Record_[]) {
      const file = join(host === "home" ? home : studio, ".omp/agent/sessions", path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
      return file;
    },
    run(...args: string[]) {
      const result = Bun.spawnSync([process.execPath, SCRIPT, ...args], {
        env: { HOME: home, TMPDIR: join(root, "tmp"), PATH: `${bin}:/usr/bin:/bin` },
      });
      const stdout = result.stdout.toString();
      const dir = /置き場: ([^（]+)/.exec(stdout)?.[1];
      const files = dir ? readdirSync(join(dir, "sessions")).sort() : [];
      return { exitCode: result.exitCode, stdout, stderr: result.stderr.toString(), dir, files, read: (name: string) => readFileSync(join(dir!, name), "utf8") };
    },
  };
}

test("対象の Issue の実装とその子だけを書き出し、別の Issue の実装はパスだけを示す", () => {
  const env = setup();
  env.session("home", "p/main/Impl.jsonl", [{ type: "session" }, init("1", "issue-implementer", "UTF-8 の NOD-5 を実装。CAP-9 は後"), text("assistant", "対象の本文")]);
  env.session("home", "p/main/Impl/Impl.Task1.jsonl", [init("2", "task-implementer", "Task 1"), text("assistant", "子の本文")]);
  env.session("home", "p/main/Impl/Impl.Review.jsonl", [init("3", "spec-conformance-reviewer", "NOD-5 を照合"), text("assistant", "レビューの本文")]);
  const other = env.session("home", "p/main/Other.jsonl", [init("4", "issue-implementer", "CAP-9 を実装。NOD-5 が前提"), text("assistant", "別の本文")]);
  env.session("home", "p/main/Longer.jsonl", [init("5", "issue-implementer", "NOD-55 を実装"), text("assistant", "番号が長い別の本文")]);

  const result = env.run("NOD-5");

  expect(result.exitCode).toBe(0);
  expect(result.files).toEqual(["01-Impl.md", "02-Impl.Task1.md"]);
  expect(result.read("sessions/01-Impl.md")).toContain("対象の本文");
  expect(result.read("sessions/01-Impl.md")).not.toContain("外に出さない指示");
  expect(result.stdout).toContain(`手元:${other}（対象: CAP-9）`);
  expect(result.stdout).not.toContain("Longer");

  const added = env.run("NOD-5", "--session", other);
  expect(added.files).toEqual(["01-Impl.md", "02-Impl.Task1.md", "03-Other.md"]);
});

test("Studio の記録も子とともに集め、出典には Studio での元のパスを書く", () => {
  const env = setup();
  const path = env.session("studio", "s/it's/Impl.jsonl", [init("1", "issue-implementer", "NOD-5"), text("assistant", "Studio の本文")]);
  env.session("studio", "s/it's/Impl/Impl.T.jsonl", [init("2", "task-implementer", "Task 1"), text("assistant", "Studio の子")]);
  env.session("studio", "s/Other.jsonl", [init("3", "issue-implementer", "CAP-9。NOD-5 が前提"), text("assistant", "別の本文")]);
  env.session("studio", "s/Spec.jsonl", [init("5", "spec-planner", "CAP-9。NOD-5 が前提"), text("assistant", "別の本文")]);
  env.session("studio", "s/Other/Other.T.jsonl", [init("4", "task-implementer", "Task 1"), text("assistant", "別の子の本文")]);

  const result = env.run("NOD-5");

  expect(result.files).toEqual(["01-Impl.md", "02-Impl.T.md"]);
  expect(result.read("sessions/01-Impl.md")).toContain(`元のホスト: studio\n元の記録: ${path}\n`);
  expect(result.read("sessions/02-Impl.T.md")).toContain("Studio の子");
  const left = Bun.spawnSync(["/usr/bin/grep", "-rlE", "別の(子の)?本文", result.dir!]).stdout.toString();
  expect(left).toBe("");
});

test("同じ起動の写しは、続きを含む長いほうだけを残す", () => {
  const env = setup();
  const first = init("1", "issue-implementer", "NOD-5");
  env.session("home", "old/Impl.jsonl", [first, text("assistant", "途中まで")]);
  const longer = env.session("home", "new/Impl.jsonl", [first, text("assistant", "途中まで"), text("assistant", "続き")]);

  const result = env.run("NOD-5");

  expect(result.files).toEqual(["01-Impl.md"]);
  expect(result.read("sessions/01-Impl.md")).toContain(longer);
});

test("各項目は元の記録の行番号を持ち、長い出力は省略した字数と行を示し、既知の形の秘密値を伏せる", () => {
  const env = setup();
  env.session("home", "p/Impl.jsonl", [
    init("1", "issue-implementer", "NOD-5"),
    { type: "message", timestamp: "t", message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: `cat <<E\n${TOKEN}\nE` } }, { type: "toolCall", name: "read", arguments: { path: "a" } }] } },
    text("toolResult", `先頭${"x".repeat(3000)}末尾`, { toolName: "bash", isError: true }),
  ]);

  const body = env.run("NOD-5").read("sessions/01-Impl.md");

  expect(body).toContain("[2 t 呼び出し bash]");
  expect(body).toContain("[2 t 呼び出し read]");
  expect(body).toMatch(/\[3 \S+ 結果 bash（エラー）\]\n先頭x+\n…（1604字を省略。全文は元の記録の 3 行目）…\nx+末尾/);
  expect(body).toContain("［伏せ字: GitHub のトークン］");
  expect(body).not.toContain(TOKEN);
});

test("作業ログと指摘の一覧だけを取り出し、取れなかったものは「取得失敗」とし、応答の中身を出さない", () => {
  const env = setup({ ssh: "exit 255", prUrl: "https://github.com/o/r/pull/7" });
  env.session("home", "p/Impl.jsonl", [init("1", "issue-implementer", "NOD-5")]);

  const result = env.run("NOD-5");

  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("PR のコメント: 取得失敗（gh が終了コード 4 で失敗）");
  expect(result.stdout).toContain("実装の記録の探索（studio）: 取得失敗（ssh が終了コード 255 で失敗）");
  expect(result.stdout + result.stderr).not.toContain(TOKEN);
  expect(result.files).toEqual(["01-Impl.md"]);
  expect(result.read("logs.md")).toContain("## 11 t blocker");
  expect(result.read("logs.md")).not.toContain("普通のコメント");
  expect(result.read("logs.md")).not.toContain(TOKEN);
  expect(result.read("findings-21.md")).toBe("指摘 I1");
  expect(result.stdout).toContain("指摘の一覧: Document 21 → findings-21.md、Document 23 → findings-23.md");
});

test("Issue ID の形でない引数では何も集めず、終了コード 2 で使い方を示す", () => {
  for (const args of [[], ["nod-5"], ["NOD-5; rm"], ["NOD-5", "--session"]]) {
    const result = setup().run(...args);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("使い方");
  }
});

test("長い記録は、項目を欠かさず重ねずに、読み切れる長さのファイルに分ける", () => {
  const env = setup();
  const lines = Array.from({ length: 700 }, (_, index) => text("assistant", `項目${index} ${"x".repeat(1200)}`));
  env.session("home", "p/Impl.jsonl", [init("1", "issue-implementer", "NOD-5"), ...lines]);

  const result = env.run("NOD-5");

  expect(result.files).toEqual(["01-Impl-続き1.md", "01-Impl-続き2.md", "01-Impl.md"]);
  const bodies = ["01-Impl.md", "01-Impl-続き1.md", "01-Impl-続き2.md"].map((name) => result.read(`sessions/${name}`));
  expect(bodies.every((body) => body.length < 410_000)).toBe(true);
  const found = bodies.flatMap((body) => [...body.matchAll(/項目(\d+) /g)].map((match) => Number(match[1])));
  expect(found).toEqual(lines.map((_, index) => index));
});

test("PR のコメントは1件ずつ伏せ、途中で切れた秘密鍵の後ろのコメントを残す", () => {
  const comments = [`引用\n${TOKEN}`, "-----BEGIN PRIVATE KEY-----\nMIIsecret", "後のコメント"];
  const json = comments.map((body) => JSON.stringify({ body })).join("\n");
  const env = setup({ prUrl: "https://github.com/o/r/pull/7", gh: `case "$*" in *pulls/7/comments*) cat <<'JSON'\n${json}\nJSON\n;; esac` });

  const result = env.run("NOD-5");

  expect(result.stdout).toContain("レビュー0件、行コメント3件、会話0件");
  const pr = result.read("pr.jsonl");
  expect(pr).not.toContain(TOKEN);
  expect(pr).not.toContain("MIIsecret");
  expect(pr).toContain("後のコメント");
});

test("Studio で記録を読めないときは、0件ではなく取得失敗とする", () => {
  const env = setup();
  const file = env.session("studio", "s/Impl.jsonl", [init("1", "issue-implementer", "NOD-5")]);
  chmodSync(file, 0o000);

  expect(env.run("NOD-5").stdout).toContain("実装の記録の探索（studio）: 取得失敗");
});
