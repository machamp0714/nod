// issue-retro が振り返る材料を集め、読む部分だけを一時ディレクトリに書き出す。
// 使い方: bun scripts/issue-retro-collect.ts <Issue ID> [--session <記録の元のパス>]...
// 標準出力に、書き出したものと取得できなかったものの一覧を Markdown で出す。nod・GitHub・元の記録は変えない。
//
// 実装の記録は、issue-implementer への依頼で最初に挙がる Issue ID が対象と一致するものだけを書き出す。
// 一致しないが対象に触れている記録は、本文を書き出さず一覧に出す。--session で指定すれば書き出す。
// 終了コード: 0 は完了（一部の取得失敗を含む）、1 は Issue を読めない、2 は引数の誤り。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { maskSecrets } from "../packages/core/src/work-log";

const STUDIO = "studio";
const SESSIONS = ".omp/agent/sessions";
// 相手のログインシェルの違いを受けないよう、コマンドは標準入力で /bin/sh に渡す
const SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", STUDIO, "/bin/sh"];
// 1つの出力を全部載せると読む担当の文脈があふれる。失敗の要点が出やすい先頭と末尾を残す
const HEAD = 900;
const TAIL = 500;
// 読む担当が1体で読み切れる長さに分ける
const PART = 400_000;

interface Row {
  line: number;
  type: string;
  id?: string;
  timestamp?: string;
  agent?: string;
  task?: string;
  context?: string;
  content?: unknown;
  customType?: string;
  message?: { role: string; content: unknown; toolName?: string; isError?: boolean };
}

interface Session {
  host: string;
  /** 元のホストでの絶対パス。出典に使う */
  path: string;
  /** 実際に読むパス。Studio の記録は写し */
  local: string;
  init: Row;
  rows: Row[];
  size: number;
}

// 失敗した応答や stderr には認証情報が混ざりうるので、終了コードだけを示す
function run(cmd: string[], input = ""): string {
  const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore", stdin: Buffer.from(input) });
  if (result.exitCode !== 0) throw new Error(`${cmd[0]} が終了コード ${result.exitCode} で失敗`);
  return result.stdout.toString();
}

function parseArgs(argv: string[]): { issueId: string; extra: Set<string> } | null {
  const [issueId, ...rest] = argv;
  if (!issueId || !/^[A-Z][A-Z0-9]*-\d+$/.test(issueId) || rest.length % 2 !== 0) return null;
  const extra = new Set<string>();
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] !== "--session") return null;
    extra.add(rest[i + 1]!);
  }
  return { issueId, extra };
}

function clip(text: string, line: number): string {
  const masked = maskSecrets(text);
  if (masked.length <= HEAD + TAIL) return masked;
  const omitted = masked.length - HEAD - TAIL;
  return `${masked.slice(0, HEAD)}\n…（${omitted}字を省略。全文は元の記録の ${line} 行目）…\n${masked.slice(-TAIL)}`;
}

/** JSON にすると改行が \\n の2文字になり、行頭の秘密値を見つけられない。文字列ごとに伏せてから JSON にする */
function maskedJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => (typeof item === "string" ? maskSecrets(item) : item));
}

function readRows(path: string): Row[] {
  const rows: Row[] = [];
  readFileSync(path, "utf8").split("\n").forEach((text, index) => {
    if (!text) return;
    try {
      rows.push({ ...(JSON.parse(text) as Omit<Row, "line">), line: index + 1 });
    } catch {
      // 実行中の記録の末尾は書きかけのことがある。欠けたと分かるように残す
      rows.push({ line: index + 1, type: "unreadable" });
    }
  });
  return rows;
}

function parts(content: unknown): Record<string, unknown>[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
}

function renderRow(row: Row): string[] {
  const entry = (label: string, text: string) => `[${row.line} ${row.timestamp ?? ""} ${label}]\n${clip(text, row.line)}`;
  if (row.type === "unreadable") return [`[${row.line} 読めない行]`];
  if (row.type === "compaction") return [`[${row.line} ${row.timestamp ?? ""} 文脈の圧縮]`];
  if (row.type === "custom_message") return parts(row.content).map((part) => entry(row.customType ?? "通知", String(part.text ?? "")));
  if (row.type !== "message" || !row.message) return [];
  const { role, content, toolName, isError } = row.message;
  return parts(content).map((part) => {
    if (part.type === "toolCall") return entry(`呼び出し ${part.name}`, maskedJson(part.arguments));
    if (part.type === "thinking") return entry("思考", String(part.thinking ?? ""));
    if (part.type !== "text") return `[${row.line} ${row.timestamp ?? ""} ${String(part.type)}]`;
    return entry(role === "toolResult" ? `結果 ${toolName}${isError ? "（エラー）" : ""}` : role, String(part.text ?? ""));
  });
}

