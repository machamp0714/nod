import { getSprint, listSprints, sprintAnalytics, type Sprint, type SprintLink } from "@nod/core";
import { getSprintRolloverStatus, setSprintRollover, SPRINT_ROLLOVER_ACTOR, type SprintRolloverStatus } from "@nod/core";
import { configureScrumWorkspace, getScrumWorkspace, createSprint, updateSprint, addIssueToSprint, removeIssueFromSprint,
  proposeSprintPlan, listSprintPlans, acceptSprintPlan, activateSprint, cancelSprint, endSprint, addSprintRecord, NodError,
  type ConfigureScrumWorkspaceInput, type CreateSprintInput, type UpdateSprintInput,
  type ProposeSprintPlanInput, type AcceptSprintPlanInput, type SprintMutation, type CancelSprintInput, type EndSprintInput, type AddSprintRecordInput } from "@nod/core";
import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { act, currentWorkspace, globalOpts } from "../context";
import { print } from "../output";
import { registerSprintExecutionCommands } from "./sprint-execution";

const ASSOCIATION_LABEL = { imported: "移行", adopted: "採択", added: "追加", none: "所属外" } as const;

function line(sprint: Sprint): string {
  return `${sprint.number}  ${sprint.name}（${sprint.phase}）  ${sprint.startDate}〜${sprint.endDate}  ${sprint.id}`;
}

function linkText(sprint: SprintLink | null): string {
  return sprint ? `Sprint ${sprint.number}「${sprint.name}」（${sprint.phase}）` : "なし";
}

function successorText(successor: SprintRolloverStatus["successor"]): string {
  if (!successor) return "なし";
  if (successor.kind === "create") return `新しく作る ${successor.startDate}〜${successor.endDate}（${successor.timezone}）`;
  return `${successor.kind === "start" ? "開始待ちの" : "既存の"}${linkText(successor.sprint)}`;
}

// 書込みのJSONを読む。版が必要な操作はexpectedVersionも含める。- はstdin。
function input<T>(cmd: Command): T {
  const file = (cmd.opts() as {input:string}).input;
  let text: string;
  try { text = readFileSync(file === "-" ? 0 : file,"utf8"); }
  catch { throw new NodError("FILE_NOT_FOUND","JSON入力を読み込めません"); }
  try { return JSON.parse(text) as T; }
  catch { throw new NodError("INVALID_ARGS","入力をJSONとして読めません"); }
}

