// 再開（resume）と、人が選んだ受入評価の外の構成の決め方。launcher（start.ts の launch）が、harness を封じて入力を書いた後、担当の置き場を作る前に使う。
// 再開: 前の実行と、対象のコミット（head・merge-base）、ハーネスの版、依頼の入力（入力のファイルの sha256）を比べる。全部同じなら、前の実行で完了して
//   照合で usable だった担当の結果（最終返答）をこの実行の置き場に写して使い直し、欠けた担当だけを起動する。どれかが違えば3体とも取り直す。
//   比べた値と判断は run.json の resume に残す。
// 外の構成: 人が「代わりのモデルで続ける」（--substitute）か「残りの2体で続ける」（--without）と選び、認めた人と理由を渡したときだけ。
//   代わりのモデルは実行ごとのオーバーレイの task.agentModelOverrides でその担当だけに効かせ（retry.modelFallback: false はそのまま）、
//   担当ごとの指定と実際、欠けた担当、理由、認めた人を run.json の outsideConfig に残す。
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { sha256 } from "./places";
import type { OmittedSeat, OutsideConfig, ResumeRecord, ReusedSeat, RunRecord, SeatResult, SeatSpec, Verdict } from "./record";

// 人が選んだ外の構成（cli.ts の resume の引数）
export interface OutsideChoice {
  substitutes: { name: string; model: string; effort: string | null }[];
  without: string[];
  approvedBy: string;
  reason: string;
}

export const OUTSIDE_LABEL = "outside the acceptance-evaluated configuration";

// inputs/ からの相対パス → sha256
export function inputSums(dir: string, paths: string[]): Record<string, string> {
  return Object.fromEntries(paths.map((path) => [relative(dir, path), sha256(readFileSync(path))]));
}

// 担当ごとの、この実行の指定（定義に、人が選んだ代わりのモデルを当てたもの）
export function applySubstitutes(definitions: SeatSpec[], outside: OutsideChoice | null): SeatSpec[] {
  return definitions.map((def) => {
    const sub = outside?.substitutes.find((s) => s.name === def.name);
    return sub === undefined ? def : { ...def, model: sub.model, effort: sub.effort ?? def.effort };
  });
}

export interface SeatPlan {
  start: SeatSpec[];
  reused: ReusedSeat[];
  omitted: OmittedSeat[];
  resume: ResumeRecord | null;
  outsideConfig: OutsideConfig | null;
}

function compare(previous: RunRecord, run: RunRecord): { compared: ResumeRecord["compared"]; differences: string[] } {
  const value = (previousValue: string | null, current: string) => ({ previous: previousValue, current, same: previousValue === current });
  const head = value(previous.target.head, run.target.head);
  const mergeBase = value(previous.target.mergeBase, run.target.mergeBase);
  const harness = value(previous.harness?.version ?? null, run.harness!.version);
  const before = previous.inputSums ?? null;
  const names = [...new Set([...Object.keys(before ?? {}), ...Object.keys(run.inputSums)])].sort();
  const changed = before === null ? names : names.filter((name) => before[name] !== run.inputSums[name]);
  const inputs = { previous: before, current: run.inputSums, same: before !== null && changed.length === 0, changed };
  const differences: string[] = [];
  if (!head.same) differences.push(`the head changed (${head.previous} -> ${head.current})`);
  if (!mergeBase.same) differences.push(`the merge-base changed (${mergeBase.previous} -> ${mergeBase.current})`);
  if (!harness.same) differences.push(`the harness version changed (${harness.previous ?? "none: the previous run built no harness"} -> ${harness.current})`);
  if (!inputs.same) differences.push(before === null ? "the previous run recorded no input checksums" : `the inputs changed (${changed.join(", ")})`);
  return { compared: { head, mergeBase, harness, inputs }, differences };
}

// 前の実行の結果のうち、使い直せるもの: 完了して照合で usable、最終返答のファイルが記録の sha256 のまま、指定のモデルと effort がこの実行と同じ
function reusable(previous: RunRecord, spec: SeatSpec): { result: SeatResult; verdict: Verdict } | null {
  const result = (previous.results ?? []).find((r) => r.name === spec.name);
  const verdict = previous.check?.seats.find((v) => v.name === spec.name);
  if (result === undefined || verdict === undefined || verdict.verdict !== "usable" || verdict.assignmentDelivered !== true) return null;
  if (!result.completed || !result.usable || result.reply === null || result.replySha256 === null || !existsSync(result.reply)) return null;
  if (sha256(readFileSync(result.reply)) !== result.replySha256) return null;
  if (result.model !== spec.model || result.effort !== spec.effort) return null;
  return { result, verdict };
}

// この実行で起動する担当・使い直す担当・外す担当と、再開と外の構成の記録を決める。使い直す担当の最終返答は <run>/seats/<名前>/result.md に写す
export function planSeats(run: RunRecord, definitions: SeatSpec[], previous: RunRecord | null, outside: OutsideChoice | null): SeatPlan {
  const specs = applySubstitutes(definitions, outside);
  const without = new Set(outside?.without ?? []);
  const substituted = new Set(outside?.substitutes.map((s) => s.name) ?? []);
  const omitted: OmittedSeat[] = specs.filter((spec) => without.has(spec.name)).map((spec) => ({ ...spec, reason: outside!.reason }));
  const candidates = specs.filter((spec) => !without.has(spec.name));
  const start: SeatSpec[] = [];
  const reused: ReusedSeat[] = [];
  let resume: ResumeRecord | null = null;

  if (previous === null) start.push(...candidates);
  else {
    const { compared, differences } = compare(previous, run);
    const decision = differences.length === 0 ? "reuse" : "retake-all";
    for (const spec of candidates) {
      const found = decision === "reuse" && !substituted.has(spec.name) ? reusable(previous, spec) : null;
      if (found === null) {
        start.push(spec);
        continue;
      }
      const dir = join(run.runDir, "seats", spec.name);
      mkdirSync(dir, { recursive: true });
      const reply = join(dir, "result.md");
      copyFileSync(found.result.reply!, reply);
      reused.push({ ...spec, from: { runId: previous.runId, runDir: previous.runDir }, result: found.result, reply, replySha256: sha256(readFileSync(reply)), verdict: found.verdict });
    }
    resume = {
      from: { runId: previous.runId, runDir: previous.runDir },
      compared,
      decision,
      reason:
        decision === "reuse"
          ? "the head, the merge-base, the harness version, and the inputs match the previous run, so the completed and usable seats' results are reused"
          : `${differences.join("; ")}, so all three seats are taken again`,
      reused: reused.map((r) => r.name),
      started: start.map((s) => s.name),
      omitted: omitted.map((o) => o.name),
    };
  }

  const outsideConfig: OutsideConfig | null =
    outside === null
      ? null
      : {
          label: OUTSIDE_LABEL,
          approvedBy: outside.approvedBy,
          reason: outside.reason,
          decidedAt: new Date().toISOString(),
          seats: definitions.map((def) => {
            const spec = specs.find((s) => s.name === def.name)!;
            const plan = without.has(def.name) ? "omit" : reused.some((r) => r.name === def.name) ? "reuse" : "start";
            return {
              name: def.name,
              agent: def.agent,
              specified: { model: def.model, effort: def.effort },
              run: plan === "omit" ? null : { model: spec.model, effort: spec.effort },
              plan,
              actual: null,
            };
          }),
          missing: omitted.map((o) => o.name),
        };
  return { start, reused, omitted, resume, outsideConfig };
}
