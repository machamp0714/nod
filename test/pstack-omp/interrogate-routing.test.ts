import { expect, test } from "bun:test";
import routing, { type ResolvedModel, type RoutingExtensionApi } from "../../omp/content/interrogate-routing";

type SpawnHandler = Parameters<RoutingExtensionApi["on"]>[1];
type Tool = Parameters<RoutingExtensionApi["registerTool"]>[0];

const fable = { provider: "anthropic", id: "claude-fable-5-2", reasoning: true, thinking: { efforts: ["low", "high"] } };
const opus = { provider: "anthropic", id: "claude-opus-5-5", reasoning: true, thinking: { efforts: ["low", "high"] } };
const astra = { provider: "openai-codex", id: "gpt-6.2-astra", reasoning: true, thinking: { efforts: ["low", "xhigh"] } };
const values: Record<string, unknown> = {
  "interrogate-fable": "anthropic/claude-fable-5-2:high",
  "interrogate-opus": "anthropic/claude-opus-5-5:low",
  "interrogate-astra": "openai-codex/gpt-6.2-astra:xhigh",
};
const models: Record<string, ResolvedModel | undefined> = {
  "@interrogate-fable": fable,
  "@interrogate-opus": opus,
  "@interrogate-astra": astra,
  "openai-codex/gpt-6.2-astra": astra,
};

async function load(roles = values, available = models) {
  const handlers = new Map<string, SpawnHandler>();
  const tools = new Map<string, Tool>();
  await routing({
    on: (event, handler) => handlers.set(event, handler),
    registerTool: (tool) => tools.set(tool.name, tool),
    typebox: { Type: { Object: () => ({ type: "object", properties: {} }) } },
  }, () => roles);
  const ctx = { models: { resolve: (spec: string) => available[spec] } };
  return {
    spawn(spawnKey: string | undefined, agent = "interrogate-reviewer") {
      const handler = handlers.get("before_subagent_spawn");
      if (!handler) throw new Error("before_subagent_spawn is not registered");
      return handler({ agent, spawnKey }, ctx);
    },
    async check() {
      const tool = tools.get("pstack_check_routes");
      if (!tool) throw new Error("pstack_check_routes is not registered");
      return tool.execute("test-call", {}, undefined, undefined, ctx);
    },
  };
}

test("routes each reviewer by name, including repeats and nested IDs", async () => {
  const { spawn } = await load();
  expect(spawn("InterrogateAstra-2")).toEqual({ model: "@interrogate-astra" });
  expect(spawn("Parent-2.Child.InterrogateOpus-11")).toEqual({ model: "@interrogate-opus" });
  expect(spawn("InterrogateFable")).toEqual({ model: "@interrogate-fable" });
});

test("refuses unknown reviewer names without interfering with other definitions", async () => {
  const { spawn } = await load();
  expect(spawn("InterrogateOpus", "spec-conformance-reviewer")).toBeUndefined();
  for (const id of ["Parent.InterrogateOpusCopy-2", undefined]) {
    const result = spawn(id);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain(id ?? "未指定");
    expect(result?.reason).toContain("InterrogateOpus");
    expect(result?.reason).toContain("modelRoles.interrogate-opus");
  }
});

test.each([
  { value: undefined, reason: "未設定" },
  { value: "openai-codex/gpt-6.2-astra", reason: "effort がありません", choices: "low、xhigh" },
  { value: "openai-codex/gpt-6.2-astra:high,anthropic/claude-opus-5-5:high", reason: "候補列" },
  { value: ["openai-codex/gpt-6.2-astra:xhigh"], reason: "候補列" },
  { value: "@other", reason: "provider/model:effort" },
  { value: "pi/other:high", reason: "provider/model:effort" },
  { value: "openai-codex/gpt-6.2-*:xhigh", reason: "provider/model:effort" },
  { value: "openai-codex/gpt-6.2-astra:auto", reason: "具体的な effort", choices: "low、xhigh" },
  { value: "openai-codex/gpt-6.2-astra:off", reason: "具体的な effort", choices: "low、xhigh" },
  { value: "openai-codex/gpt-6.2-astra:inherit", reason: "具体的な effort", choices: "low、xhigh" },
])("refuses malformed or absent role $value", async ({ value, reason, choices }) => {
  const { spawn } = await load({ ...values, "interrogate-astra": value, "review-spec": ["@tiny", "@slow"] });
  const result = spawn("InterrogateAstra");
  expect(result?.block).toBe(true);
  expect(result?.reason).toContain("InterrogateAstra");
  expect(result?.reason).toContain("modelRoles.interrogate-astra");
  expect(result?.reason).toContain(JSON.stringify(value) ?? "未設定");
  expect(result?.reason).toContain(reason);
  if (choices) expect(result?.reason).toContain(`選べる effort: ${choices}`);
  expect(spawn("InterrogateFable")).toEqual({ model: "@interrogate-fable" });
});

