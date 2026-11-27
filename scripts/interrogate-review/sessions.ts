// レビューの1回のセッション記録（<実行の置き場>/sessions）から、親と3体の実際のモデル・effort・途中の切り替えを読み、指定と照合する（check-seats）。
// 親が3体の終了後に harness の launcher の写しから実行し、launcher の仕上げも同じ照合をする。
// 記録の形は OMP 19.2.1: 親のセッションは <sessions>/<stem>.jsonl、子は <sessions>/<stem>/<名前>.jsonl。子の session_init に agent・resolvedModel・task、
// どのセッションにも model_change（model・resolvedModelIsFallback）・thinking_level_change（thinkingLevel）と assistant のメッセージ（provider・model・usage・
// stopReason・errorMessage）がある。
// 照合: 指定と違う（mismatch）、途中で替わった（changed）、確かめる情報がない（missing）、代わりのモデルの印（fallback）、回復しなかった失敗で終わった（error）、
// 最後まで終わらなかった（incomplete）、1回の実行で起動し直された（restarted）のどれかがあれば unusable（使えなかった担当）。
// 応答を1つも残さずに失敗した担当（空のアカウントプールの MissingApiKeyError など）の失敗の文言は、親のセッションが受け取った task の結果から読む。
// 親の終わり方（error・incomplete）は、親のセッションを閉じた後（session_exit の後）だけ見る（親が実行の途中で呼ぶ照合では、まだ続いている）。
// 再開で使い直した担当は前の実行の照合を持ち（reusedFrom）、人が残りの2体で続けると選んで外した担当は omitted。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ProcedureRead, type RunRecord, type SeatCheck, SEAT_NAMES, type Verdict } from "./record";

interface Observation {
  file: string;
  // セッションの見出し（type: session）がある。無いもの（OMP の changes.jsonl など）はセッション記録ではない
  session: boolean;
  agent: string | null;
  resolvedModels: string[];
  modelChanges: { model: string; fallback: boolean | null }[];
  efforts: string[];
  assistantModels: string[];
  tokens: number;
  task: string | null;
  toolCalls: { id: string; name: string; path: string | null }[];
  results: Map<string, { isError: boolean; text: string }>;
  // 最後の assistant のメッセージの stopReason・errorMessage・時刻と、本文（担当の最終返答）
  ended: { stopReason: string | null; error: string | null; at: string | null } | null;
  lastText: string;
  // セッションを閉じた印（custom の session_exit）がある。親が実行の途中で照合するとき、親のセッションにはまだ無い
  exited: boolean;
  // 親のセッションが受け取った、起動した子の task の失敗（agent・失敗の文言の最初の行・受け取った時刻）
  launchFailures: LaunchFailure[];
}

interface LaunchFailure {
  agent: string;
  error: string;
  at: string | null;
}

// task の結果の失敗（OMP 19.2.1 の wait・task の結果と完了の通知の本文）: <task-result id="…" agent="<定義の名前>" status="failed …" …><output>…</output>
const TASK_FAILURE = /<task-result [^>]*?agent="([^"]+)"[^>]*? status="failed[^"]*"[^>]*>\s*<output>\s*([\s\S]*?)<\/output>/g;

// 値の中の文字列すべて（task の失敗は、メッセージの本文と details のどちらにも、通知の entry にも載る）
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(strings);
  return [];
}

