import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE } from "../src/guide";
import { makeRepo, type NodStdin, registerRepo, runNod, tempDb, tempDir } from "./helpers";

function setupAttachments() {
  const db = tempDb();
  const repo = makeRepo();
  registerRepo(db, repo, "API");
  const root = join(tempDir("nod-attachments-"), "root");
  const nod = (args: string[], actor?: string, stdin?: NodStdin) =>
    runNod(args, { cwd: repo, db, actor, stdin, env: { NOD_ATTACHMENTS_DIR: root } });
  return { repo, root, nod };
}

describe("nod issue attach", () => {
  test("LLM がリンクとファイルを添付し、一覧・詳細で確かめ、削除できる", async () => {
    const { repo, root, nod } = setupAttachments();
    await nod(["issue", "create", "添付の対象"]);
    writeFileSync(join(repo, "result.log"), "ok\n");

    const link = await nod(["issue", "attach", "add", "API-1", "--url", "https://example.com/spec", "--title", "仕様", "--json"], "claude-code");
    expect(link.exitCode).toBe(0);
    expect(link.json).toMatchObject({ kind: "link", url: "https://example.com/spec", title: "仕様", createdBy: "claude-code" });
    const file = await nod(["issue", "attach", "add", "API-1", "--file", "result.log", "--json"], "claude-code");
    expect(file.exitCode).toBe(0);
    expect(file.json).toMatchObject({ kind: "file", fileName: "result.log", size: 3, mime: "text/plain; charset=utf-8" });
    expect(readdirSync(root)).toHaveLength(1);

    const list = await nod(["issue", "attach", "list", "API-1"]);
    expect(list.stdout).toContain(`${link.json.id}  仕様  https://example.com/spec`);
    expect(list.stdout).toContain(`${file.json.id}  result.log  3 B`);
    const shown = await nod(["issue", "show", "API-1"]);
    expect(shown.stdout).toContain("添付:");
    expect(shown.stdout).toContain("仕様");
    expect((await nod(["issue", "show", "API-1", "--json"])).json.attachments).toHaveLength(2);

    expect((await nod(["issue", "attach", "remove", "API-1", String(file.json.id)], "claude-code")).exitCode).toBe(0);
    expect(readdirSync(root)).toEqual([]);
    expect((await nod(["issue", "attach", "list", "API-1", "--json"])).json).toMatchObject([{ id: link.json.id }]);
  });

  test("--url と --file はどちらか一方。危険な URL・symlink・無い添付はエラーコードを返す", async () => {
    const { repo, root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    writeFileSync(join(repo, "a.txt"), "x");
    symlinkSync(join(repo, "a.txt"), join(repo, "link.txt"));
    const code = async (args: string[]) => (await nod([...args, "--json"])).json?.error?.code;
    expect(await code(["issue", "attach", "add", "API-1"])).toBe("INVALID_ARGS");
    expect(await code(["issue", "attach", "add", "API-1", "--url", "https://e.com", "--file", "a.txt"])).toBe("INVALID_ARGS");
    expect(await code(["issue", "attach", "add", "API-1", "--url", "javascript:alert(1)"])).toBe("INVALID_ARGS");
    expect(await code(["issue", "attach", "add", "API-1", "--file", "link.txt"])).toBe("INVALID_ARGS");
    expect(await code(["issue", "attach", "add", "API-1", "--file", "none.txt"])).toBe("FILE_NOT_FOUND");
    expect(await code(["issue", "attach", "remove", "API-1", "9"])).toBe("NOT_FOUND");
    expect(await code(["issue", "attach", "remove", "API-1", "x"])).toBe("INVALID_ARGS");
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });

  test("アーカイブ中は追加できない", async () => {
    const { nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    await nod(["issue", "archive", "API-1"]);
    const r = await nod(["issue", "attach", "add", "API-1", "--url", "https://e.com", "--json"]);
    expect(r.json.error.code).toBe("ISSUE_ARCHIVED");
  });
});

describe("nod issue attach add --file -（標準入力）", () => {
  test("改行と NUL を含むバイト列が、--name のファイル名と種類の同じバイト列の添付になる", async () => {
    const { root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0xff, 0x0a, 0x00]);

    const r = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "shot.png", "--title", "修正後の画面", "--json"], "claude-code", bytes);
    expect(r.exitCode).toBe(0);
    expect(r.json).toMatchObject({ kind: "file", fileName: "shot.png", mime: "image/png", size: bytes.length, title: "修正後の画面" });
    const [dir] = readdirSync(root);
    expect(readFileSync(join(root, dir as string, "shot.png")).equals(bytes)).toBe(true);

    const untitled = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "out.log", "--json"], "claude-code", "a\nb\n");
    expect(untitled.json).toMatchObject({ kind: "file", fileName: "out.log", mime: "text/plain; charset=utf-8", size: 4, title: null });
    expect((await nod(["issue", "attach", "list", "API-1"])).stdout).toContain(`${untitled.json.id}  out.log  4 B`);
  });

  test("- で始まる名前は --name=<名前> の形で、別のオプションとして読まれずにその名前で添付できる", async () => {
    const { nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    for (const name of ["-weekly's.log", "-w.png", "--x.png", "-V.log", "-h.png", "-.png"]) {
      const r = await nod(["issue", "attach", "add", "API-1", "--file", "-", `--name=${name}`, "--json"], "claude-code", `content of ${name}\n`);
      expect(r.exitCode).toBe(0);
      expect(r.json).toMatchObject({ kind: "file", fileName: name, size: Buffer.byteLength(`content of ${name}\n`) });
    }
  });

  test("--name の欠落・併用・/ を含む名前・使えない拡張子・無い Issue は、標準入力を読まずにエラーになり、添付を作らない", async () => {
    const { repo, root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    writeFileSync(join(repo, "a.log"), "x");
    // 標準入力は開いたままにする。読もうとすると待ち続けて、エラーコードが返らない
    const code = async (args: string[]) => {
      const r = await nod(["issue", "attach", "add", ...args, "--json"], undefined, { open: new Uint8Array() });
      expect(r.exitCode).not.toBe(0);
      return r.json?.error?.code;
    };
    expect(await code(["API-1", "--file", "-"])).toBe("INVALID_ARGS");
    expect(await code(["API-1", "--file", "-", "--name", "dir/a.png"])).toBe("INVALID_ARGS");
    expect(await code(["API-1", "--file", "-", "--name", "a.exe"])).toBe("INVALID_ARGS");
    expect(await code(["API-1", "--url", "https://example.com", "--name", "a.png"])).toBe("INVALID_ARGS");
    expect(await code(["API-1", "--file", "a.log", "--name", "a.png"])).toBe("INVALID_ARGS");
    expect(await code(["API-9", "--file", "-", "--name", "a.png"])).toBe("NOT_FOUND");

    expect((await nod(["issue", "attach", "list", "API-1", "--json"])).json).toEqual([]);
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });

  test("上限を超える標準入力は、超えた時点で読むのをやめてエラーになり、添付ディレクトリにも DB にも何も残らない", async () => {
    const { root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    // 書いたあとも閉じない。終わりまで読もうとすると待ち続けるので、上限を超えた時点で止めたことが分かる
    const over = new Uint8Array(10 * 1024 * 1024 + 1);
    const r = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "big.png", "--json"], undefined, { open: over });
    expect(r.exitCode).toBe(1);
    expect(r.json.error.code).toBe("INVALID_ARGS");
    expect(r.json.error.message).toContain("標準入力");
    expect(r.json.error.message).toContain("上限 10MB");

    expect((await nod(["issue", "attach", "list", "API-1", "--json"])).json).toEqual([]);
    expect((await nod(["issue", "show", "API-1"])).stdout).not.toContain("添付した");
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });

  test("上限は --name の拡張子で決まり、録画は 10MB を超えても添付できる。0 バイトも添付できる", async () => {
    const { nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    const video = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "demo.mp4", "--json"], undefined, new Uint8Array(11 * 1024 * 1024));
    expect(video.json).toMatchObject({ kind: "file", fileName: "demo.mp4", mime: "video/mp4", size: 11 * 1024 * 1024 });
    const empty = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "empty.log", "--json"], undefined, "");
    expect(empty.json).toMatchObject({ kind: "file", fileName: "empty.log", size: 0 });
  });

  test("非ブロッキングの標準入力で入力が途切れても、終わりまで待って同じバイト列を添付する", async () => {
    const { root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    const chunks = [Buffer.from("first\n"), Buffer.from("second\n")];

    const r = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "run.log", "--json"], undefined, { nonblocking: chunks });

    expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(r.json).toMatchObject({ kind: "file", fileName: "run.log", size: 13 });
    const [dir] = readdirSync(root);
    expect(readFileSync(join(root, dir as string, "run.log"), "utf8")).toBe("first\nsecond\n");
  });

  test("issue show の Activity で、標準入力の添付は「元: 標準入力」、パスの添付は「元: <パス>」で、リンクには元が出ない", async () => {
    const { repo, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    writeFileSync(join(repo, "result.log"), "ok\n");
    await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "shot.png"], "claude-code", "PNG");
    await nod(["issue", "attach", "add", "API-1", "--file", "result.log"], "claude-code");
    await nod(["issue", "attach", "add", "API-1", "--url", "https://example.com/spec"], "claude-code");

    const lines = (await nod(["issue", "show", "API-1"])).stdout.split("\n");
    const lineOf = (text: string) => lines.find((l) => l.includes(text)) ?? "";
    expect(lineOf("ファイルを添付した：shot.png")).toEndWith("ファイルを添付した：shot.png（元: 標準入力）");
    expect(lineOf("ファイルを添付した：result.log")).toEndWith(`ファイルを添付した：result.log（元: ${join(repo, "result.log")}）`);
    expect(lineOf("リンクを添付した：example.com")).toEndWith("リンクを添付した：example.com");
    expect(lines.filter((l) => l.includes("標準入力"))).toHaveLength(1);
  });

  test("標準入力が端末なら、入力を待たずにエラーで終わり、添付を作らない", async () => {
    const { root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    const started = Date.now();
    // 擬似端末の中で起動する。端末を読んでしまうと（script が EOF を送るので）0 バイトの添付ができ、終了コード 0 になる
    const r = await nod(["issue", "attach", "add", "API-1", "--file", "-", "--name", "a.png"], undefined, "tty");
    expect(Date.now() - started).toBeLessThan(8000);
    expect(r.exitCode).toBe(1);
    expect(r.stdout + r.stderr).toContain("標準入力が端末です");
    expect((await nod(["issue", "attach", "list", "API-1", "--json"])).json).toEqual([]);
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });
});