test("refuses a colon-qualified model without effort and reports its available efforts", async () => {
  const model = { ...astra, id: `${astra.id}:2026-12-02` };
  const value = `${model.provider}/${model.id}`;
  const { spawn, check } = await load(
    { ...values, "interrogate-astra": value },
    { [value]: model },
  );
  const problem = 'InterrogateAstra (modelRoles.interrogate-astra = "openai-codex/gpt-6.2-astra:2026-12-02"): effort がありません。provider/model:effort を設定してください。 選べる effort: low、xhigh。';
  expect(spawn("InterrogateAstra")).toEqual({ block: true, reason: problem });

  const report = await check();
  expect(JSON.parse(report.content[0]?.text ?? "").roles["interrogate reviewers"].seats).toContainEqual({
    name: "InterrogateAstra",
    role: "@interrogate-astra",
    key: "interrogate-astra",
    specified: value,
    resolvedModel: value,
    problem,
  });
});

test.each([
  { scenario: "unavailable model", model: undefined, reason: "解決できません" },
  { scenario: "fuzzy provider", model: { ...astra, provider: "openai" }, reason: "openai/gpt-6.2-astra" },
  { scenario: "fuzzy model ID", model: { ...astra, id: "gpt-6.2-astra-latest" }, reason: "openai-codex/gpt-6.2-astra-latest" },
  { scenario: "gap between supported efforts", model: astra, reason: "選べる effort: low、xhigh" },
  { scenario: "non-reasoning model", model: { ...astra, reasoning: false }, reason: "選べる effort: なし" },
  { scenario: "missing supported efforts", model: { ...astra, thinking: undefined }, reason: "選べる effort: なし" },
])("refuses $scenario even with a well-formed role", async ({ model, reason }) => {
  const value = "openai-codex/gpt-6.2-astra:high";
  const { spawn } = await load({ ...values, "interrogate-astra": value }, { ...models, "@interrogate-astra": model });
  const result = spawn("InterrogateAstra");
  expect(result?.block).toBe(true);
  expect(result?.reason).toContain("InterrogateAstra");
  expect(result?.reason).toContain("modelRoles.interrogate-astra");
  expect(result?.reason).toContain(value);
  expect(result?.reason).toContain(reason);
});

test("without project configuration, the route check reports the default reviewers and separates their problems", async () => {
  const { check, spawn } = await load(
    { ...values, "interrogate-opus": undefined },
    { ...models, "@interrogate-astra": { ...astra, id: "gpt-6.2-astra-latest" } },
  );
  const missing = "InterrogateOpus (modelRoles.interrogate-opus = 未設定): 未設定です。";
  const mismatch = 'InterrogateAstra (modelRoles.interrogate-astra = "openai-codex/gpt-6.2-astra:xhigh"): openai-codex/gpt-6.2-astra-latest に解決されました。そのモデルを使う場合は、正確な provider/model を設定してください。';
  const result = await check();
  expect(JSON.parse(result.content[0]?.text ?? "")).toEqual({
    configPath: null,
    roles: {
      "interrogate reviewers": {
        configured: false,
        seats: [
          {
            name: "InterrogateFable",
            role: "@interrogate-fable",
            key: "interrogate-fable",
            specified: "anthropic/claude-fable-5-2:high",
            resolvedModel: "anthropic/claude-fable-5-2",
            problem: null,
          },
          {
            name: "InterrogateOpus",
            role: "@interrogate-opus",
            key: "interrogate-opus",
            specified: null,
            resolvedModel: null,
            problem: missing,
          },
          {
            name: "InterrogateAstra",
            role: "@interrogate-astra",
            key: "interrogate-astra",
            specified: "openai-codex/gpt-6.2-astra:xhigh",
            resolvedModel: "openai-codex/gpt-6.2-astra-latest",
            problem: mismatch,
          },
        ],
        problems: [],
      },
      "arena runners": { configured: false, seats: [], problems: [] },
      "arena cross-judge pool": { configured: false, seats: [], problems: [] },
      "swarm workers": { configured: false, seats: [], problems: [] },
    },
    problems: [],
  });
  expect(spawn("InterrogateFable")).toEqual({ model: "@interrogate-fable" });
  expect(spawn("InterrogateOpus")).toEqual({ block: true, reason: missing });
  expect(spawn("InterrogateAstra")).toEqual({ block: true, reason: mismatch });
});