export function registerSprintCommands(program: Command): void {
  const scrum = program.command("scrum").description("Workspaceの方向設定");
  scrum.command("show").description("Workspaceの問題・目標・優先順位と自動引継ぎの状態を読む")
    .action(act((cli,cmd) => {
      const key = currentWorkspace(cli,cmd).key;
      const value = getScrumWorkspace(cli.db,key), rollover = getSprintRolloverStatus(cli.db,key);
      print(cli,{...value,rollover},()=>[`Sprint運用: ${value.enabled ? "有効" : "無効"}（版${value.version}）\n問題: ${value.problem ?? "未設定"}\n目標: ${value.productGoal ?? "未設定"}\n優先順位: ${value.priorityRationale ?? "未設定"}`,
        `自動引継ぎ: ${value.autoRollover ? "有効" : "無効"}`,
        `次に処理する時刻: ${rollover.nextRunAt ?? "なし"}（実行はこの時刻以降の契機）`,
        `後継の予定: ${successorText(rollover.successor)}`,
        `止まっている理由: ${rollover.blocked?.message ?? "なし"}`].join("\n"));
    }));
  scrum.command("rollover <on|off>").description("期限到来時の自動引継ぎを有効・無効にする")
    .action(act((cli,cmd,mode:string) => {
      if (mode !== "on" && mode !== "off") throw new NodError("INVALID_ARGS","on か off を指定してください");
      const value = setSprintRollover(cli.ctx,currentWorkspace(cli,cmd).key,{enabled:mode === "on"});
      print(cli,value,()=>`期限到来時の自動引継ぎを${value.autoRollover ? "有効" : "無効"}にしました`);
    }));
  scrum.command("configure").description("Workspaceの方向を設定する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。expectedVersion/requestKey必須")
    .action(act((cli,cmd) => {
      const value = configureScrumWorkspace(cli.ctx,currentWorkspace(cli,cmd).key,input<ConfigureScrumWorkspaceInput>(cmd));
      print(cli,value,()=>`Workspaceの方向を保存しました（版${value.version}）`);
    }));
  const sprint = program.command("sprint").description("Sprintを計画・合意・開始し、履歴を読む");
  registerSprintExecutionCommands(sprint);
  sprint.command("create").description("期間・timezoneを指定して下書きを作る")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。workspaceKey/expectedVersion:0/requestKey必須")
    .action(act((cli,cmd) => { const value=createSprint(cli.ctx,input<CreateSprintInput>(cmd)); print(cli,value,()=>line(value)); }));
  sprint.command("update <sprint>").description("準備中の期間・名前を更新する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。expectedVersion/requestKey必須")
    .action(act((cli,cmd,ref:string) => { const value=updateSprint(cli.ctx,ref,input<UpdateSprintInput>(cmd)); print(cli,value,()=>line(value)); }));
  sprint.command("add <sprint> <issue>").description("IssueをSprintへ追加し、その時点で所属にする（人の合意・計画の再承認は不要）")
    .action(act((cli,_cmd,ref:string,issueRef:string) => {
      const value=addIssueToSprint(cli.ctx,ref,{issueRef});
      print(cli,value,()=>`${value.added ? "追加しました" : "既に所属しています"}: Sprint ${value.sprint.number}「${value.sprint.name}」 ${value.item.sourceIssueKey}`);
    }));
  sprint.command("remove <sprint> <issue>").description("IssueのSprintへの追加の記録を外す（採択された所属は外せない。所属でなければ何もしない）")
    .action(act((cli,_cmd,ref:string,issueRef:string) => {
      const value=removeIssueFromSprint(cli.ctx,ref,{issueRef});
      print(cli,value,()=>`${value.removed ? "外しました" : "所属ではありません（何もしていません）"}: Sprint ${value.sprint.number}「${value.sprint.name}」 ${value.item?.sourceIssueKey ?? issueRef}`);
    }));
  const plan = sprint.command("plan").description("追記する計画の版と合意");
  plan.command("list <sprint>").action(act((cli,_cmd,ref:string) => {
    const value=listSprintPlans(cli.db,ref); print(cli,value,()=>value.map(p=>`第${p.revision}版 ${p.agreedAt ? "合意済み" : "未合意"} ${p.id} ${p.contentHash}`).join("\n"));
  }));
  plan.command("propose <sprint>").description("ゴール・採択理由・DoD・制約を持つ計画を提案する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。expectedVersion/requestKey必須")
    .action(act((cli,cmd,ref:string) => { const value=proposeSprintPlan(cli.ctx,ref,input<ProposeSprintPlanInput>(cmd)); print(cli,value,()=>`計画第${value.plan.revision}版 ${value.plan.id}\nhash: ${value.plan.contentHash}`); }));
  plan.command("accept <sprint> <plan>").description("対象の計画版とhashに合意する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。contentHash/expectedVersion/requestKey必須")
    .action(act((cli,cmd,ref:string,planId:string) => { const value=acceptSprintPlan(cli.ctx,ref,planId,input<AcceptSprintPlanInput>(cmd)); print(cli,value,()=>`計画第${value.plan.revision}版に合意しました（Sprint版${value.sprint.version}）`); }));
  sprint.command("activate <sprint>").description("合意済みSprintを期間内に開始する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。expectedVersion/requestKey必須")
    .action(act((cli,cmd,ref:string) => { const value=activateSprint(cli.ctx,ref,input<SprintMutation>(cmd)); print(cli,value,()=>`${line(value)}\nSprintを開始しました。この操作では Issue の実行は始まりません。`); }));
  sprint.command("cancel <sprint>").description("理由を残してSprintを中止する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。reason/expectedVersion/requestKey必須")
    .action(act((cli,cmd,ref:string) => { const value=cancelSprint(cli.ctx,ref,input<CancelSprintInput>(cmd)); print(cli,value,()=>`${line(value)}\n中止理由: ${value.cancelReason}`); }));
  sprint.command("end <sprint>").description("期限切れのSprintを理由を残して終了する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。reason/expectedVersion/requestKey必須")
    .action(act((cli,cmd,ref:string) => { const value=endSprint(cli.ctx,ref,input<EndSprintInput>(cmd)); print(cli,value,()=>`${line(value)}\nSprintを終了しました。`); }));
  const record = sprint.command("record").description("Sprintの成果・感想・振り返りを記録する");
  record.command("add <sprint>").description("実際の書き手を残して記録を追記する")
    .requiredOption("--input <file>","JSONファイルまたは -（stdin）。kind/content/requestKey必須")
    .action(act((cli,cmd,ref:string) => { const value=addSprintRecord(cli.ctx,ref,input<AddSprintRecordInput>(cmd)); print(cli,value,()=>`${value.kind} ${value.id}（記録者: ${value.recordedBy}）`); }));
  sprint.command("list").description("全Sprintを共通番号順に表示する")
    .action(act((cli,cmd) => {
      const workspaceId = globalOpts(cmd).workspace ? currentWorkspace(cli,cmd).id : undefined;
      const rows = listSprints(cli.db,{workspaceId});
      print(cli,rows,()=>rows.length ? rows.map(line).join("\n") : "Sprintはありません");
    }));
  sprint.command("show <sprint>").description("UUIDまたは共通番号で履歴・写し・イベントを読む")
    .option("--tz <zone>", "旧履歴の日時を解釈するIANA timezone（未指定なら不明）")
    .action(act((cli,cmd,ref:string) => {
      const detail = getSprint(cli.db,ref);
      const closure = detail.closureRecord;
      const analytics=sprintAnalytics(cli.db,detail.id,{timezone:(cmd.opts() as {tz?:string}).tz});
      print(cli,{...detail,analytics},()=>[
        line(detail),
        `Workspace: ${detail.workspaceId ?? "不明"}  タイムゾーン: ${detail.timezone ?? "不明"}`,
        `ゴール: ${detail.goal ?? "不明"}  DoD: ${detail.definitionOfDone ?? "不明"}  達成結果: ${detail.outcome ?? "不明"}`,
        `版: ${detail.version}  採用中の計画: ${detail.adoptedPlanId ?? "なし"}`,
        `前のSprint: ${linkText(detail.rolloverFrom)}  後継のSprint: ${linkText(detail.rolloverTo)}`,
        ...(detail.activatedAt ? [`${detail.activatedBy === SPRINT_ROLLOVER_ACTOR ? "自動開始" : "開始"}: ${detail.activatedAt}（${detail.activatedBy ?? "記録なし"}）`] : []),
        ...(closure?.automation ? [`自動終了: 期間の終了時刻 ${detail.endsAt}  記録時刻 ${closure.recordedAt}`] : []),
        ...(closure ? [`${closure.kind === "ended" ? "終了" : "中止"}時の記録: ${closure.recordedAt}  記録者: ${closure.recordedBy ?? (closure.automation ? SPRINT_ROLLOVER_ACTOR : "記録なし")}`] : []),
        ...detail.plans.map(p=>`計画第${p.revision}版 ${p.agreedAt ? "合意済み" : "未合意"} ${p.id} ${p.contentHash}\n  達成確認: ${p.content.verificationMethod}\n  理由: ${p.changeReason}`),
        `分析（${analytics.statusBasis === "migration_snapshot" ? "移行取得時点の写し" : "所属 Issue の現在状態"}）: Scope ${analytics.scope}  Started ${analytics.started}  Completed ${analytics.completed}`,
        detail.phase === "imported" ? "移行時の関連（状態は取得時点の写し）:" : "item（所属は移行・採択・追加。旧候補と解除済みは所属外）:",
        ...detail.items.map(item=>`  ${item.sourceIssueKey}  ${item.snapshot.workspace.key}  ${item.snapshot.issue.status}  ${item.snapshot.issue.title}  ${ASSOCIATION_LABEL[item.association ?? "none"]}${item.addedBy ? `（追加者: ${item.addedBy}）` : ""}${item.rolloverFromItemId ? `  引継ぎ（${linkText(detail.rolloverFrom)}から）` : ""}`),
        "取得済みの履歴:",
        ...detail.events.map(event=>`  #${event.original.id} ${event.original.created_at} ${event.original.type}（${event.association === "recorded" ? "確定関連" : "関連未確定"}） ${event.original.data}`),
      ].join("\n"));
    }));
}
