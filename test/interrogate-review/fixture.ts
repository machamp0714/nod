// 偽の omp（fake-omp.ts）とテストが使う、レビューの1回のセッション記録の作り方。
// 形は OMP 19.2.1 の実物の記録（NOD-125 Task 1 の確認の記録）に合わせる: 親は model_change・thinking_level_change と assistant のメッセージ、
// 担当は親のセッションのファイル名と同じ名前のディレクトリの下に、session_init（agent・resolvedModel・task）を持つ。
// assistant のメッセージは stopReason を持ち、担当の最終返答は stopReason が stop の最後のメッセージの本文。回復しなかった失敗は、
// 最後のメッセージが stopReason error と errorMessage を持つ（OMP の session.md）。
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function waitForFile(path: string): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timeout = AbortSignal.timeout(8000);
  const watcher = watch(dirname(path), check);
  function check() {
    if (!existsSync(path)) return;
    watcher.close();
    timeout.removeEventListener("abort", expired);
    resolve();
  }
  function expired() {
    watcher.close();
    reject(new Error(`test did not create ${path}`));
  }
  timeout.addEventListener("abort", expired, { once: true });
  check();
  return promise;
}

export interface SeatScenario {
  // 既定は run.json の指定のモデル・effort
  model?: string;
  effort?: string;
  // session_init の resolvedModel（既定は model）
  resolvedModel?: string;
  // 途中で替わったモデル（2つ目の model_change と、その後の assistant のメッセージ）
  changeTo?: string;
  fallback?: boolean;
  // model_change に resolvedModelIsFallback を書かない
  noFallbackField?: boolean;
  missingLaterFallback?: boolean;
  // セッション記録を作らない（担当が起動しなかった）
  omit?: boolean;
  // 依頼文に担当の割り当てのファイルを入れない
  dropAssignment?: boolean;
  tokens?: number;
  // 最後の応答を、この errorMessage の失敗（stopReason error）にする（同じモデルの再試行とアカウントの切り替えでも回復しなかった）
  error?: string;
  // 最終返答の本文（既定 "<名前> report: no findings."）
  reply?: string;
  // 親が同じ担当を起動し直した回数（その数だけセッション記録が増える）
  restarts?: number;
  // 起動の直後に、この文言で失敗した（応答を1つも残さず、親が task の失敗として受け取った。空のアカウントプールの MissingApiKeyError など）
  launchError?: string;
}

export interface Scenario {
  parent?: { model?: string; effort?: string; tokens?: number; readProcedure?: boolean; end?: "running" | "cut" };
  seats?: Record<string, SeatScenario>;
  // 親が報告と nod の予定（nod-outbox.json）を書く（既定 true）
  outputs?: boolean;
  // nod の予定の中身（既定は、指摘なしで終わった回）。文字列ならそのまま書く。値の文字列の {{head}} はこの回の head、{{now}} は書いた時刻に置き換える
  outbox?: Record<string, unknown> | string;
  editFindingsDocument?: { path: string; content: string };
  pause?: { started: string; release: string };
  harnessProbe?: { result: string };
  gitEnvProbe?: string;
  exit?: number;
}

interface RunSeat {
  name: string;
  agent: string;
  model: string;
  effort: string;
  assignment: string;
}

export interface RunJson {
  runDir: string;
  harness: { dir: string };
  parent: { model: string; thinking: string };
  // この実行で起動する担当（使い直す担当と外した担当は入らない）
  seats: RunSeat[];
  outputs: { report: string; findings: string; outbox: string };
  outsideConfig: unknown;
  target: { head: string };
}

// 担当の応答の時刻（回復の見込み時刻の計算を確かめるため固定）
export const SEAT_REPLY_AT = "2026-11-26T00:10:00.000Z";

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;

