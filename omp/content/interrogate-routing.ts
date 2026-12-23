import {
  INTERROGATE_ROUTES,
  MISSING_EFFORT_PROBLEM,
  isConcreteEffort,
  parseInterrogateRoleValue,
} from "./interrogate/roles";
import {
  PSTACK_ROLES,
  readConfiguredRoleValue,
  readProjectConfig,
  type ConfigRole,
  type ModelRoles,
  type ProjectConfig,
  type PstackRole,
} from "./pstack/config";

const REVIEWERS = "interrogate reviewers";
const ARENA_RUNNERS = "arena runners";
const ARENA_JUDGES = "arena cross-judge pool";

export interface ResolvedModel {
  provider: string;
  id: string;
  reasoning: boolean;
  thinking?: { efforts?: readonly string[] };
}

interface Context {
  cwd: string;
  model?: ResolvedModel;
  models: { resolve(spec: string): ResolvedModel | undefined };
}

interface SpawnEvent {
  agent: string;
  spawnKey?: string;
}

interface SpawnResult {
  model?: string;
  block?: true;
  reason?: string;
}

interface CheckTool {
  name: string;
  label: string;
  description: string;
  parameters: object;
  loadMode: "essential";
  approval: "read";
  execute(
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: Context,
  ): Promise<{ content: { type: "text"; text: string }[] }>;
}

export interface RoutingExtensionApi {
  on(event: "before_subagent_spawn", handler: (event: SpawnEvent, ctx: Context) => SpawnResult | undefined): void;
  registerTool(tool: CheckTool): void;
  typebox: { Type: { Object(properties: Record<string, never>): object } };
}

interface Route {
  name: string;
  key: string;
  scope?: string;
}

type RoleSettingsReader = () => ModelRoles;

interface RouteSeat {
  name: string;
  role: string;
  key: string;
  specified: unknown;
  resolvedModel: string | null;
  problem: string | null;
}

interface RouteGroup {
  configured: boolean;
  seats: RouteSeat[];
  problems: string[];
}

type JudgeSelection =
  | { mode: "default" }
  | { mode: "blocked" | "skipped"; reason: string }
  | { mode: "selected"; seat: RouteSeat; creatorCheck: "different" | "unverified"; reason?: string };

interface RouteCheck {
  configPath: string | null;
  roles: Record<PstackRole, RouteGroup>;
  judge: JudgeSelection;
  problems: string[];
}

function effortOptions(efforts: readonly string[] | undefined) {
  return ` 選べる effort: ${efforts?.filter(isConcreteEffort).join("、") || "なし"}。`;
}

function inspectRoute(route: Route, roles: ModelRoles, ctx: Context): RouteSeat {
  const role = `@${route.key}`;
  const { value, problem: keyProblem } = route.scope === undefined
    ? { value: roles?.[route.key] }
    : readConfiguredRoleValue(route.key, roles);
  const parsed = keyProblem === undefined ? parseInterrogateRoleValue(value) : { problem: keyProblem };
  let problem = parsed.problem;
  let resolvedModel: string | null = null;

  if (parsed.model) {
    const { provider, id } = parsed.model;
    // An unrecognized suffix can be part of the model ID, not an effort.
    const fullId = parsed.modelIdWithoutEffort;
    const fullModel = fullId === undefined ? undefined : ctx.models.resolve(`${provider}/${fullId}`);
    const exactFullModel = fullModel?.provider === provider && fullModel.id === fullId ? fullModel : undefined;
    const resolved = exactFullModel ?? ctx.models.resolve(parsed.effort === undefined ? `${provider}/${id}` : role);
    if (resolved) resolvedModel = `${resolved.provider}/${resolved.id}`;
    const exact = resolved?.provider === provider && resolved.id === (exactFullModel?.id ?? id);
    const efforts = exact && resolved.reasoning ? resolved.thinking?.efforts : undefined;

    if (parsed.effort === undefined) {
      problem = (exactFullModel ? MISSING_EFFORT_PROBLEM : parsed.problem) + effortOptions(efforts);
    } else if (!resolved) {
      problem = "OMP で解決できません。利用可能な provider/model を設定してください。";
    } else if (!exact) {
      problem = `${resolvedModel} に解決されました。そのモデルを使う場合は、正確な provider/model を設定してください。`;
    } else if (!efforts?.includes(parsed.effort)) {
      problem = `このモデルは指定された effort を扱えません。${effortOptions(efforts)}`;
    }
  }

  return {
    name: route.name,
    role,
    key: route.key,
    specified: value ?? null,
    resolvedModel,
    problem: problem === undefined
      ? null
      : `${route.scope ?? ""}${route.name} (modelRoles.${route.key} = ${JSON.stringify(value) ?? "未設定"}): ${problem}`,
  };
}

