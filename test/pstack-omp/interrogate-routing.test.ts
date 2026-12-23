import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import routing, { type ResolvedModel, type RoutingExtensionApi } from "../../omp/content/interrogate-routing";
import { git } from "./helpers";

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

let emptyCwd: string;
beforeAll(() => { emptyCwd = mkdtempSync(join(tmpdir(), "nod-pstack-routes-empty-")); });
afterAll(() => rmSync(emptyCwd, { recursive: true, force: true }));

function projectConfig(contents: string) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "nod-pstack-routes-"));
  const dir = join(cwd, ".pstack");
  const path = join(dir, "config.md");
  const write = (text: string) => writeFileSync(path, text);
  git(cwd, cwd, "init", "-q");
  mkdirSync(dir);
  write(contents);
  return { cwd, path, write, [Symbol.dispose]: () => rmSync(cwd, { recursive: true, force: true }) };
}

async function load(roles = values, available = models, cwd = emptyCwd, model?: ResolvedModel) {
  const handlers = new Map<string, SpawnHandler>();
  const tools = new Map<string, Tool>();
  await routing({
    on: (event, handler) => handlers.set(event, handler),
    registerTool: (tool) => tools.set(tool.name, tool),
    typebox: { Type: { Object: () => ({ type: "object", properties: {} }) } },
  }, () => roles);
  const ctx = { cwd, model, models: { resolve: (spec: string) => available[spec] } };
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

async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const previous = Object.keys(env).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("uses the first project config from a nested linked worktree without filling in missing role lines", async () => {
  using project = projectConfig("interrogate reviewers: interrogate-fable");
  const linked = join(project.cwd, "linked checkout");
  git(project.cwd, project.cwd, "commit", "-qm", "Seed", "--allow-empty");
  git(project.cwd, project.cwd, "worktree", "add", "--detach", linked);
  const shared = join(project.cwd, "shared roles.md");
  writeFileSync(shared, "interrogate reviewers: interrogate-opus");
  rmSync(project.path);
  symlinkSync(shared, project.path);
  const insideMain = join(project.cwd, "src");
  const insideLinked = join(linked, "src");
  mkdirSync(insideMain);
  mkdirSync(insideLinked);

  const main = await load(values, models, insideMain);
  const linkedSession = await load(values, models, insideLinked);
  for (const session of [main, linkedSession]) {
    const result = JSON.parse((await session.check()).content[0]!.text);
    expect(result.configPath).toBe(project.path);
    const [seat] = result.roles["interrogate reviewers"].seats;
    expect(seat.key).toBe("interrogate-opus");
    expect(session.spawn(seat.name)).toEqual({ model: "@interrogate-opus" });
  }

  mkdirSync(join(linked, ".pstack"));
  const localPath = join(linked, ".pstack", "config.md");
  writeFileSync(localPath, "swarm workers: interrogate-astra");
  const local = JSON.parse((await linkedSession.check()).content[0]!.text);
  expect(local.configPath).toBe(localPath);
  expect(local.roles["interrogate reviewers"].configured).toBe(false);
  expect(linkedSession.spawn("InterrogateFable")).toEqual({ model: "@interrogate-fable" });

  rmSync(localPath);
  symlinkSync(join(linked, "missing.md"), localPath);
  for (const kind of ["dangling symlink", "directory"]) {
    if (kind === "directory") {
      rmSync(localPath);
      mkdirSync(localPath);
    }
    const blocked = JSON.parse((await linkedSession.check()).content[0]!.text);
    expect(blocked.configPath).toBe(localPath);
    expect(blocked.problems).toEqual([expect.stringContaining("設定ファイルを読めません")]);
    expect(linkedSession.spawn("InterrogateFable")?.block).toBe(true);
  }
});

test("only falls back to main if a symlinked .pstack directory is readable and has no config", async () => {
  using project = projectConfig("interrogate reviewers: interrogate-opus");
  const linked = join(project.cwd, "linked");
  git(project.cwd, project.cwd, "commit", "-qm", "Seed", "--allow-empty");
  git(project.cwd, project.cwd, "worktree", "add", "--detach", linked);
  const target = join(project.cwd, "shared config directory");
  mkdirSync(target);
  symlinkSync(target, join(linked, ".pstack"));

  const session = await load(values, models, linked);
  const fallback = JSON.parse((await session.check()).content[0]!.text);
  expect(fallback.configPath).toBe(project.path);
  expect(session.spawn(fallback.roles["interrogate reviewers"].seats[0].name)).toEqual({ model: "@interrogate-opus" });

  rmSync(target, { recursive: true });
  const blocked = JSON.parse((await session.check()).content[0]!.text);
  expect(blocked.configPath).toBe(join(linked, ".pstack", "config.md"));
  expect(blocked.problems).toEqual([expect.stringContaining("設定ファイルを読めません")]);
  expect(session.spawn("InterrogateFable")).toMatchObject({ block: true, reason: blocked.problems[0] });
});

test.each(["broken local config", "dubious ownership", "invalid linked worktree", "missing Git"])(
  "blocks pstack dispatch when Git discovery fails: %s",
  async (failure) => {
    using project = projectConfig("interrogate reviewers: interrogate-opus");
    let root = project.cwd;
    const env: Record<string, string> = {};
    if (failure === "broken local config") {
      writeFileSync(join(root, ".git", "config"), "[broken\n");
    } else if (failure === "dubious ownership") {
      env.GIT_TEST_ASSUME_DIFFERENT_OWNER = "1";
      env.GIT_CONFIG_GLOBAL = join(project.cwd, "gitconfig");
      env.GIT_CONFIG_NOSYSTEM = "1";
    } else if (failure === "invalid linked worktree") {
      root = join(project.cwd, "linked");
      git(project.cwd, project.cwd, "commit", "-qm", "Seed", "--allow-empty");
      git(project.cwd, project.cwd, "worktree", "add", "--detach", root);
      writeFileSync(join(root, ".git"), `gitdir: ${join(project.cwd, "missing gitdir")}\n`);
    } else {
      const bin = join(root, "empty-bin");
      mkdirSync(bin);
      env.PATH = bin;
    }

    const cwd = join(root, "src");
    mkdirSync(join(cwd, ".pstack"), { recursive: true });
    writeFileSync(join(cwd, ".pstack", "config.md"), "interrogate reviewers: interrogate-astra");

    const session = await load(values, models, cwd);
    await withEnv(env, async () => {
      const report = JSON.parse((await session.check()).content[0]!.text);
      expect(report.configPath).toBeNull();
      expect(report.problems).toEqual([expect.stringContaining("作業ツリーを特定できません")]);
      expect(session.spawn("InterrogateFable")).toMatchObject({ block: true, reason: report.problems[0] });
    });
  },
);

test("uses the session checkout rather than a Git repository selected by inherited environment", async () => {
  using project = projectConfig("interrogate reviewers: interrogate-opus");
  using other = projectConfig("interrogate reviewers: interrogate-astra");
  const cwd = join(project.cwd, "src");
  mkdirSync(join(cwd, ".pstack"), { recursive: true });
  writeFileSync(join(cwd, ".pstack", "config.md"), "interrogate reviewers: interrogate-fable");
  const session = await load(values, models, cwd);

  const gitDir = join(other.cwd, ".git");
  const environments: Record<string, string>[] = [
    { GIT_DIR: gitDir },
    { GIT_DIR: gitDir, GIT_WORK_TREE: other.cwd },
  ];
  for (const env of environments) {
    await withEnv(env, async () => {
      const report = JSON.parse((await session.check()).content[0]!.text);
      expect(report.configPath).toBe(project.path);
      const [seat] = report.roles["interrogate reviewers"].seats;
      expect(session.spawn(seat.name)).toEqual({ model: "@interrogate-opus" });
    });
  }
});

test("preserves newlines in checkout paths when choosing local and main config", async () => {
  using project = projectConfig("interrogate reviewers: interrogate-fable");
  const main = join(project.cwd, "main\ncheckout");
  const decoy = join(project.cwd, "linked");
  const linked = `${decoy}\n`;
  mkdirSync(main);
  mkdirSync(decoy);
  git(project.cwd, main, "init", "-q");
  git(project.cwd, decoy, "init", "-q");
  git(project.cwd, main, "commit", "-qm", "Seed", "--allow-empty");
  git(project.cwd, main, "worktree", "add", "--detach", linked);

  const configIn = (root: string, key: string) => {
    const dir = join(root, ".pstack");
    mkdirSync(dir);
    const path = join(dir, "config.md");
    writeFileSync(path, `interrogate reviewers: ${key}`);
    return path;
  };
  configIn(decoy, "interrogate-fable");
  const mainPath = configIn(main, "interrogate-opus");
  const localPath = configIn(linked, "interrogate-astra");
  const cwd = join(linked, "src");
  mkdirSync(cwd);
  const session = await load(values, models, cwd);

  const local = JSON.parse((await session.check()).content[0]!.text);
  expect(local.configPath).toBe(localPath);
  expect(session.spawn(local.roles["interrogate reviewers"].seats[0].name)).toEqual({ model: "@interrogate-astra" });

  rmSync(localPath);
  const fallback = JSON.parse((await session.check()).content[0]!.text);
  expect(fallback.configPath).toBe(mainPath);
  expect(session.spawn(fallback.roles["interrogate reviewers"].seats[0].name)).toEqual({ model: "@interrogate-opus" });
});

test("reads the starting directory directly when outside Git", async () => {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), "nod-pstack-outside-"));
  try {
    mkdirSync(join(cwd, ".pstack"));
    const path = join(cwd, ".pstack", "config.md");
    writeFileSync(path, "interrogate reviewers: interrogate-astra");
    const session = await load(values, models, cwd);
    const result = JSON.parse((await session.check()).content[0]!.text);
    expect(result.configPath).toBe(path);
    const [seat] = result.roles["interrogate reviewers"].seats;
    expect(session.spawn(seat.name)).toEqual({ model: "@interrogate-astra" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("does not let a comment hide unknown or configured roles in a CR-separated config", async () => {
  using project = projectConfig("# budget: large\runknown role: ignored\rswarm workers: interrogate-astra\r");
  const session = await load(values, models, project.cwd);

  const report = JSON.parse((await session.check()).content[0]!.text);
  expect(report.problems).toEqual([expect.stringContaining(`${project.path}:2: 未知の設定行: unknown role`)]);
  expect(report.roles["swarm workers"].seats).toEqual([expect.objectContaining({ key: "interrogate-astra" })]);
  expect(session.spawn("InterrogateFable")).toMatchObject({ block: true, reason: report.problems[0] });
});

test("reads ordered seats for all four roles from the session checkout and ignores budget comments", async () => {
  using project = projectConfig([
    "# budget: large (xhigh)",
    "",
    "interrogate reviewers:  interrogate-opus ",
    "arena runners: interrogate-astra, interrogate-fable, interrogate-astra",
    "  # arena runners: ignored",
    "arena cross-judge pool: interrogate-fable",
    "swarm workers: interrogate-astra",
  ].join("\r\n"));
  const { check } = await load(values, models, project.cwd);

  const report = JSON.parse((await check()).content[0]!.text);
  expect(report.configPath).toBe(project.path);
  expect(report.problems).toEqual([]);
  for (const [role, keys] of Object.entries({
    "interrogate reviewers": ["interrogate-opus"],
    "arena runners": ["interrogate-astra", "interrogate-fable", "interrogate-astra"],
    "arena cross-judge pool": ["interrogate-fable"],
    "swarm workers": ["interrogate-astra"],
  })) {
    const group = report.roles[role];
    expect(group).toMatchObject({ configured: true, problems: [] });
    expect(group.seats).toEqual(keys.map((key) => expect.objectContaining({
      name: expect.any(String),
      key,
      role: `@${key}`,
      specified: values[key],
      problem: null,
    })));
  }
});

test.each([
  { role: "interrogate reviewers", line: "interrogate reviewers", reason: /値がありません/ },
  { role: "arena cross-judge pool", line: "arena cross-judge pool:   ", reason: /値がありません/ },
  { role: "interrogate reviewers", line: "interrogate reviewers: interrogate-opus, , interrogate-astra", reason: /2 .*空/ },
  { role: "arena runners", line: "arena runners: interrogate-opus, interrogate-astra,", reason: /3 .*空/ },
  { role: "arena runners", line: "arena runners: interrogate-opus", reason: /2.*以上/ },
  { role: "swarm workers", line: "swarm workers: interrogate-opus, interrogate-opus", reason: /1.*だけ/ },
])("scopes a malformed role line to $role ($line)", async ({ role, line, reason }) => {
  using project = projectConfig(`# ignored\n\n${line}\n`);
  const { check } = await load(values, models, project.cwd);

  const report = JSON.parse((await check()).content[0]!.text);
  expect(report.problems).toEqual([]);
  for (const name of Object.keys(report.roles)) {
    const group = report.roles[name];
    if (name === role) {
      expect(group.configured).toBe(true);
      expect(group.problems).toHaveLength(1);
      expect(group.problems[0]).toContain(`${project.path}:3: ${role}:`);
      expect(group.problems[0]).toMatch(reason);
    } else {
      expect(group).toMatchObject({ configured: false, problems: [] });
    }
  }
});

test("reports a repeated role locally and gives a global remove-or-comment hint for unknown lines", async () => {
  const unknown = "  arena runnerz: interrogate-opus, interrogate-astra  ";
  using project = projectConfig([
    "arena runners: interrogate-fable, interrogate-opus",
    unknown,
    "# budget: ignored",
    "arena runners: interrogate-fable, interrogate-astra",
  ].join("\n"));
  const { check } = await load(values, models, project.cwd);

  const { content } = await check();
  const report = JSON.parse(content[0]!.text);
  expect(content.slice(1).some(({ text }) => /stop before calling task/i.test(text))).toBe(true);
  expect(report.problems).toHaveLength(1);
  expect(report.problems[0]).toContain(`${project.path}:2:`);
  expect(report.problems[0]).toContain(unknown);
  expect(report.problems[0]).toMatch(/削除.*#.*コメント/);
  expect(report.roles["arena runners"].problems).toEqual([
    expect.stringContaining(`${project.path}:4: arena runners:`),
  ]);
  expect(report.roles["arena runners"].problems[0]).toMatch(/1 行目.*重複/);
  expect(report.roles["interrogate reviewers"].problems).toEqual([]);
});

test("reports the path, line and key for invalid routes in every group", async () => {
  const direct = "anthropic/claude-opus-5-5:low";
  using project = projectConfig([
    "interrogate reviewers: task",
    "arena runners: alias, fuzzy, unavailable",
    "arena cross-judge pool: interrogate-opus, no-effort",
    `swarm workers: ${direct}`,
  ].join("\n"));
  const { check } = await load({
    ...values,
    alias: "@interrogate-opus",
    fuzzy: values["interrogate-astra"],
    unavailable: values["interrogate-opus"],
    "no-effort": "openai-codex/gpt-6.2-astra",
    [direct]: values["interrogate-opus"],
  }, {
    ...models,
    "@task": opus,
    "@fuzzy": { ...astra, id: "gpt-6.2-astra-latest" },
    [`@${direct}`]: opus,
  }, project.cwd);

  const report = JSON.parse((await check()).content[0]!.text);
  expect(report.problems).toEqual([]);
  expect(report.roles["arena cross-judge pool"].seats[0].problem).toBeNull();
  for (const { role, line, key, reason } of [
    { role: "interrogate reviewers", line: 1, key: "task", reason: "modelRoles にありません" },
    { role: "arena runners", line: 2, key: "alias", reason: "provider/model:effort" },
    { role: "arena runners", line: 2, key: "fuzzy", reason: "gpt-6.2-astra-latest に解決" },
    { role: "arena runners", line: 2, key: "unavailable", reason: "解決できません" },
    { role: "arena cross-judge pool", line: 3, key: "no-effort", reason: "effort がありません" },
    { role: "swarm workers", line: 4, key: direct, reason: "modelRoles のキーだけ" },
  ]) {
    const group = report.roles[role];
    expect(group.problems).toEqual([]);
    const seat = group.seats.find((seat: { key: string }) => seat.key === key);
    expect(seat?.problem).toContain(`${project.path}:${line}: ${role}:`);
    expect(seat?.problem).toContain(`modelRoles.${key}`);
    expect(seat?.problem).toContain(reason);
  }
});

test("reports a configured key whose model does not support its effort", async () => {
  using project = projectConfig("swarm workers: unsupported");
  const value = "openai-codex/gpt-6.2-astra:medium";
  const { check } = await load({ ...values, unsupported: value }, { ...models, "@unsupported": astra }, project.cwd);

  const report = JSON.parse((await check()).content[0]!.text);
  const [seat] = report.roles["swarm workers"].seats;
  expect(seat.specified).toBe(value);
  expect(seat.resolvedModel).toBe("openai-codex/gpt-6.2-astra");
  expect(seat.problem).toContain(`${project.path}:1: swarm workers:`);
  expect(seat.problem).toContain("modelRoles.unsupported");
  expect(seat.problem).toContain("選べる effort: low、xhigh");
});

test("routes default task agent arena seats by opaque dispatch name, including repeats and nested OMP IDs", async () => {
  using project = projectConfig([
    "arena runners: interrogate-opus, interrogate-astra, interrogate-opus",
    "arena cross-judge pool: interrogate-fable",
  ].join("\n"));
  const { check, spawn } = await load(values, models, project.cwd);
  const report = JSON.parse((await check()).content[0]!.text);
  const [first, second, third] = report.roles["arena runners"].seats;
  expect(first.name).not.toBe(third.name);
  for (const { name } of [first, second, third]) {
    expect(name).not.toMatch(/arena|runner|candidate|opus|astra|anthropic|openai/i);
  }

  // OMP normalizes omitted item.agent to "task" and emits the resolved agent name.
  expect(spawn(first.name, "task")).toEqual({ model: "@interrogate-opus" });
  expect(spawn(second.name, "task")).toEqual({ model: "@interrogate-astra" });
  expect(spawn(`Parent-2.Child.${third.name}r2-11`, "task")).toEqual({ model: "@interrogate-opus" });
  expect(spawn(`${second.name}r10`, "task")).toEqual({ model: "@interrogate-astra" });

  for (const name of ["Draft", `${first.name}-1`, `${first.name}r0`, `${first.name}r2-2-3`]) {
    expect(spawn(name, "task")).toBeUndefined();
  }
  expect(spawn("Draft", "poteto-agent")).toBeUndefined();
});

test("uses fresh arena routes and refuses removed or invalid seats with the current reason", async () => {
  using project = projectConfig("arena runners: interrogate-opus, interrogate-astra, interrogate-fable");
  const { check, spawn } = await load(values, models, project.cwd);
  const report = JSON.parse((await check()).content[0]!.text);
  const [first, second, third] = report.roles["arena runners"].seats;
  expect(spawn(first.name, "task")).toEqual({ model: "@interrogate-opus" });

  project.write("# moved down\narena runners: interrogate-astra, unknown\nswarm workers: invalid");
  const refused = spawn(second.name, "task");
  expect(refused).toMatchObject({ block: true });
  expect(refused?.reason).toContain(`${project.path}:2: arena runners:`);
  expect(refused?.reason).toContain("modelRoles.unknown");
  expect(refused?.reason).toContain("このキーは modelRoles にありません");
  expect(spawn(first.name, "task")).toEqual({ model: "@interrogate-astra" });
  const stale = spawn(`Parent.${third.name}r2-3`, "task");
  expect(stale).toMatchObject({ block: true });
  expect(stale?.reason).toContain(`${project.path}:2: arena runners:`);
  expect(stale?.reason).toContain(`${third.name}r2-3`);

  project.write("arena runners: interrogate-opus");
  const invalidLine = spawn(first.name, "task");
  expect(invalidLine).toMatchObject({ block: true });
  expect(invalidLine?.reason).toContain(`${project.path}:1: arena runners:`);
  expect(invalidLine?.reason).toMatch(/2.*以上/);

  project.write("arena runnerz: interrogate-opus");
  expect(spawn(first.name, "task")).toMatchObject({
    block: true,
    reason: expect.stringContaining(`${project.path}:1: 未知の設定行`),
  });
  expect(spawn("Draft", "task")).toBeUndefined();

  project.write("# runner line removed");
  const absent = spawn(first.name, "task");
  expect(absent).toMatchObject({ block: true });
  expect(absent?.reason).toContain(`${project.path}: arena runners:`);
  expect(absent?.reason).toContain(first.name);
});

test("selects the first known different creator, not a different provider or Claude family", async () => {
  using project = projectConfig("arena cross-judge pool: interrogate-fable, relay, interrogate-astra, gpt-api");
  const relay = { ...astra, provider: "openrouter", id: "other/vendor-model" };
  const gpt = { ...astra, provider: "openai", id: "gpt-6.2-sol" };
  const roles = { ...values, relay: "openrouter/other/vendor-model:low", "gpt-api": "openai/gpt-6.2-sol:low" };
  const available = { ...models, "@relay": relay, "@gpt-api": gpt };

  const claudeParent = await load(roles, available, project.cwd, opus);
  const result = JSON.parse((await claudeParent.check()).content[0]!.text);
  expect(result.roles["arena cross-judge pool"].seats.map(({ problem }: { problem: string | null }) => problem)).toEqual([null, null, null, null]);
  expect(result.judge).toMatchObject({
    mode: "selected",
    seat: { key: "interrogate-astra" },
    creatorCheck: "different",
  });
  expect(claudeParent.spawn(`Parent.${result.judge.seat.name}r3-2`, "task")).toEqual({ model: "@interrogate-astra" });
  project.write("arena cross-judge pool: relay, interrogate-fable");
  expect(claudeParent.spawn(result.judge.seat.name, "task")?.block).toBe(true);
  const skipped = JSON.parse((await claudeParent.check()).content[0]!.text);
  expect(skipped.judge).toMatchObject({ mode: "skipped", reason: expect.stringContaining("作り手") });

  project.write("arena cross-judge pool: gpt-api, interrogate-astra, relay, interrogate-opus");
  const gptParent = await load(roles, available, project.cwd, astra);
  const crossProvider = JSON.parse((await gptParent.check()).content[0]!.text);
  expect(crossProvider.judge).toMatchObject({
    mode: "selected",
    seat: { key: "interrogate-opus" },
    creatorCheck: "different",
  });
});

test("skips the judge when every validated pool key has the parent's creator", async () => {
  using project = projectConfig("arena cross-judge pool: interrogate-fable, interrogate-opus");
  const session = await load(values, models, project.cwd, opus);
  const report = JSON.parse((await session.check()).content[0]!.text);
  const pool = report.roles["arena cross-judge pool"];

  expect(pool.seats).toEqual([
    expect.objectContaining({ key: "interrogate-fable", problem: null }),
    expect.objectContaining({ key: "interrogate-opus", problem: null }),
  ]);
  expect(report.judge).toMatchObject({ mode: "skipped", reason: expect.stringContaining("作り手") });
  expect(report.judge).not.toHaveProperty("seat");
  for (const { name } of pool.seats) {
    expect(session.spawn(name, "task")).toMatchObject({ block: true, reason: report.judge.reason });
  }
});

test("reports an unchecked first judge for an unknown parent and validates the entire pool before selection", async () => {
  using project = projectConfig("arena cross-judge pool: interrogate-opus, interrogate-astra");
  const unidentified = { ...astra, provider: "proxy" };
  for (const model of [undefined, unidentified]) {
    const session = await load(values, models, project.cwd, model);
    const result = JSON.parse((await session.check()).content[0]!.text);
    expect(result.judge).toMatchObject({
      mode: "selected",
      seat: { key: "interrogate-opus" },
      creatorCheck: "unverified",
      reason: expect.stringContaining("作り手"),
    });
  }

  project.write("arena cross-judge pool: interrogate-astra, missing");
  const session = await load(values, models, project.cwd, opus);
  const invalid = JSON.parse((await session.check()).content[0]!.text);
  expect(invalid.judge).toMatchObject({ mode: "blocked" });
  const [valid, unchecked] = invalid.roles["arena cross-judge pool"].seats;
  expect(unchecked.problem).toContain("modelRoles.missing");
  expect(session.spawn(valid.name, "task")).toMatchObject({
    block: true,
    reason: expect.stringContaining("modelRoles.missing"),
  });
});

test("routes every named swarm worker to the one configured role and checks the current line", async () => {
  using project = projectConfig("swarm workers: interrogate-astra\narena runners: unknown");
  const { check, spawn } = await load(values, models, project.cwd);
  const result = JSON.parse((await check()).content[0]!.text);
  const [seat] = result.roles["swarm workers"].seats;
  expect(seat.name).not.toMatch(/swarm|worker|astra|openai/i);
  for (const name of [`${seat.name}r1`, `${seat.name}r2`, `Parent.${seat.name}r140-3`]) {
    expect(spawn(name, "task")).toEqual({ model: "@interrogate-astra" });
  }
  expect(spawn("Summary", "task")).toBeUndefined();
  expect(spawn(`${seat.name}r3`, "scout")).toMatchObject({
    block: true,
    reason: expect.stringContaining("agent を省略"),
  });
  expect(spawn("Summary", "scout")).toBeUndefined();

  project.write("swarm workers: unknown");
  expect(spawn(`${seat.name}r2`, "task")).toMatchObject({
    block: true,
    reason: expect.stringContaining("modelRoles.unknown"),
  });
  project.write("# no worker line");
  expect(spawn(`${seat.name}r2`, "task")).toMatchObject({
    block: true,
    reason: expect.stringContaining("swarm workers"),
  });
});

test("routes each configured reviewer including duplicate keys and OMP suffixes, then refuses stale and malformed names", async () => {
  using project = projectConfig("interrogate reviewers: interrogate-opus, interrogate-astra, interrogate-opus");
  const { check, spawn } = await load(values, models, project.cwd);
  const report = JSON.parse((await check()).content[0]!.text);
  const [first, second, third] = report.roles["interrogate reviewers"].seats;
  expect(third.name).not.toBe(first.name);
  expect(spawn(first.name)).toEqual({ model: "@interrogate-opus" });
  expect(spawn(`Parent-2.Child.${second.name}-11`)).toEqual({ model: "@interrogate-astra" });
  expect(spawn(`${third.name}-2`)).toEqual({ model: "@interrogate-opus" });
  expect(spawn(first.name, "spec-conformance-reviewer")).toBeUndefined();

  for (const name of ["InterrogateOpus", `${first.name}-0`, `${first.name}-01`, `${first.name}-1`, `${first.name}-2-2`]) {
    const refusal = spawn(name);
    expect(refusal?.block).toBe(true);
    expect(refusal?.reason).toContain(name);
    expect(refusal?.reason).toContain(`${project.path}:1: interrogate reviewers:`);
  }

  project.write("interrogate reviewers: interrogate-opus");
  const stale = spawn(second.name);
  expect(stale?.block).toBe(true);
  expect(stale?.reason).toContain(second.name);
  expect(spawn(first.name)).toEqual({ model: "@interrogate-opus" });

  project.write("# reviewer line removed");
  expect(spawn(first.name)?.block).toBe(true);
  expect(spawn("InterrogateOpus")).toEqual({ model: "@interrogate-opus" });
});

test("the reviewer hook ignores unrelated role errors but refuses global, reviewer-line, and requested seat errors", async () => {
  using project = projectConfig([
    "arena runners: interrogate-opus",
    "interrogate reviewers: interrogate-opus, interrogate-astra",
    "swarm workers: unknown",
  ].join("\n"));
  const { check, spawn } = await load(values, models, project.cwd);
  const report = JSON.parse((await check()).content[0]!.text);
  const [first, second] = report.roles["interrogate reviewers"].seats;

  expect(spawn(second.name)).toEqual({ model: "@interrogate-astra" });
  project.write("arena runners: interrogate-opus\ninterrogate reviewers: interrogate-opus, unknown\n");
  const refusal = spawn(second.name);
  expect(refusal?.block).toBe(true);
  expect(refusal?.reason).toContain(`${project.path}:2: interrogate reviewers:`);
  expect(refusal?.reason).toContain("modelRoles.unknown");
  expect(spawn(first.name)).toEqual({ model: "@interrogate-opus" });

  project.write("interrogate reviewers: interrogate-opus,\n");
  expect(spawn(first.name)).toMatchObject({ block: true, reason: expect.stringContaining(`${project.path}:1: interrogate reviewers:`) });

  project.write("arena runnerz: interrogate-opus\n");
  expect(spawn("InterrogateOpus")).toMatchObject({
    block: true,
    reason: expect.stringContaining(`${project.path}:1: 未知の設定行: arena runnerz: interrogate-opus`),
  });
  expect(spawn("InterrogateOpus", "spec-conformance-reviewer")).toBeUndefined();
});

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
    judge: { mode: "default" },
    problems: [],
  });
  expect(spawn("InterrogateFable")).toEqual({ model: "@interrogate-fable" });
  expect(spawn("InterrogateOpus")).toEqual({ block: true, reason: missing });
  expect(spawn("InterrogateAstra")).toEqual({ block: true, reason: mismatch });
});