/** 項目の途中では切らずに、PART 字までのまとまりに分ける */
function split(entries: string[]): string[] {
  const texts: string[] = [];
  let current: string[] = [];
  let length = 0;
  for (const entry of entries) {
    if (length + entry.length > PART && current.length > 0) {
      texts.push(current.join("\n\n"));
      current = [];
      length = 0;
    }
    current.push(entry);
    length += entry.length;
  }
  return [...texts, current.join("\n\n")];
}

/** 依頼で最初に挙がる Issue の ID。UTF-8 や SHA-256 を拾わないよう、実在する Workspace のキーに限る */
function targetOf(init: Row, keys: string[]): string | undefined {
  const pattern = new RegExp(`\\b(?:${keys.join("|")})-\\d+\\b`);
  return pattern.exec(init.task ?? "")?.[0] ?? pattern.exec(init.context ?? "")?.[0];
}

// issue-implementer への依頼に対象の ID がある記録だけに絞る。保存先は数 GB あるので、全部を読み込まない
function findScript(issueId: string): string {
  const init = '^\\{"type":"session_init".*';
  return [
    `cd "$HOME/${SESSIONS}" || exit 1`,
    `found=$(LC_ALL=C grep -rlE '${init}${issueId}([^0-9]|$)' . --include='*.jsonl') || [ $? -eq 1 ] || exit 1`,
    `[ -z "$found" ] || printf '%s\\n' "$found" | while IFS= read -r file; do`,
    `  LC_ALL=C grep -qE '${init}"agent":"issue-implementer"' "$file"`,
    `  case $? in 0) printf '%s\\n' "$file" ;; 1) ;; *) exit 1 ;; esac`,
    "done",
  ].join("\n");
}

function findLocal(issueId: string): { path: string; local: string }[] {
  const root = join(homedir(), SESSIONS);
  return run(["/bin/sh"], findScript(issueId)).split("\n").filter(Boolean)
    .map((relative) => join(root, relative)).map((path) => ({ path, local: path }));
}

function findStudio(issueId: string, dir: string): { path: string; local: string }[] {
  const found = run(SSH, `echo "$HOME"; ${findScript(issueId)}`).split("\n").filter(Boolean);
  const home = found.shift()!;
  if (found.length === 0) return [];
  const copy = join(dir, "studio");
  mkdirSync(copy);
  // 子の記録は、親の記録から拡張子を除いたディレクトリにある
  const quoted = found.flatMap((path) => [path, path.replace(/\.jsonl$/, "")]).map((path) => `'${path.replaceAll("'", "'\\''")}'`);
  const archive = join(dir, "studio.tar");
  const list = `cd "$HOME/${SESSIONS}" && for p in ${quoted.join(" ")}; do [ -e "$p" ] && printf '%s\\n' "$p"; done | tar -cf - -T -`;
  const tar = Bun.spawnSync(SSH, { stdout: Bun.file(archive), stderr: "ignore", stdin: Buffer.from(list) });
  if (tar.exitCode !== 0) throw new Error(`ssh が終了コード ${tar.exitCode} で失敗`);
  run(["tar", "-xf", archive, "-C", copy]);
  rmSync(archive);
  return found.map((path) => ({ path: join(home, SESSIONS, path), local: join(copy, path) }));
}

function load(host: string, file: { path: string; local: string }, agent: string): Session | null {
  const rows = readRows(file.local);
  const init = rows.find((row) => row.type === "session_init");
  if (init?.agent !== agent) return null;
  return { host, ...file, init, rows, size: statSync(file.local).size };
}

/** 再開や分岐で同じ起動が複数の場所に写されるので、いちばん長いものだけを残す */
function dedupe(sessions: Session[]): Session[] {
  const byLaunch = new Map<string, Session>();
  for (const session of sessions) {
    const key = `${session.init.id} ${session.init.timestamp}`;
    const known = byLaunch.get(key);
    if (!known || session.size > known.size) byLaunch.set(key, session);
  }
  return [...byLaunch.values()].sort((a, b) => (a.init.timestamp ?? "").localeCompare(b.init.timestamp ?? ""));
}

function childrenOf(parent: Session): Session[] {
  const dir = parent.local.replace(/\.jsonl$/, "");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith(".jsonl")).flatMap((name) => {
    const file = { path: join(parent.path.replace(/\.jsonl$/, ""), name), local: join(dir, name) };
    return load(parent.host, file, "task-implementer") ?? [];
  });
}

