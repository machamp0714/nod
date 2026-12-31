// docs/agents.md（pstack を OMP で使う）の一度だけ登録する値が、status が既定の置き場で表示する値と同じで、固定の記録のコミットのものであることと、
// リポジトリの OMP 向けのディレクトリに以前の読み替え表が無いことと、エージェント定義の動作を確かめる。
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { REPO_CONTENT, sandbox } from "./helpers";

const REPO = resolve(REPO_CONTENT, "..", "..");
const AGENTS_DOC = readFileSync(join(REPO, "docs", "agents.md"), "utf8");
const PIN = JSON.parse(readFileSync(join(REPO, "scripts", "pstack-omp", "pin.json"), "utf8")) as Record<string, string>;
// docs/agents.md の一度だけ登録する値（manualSkills を含む yaml のコードブロック）
const REGISTRATION = /```yaml\n(extensions:\n[\s\S]*?\n {2}manualSkills:\n[\s\S]*?)\n```/.exec(AGENTS_DOC)?.[1];
const CURSOR_TEAM_KIT = ["control-cli", "control-ui", "deslop"];

describe("docs/agents.md の一度だけ登録する値", () => {
  test("固定の記録のコミットのものと書かれている", () => {
    expect(AGENTS_DOC).toContain(`のコミット \`${PIN.commit}\` から生成した全スキルです。`);
  });

  test("既定の置き場（~/.local/share/nod）の生成物で status が表示する値と、キー・パス・名前・順まで同じである", async () => {
    expect(REGISTRATION).toBeDefined();
    // docs/agents.md の yaml の形（上の正規表現で取り出した、extensions・skills.customDirectories・skills.manualSkills の3つ）
    const parsed = Bun.YAML.parse(REGISTRATION!) as { skills: { manualSkills: string[] } };
    const generated = parsed.skills.manualSkills;
    expect(generated).not.toContain("pstack-omp");
    // pstack の tdd は pstack-tdd の名前で生成するので、登録するのは pstack-tdd（tdd を入れると利用者の tdd がスキルの一覧から外れる）
    expect(generated).toContain("pstack-tdd");
    expect(generated).not.toContain("tdd");
    const sb = sandbox({ repoContent: true });
    sb.commit("0.15.46");
    sb.pin();
    const pin = JSON.parse(readFileSync(join(sb.root, "pin.json"), "utf8")) as Record<string, string>;
    // NOD_DATA_DIR を外し、既定の <HOME>/.local/share/nod の生成先に、docs/agents.md の名前の manifest を置く
    const dir = join(sb.home, ".local", "share", "nod", "pstack-omp", "generated");
    mkdirSync(dir, { recursive: true });
    const skills = { pstack: generated.filter((name) => !CURSOR_TEAM_KIT.includes(name)), "cursor-team-kit": generated.filter((name) => CURSOR_TEAM_KIT.includes(name)) };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ pin, skills }));

    const run = await sb.run("status", { cwd: sb.project, env: { NOD_DATA_DIR: undefined } });

    expect(run.exitCode).toBe(0);
    expect(skills["cursor-team-kit"]).toEqual(CURSOR_TEAM_KIT);
    expect(run.stdout).toContain(`${REGISTRATION!.replace("<nod のリポジトリの絶対パス>", REPO).replaceAll("~/", `${sb.home}/`)}\n`);
  });
});