function assistant(provider: string, model: string, tokens: number, content: unknown[] = [{ type: "text", text: "done" }], stopReason = "stop", errorMessage?: string) {
  // 使用量の内訳（OMP の usage の形。totalTokens は input・output・cacheRead・cacheWrite の和）
  const part = Math.floor(tokens / 10);
  const usage = { input: part, output: part, cacheRead: tokens - 2 * part, cacheWrite: 0, totalTokens: tokens };
  const message: Record<string, unknown> = { role: "assistant", provider, model, content, usage, stopReason };
  if (errorMessage !== undefined) message.errorMessage = errorMessage;
  return { type: "message", timestamp: SEAT_REPLY_AT, message };
}

function split(model: string): [string, string] {
  const at = model.indexOf("/");
  return [model.slice(0, at), model.slice(at + 1)];
}

// run.json の内容に従って、sessionsDir に親と3体のセッション記録を書く
export function writeSessions(sessionsDir: string, run: RunJson, scenario: Scenario): void {
  const stem = "2026-11-26T00-00-00-000Z_01aaaaaa-0000-7000-8000-000000000000";
  mkdirSync(join(sessionsDir, stem), { recursive: true });
  const parentModel = scenario.parent?.model ?? run.parent.model;
  const parentEffort = scenario.parent?.effort ?? run.parent.thinking;
  const procedure = join(run.harness.dir, "omp/review/parent.md");
  const parent: unknown[] = [
    { type: "session", version: 3, id: "p", cwd: join(run.runDir, "parent") },
    { type: "model_change", model: parentModel, resolvedModelIsFallback: false },
    { type: "thinking_level_change", thinkingLevel: parentEffort },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "brief" }] } },
  ];
  if (scenario.parent?.readProcedure !== false) {
    const first = readFileSync(procedure, "utf8").split("\n")[0];
    parent.push(
      assistant(...split(parentModel), 100, [{ type: "toolCall", id: "call-procedure", name: "read", arguments: { path: procedure } }], "toolUse"),
      { type: "message", message: { role: "toolResult", toolCallId: "call-procedure", toolName: "read", isError: false, content: [{ type: "text", text: `${first}\n…` }] } },
    );
  }
  // 起動の直後に失敗した担当（応答を残さない）は、親が wait で受け取った task の失敗として親のセッションに残る（OMP 19.2.1 の実物の形）
  for (const seat of run.seats) {
    const error = scenario.seats?.[seat.name]?.launchError;
    if (error === undefined) continue;
    const title = seat.name[0]!.toUpperCase() + seat.name.slice(1);
    const result = `<task-result id="Seat${title}" agent="${seat.agent}" status="failed (exit 1)" duration="209ms">\n\n<output>\n${error}\n    at #d (/$bunfs/root/chunks/packages/coding-agent/src/cli.js:1:1)\n</output>\n</task-result>`;
    parent.push(
      assistant(...split(parentModel), 10, [{ type: "toolCall", id: `call-wait-${seat.name}`, name: "wait", arguments: {} }], "toolUse"),
      {
        type: "message",
        timestamp: SEAT_REPLY_AT,
        message: {
          role: "toolResult",
          toolCallId: `call-wait-${seat.name}`,
          toolName: "wait",
          isError: false,
          content: [{ type: "text", text: `## Completed (1)\n\n### Seat${title} [task] — failed\nError: ${result}` }],
          details: { op: "wait", jobs: [{ id: `Seat${title}`, type: "task", status: "failed", errorText: result }] },
        },
      },
    );
  }
  // 親の終わり方: 既定は最後の応答が stop で、セッションを閉じた印（session_exit）がある。running は check-seats を呼んだ途中（閉じていない）、
  // cut は途中の応答のまま閉じた
  const end = scenario.parent?.end;
  if (end === undefined) parent.push(assistant(...split(parentModel), scenario.parent?.tokens ?? 1000));
  else parent.push(assistant(...split(parentModel), scenario.parent?.tokens ?? 1000, [{ type: "toolCall", id: "call-check", name: "bash", arguments: { command: "check-seats" } }], "toolUse"));
  if (end !== "running") parent.push({ type: "custom", customType: "session_exit", data: {} });
  writeFileSync(join(sessionsDir, `${stem}.jsonl`), parent.map(line).join(""));
  // OMP がセッションの横に置くロックのファイルと、子の変更の記録（どちらもセッション記録ではない）
  writeFileSync(join(sessionsDir, `.${stem}.jsonl.lock.os`), "");
  writeFileSync(join(sessionsDir, stem, "changes.jsonl"), line({ type: "change", agent: "AdvFable", tool: "write", path: "/tmp/x" }));

  for (const seat of run.seats) {
    const s = scenario.seats?.[seat.name] ?? {};
    if (s.omit) continue;
    const model = s.model ?? seat.model;
    const effort = s.effort ?? seat.effort;
    const assignment = readFileSync(seat.assignment, "utf8");
    const task = `Complete assignment thoroughly:\n\n${s.dropAssignment ? "" : `${assignment}\n`}## Scope\n…`;
    const change: Record<string, unknown> = { type: "model_change", model };
    if (!s.noFallbackField) change.resolvedModelIsFallback = s.fallback ?? false;
    const records: unknown[] = [
      { type: "session", version: 3, id: seat.name, parentSession: join(sessionsDir, `${stem}.jsonl`) },
      change,
      { type: "thinking_level_change", thinkingLevel: effort },
      { type: "session_init", agent: seat.agent, resolvedModel: s.resolvedModel ?? model, task, systemPrompt: ["…"] },
    ];
    // launchError の担当は応答を1つも残さない
    if (s.error !== undefined) {
      records.push(
        assistant(...split(model), s.tokens ?? 500, [{ type: "toolCall", id: `call-${seat.name}`, name: "bash", arguments: { command: "true" } }], "toolUse"),
        { type: "message", message: { role: "toolResult", toolCallId: `call-${seat.name}`, toolName: "bash", isError: false, content: [{ type: "text", text: "" }] } },
        assistant(...split(model), 0, [], "error", s.error),
      );
    } else if (s.launchError === undefined) {
      records.push(assistant(...split(model), s.tokens ?? 500, [{ type: "text", text: s.reply ?? `${seat.name} report: no findings.` }]));
    }
    if (s.changeTo !== undefined) {
      records.push({ type: "model_change", model: s.changeTo, resolvedModelIsFallback: false }, assistant(...split(s.changeTo), 10));
    }
    if (s.missingLaterFallback) records.push({ type: "model_change", model });
    const title = seat.name[0]!.toUpperCase() + seat.name.slice(1);
    writeFileSync(join(sessionsDir, stem, `Adv${title}.jsonl`), records.map(line).join(""));
    for (let i = 1; i <= (s.restarts ?? 0); i++) writeFileSync(join(sessionsDir, stem, `Adv${title}-${i + 1}.jsonl`), records.map(line).join(""));
  }
}

// 親が書く2つのファイル（報告と nod の予定）。受入評価の外の構成の回は、報告にそう書く
export function writeOutputs(run: RunJson, scenario: Scenario): void {
  const outside = run.outsideConfig ? "\n## Configuration\n\nOutside the acceptance-evaluated configuration.\n" : "";
  writeFileSync(run.outputs.report, `# Interrogate review report\n\n- Status: complete\n${outside}`);
  const outbox = scenario.outbox ?? { status: "complete", head: "{{head}}", rerun: null, findings: [], triage: [], workLog: "Reviewed the whole PR; no verified findings." };
  const text = typeof outbox === "string" ? outbox : `${JSON.stringify(outbox, null, 2)}\n`;
  writeFileSync(run.outputs.outbox, text.replaceAll("{{head}}", run.target.head).replaceAll("{{now}}", new Date().toISOString()));
}
