import {
  INTERROGATE_ROUTES,
  MISSING_EFFORT_PROBLEM,
  isConcreteEffort,
  parseInterrogateRoleValue,
} from "./interrogate/roles";

export interface ResolvedModel {
  provider: string;
  id: string;
  reasoning: boolean;
  thinking?: { efforts?: readonly string[] };
}

interface Context {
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

type Route = (typeof INTERROGATE_ROUTES)[number];
type RoleSettingsReader = () => Record<string, unknown> | undefined;

function effortOptions(efforts: readonly string[] | undefined) {
  return ` 選べる effort: ${efforts?.filter(isConcreteEffort).join("、") || "なし"}。`;
}

function inspectRoute(route: Route, roles: Record<string, unknown> | undefined, ctx: Context) {
  const role = `@${route.key}`;
  const value = roles?.[route.key];
  const parsed = parseInterrogateRoleValue(value);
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
    specified: value ?? null,
    resolvedModel,
    problem: problem === undefined
      ? null
      : `${route.name} (modelRoles.${route.key} = ${JSON.stringify(value) ?? "未設定"}): ${problem}`,
  };
}

export default async function routing(pi: RoutingExtensionApi, readSettings?: RoleSettingsReader) {
  // These host-provided modules exist only inside OMP. Standalone tests supply
  // the same read-only settings seam without loading an OMP runtime.
  const readModelRoles = readSettings ?? (await import("./interrogate/omp-settings")).readModelRoles;

  pi.on("before_subagent_spawn", (event, ctx) => {
    if (event.agent !== "interrogate-reviewer") return;
    const leaf = event.spawnKey?.slice(event.spawnKey.lastIndexOf(".") + 1).replace(/-\d+$/, "");
    const route = INTERROGATE_ROUTES.find(({ name }) => name === leaf);
    if (route) {
      const { role, problem } = inspectRoute(route, readModelRoles(), ctx);
      return problem === null ? { model: role } : { block: true, reason: problem };
    }
    return {
      block: true,
      reason: `未定義の担当名 ${event.spawnKey === undefined ? "（未指定）" : JSON.stringify(event.spawnKey)}。対応するロールの指定値はありません。次のいずれかの項目名を使ってください: ${INTERROGATE_ROUTES.map(({ name, key }) => `${name} (modelRoles.${key})`).join("、")}。`,
    };
  });

  pi.registerTool({
    name: "interrogate_check_routes",
    label: "Check interrogate routes",
    description: "Read and validate the three interrogate model roles in this session before starting review work. Returns each task name, role, configured value, resolved provider/model, and any problem.",
    parameters: pi.typebox.Type.Object({}),
    loadMode: "essential",
    approval: "read",
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      const roles = readModelRoles();
      const routes = INTERROGATE_ROUTES.map((route) => inspectRoute(route, roles, ctx));
      return { content: [{ type: "text", text: JSON.stringify({ routes }) }] };
    },
  });
}