function collect(issueId: string, extra: Set<string>): string {
  const issue = JSON.parse(run(["nod", "issue", "show", issueId, "--json"]));
  const keys = (JSON.parse(run(["nod", "workspace", "list", "--json"])) as { key: string }[]).map((workspace) => workspace.key);
  const dir = mkdtempSync(join(tmpdir(), "issue-retro-"));
  const out = [`# ${issueId} の材料`, "", `- 置き場: ${dir}（読み終えたら消す）`];
  const attempt = (label: string, action: () => string) => {
    try {
      out.push(`- ${label}: ${action()}`);
    } catch (error) {
      out.push(`- ${label}: 取得失敗（${(error as Error).message}）`);
    }
  };

  attempt("作業ログ", () => {
    const logs = (issue.activity as { id: number; at: string; kind: string; logKind?: string; body: string }[])
      .filter((item) => item.kind === "comment" && item.logKind);
    writeFileSync(join(dir, "logs.md"), logs.map((log) => `## ${log.id} ${log.at} ${log.logKind}\n\n${maskSecrets(log.body)}\n`).join("\n"));
    return `${logs.length}件 → logs.md`;
  });

  attempt("指摘の一覧", () => {
    const docs = (issue.documents as { id: number; path: string }[]).filter((doc) => doc.path.toLowerCase().endsWith("-interrogate-findings.md"));
    if (docs.length === 0) return "なし";
    return docs.map((doc) => {
      const name = `findings-${doc.id}.md`;
      writeFileSync(join(dir, name), maskSecrets(JSON.parse(run(["nod", "doc", "show", String(doc.id), "--json"])).content));
      return `Document ${doc.id} → ${name}`;
    }).join("、");
  });

  attempt("PR のコメント", () => {
    if (!issue.prUrl) return "登録された PR なし";
    const url = new URL(issue.prUrl);
    const [, owner, repo, , number] = url.pathname.split("/");
    const fields = "{url: .html_url, user: .user.login, state, path, line, body}";
    const comments = [`pulls/${number}/reviews`, `pulls/${number}/comments`, `issues/${number}/comments`].map((path) =>
      run(["gh", "api", "--hostname", url.hostname, "--method", "GET", "--paginate", `repos/${owner}/${repo}/${path}`, "--jq", `.[] | ${fields}`]));
    const rows = comments.map((text) => text.split("\n").filter(Boolean).map((line) => maskedJson(JSON.parse(line))));
    writeFileSync(join(dir, "pr.jsonl"), rows.flat().map((line) => `${line}\n`).join(""));
    const counts = rows.map((lines) => lines.length);
    return `${issue.prUrl} レビュー${counts[0]}件、行コメント${counts[1]}件、会話${counts[2]}件 → pr.jsonl`;
  });

  const found: Session[] = [];
  for (const [host, find] of [["手元", findLocal], [STUDIO, findStudio]] as const) {
    attempt(`実装の記録の探索（${host}）`, () => {
      const sessions = find(issueId, dir).flatMap((file) => load(host, file, "issue-implementer") ?? []);
      found.push(...sessions);
      return `${sessions.length}件`;
    });
  }
  const isTarget = (session: Session) => targetOf(session.init, keys) === issueId || extra.has(session.path);
  const sessions = dedupe(found.filter(isTarget)).flatMap((parent) => [parent, ...dedupe(childrenOf(parent))]);
  const others = found.filter((session) => !isTarget(session));
  const mentions = dedupe(others);
  // Studio から写した別の Issue の記録は、担当が読めないように消す
  for (const { local } of others.filter((session) => session.host === STUDIO)) {
    rmSync(local);
    rmSync(local.replace(/\.jsonl$/, ""), { recursive: true, force: true });
  }

  out.push("", `## 実装の記録（${sessions.length}件）`, "");
  mkdirSync(join(dir, "sessions"));
  sessions.forEach((session, index) => {
    const name = `sessions/${String(index + 1).padStart(2, "0")}-${basename(session.path, ".jsonl")}`;
    const source = `元のホスト: ${session.host}\n元の記録: ${session.path}\n実際に読めるパス: ${session.local}`;
    const files = split(session.rows.flatMap(renderRow)).map((body, part) => {
      const file = part === 0 ? `${name}.md` : `${name}-続き${part}.md`;
      writeFileSync(join(dir, file), `${source}\n\n${body}\n`);
      return `${file}（${body.length}字）`;
    });
    out.push(`- ${files.join("、")} — ${session.init.agent}、${session.init.timestamp}、${session.host}:${session.path}`);
  });
  if (mentions.length > 0) {
    out.push("", "## 言及だけの記録（別の Issue の実装とみなし、書き出していない）", "");
    for (const session of mentions) out.push(`- ${session.host}:${session.path}（対象: ${targetOf(session.init, keys) ?? "不明"}）`);
  }
  return out.join("\n");
}

const args = parseArgs(process.argv.slice(2));
if (!args) {
  console.error("使い方: bun scripts/issue-retro-collect.ts <Issue ID> [--session <記録の元のパス>]...");
  process.exit(2);
}
try {
  console.log(collect(args.issueId, args.extra));
} catch (error) {
  console.error(`材料を集められません: ${(error as Error).message}`);
  process.exit(1);
}