// OMP が resolvedModel に付けることのある effort の接尾辞
const EFFORT_SUFFIX = /:(off|minimal|low|medium|high|xhigh|max|auto)$/;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function observe(file: string): Observation {
  const seen: Observation = {
    file,
    session: false,
    agent: null,
    resolvedModels: [],
    modelChanges: [],
    efforts: [],
    assistantModels: [],
    tokens: 0,
    task: null,
    toolCalls: [],
    results: new Map(),
    ended: null,
    lastText: "",
    exited: false,
    launchFailures: [],
  };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    let entry: Record<string, unknown>;
    try {
      entry = record(JSON.parse(line));
    } catch {
      continue;
    }
    if (line.includes("<task-result")) {
      for (const value of strings(entry)) {
        for (const match of value.matchAll(TASK_FAILURE)) {
          const error = match[2]!.split("\n").find((l) => l.trim() !== "")?.trim() ?? "(no output)";
          seen.launchFailures.push({ agent: match[1]!, error, at: text(entry.timestamp) });
        }
      }
    }
    if (entry.type === "session") seen.session = true;
    else if (entry.type === "custom" && entry.customType === "session_exit") seen.exited = true;
    else if (entry.type === "session_init") {
      seen.agent ??= text(entry.agent);
      seen.task ??= text(entry.task);
      const resolved = text(entry.resolvedModel);
      if (resolved !== null) seen.resolvedModels.push(resolved.replace(EFFORT_SUFFIX, ""));
    } else if (entry.type === "model_change") {
      const fallback = entry.resolvedModelIsFallback;
      seen.modelChanges.push({ model: text(entry.model) ?? "", fallback: typeof fallback === "boolean" ? fallback : null });
    } else if (entry.type === "thinking_level_change") {
      seen.efforts.push(text(entry.thinkingLevel) ?? "");
    } else if (entry.type === "message") {
      const message = record(entry.message);
      const content = Array.isArray(message.content) ? message.content.map(record) : [];
      if (message.role === "assistant") {
        seen.assistantModels.push(`${text(message.provider) ?? ""}/${text(message.model) ?? ""}`);
        const tokens = record(message.usage).totalTokens;
        if (typeof tokens === "number") seen.tokens += tokens;
        const at = text(entry.timestamp) ?? (typeof message.timestamp === "number" ? new Date(message.timestamp).toISOString() : null);
        seen.ended = { stopReason: text(message.stopReason), error: text(message.errorMessage), at };
        seen.lastText = content
          .filter((c) => c.type === "text")
          .map((c) => text(c.text) ?? "")
          .join("\n");
        for (const item of content.filter((c) => c.type === "toolCall")) {
          seen.toolCalls.push({ id: text(item.id) ?? "", name: text(item.name) ?? "", path: text(record(item.arguments).path) });
        }
      } else if (message.role === "toolResult") {
        const body = content.map((c) => text(c.text) ?? "").join("\n");
        seen.results.set(text(message.toolCallId) ?? "", { isError: message.isError === true, text: body });
      }
    }
  }
  return seen;
}

function jsonl(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl") && !name.startsWith("."))
    .sort()
    .map((name) => join(dir, name));
}

// 親のセッション（置き場の直下）と、その下の子のセッション（入れ子も辿る）
function sessionFiles(sessionsDir: string): { parents: string[]; children: string[] } {
  const parents = jsonl(sessionsDir);
  const children: string[] = [];
  const walk = (dir: string): void => {
    children.push(...jsonl(dir));
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
    }
  };
  for (const parent of parents) {
    const dir = parent.slice(0, -".jsonl".length);
    if (existsSync(dir) && statSync(dir).isDirectory()) walk(dir);
  }
  return { parents, children };
}

// 指定との違い。最初の値が違えば mismatch、後で違う値になれば changed、値が無ければ missing
function compare(label: string, values: string[], expected: string, reasons: string[], what: string): boolean {
  if (values.length === 0) {
    reasons.push(`missing: ${what} not recorded`);
    return false;
  }
  if (values[0] !== expected) reasons.push(`mismatch: ${label} ${values[0]}, specified ${expected}`);
  const later = [...new Set(values.slice(1).filter((value) => value !== values[0]))];
  for (const value of later) reasons.push(`changed: ${label} changed to ${value} during the run`);
  return later.length > 0;
}

