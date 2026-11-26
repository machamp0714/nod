// 仕上げ（start.ts の finish）で、担当の結果（再開で使い直すもの）と、止まったときの記録を作る。
// 結果: この実行で起動した担当は、最後のセッションの最終返答を <run>/seats/<名前>/result.md に書き、セッション記録とその sha256、照合の判定と並べて残す。
//   使い直した担当は、前の実行の結果をそのまま持つ（最終返答はこの実行の置き場に写したもの）。
// 止まる: 照合で使えなかった担当（親を含む）が1つでもあれば、代わりのモデルや別の担当で補わずに止まる。使えなかった担当、理由、最後の応答の失敗の文言、
//   回復の見込み時刻（失敗の文言にある時刻・epoch 秒・待つ時間から。無ければ unknown とその理由）と、結果を残した担当、再開のコマンドを記録する。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOD_REPO } from "./harness";
import { sha256 } from "./places";
import { type OutsideConfig, type RunRecord, type SeatCheck, type SeatResult, SEAT_NAMES, type StopRecord } from "./record";
import { finalReply } from "./sessions";

// この実行で起動した担当と、使い直した担当の結果
export function seatResults(run: RunRecord, check: SeatCheck): SeatResult[] {
  const started = run.seats.map((seat): SeatResult => {
    const verdict = check.seats.find((v) => v.name === seat.name)!;
    const sessions = verdict.observed.sessions.map((path) => ({ path, sha256: sha256(readFileSync(path)) }));
    const text = finalReply(verdict.observed.sessions);
    let reply: string | null = null;
    if (text !== null) {
      reply = join(seat.dir, "result.md");
      writeFileSync(reply, text);
    }
    return {
      name: seat.name,
      agent: seat.agent,
      model: seat.model,
      effort: seat.effort,
      runId: run.runId,
      completed: text !== null,
      usable: verdict.verdict === "usable",
      reply,
      replySha256: text === null ? null : sha256(text),
      sessions,
    };
  });
  const reused = run.reused.map((seat): SeatResult => ({ ...seat.result, reply: seat.reply, replySha256: seat.replySha256 }));
  const order: readonly string[] = SEAT_NAMES;
  return [...started, ...reused].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
}

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

// 回復の見込み時刻。失敗の文言にある ISO の時刻、epoch 秒（Claude の "...|<epoch>" や "reset ... <epoch>"）、待つ時間（OMP が 429 の文言に足す
// "retry-after-ms=<ミリ秒>"、"try again in 90 minutes" など。失敗の応答の時刻から数える）の順に読む。読めなければ at は null で、detail に unknown: と理由を書く
export function recovery(error: string | null, at: string | null): { at: string | null; detail: string } {
  if (error === null) return { at: null, detail: "unknown: the seat did not end with a provider error, so the records hold no reset time" };
  const source = `from the error message: ${error}`;
  const iso = error.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/);
  if (iso !== null && !Number.isNaN(Date.parse(iso[0]))) return { at: new Date(iso[0]).toISOString(), detail: source };
  const epoch = error.match(/\|(\d{10})\b/) ?? error.match(/\breset\w*\D{0,4}(\d{10})\b/i);
  if (epoch !== null) return { at: new Date(Number(epoch[1]) * 1000).toISOString(), detail: source };
  const afterMs = error.match(/\bretry-after-ms=(\d+)\b/i);
  const wait = error.match(/\b(?:try again|retry|resets?|available again)\s+(?:in|after)\s+(?:about\s+|~)?(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i);
  const waitMs = afterMs !== null ? Number(afterMs[1]) : wait !== null ? Number(wait[1]) * UNITS[wait[2]!.toLowerCase()[0]!]! : null;
  if (waitMs !== null) {
    if (at === null) return { at: null, detail: `unknown: the error gives a wait of ${afterMs !== null ? `${afterMs[1]} ms` : `${wait![1]} ${wait![2]}`}, but the record has no time for the error (${error})` };
    return { at: new Date(Date.parse(at) + waitMs).toISOString(), detail: source };
  }
  return { at: null, detail: `unknown: the error message gives no reset time (${error})` };
}

// 使えなかった担当（親を含む）があれば、止まった記録。無ければ null
export function stopRecord(run: RunRecord, check: SeatCheck, results: SeatResult[]): StopRecord | null {
  const unusable = [check.parent, ...check.seats].filter((v) => v.verdict === "unusable");
  if (unusable.length === 0) return null;
  return {
    unusable: unusable.map((v) => {
      const error = v.ended?.stopReason === "error" ? v.ended.error : null;
      return { name: v.name, agent: v.agent, reasons: v.reasons, error, recovery: recovery(error, v.ended?.at ?? null) };
    }),
    completed: results.filter((r) => r.completed && r.usable).map((r) => r.name),
    resume: `bun ${join(NOD_REPO, "scripts/interrogate-review/cli.ts")} resume ${run.runDir}`,
  };
}

// 外の構成の記録に、照合で見た実際のモデルと effort を入れる
export function fillActual(outside: OutsideConfig, check: SeatCheck): void {
  for (const seat of outside.seats) {
    const verdict = check.seats.find((v) => v.name === seat.name);
    seat.actual = seat.plan === "omit" || verdict === undefined ? null : { models: verdict.observed.models, efforts: verdict.observed.efforts };
  }
}
