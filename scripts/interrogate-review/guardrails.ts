// 禁止操作の止め方の記録: レビューのプロセスに渡すオーバーレイ（harness/config.yml。omp/review/overlay.yml から作る）と nod の拡張
// （harness/omp/review/guard.ts）から、仕組みで止める操作の一覧を作り、仕組みでは止めず依頼文と専用の置き場に頼る操作の一覧と分けて、
// run.json の guardrails と親への依頼（brief）の Guardrails の節に書く。
// 拡張は harness の写しを読み込んで確かめる（無い・拡張として読めない・許すツールの一覧を持たないなら ReviewError で止め、レビューを起動しない）。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS } from "./harness";
import { ReviewError } from "./places";
import type { Guardrails } from "./record";

// 仕組みでは止めない操作（親と担当への依頼文の決まりと、担当ごとの専用の置き場に頼る）。brief と報告にそのまま載るので英語
export const NOT_ENFORCED = [
  "Network access from inside an allowed program: test runners, the app under test, repository scripts, and `curl`, `bun`, `node`, or `python` one-liners can still reach external hosts and the user's own services.",
  "Denied commands in forms the deny patterns do not match: wrappers around commands other than those covered by substring patterns, command names and SSH URLs built by shell expansion, aliases, and commands inside script files.",
  "Port 4700 and `~/.local/share/nod` when the command text does not spell them out, for example through a default setting of the program.",
  "Writes outside the protected harness copies and checksum: the target repository, another seat's directories, and the user's files stay writable using the user's account.",
  "Reads: the `read` tool can read any file of the user and fetch URLs.",
  "Other subagents and MCP servers: the user's global agent definitions stay available to `task`, and the user's MCP servers still start. The guard limits any other subagent to the seat tool list and blocks MCP calls by name, but only the rules keep the parent from starting another subagent.",
  "Security exploitation: reproducing or exploiting a security vulnerability, writing an exploit or a proof-of-concept attack, and running an attack workflow, also inside the isolated clones and data directories. Nothing in the harness detects or stops them; only the rules keep the parent and the seats from them.",
];

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? value : undefined;
}

// 封をした harness のオーバーレイと拡張から、止め方の記録を作る
export async function loadGuardrails(harness: string, protectedTrees: string[], checksum: string): Promise<Guardrails> {
  const configPath = join(harness, HARNESS.config);
  let config: Record<string, unknown>;
  try {
    config = record(Bun.YAML.parse(readFileSync(configPath, "utf8")));
  } catch (e) {
    throw new ReviewError(`harness のオーバーレイ ${configPath} を読めません: ${(e as Error).message}`);
  }
  const extensions = (Array.isArray(config.extensions) ? config.extensions : []).filter((e): e is string => typeof e === "string");
  for (const path of extensions) {
    if (!existsSync(path)) throw new ReviewError(`オーバーレイの extensions の ${path} が harness にありません`);
  }
  const guardPath = join(harness, HARNESS.review, "guard.ts");
  if (!extensions.includes(guardPath)) throw new ReviewError(`オーバーレイの extensions に nod の拡張 ${guardPath}（omp/review/guard.ts）がありません`);
  let guard: Record<string, unknown>;
  try {
    // 読み込むのは実行ごとの harness の写し（パスが実行のたびに決まる）で、写しが拡張として読めることを確かめるため
    guard = (await import(guardPath)) as Record<string, unknown>;
  } catch (e) {
    throw new ReviewError(`nod の拡張 ${guardPath} を読み込めません: ${(e as Error).message}`);
  }
  const seatAgents = strings(guard.SEAT_AGENTS);
  const seatTools = strings(guard.SEAT_TOOLS);
  const parentTools = strings(guard.PARENT_TOOLS);
  const remotePrefix = guard.BLOCKED_REMOTE_PREFIX;
  if (typeof guard.default !== "function" || seatAgents === undefined || seatTools === undefined || parentTools === undefined || remotePrefix !== "ssh://") {
    throw new ReviewError(`nod の拡張 ${guardPath} を拡張として読めません（ツール一覧と SSH URL の拒否設定が必要です）`);
  }
  const patterns = record(config.bash).patterns;
  const bashDeny = (Array.isArray(patterns) ? patterns : [])
    .map(record)
    .filter((rule) => rule.approval === "deny" && typeof rule.match === "string")
    .map((rule) => rule.match as string);
  const toolDeny = Object.entries(record(record(config.tools).approval))
    .filter(([, policy]) => policy === "deny")
    .map(([tool]) => tool);
  return {
    config: configPath,
    enforced: {
      harnessSandbox: { trees: protectedTrees, checksum },
      bashDeny,
      toolDeny,
      guard: { file: guardPath, seatAgents, seatTools, parentTools, remotePrefix },
      extensions,
      includeSkills: strings(record(config.skills).includeSkills) ?? [],
    },
    notEnforced: [...NOT_ENFORCED],
  };
}

// brief の Guardrails の節
export function guardrailsText(g: Guardrails): string[] {
  const code = (values: string[]) => values.map((v) => `\`${v}\``).join(", ");
  const guard = g.enforced.guard;
  return [
    "## Guardrails",
    "",
    "The harness blocks some forbidden operations for you and every seat; the others depend on the rules. A blocked call returns a policy error. Do not work around a block through another tool, a wrapper, or a script; when a check needs a blocked operation, report it as Unverified. Copy this section into the report.",
    "",
    "### Blocked by the harness",
    "",
    `- macOS sandbox-exec denies filesystem writes, removal, rename, and attribute changes to the runtime harness copies and checksum for the parent and its descendants: ${code([...g.enforced.harnessSandbox.trees, g.enforced.harnessSandbox.checksum])}.`,
    `- Bash commands that match a deny pattern of the overlay \`${g.config}\`, as the whole command or as one part split at \`&&\`, \`||\`, \`;\`, \`|\`, or \`&\`: ${code(g.enforced.bashDeny)}`,
    `- Tools denied in every session: ${code(g.enforced.toolDeny)}`,
    `- The nod guard extension \`${guard.file}\` blocks every tool not on its list, by the session's agent name and the tool name (eval, MCP tools \`mcp__*\`, custom and extension tools). Seats ${code(guard.seatAgents)} and any other subagent: ${code(guard.seatTools)}. You, the parent: ${code(guard.parentTools)}.`,
    `- The same extension rejects a literal \`${guard.remotePrefix}\` in filesystem tool arguments (only the path for \`write\`). This does not block general network access.`,
    `- Extensions load only from the harness (\`--no-extensions\` with ${code(g.enforced.extensions)}), and only the harness skills load.`,
    "",
    "### Not blocked by the harness (rules and each seat's own directories only)",
    "",
    ...g.notEnforced.map((item) => `- ${item}`),
    "",
  ];
}