describe("nod attachments gc と Workspace の削除", () => {
  test("gc は参照されないディレクトリだけを消し、--dry-run では消さない。Workspace の削除で添付ファイルも消える", async () => {
    const { repo, root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    writeFileSync(join(repo, "a.txt"), "x");
    expect((await nod(["issue", "attach", "add", "API-1", "--file", "a.txt"])).exitCode).toBe(0);
    const orphan = "00000000-0000-4000-8000-000000000000";
    mkdirSync(join(root, orphan));
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(root, orphan), old, old);

    const dry = await nod(["attachments", "gc", "--dry-run", "--json"]);
    expect(dry.json).toMatchObject({ removed: [orphan], dryRun: true });
    expect(existsSync(join(root, orphan))).toBe(true);
    const run = await nod(["attachments", "gc"]);
    expect(run.stdout).toContain("1 件を消しました");
    expect(readdirSync(root)).toHaveLength(1);

    expect((await nod(["workspace", "remove", "API", "--yes"])).exitCode).toBe(0);
    expect(readdirSync(root)).toEqual([]);
  });

  test("LLM は録画（mp4・webm）を Workspace の中から添付できる", async () => {
    const { repo, nod } = setupAttachments();
    await nod(["issue", "create", "録画の対象"]);
    writeFileSync(join(repo, "demo.mp4"), "MP4");
    writeFileSync(join(repo, "demo.webm"), "WEBM");
    const mp4 = await nod(["issue", "attach", "add", "API-1", "--file", "demo.mp4", "--json"], "claude-code");
    expect(mp4.json).toMatchObject({ kind: "file", fileName: "demo.mp4", mime: "video/mp4" });
    const webm = await nod(["issue", "attach", "add", "API-1", "--file", "demo.webm", "--json"], "claude-code");
    expect(webm.json).toMatchObject({ kind: "file", fileName: "demo.webm", mime: "video/webm" });
  });

  test(". で始まるディレクトリの中のファイルは添付できない", async () => {
    const { repo, root, nod } = setupAttachments();
    await nod(["issue", "create", "a"]);
    mkdirSync(join(repo, ".secrets"));
    writeFileSync(join(repo, ".secrets", "token.txt"), "x");
    expect((await nod(["issue", "attach", "add", "API-1", "--file", ".secrets/token.txt", "--json"])).json.error.code).toBe("INVALID_ARGS");
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });
});