function normalize(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

// launch: 親のセッションが受け取った、その担当の task の失敗（担当だけ。応答を1つも残さずに終わった担当の理由と失敗の文言にする）
function judge(
  name: string,
  expected: { model: string; effort: string },
  seen: Observation[],
  seat: { assignment: string } | null,
  launch: LaunchFailure | null,
): Verdict {
  const reasons: string[] = [];
  let changed = false;
  if (seen.length === 0) reasons.push("missing: no session record");
  // 担当は1回の実行で1回だけ起動する（親の手順）。親が起動し直した担当の結果は使わない
  if (seat !== null && seen.length > 1) reasons.push(`restarted: started ${seen.length} times in this run; the procedure allows one start per seat`);
  for (const obs of seen) {
    const prefix = seen.length > 1 ? `${obs.file}: ` : "";
    const own: string[] = [];
    // 子は session_init の resolvedModel を持つ（親の print モードの記録には session_init が無い）
    if (seat !== null) changed = compare("resolved model", obs.resolvedModels, expected.model, own, "session_init.resolvedModel") || changed;
    changed = compare("model", obs.modelChanges.map((c) => c.model), expected.model, own, "model_change") || changed;
    if (obs.modelChanges.some((c) => c.fallback === true)) own.push("fallback: resolvedModelIsFallback is true");
    if (obs.modelChanges.some((c) => c.fallback === null)) own.push("missing: model_change.resolvedModelIsFallback not recorded");
    changed = compare("effort", obs.efforts, expected.effort, own, "thinking_level_change") || changed;
    const foreign = [...new Set(obs.assistantModels.filter((model) => model !== expected.model))];
    if (obs.assistantModels.length === 0) own.push("missing: no assistant message");
    for (const model of foreign) own.push(`changed: assistant message from ${model}`);
    if (foreign.length > 0) changed = true;
    // OMP の同じモデルの再試行とアカウントの切り替えでも回復しなかった失敗は、最後の応答が stopReason error で残る（回復すれば後に stop の応答が続く）。
    // 親の終わり方は、親のセッションを閉じてから（session_exit の後で）見る。親が実行の途中で照合するときの最後の応答は、照合を呼んでいる途中の応答
    if (seat !== null || obs.exited) {
      if (obs.ended?.stopReason === "error") own.push(`error: ${obs.ended.error ?? "(no errorMessage recorded)"}`);
      else if (obs.ended !== null && obs.ended.stopReason !== "stop") own.push(`incomplete: the last assistant message ended with stop reason ${obs.ended.stopReason ?? "(none)"}`);
      else if (seat !== null && obs.ended?.stopReason === "stop" && obs.lastText.trim() === "") own.push("missing: the seat stopped without a final reply");
    }
    reasons.push(...own.map((reason) => prefix + reason));
  }
  // 起動の直後に失敗した担当（空のアカウントプールの MissingApiKeyError など）は応答を残さず、失敗の文言は親が受け取った task の結果にだけある
  const launchEnded = launch !== null && seen.every((obs) => obs.ended === null) ? { stopReason: "error", error: launch.error, at: launch.at } : null;
  if (launchEnded !== null) reasons.push(`error: ${launchEnded.error}`);
  let delivered: boolean | null = null;
  if (seat !== null) {
    const assignment = normalize(readFileSync(seat.assignment, "utf8"));
    delivered = seen.length > 0 && seen.every((obs) => obs.task !== null && normalize(obs.task).includes(assignment));
    if (seen.length > 0 && !delivered) reasons.push("missing: the seat session did not record the supplied assignment");
  }
  return {
    name,
    agent: seen[0]?.agent ?? null,
    expected,
    observed: {
      sessions: seen.map((obs) => obs.file),
      resolvedModels: [...new Set(seen.flatMap((obs) => obs.resolvedModels))],
      models: [...new Set(seen.flatMap((obs) => obs.modelChanges.map((c) => c.model)))],
      efforts: [...new Set(seen.flatMap((obs) => obs.efforts))],
      assistantModels: [...new Set(seen.flatMap((obs) => obs.assistantModels))],
      fallback: seen.flatMap((obs) => obs.modelChanges.map((c) => c.fallback)),
    },
    changedMidRun: changed,
    assignmentDelivered: delivered,
    ended: launchEnded ?? seen.at(-1)?.ended ?? null,
    reusedFrom: null,
    verdict: reasons.length === 0 ? "usable" : "unusable",
    reasons,
    tokens: seen.reduce((sum, obs) => sum + obs.tokens, 0),
  };
}

// 実行の記録の指定と、セッション記録の実際を照合する
export function checkSeats(run: RunRecord): SeatCheck {
  const { parents, children } = sessionFiles(run.logs.sessions);
  const parentSeen = parents.map(observe).filter((obs) => obs.session);
  const childSeen = children.map(observe).filter((obs) => obs.session);
  const parent = judge("parent", { model: run.parent?.model ?? "", effort: run.parent?.thinking ?? "" }, parentSeen, null, null);
  const launchFailures = parentSeen.flatMap((obs) => obs.launchFailures);
  const started = run.seats.map((seat) =>
    judge(
      seat.name,
      { model: seat.model, effort: seat.effort },
      childSeen.filter((obs) => obs.agent === seat.agent),
      seat,
      launchFailures.filter((f) => f.agent === seat.agent).at(-1) ?? null,
    ),
  );
  // 使い直した担当は前の実行の照合をそのまま持つ。この実行で起動されていれば、使い直した結果と混ざるので使えない
  const reused = run.reused.map((seat): Verdict => {
    const again = childSeen.filter((obs) => obs.agent === seat.agent);
    const reasons = again.length > 0 ? [...seat.verdict.reasons, `restarted: started ${again.length} times in this run although its result is reused`] : seat.verdict.reasons;
    return { ...seat.verdict, reusedFrom: seat.from.runId, verdict: reasons.length === 0 ? "usable" : "unusable", reasons };
  });
  const omitted = run.omitted.map(
    (seat): Verdict => ({
      name: seat.name,
      agent: seat.agent,
      expected: { model: seat.model, effort: seat.effort },
      observed: { sessions: [], resolvedModels: [], models: [], efforts: [], assistantModels: [], fallback: [] },
      changedMidRun: false,
      assignmentDelivered: null,
      ended: null,
      reusedFrom: null,
      verdict: "omitted",
      reasons: [`omitted: ${seat.reason}`],
      tokens: 0,
    }),
  );
  const order: readonly string[] = SEAT_NAMES;
  const seats = [...started, ...reused, ...omitted].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const agents = new Set([...run.seats, ...run.reused, ...run.omitted].map((seat) => seat.agent));
  const others = childSeen.filter((obs) => obs.agent === null || !agents.has(obs.agent)).map((obs) => ({ file: obs.file, agent: obs.agent, tokens: obs.tokens }));
  // トークンはこの実行のセッションだけを数える（使い直した担当の分は前の実行の記録にある）
  const seatTokens = started.reduce((sum, seat) => sum + seat.tokens, 0);
  const otherTokens = others.reduce((sum, other) => sum + other.tokens, 0);
  return {
    checkedAt: new Date().toISOString(),
    parent,
    seats,
    others,
    tokens: { parent: parent.tokens, seats: seatTokens, others: otherTokens, total: parent.tokens + seatTokens + otherTokens },
  };
}

// 担当の最終返答（最後のセッションの最後の assistant のメッセージが stopReason stop で終わったときの本文）。無ければ null
export function finalReply(sessions: string[]): string | null {
  const last = sessions.at(-1);
  if (last === undefined) return null;
  const seen = observe(last);
  return seen.ended?.stopReason === "stop" && seen.lastText.trim() !== "" ? seen.lastText : null;
}

// 親が親の手順（harness の写し）を read で読み、エラーなく本文を受け取ったか
export function procedureRead(run: RunRecord): ProcedureRead {
  const path = run.parent?.procedure ?? "";
  const firstLine = existsSync(path) ? (readFileSync(path, "utf8").split("\n")[0] ?? "") : "";
  const calls = sessionFiles(run.logs.sessions).parents.map(observe);
  for (const seen of calls) {
    const index = seen.toolCalls.findIndex((call) => call.name === "read" && call.path !== null && (call.path === path || call.path.startsWith(`${path}:`)));
    if (index === -1) continue;
    const call = seen.toolCalls[index]!;
    const result = seen.results.get(call.id);
    if (result === undefined) return { ok: false, path, first: index === 0, detail: `read ${call.path} has no tool result` };
    if (result.isError) return { ok: false, path, first: index === 0, detail: `read ${call.path} failed: ${result.text.slice(0, 200)}` };
    if (firstLine === "" || !result.text.includes(firstLine)) return { ok: false, path, first: index === 0, detail: `read ${call.path} did not return the procedure's first line` };
    return { ok: true, path, first: index === 0, detail: `read ${call.path} (tool call ${call.id})` };
  }
  return { ok: false, path, first: false, detail: calls.length === 0 ? "no parent session record" : "the parent never read the procedure file" };
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

// 親が報告に写す表
export function checkTable(check: SeatCheck): string {
  const rows = [check.parent, ...check.seats].map((v) =>
    [
      v.name,
      v.agent ?? "-",
      `${v.expected.model} ${v.expected.effort}`,
      v.observed.models.join(", ") || "-",
      v.observed.efforts.join(", ") || "-",
      v.observed.fallback.map(String).join(", ") || "-",
      v.changedMidRun ? "yes" : "no",
      v.assignmentDelivered === null ? "-" : v.assignmentDelivered ? "yes" : "no",
      v.reusedFrom === null ? v.verdict : `${v.verdict} (reused from ${v.reusedFrom})`,
      v.reasons.join("; ") || "-",
    ]
      .map(cell)
      .join(" | "),
  );
  return [
    "| seat | agent | specified | observed model | observed effort | fallback flag | changed mid-run | assignment delivered | verdict | reasons |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| ${row} |`),
    "",
    `Tokens: parent ${check.tokens.parent}, seats ${check.tokens.seats}, other children ${check.tokens.others}, total ${check.tokens.total}.`,
  ].join("\n");
}

// check-seats: 照合して <実行の置き場>/out/seat-check.json に書き、表を返す
export function runCheckSeats(run: RunRecord): { check: SeatCheck; table: string } {
  const check = checkSeats(run);
  writeFileSync(run.outputs.checks, `${JSON.stringify(check, null, 2)}\n`);
  return { check, table: checkTable(check) };
}