function* configuredRoutes(path: ProjectConfig["path"], group: PstackRole, configured: ConfigRole): Generator<Route> {
  const groupIndex = PSTACK_ROLES.indexOf(group) + 1;
  let index = 0;
  for (const { number, keys } of configured.lines) {
    const scope = `${path}:${number}: ${group}: `;
    for (const key of keys) {
      if (key) yield { name: `PstackSeat${groupIndex}x${++index}`, key, scope };
    }
  }
}

function parseGenericSeatName(spawnKey: string) {
  const leaf = spawnKey.slice(spawnKey.lastIndexOf(".") + 1);
  if (!leaf.startsWith("PstackSeat")) return;
  // A caller's run ordinal uses r; only OMP's collision suffix uses a hyphen.
  const match = /^(PstackSeat([1-9]\d*)x[1-9]\d*)(?:r[1-9]\d*)?(?:-(?:[2-9]|[1-9]\d+))?$/.exec(leaf);
  if (!match) return;
  const group = PSTACK_ROLES[Number(match[2]) - 1];
  if (group !== undefined) return { group, name: match[1]! };
}

function inspectGroup(config: ProjectConfig, group: PstackRole, modelRoles: ModelRoles, ctx: Context): RouteGroup {
  const configured = config.roles.get(group);
  if (!configured) {
    const seats = group === REVIEWERS ? INTERROGATE_ROUTES.map((route) => inspectRoute(route, modelRoles, ctx)) : [];
    return { configured: false, seats, problems: [] };
  }

  const seats = Array.from(configuredRoutes(config.path, group, configured), (route) => inspectRoute(route, modelRoles, ctx));
  return { configured: true, seats, problems: configured.problems };
}

function modelCreator(identity: string | null): string | undefined {
  if (identity === null) return;
  // Only recognize a known publisher's model from its own catalog. A gateway
  // can carry models by several publishers, so its catalog is not evidence.
  if (identity.startsWith("anthropic/claude-")) return "anthropic";
  if (/^(?:openai|openai-codex)\/(?:gpt-|o[1-9](?:-|$))/.test(identity)) return "openai";
  if (/^(?:google|google-generative-ai|google-gemini-cli|google-vertex)\/gemini-/.test(identity)) return "google";
  if (identity.startsWith("xai/grok-")) return "xai";
}

function selectJudge(pool: RouteGroup, parent: ResolvedModel | undefined): JudgeSelection {
  if (!pool.configured) return { mode: "default" };
  const problem = pool.problems[0] ?? pool.seats.find((seat) => seat.problem !== null)?.problem;
  if (problem != null) return { mode: "blocked", reason: problem };

  const parentCreator = modelCreator(parent ? `${parent.provider}/${parent.id}` : null);
  if (parentCreator === undefined) {
    return { mode: "selected", seat: pool.seats[0]!, creatorCheck: "unverified", reason: "親モデルの作り手を確認できませんでした。先頭の席を使います。" };
  }
  for (const seat of pool.seats) {
    const creator = modelCreator(seat.resolvedModel);
    if (creator !== undefined && creator !== parentCreator) {
      return { mode: "selected", seat, creatorCheck: "different" };
    }
  }
  return { mode: "skipped", reason: "親モデルと作り手が違うと確認できる席がありません。" };
}

