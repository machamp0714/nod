// launcher のテストで nod の代わりに起動される偽物（NOD_INTERROGATE_REVIEW_NOD_BIN が指す sh から、状態のファイルを最初の引数にして呼ばれる）。
// 呼ばれるたびに、引数・標準入力・cwd を呼び出しの記録（状態のファイルと同じ場所の nod-calls.jsonl）に1行足す。
// 応答: 状態の responses に引数を空白で繋いだものがあれば、それを標準出力に出す（読み取りの応答をテストが決める）。無ければ、nod の CLI の
// 書き込みの形を真似る: doc create（Documents の置き場にファイルを作る）、doc show（作った Document）、issue create（Triage の Issue）、
// issue relate、issue log、issue list（既定は空の一覧）。どれにも当たらなければ 1 で終わる。
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface FakeNodDocument {
  id: number;
  title: string;
  kind: string;
  path: string;
  issues: string[];
}

export interface FakeNodState {
  responses: Record<string, string | null>;
  docsDir: string;
  documents: FakeNodDocument[];
  nextDocument: number;
  nextIssue: number;
  nextLog: number;
}

export interface FakeNodCall {
  argv: string[];
  stdin: string | null;
  cwd: string;
}

const [statePath, ...args] = process.argv.slice(2);
const state = JSON.parse(readFileSync(statePath!, "utf8")) as FakeNodState;
const body = args.indexOf("--body");
const stdin = body !== -1 && args[body + 1] === "-" ? await Bun.stdin.text() : null;
const call: FakeNodCall = { argv: args, stdin, cwd: process.cwd() };
appendFileSync(join(dirname(statePath!), "nod-calls.jsonl"), `${JSON.stringify(call)}\n`);

function fail(message: string): never {
  console.log(JSON.stringify({ error: { code: "FAKE", message } }));
  process.exit(1);
}

function save(): void {
  writeFileSync(statePath!, JSON.stringify(state));
}

// --name value と --name=value の値（繰り返し可）
function option(rest: string[], name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--") break;
    if (rest[i] === name) values.push(rest[++i]!);
    else if (rest[i]!.startsWith(`${name}=`)) values.push(rest[i]!.slice(name.length + 1));
  }
  return values;
}

const key = args.join(" ");
if (key in state.responses) {
  if (state.responses[key] === null) fail(`forced failure: ${key}`);
  process.stdout.write(state.responses[key]!);
  process.exit(0);
}
if (args[0] !== "--json") fail(`unexpected: ${key}`);
const rest = args.slice(1);
const command = `${rest[0]} ${rest[1]}`;
const positional = rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : [];

if (command === "doc create") {
  const name = rest[2]!;
  const title = option(rest, "--title")[0] ?? name;
  const path = join(state.docsDir, name);
  if (existsSync(path)) fail(`${path} は既にあります`);
  // nod の createDocument と同じ形: 本文があれば見出しの後に空行を置き、改行で終える
  const text = stdin ?? option(rest, "--body")[0] ?? "";
  writeFileSync(path, `# ${title}\n${text.trim() ? `\n${text.endsWith("\n") ? text : `${text}\n`}` : ""}`);
  const doc: FakeNodDocument = { id: state.nextDocument++, title, kind: option(rest, "--kind")[0] ?? "doc", path, issues: option(rest, "--issue") };
  state.documents.push(doc);
  save();
  console.log(JSON.stringify({ id: doc.id, title, kind: doc.kind, path }));
} else if (command === "doc show") {
  const doc = state.documents.find((d) => d.id === Number(rest[2]));
  if (doc === undefined) fail(`unexpected: ${key}`);
  console.log(JSON.stringify({ ...doc, issues: doc.issues.map((id) => ({ id })), content: readFileSync(doc.path, "utf8") }));
} else if (command === "issue create") {
  const id = `TRI-${state.nextIssue++}`;
  save();
  console.log(JSON.stringify({ id, title: positional[0], description: option(rest, "--description")[0], status: "triage", discoveredFrom: option(rest, "--discovered-from")[0] ?? null }));
} else if (command === "issue relate") {
  console.log(JSON.stringify({ id: rest[2], related: option(rest, "--related") }));
} else if (command === "issue log") {
  const id = state.nextLog++;
  save();
  console.log(JSON.stringify({ id, issue: positional[0], body: positional[1], logKind: option(rest, "--kind")[0] ?? "progress" }));
} else if (key === "--json issue list") {
  console.log("[]");
} else fail(`unexpected: ${key}`);
