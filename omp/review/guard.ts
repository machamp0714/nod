// nod の拡張: interrogate-review のレビューのプロセス（親と3体）だけに読み込む。launcher（scripts/interrogate-review/start.ts）が harness の写しを
// --no-extensions と -e で渡し、オーバーレイの extensions にも同じパスを書く。利用者の通常のセッションには入らない。
// tool_call で、許す名前の一覧に無いツール（eval、MCP、custom・拡張など）と、組み込みの SSH URL を含むファイル操作を止める。
// bash の command は SSH URL の文字列だけを見て、コマンド一般は解釈しない。
// 一覧は名前で持ち、harness の外のものを読み込まない（写しだけで動く）。セッションを決められなければ、いちばん狭い一覧（担当）で止める。
// OMP は tool_call の handler の例外とタイムアウトを fail-closed で扱う（呼び出しを止める）。

// 3体の担当の定義の名前（omp/content/agents/interrogate-*.md の name）
export const SEAT_AGENTS = ["interrogate-fable", "interrogate-opus", "interrogate-astra"] as const;

// 担当に許すツール: 定義の tools と、OMP が非同期の bash を待つために足す wait
export const SEAT_TOOLS: readonly string[] = ["read", "grep", "glob", "bash", "edit", "write", "lsp", "wait"];

// 親（レビューのプロセスのメインのセッション）に許すツール: 担当の一覧と、3体を起動する task、作業の一覧の todo
export const PARENT_TOOLS: readonly string[] = [...SEAT_TOOLS, "task", "todo"];

// OMP 19.2.1 registers ssh:// for remote filesystem access even without an ssh.json.
export const BLOCKED_REMOTE_PREFIX = "ssh://";
const FILE_TOOLS = ["read", "grep", "glob", "bash", "edit", "write", "lsp"];

function containsRemote(value: unknown): boolean {
  if (typeof value === "string") return value.toLowerCase().includes(BLOCKED_REMOTE_PREFIX);
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(containsRemote);
}

function remoteInput(toolName: string, input: Record<string, unknown> | undefined): boolean {
  if (input === undefined || !FILE_TOOLS.includes(toolName)) return false;
  if (toolName === "write") return containsRemote(input.path);
  // Edit has several wire formats (including a raw patch containing file paths).
  return containsRemote(input);
}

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
  on(event: "tool_call", handler: (event: { toolName: string; input?: Record<string, unknown> }, ctx: { agent?: AgentInfo }) => { block: true; reason: string } | undefined): void;
}

export default function guard(pi: ExtensionApi): void {
  pi.on("tool_call", (event, ctx) => {
    const reason = blockReason(ctx.agent, event.toolName)
      ?? (remoteInput(event.toolName, event.input) ? `nod interrogate-review guard: ${BLOCKED_REMOTE_PREFIX} is not allowed in this tool input. If a check needs it, report the check as Unverified.` : undefined);
    return reason === undefined ? undefined : { block: true, reason };
  });
}
