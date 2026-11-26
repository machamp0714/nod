// 検査用の拡張（障害の注入 usage-limit。usage-limit.yml が名指し、launcher が start --fault usage-limit の実行だけに harness の写しを読み込ませる）。
// 実行中に利用枠が尽きたモデルを起こす: registerProvider で既存の provider（openai-codex）の応答の生成（stream）を差し替える。差し替えた stream は、
// ふだんは OMP の組み込みと同じ関数（streamOpenAICodexResponses。OMP が差し替えた stream に渡す model・options は組み込みに渡すものと同じ）に
// そのまま渡す。対象の担当（interrogate-astra）のセッションで、その provider の正常な応答が1つ終わったら（message_end）、それからの対象のモデル
// （gpt-6.2-astra）の要求すべてに、Codex が利用枠の上限で返すのと同じ形の失敗（HTTP 429、"You have hit your ChatGPT usage limit …
// Try again in ~N min."）を返し続ける。OMP はこれを利用枠の上限に分類し、同じモデルの再試行とアカウントの切り替えを試みるが、どのアカウントの要求も
// この差し替えを通るので回復しない（omp://non-compaction-retry-policy.md）。after_provider_response は通知だけで応答を置き換えられないので使わない
// （omp://extensions.md）。差し替えの状態はモジュールで持つ（3体の担当は親と同じスレッドで動く。task.workerThreads は9体未満では使われない）。
// 失敗に替え始めた時と返した回数は、対象の担当のセッション記録に custom の entry（nod.interrogate-review.fault）で残す。
// 待ち時間（1分）は retry.maxDelayMs の既定（5分）より短くし、OMP が待って同じモデルで再試行する（その間に切り替えられるアカウントがあれば
// 切り替える）ようにする。5分より長いと、OMP は切り替え先が無ければ再試行せずに失敗で終える（probe-nod125/task5-fault の1回目）。
// OMP は利用枠の印を利用者の資格情報の記録（agent.db）にもこの時間だけ付けうるので、短くしておく。
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai";
import { streamOpenAICodexResponses } from "@oh-my-pi/pi-ai/providers/openai-codex-responses";

export const TARGET_AGENT = "interrogate-astra";
export const TARGET_PROVIDER = "openai-codex";
export const TARGET_MODEL = "gpt-6.2-astra";
export const RESET_MINUTES = 1;
export const ENTRY_TYPE = "nod.interrogate-review.fault";

// 失敗の文言。時刻を入れない（launcher は文言の中の時刻を回復の見込み時刻として読む）。注入だと分かる印を後ろに付ける
export const USAGE_LIMIT_MESSAGE = `You have hit your ChatGPT usage limit (plus plan). Try again in ~${RESET_MINUTES} min. [nod interrogate-review fault injection: usage-limit]`;

interface Model {
  api: string;
  provider: string;
  id: string;
}

interface AssistantMessageLike {
  role?: string;
  provider?: string;
  model?: string;
  stopReason?: string;
}

interface ExtensionApi {
  on(event: "message_end", handler: (event: { message?: AssistantMessageLike }, ctx: { agent?: { name?: string } }) => void): void;
  registerProvider(name: string, config: { stream: (model: Model, context: unknown, options: unknown) => AssistantMessageEventStream }): void;
  appendEntry(customType: string, data: Record<string, unknown>): void;
}

// プロセスの中の差し替えの状態（どのセッションの登録の stream もこれを見る）
const state: { armed: boolean; injected: number; target: ExtensionApi | null } = { armed: false, injected: 0, target: null };

function record(data: Record<string, unknown>): void {
  try {
    state.target?.appendEntry(ENTRY_TYPE, { fault: "usage-limit", at: new Date().toISOString(), ...data });
  } catch {
    // 記録が書けなくても注入は続ける（失敗の応答はセッション記録に残る）
  }
}

function failing(model: Model): AssistantMessageEventStream {
  state.injected += 1;
  record({ event: "injected", count: state.injected, model: `${model.provider}/${model.id}` });
  const stream = new AssistantMessageEventStream();
  stream.push({
    type: "error",
    reason: "error",
    error: {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "error",
      errorMessage: USAGE_LIMIT_MESSAGE,
      errorStatus: 429,
      timestamp: Date.now(),
    },
  });
  stream.end();
  return stream;
}

export default function usageLimit(pi: ExtensionApi): void {
  pi.registerProvider(TARGET_PROVIDER, {
    stream: (model, context, options) =>
      state.armed && model.id === TARGET_MODEL ? failing(model) : streamOpenAICodexResponses(model, context, options),
  });
  pi.on("message_end", (event, ctx) => {
    const message = event.message;
    if (state.armed || ctx.agent?.name !== TARGET_AGENT || message?.role !== "assistant" || message.provider !== TARGET_PROVIDER) return;
    if (message.stopReason !== "stop" && message.stopReason !== "toolUse" && message.stopReason !== "length") return;
    state.armed = true;
    state.target = pi;
    record({ event: "armed", after: `${message.provider}/${message.model ?? ""}`, stopReason: message.stopReason });
  });
}