export default async function routing(pi: RoutingExtensionApi, readSettings?: RoleSettingsReader) {
  // These host-provided modules exist only inside OMP. Standalone tests supply
  // the same read-only settings seam without loading an OMP runtime.
  const readModelRoles = readSettings ?? (await import("./interrogate/omp-settings")).readModelRoles;

  pi.on("before_subagent_spawn", (event, ctx) => {
    const seat = event.spawnKey === undefined ? undefined : parseGenericSeatName(event.spawnKey);
    if (seat && seat.group !== REVIEWERS) {
      // OMP normalizes an omitted task item agent to "task" before emitting the hook.
      if (event.agent !== "task") {
        return { block: true, reason: `${seat.name}: pstack の予約名です。起動項目では agent を省略してください。` };
      }

      const config = readProjectConfig(ctx.cwd);
      const configured = config.roles.get(seat.group);
      const problem = config.problems[0] ?? configured?.problems[0];
      if (problem !== undefined) return { block: true, reason: problem };
      if (configured && seat.group === ARENA_JUDGES) {
        const judge = selectJudge(inspectGroup(config, seat.group, readModelRoles(), ctx), ctx.model);
        if (judge.mode === "selected" && judge.seat.name === seat.name) return { model: judge.seat.role };
        if (judge.mode === "blocked" || judge.mode === "skipped") return { block: true, reason: judge.reason };
      } else if (configured) {
        for (const route of configuredRoutes(config.path, seat.group, configured)) {
          if (route.name !== seat.name) continue;
          const checked = inspectRoute(route, readModelRoles(), ctx);
          return checked.problem === null ? { model: checked.role } : { block: true, reason: checked.problem };
        }
      }
      const line = configured === undefined ? "" : `:${configured.lines[0]!.number}`;
      const location = config.path === null ? "" : `${config.path}${line}: `;
      return {
        block: true,
        reason: `${location}${seat.group}: 未定義の担当名 ${JSON.stringify(event.spawnKey)}。pstack_check_routes で現在の項目名を確認してください。`,
      };
    }
    if (event.agent !== "interrogate-reviewer") return;
    const config = readProjectConfig(ctx.cwd);
    const configured = config.roles.get(REVIEWERS);
    const problem = config.problems[0] ?? configured?.problems[0];
    if (problem !== undefined) return { block: true, reason: problem };

    const leaf = event.spawnKey?.slice(event.spawnKey.lastIndexOf(".") + 1);
    const suppliedName = event.spawnKey === undefined ? "（未指定）" : JSON.stringify(event.spawnKey);
    let route: Route | undefined;
    if (configured) {
      // OMP appends -2, -3, ... to a repeated name; the seat index has no hyphen.
      const seat = leaf?.replace(/-(?:[2-9]|[1-9]\d+)$/, "");
      for (const candidate of configuredRoutes(config.path, REVIEWERS, configured)) {
        if (candidate.name !== seat) continue;
        route = candidate;
        break;
      }
      if (!route) {
        return {
          block: true,
          reason: `${config.path}:${configured.lines[0]!.number}: ${REVIEWERS}: 未定義の担当名 ${suppliedName}。pstack_check_routes で現在の項目名を確認してください。`,
        };
      }
    } else {
      const seat = leaf?.replace(/-\d+$/, "");
      route = INTERROGATE_ROUTES.find(({ name }) => name === seat);
      if (!route) {
        return {
          block: true,
          reason: `未定義の担当名 ${suppliedName}。対応するロールの指定値はありません。次のいずれかの項目名を使ってください: ${INTERROGATE_ROUTES.map(({ name, key }) => `${name} (modelRoles.${key})`).join("、")}。`,
        };
      }
    }
    const checked = inspectRoute(route, readModelRoles(), ctx);
    return checked.problem === null ? { model: checked.role } : { block: true, reason: checked.problem };
  });

  pi.registerTool({
    name: "pstack_check_routes",
    label: "Check pstack routes",
    description: "Check pstack model routing before dispatch. Top-level problems block every pstack role; role and seat problems block only workflows using that role.",
    parameters: pi.typebox.Type.Object({}),
    loadMode: "essential",
    approval: "read",
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const config = readProjectConfig(ctx.cwd);
      const modelRoles = readModelRoles();
      const pool = inspectGroup(config, ARENA_JUDGES, modelRoles, ctx);
      const report: RouteCheck = {
        configPath: config.path,
        problems: config.problems,
        roles: {
          [REVIEWERS]: inspectGroup(config, REVIEWERS, modelRoles, ctx),
          [ARENA_RUNNERS]: inspectGroup(config, ARENA_RUNNERS, modelRoles, ctx),
          [ARENA_JUDGES]: pool,
          "swarm workers": inspectGroup(config, "swarm workers", modelRoles, ctx),
        },
        judge: selectJudge(pool, ctx.model),
      };
      const content = [{ type: "text" as const, text: JSON.stringify(report) }];
      if (report.problems.length > 0) {
        content.push({ type: "text", text: "Global preflight failed. Stop before calling task, even if some seats are valid. Report the top-level problems and their suggested fixes to the user." });
      }
      return { content };
    },
  });
}