describe("リポジトリの OMP 向けのディレクトリ", () => {
  test("以前の読み替え表 pstack-omp のスキル定義を配布しない", () => {
    expect(existsSync(join(REPO_CONTENT, "skills", "pstack-omp", "SKILL.md"))).toBe(false);
  });

  test("poteto-agent は役割 task のモデルで既定の task と poteto-agent を起動でき、読み替え表を自動で読まず、poteto-mode を読んでから生成済みの手順に従う", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "poteto-agent.md"), "utf8");
    const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;

    expect(Object.keys(frontmatter).sort()).toEqual(["description", "model", "name", "spawns"]);
    expect(frontmatter).toMatchObject({ name: "poteto-agent", model: "@task", spawns: ["task", "poteto-agent"] });
    expect(frontmatter.description).toContain("/skill:poteto-mode");
    expect(text).not.toContain("pstack-omp");
    expect(body).toContain("skill://poteto-mode");
    expect(body).toContain("skill://principle-<name>");
    expect(body).toContain("stop and tell your parent");
  });

  test("issue-implementer は役割 task と thinking-level medium を使い、実装とレビューの4担当だけを起動できる", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "issue-implementer.md"), "utf8");
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;

    expect(Object.keys(frontmatter).sort()).toEqual(["description", "model", "name", "spawns", "thinking-level"]);
    expect(frontmatter).toMatchObject({ name: "issue-implementer", model: "@task", "thinking-level": "medium", spawns: ["task-implementer", "interrogate-reviewer", "spec-conformance-reviewer", "best-practice-reviewer"] });
  });

  test("task-implementer は役割 implement-task のモデルで動き、名前だけの tdd を自動で読み、task も eval も持たず、spawns・thinking-level・advisor を持たない", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "task-implementer.md"), "utf8");
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;
    // tools はカンマ区切りの文字列で書く（spec-consultant と同じ形）
    const tools = String(frontmatter.tools).split(",").map((tool) => tool.trim());

    expect(Object.keys(frontmatter).sort()).toEqual(["autoload-skills", "description", "model", "name", "tools"]);
    expect(frontmatter).toMatchObject({ name: "task-implementer", model: "@implement-task" });
    expect([frontmatter["autoload-skills"]].flat()).toContain("tdd");
    expect(tools).not.toContain("task");
    expect(tools).not.toContain("eval");
  });

  test("spec-conformance-reviewer は役割 review-spec のモデルで動き、読むためのツール read・grep・glob・bash だけを持ち、task も eval も持たず、spawns・thinking-level・autoload-skills・advisor を持たない", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "spec-conformance-reviewer.md"), "utf8");
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;
    // tools はカンマ区切りの文字列で書く（task-implementer と同じ形）
    const tools = String(frontmatter.tools).split(",").map((tool) => tool.trim());

    expect(Object.keys(frontmatter).sort()).toEqual(["description", "model", "name", "tools"]);
    expect(frontmatter).toMatchObject({ name: "spec-conformance-reviewer", model: "@review-spec" });
    expect(tools.sort()).toEqual(["bash", "glob", "grep", "read"]);
  });

  test("best-practice-reviewer は役割 review-spec のモデルと閲覧用のツールだけを持つ", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "best-practice-reviewer.md"), "utf8");
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;
    const tools = String(frontmatter.tools).split(",").map((tool) => tool.trim());

    expect(Object.keys(frontmatter).sort()).toEqual(["description", "model", "name", "tools"]);
    expect(frontmatter).toMatchObject({ name: "best-practice-reviewer", model: "@review-spec" });
    expect(tools.sort()).toEqual(["glob", "grep", "read"]);
  });

  test("issue-retro は役割 plan のモデルと thinking-level high で動き、issue-retro-reader だけを起動でき、tools を持たない", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "issue-retro.md"), "utf8");
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;

    expect(Object.keys(frontmatter).sort()).toEqual(["description", "model", "name", "spawns", "thinking-level"]);
    expect(frontmatter).toMatchObject({ name: "issue-retro", model: "@plan", "thinking-level": "high", spawns: ["issue-retro-reader"] });
  });

  test("issue-retro-reader は役割 task のモデルで動き、read・grep・glob・eval だけを持つ", () => {
    const text = readFileSync(join(REPO_CONTENT, "agents", "issue-retro-reader.md"), "utf8");
    const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text)!;
    const frontmatter = Bun.YAML.parse(head!) as Record<string, unknown>;
    const tools = String(frontmatter.tools).split(",").map((tool) => tool.trim());

    expect(Object.keys(frontmatter).sort()).toEqual(["description", "model", "name", "tools"]);
    expect(frontmatter).toMatchObject({ name: "issue-retro-reader", model: "@task" });
    expect(tools.sort()).toEqual(["eval", "glob", "grep", "read"]);
  });
});

// 上限は、決まりを3種に絞って書き直したあと（issue-implementer と担当は NOD-331、spec-planner・wayfinder・issue-retro とそれぞれが起動する spec-consultant・wayfinder-researcher・issue-retro-reader は NOD-332）の字数に1割を足して切り上げた値。実行時に数えた値から作らず定数で書くので、上限を上げると PR の差分に出る。
// 上限は決まりが増えたことを差分に出すためのもので、上限内であることは品質の合格条件ではない。
// 決まりを別の定義・解説・計画の雛形に移して上限に収めても、決まりを減らしたことにはならない。
// issue-implementer の上限は、NOD-383 で task-implementer に任せる目安と任せたあとに確かめる範囲を足したので、足したあとの字数に上げた。NOD-389 で往復と CI の修正を任せるのを既定にし、自分で直してよい条件と選び直し方、指摘の採否を再現の結果で決めて製品のコードを読む場合を絞る決まり、再現と原因の受け渡しと再現のファイルの残し方・作り直し方、CI の失敗で原因を調べる範囲を足したので、足したあとの字数に上げた。
// task-implementer の上限は、NOD-389 で指摘と CI の修正で受け取るものと、判明した原因と箇所などの返すものを足したので、足したあとの字数に上げた。
const SIZE_LIMITS: Record<string, number> = {
  "issue-implementer": 29321,
  "task-implementer": 2671,
  "spec-conformance-reviewer": 2431,
  "best-practice-reviewer": 2973,
  "interrogate-reviewer": 1978,
  "spec-planner": 19880,
  "spec-consultant": 1426,
  wayfinder: 14782,
  "wayfinder-researcher": 1219,
  "issue-retro": 12234,
  "issue-retro-reader": 1842,
};

describe("エージェント定義の字数の上限", () => {
  test.each(Object.entries(SIZE_LIMITS))("字数の上限: %s の定義（frontmatter と改行を含むファイル全体）の字数が %d 字以内である", (name, limit) => {
    const text = readFileSync(join(REPO_CONTENT, "agents", `${name}.md`), "utf8");
    // wc -m と同じく文字（コードポイント）で数える。UTF-16 の length はサロゲートペアを2つと数えるので使わない
    const count = [...text].length;

    expect(count).toBeLessThanOrEqual(limit);
  });
});
