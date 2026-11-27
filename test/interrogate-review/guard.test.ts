// nod の拡張 omp/review/guard.ts を、OMP が拡張を読み込むときと同じ境界（既定の export の factory に pi を渡し、登録された tool_call を
// event と ctx で呼ぶ）で確かめる。実 OMP での効き方（担当のセッションへの読み込み、bash から呼ぶ MCP）は probe-nod125/task3-deny の記録。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import guard from "../../omp/review/guard";
import { parseFrontmatter } from "../../scripts/pstack-omp/frontmatter";
import { REPO } from "./helpers";

type Agent = { kind: "main" | "sub"; id: string; name: string; depth: number; parentId?: string };
type Handler = (event: { toolName: string; input: Record<string, unknown> }, ctx: { agent?: Agent }) => unknown;

function load(): Handler {
  const handlers = new Map<string, Handler>();
  guard({ on: (event: string, handler: Handler) => handlers.set(event, handler) });
  const handler = handlers.get("tool_call");
  if (handler === undefined) throw new Error("tool_call を登録していません");
  return handler;
}

const main: Agent = { kind: "main", id: "Main", name: "main", depth: 0 };
const seat = (name: string): Agent => ({ kind: "sub", id: "Seat", name, depth: 1, parentId: "Main" });
const SEATS = ["interrogate-fable", "interrogate-opus", "interrogate-astra"];

async function call(agent: Agent | undefined, toolName: string, input: Record<string, unknown> = {}): Promise<{ block?: boolean; reason?: string } | undefined> {
  return (await load()(event(toolName, input), agent === undefined ? {} : { agent })) as { block?: boolean; reason?: string } | undefined;
}

function event(toolName: string, input: Record<string, unknown>) {
  return { toolName, input };
}

// 担当の定義の tools（harness に写る omp/content の定義）
function definitionTools(name: string): string[] {
  const frontmatter = parseFrontmatter(readFileSync(join(REPO, "omp/content/agents", `${name}.md`), "utf8"));
  return frontmatter.tools as string[];
}

describe("3体のセッション", () => {
  test.each(SEATS)("%s: 定義の tools と wait は通し、eval・MCP・custom・拡張のツール・task は名前で止める", async (name) => {
    for (const tool of [...definitionTools(name), "wait"]) expect(await call(seat(name), tool)).toBeUndefined();
    for (const tool of ["eval", "mcp__drawio_list_pages", "mcp__sentry_update_issue", "init_experiment", "yt-dlp", "web_search", "task", "github", "browser", "todo"]) {
      const result = await call(seat(name), tool);
      expect(result?.block).toBe(true);
      expect(result?.reason).toContain(name);
      expect(result?.reason).toContain(tool);
    }
  });

  test("bash の command の中身は見ない（push を含むコマンドも拡張では止めない。止めるのはオーバーレイの bash.patterns）", async () => {
    for (const command of ["git push origin HEAD", "gh pr create --title x --body y", "nod issue list", "mcp__drawio_list_pages x.drawio"]) {
      expect(await call(seat("interrogate-opus"), "bash", { command })).toBeUndefined();
    }
  });
});

test("round two: remote filesystem URI arguments are refused before tool execution", async () => {
  const remote = "ssh://fixture.invalid/work";
  for (const agent of [main, ...SEATS.map(seat)]) {
    for (const [tool, input] of [
      ["read", { path: remote }],
      ["grep", { path: remote, pattern: "fixture" }],
      ["glob", { path: remote }],
      ["lsp", { path: remote }],
      ["write", { path: remote, content: "fixture" }],
      ["edit", { input: `*** Begin Patch\n[${remote}#ABCD]\nREM\n*** End Patch` }],
      ["bash", { cwd: remote, command: "pwd" }],
      ["bash", { command: `printf fixture > ${remote}` }],
    ] as const) expect((await call(agent, tool, input))?.block).toBe(true);
    expect(await call(agent, "write", { path: "fixture.txt", content: remote })).toBeUndefined();
  }
});

describe("親（メインのセッション）とほかのセッション", () => {
  test("親は担当の一覧に task と todo を足して通し、eval・MCP・custom・拡張のツールは止める", async () => {
    for (const tool of ["read", "grep", "glob", "bash", "edit", "write", "lsp", "wait", "task", "todo"]) expect(await call(main, tool)).toBeUndefined();
    for (const tool of ["eval", "mcp__gemini_notebook_mcp_note", "run_experiment", "web_search", "ast_edit", "debug", "resolve"]) {
      expect((await call(main, tool))?.block).toBe(true);
    }
  });

  test("3体でも親でもないセッションと、セッションを決められない呼び出しは、担当と同じ一覧で止める（task も止める）", async () => {
    for (const agent of [seat("explore"), seat("code-reviewer-spec"), undefined]) {
      expect(await call(agent, "read")).toBeUndefined();
      expect((await call(agent, "task"))?.block).toBe(true);
      expect((await call(agent, "eval"))?.block).toBe(true);
      expect((await call(agent, "mcp__drawio_list_pages"))?.block).toBe(true);
    }
  });
});
