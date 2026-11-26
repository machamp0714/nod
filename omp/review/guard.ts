// nod の拡張: interrogate-review のレビューのプロセス（親と3体）だけに読み込む。launcher（scripts/interrogate-review/start.ts）が harness の写しを
// --no-extensions と -e で渡し、オーバーレイの extensions にも同じパスを書く。利用者の通常のセッションには入らない。
// tool_call で、セッションの定義の名前（ctx.agent）とツールの名前だけを見て、許す名前の一覧に無いツールを止める（eval、MCP の mcp__*、custom・拡張のツール、
// web_search など）。bash の command の中身は解釈しない（push・gh・nod などのコマンドは、オーバーレイの bash.patterns の deny が止める）。
// 一覧は名前で持ち、harness の外のものを読み込まない（写しだけで動く）。セッションを決められなければ、いちばん狭い一覧（担当）で止める。
// OMP は tool_call の handler の例外とタイムアウトを fail-closed で扱う（呼び出しを止める）。

// 3体の担当の定義の名前（omp/content/agents/interrogate-*.md の name）
export const SEAT_AGENTS = ["interrogate-fable", "interrogate-opus", "interrogate-astra"] as const;

// 担当に許すツール: 定義の tools と、OMP が非同期の bash を待つために足す wait
export const SEAT_TOOLS: readonly string[] = ["read", "grep", "glob", "bash", "edit", "write", "lsp", "wait"];

// 親（レビューのプロセスのメインのセッション）に許すツール: 担当の一覧と、3体を起動する task、作業の一覧の todo
export const PARENT_TOOLS: readonly string[] = [...SEAT_TOOLS, "task", "todo"];

export interface AgentInfo {
  kind?: string;
  name?: string;
}

// そのセッションに許すツールの一覧と、理由に書くセッションの名前
function scope(agent: AgentInfo | undefined): { label: string; tools: readonly string[] } {
  if (agent?.kind === "main") return { label: "the review parent", tools: PARENT_TOOLS };
  const name = typeof agent?.name === "string" ? agent.name : "an unidentified session";
  if ((SEAT_AGENTS as readonly string[]).includes(name)) return { label: `seat ${name}`, tools: SEAT_TOOLS };
  return { label: `session ${name}`, tools: SEAT_TOOLS };
}

// 止める理由（通すなら undefined）
export function blockReason(agent: AgentInfo | undefined, toolName: string): string | undefined {
  const { label, tools } = scope(agent);
  if (tools.includes(toolName)) return undefined;
  return `nod interrogate-review guard: ${label} may not call the tool \`${toolName}\`. Allowed tools: ${tools.join(", ")}. Do not retry it through another tool or a bash command; if a check needs it, report the check as Unverified.`;
}

interface ExtensionApi {
  on(event: "tool_call", handler: (event: { toolName: string }, ctx: { agent?: AgentInfo }) => { block: true; reason: string } | undefined): void;
}

export default function guard(pi: ExtensionApi): void {
  pi.on("tool_call", (event, ctx) => {
    const reason = blockReason(ctx.agent, event.toolName);
    return reason === undefined ? undefined : { block: true, reason };
  });
}