test("手引きに添付の使い方と Document との使い分けを書く", () => {
  expect(GUIDE).toContain("nod issue attach add <id> --url");
  expect(GUIDE).toContain("nod issue attach add <id> --file");
  expect(GUIDE).toContain("nod issue attach remove");
  expect(GUIDE).toContain("NOD_ATTACHMENTS_DIR");
  expect(GUIDE).toContain("登録済み Workspace か OS の一時ディレクトリの下");
  expect(GUIDE).toContain("mp4/webm は 100MB まで");
});

test("手引きと --help に、標準入力から添付する形と、標準入力では場所の制限がかからない注意を書く", async () => {
  const { nod } = setupAttachments();
  const guide = (await nod(["skills", "get", "nod"])).stdout;
  expect(guide).toContain("nod issue attach add <id> --file - --name <ファイル名> [--title <表示名>] < <ファイル>");
  expect(guide).toContain("標準入力では元ファイルの場所の制限がかからないので、認証情報");
  expect(guide).toContain("登録済み Workspace か OS の一時ディレクトリの下");
  expect(guide).toContain("名前が - で始まるときは `--name=<ファイル名>` の形で渡す");
  const help = (await nod(["issue", "attach", "add", "--help"])).stdout;
  expect(help).toContain("--name <fileName>");
  expect(help).toContain("- なら標準入力から読み");
});
