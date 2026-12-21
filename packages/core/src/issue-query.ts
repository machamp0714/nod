import { AGREED_SPRINT_PLAN, SPRINT_MEMBERSHIP } from "./sprint-membership";
import type { WorkLogKind } from "./work-log";
import { recordedTimestamp } from "./recorded-time";
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { NodError } from "./errors";
import type {
  ActivityItem,
  AgentState,
  DocumentRef,
  IssueDocumentRef,
  Issue,
  Plan,
  PlanStep,
  Question,
  Status,
  StepStatus,
} from "./types";

export interface IssueRow {
  spec_assessment: string | null;
  spec_decision: string | null;
  id: number;
  workspace_id: number;
  number: number;
  title: string;
  description: string | null;
  status: Status;
  priority: number;
  estimate: number | null;
  due_date: string | null;
  agent_state: AgentState | null;
  parent_id: number | null;
  project_id: number | null;
  milestone_id: number | null;
  cycle_id: number | null;
  snoozed_until: string | null;
  pr_url: string | null;
  branch: string | null;
  worktree: string | null;
  plan_source: string | null;
  close_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  closed_at: string | null;
  archived_at: string | null;
  ws_key: string;
  parent_key: string | null;
  parent_number: number | null;
  project_name: string | null;
  milestone_name: string | null;
  cycle_name: string | null;
  sprint_refs: string;
  labels: string | null;
  blocked_by: string | null;
  question_total: number;
  question_answered: number;
  completion_candidate: number;
}

// 親の完了候補：直接の子がすべて done/canceled で、done が1件以上あり、親が done・canceled・triage 以外。
// 孫は見ない。候補は表示だけで、完了は既存の経路（完了報告・done への変更）で確定する。
// アーカイブ済みの親は完了にできないので候補にせず、アーカイブ済みの子は Sub-issues と同じく数えない
export const COMPLETION_CANDIDATE_SQL = `(i.status NOT IN ('done', 'canceled', 'triage') AND i.archived_at IS NULL
  AND EXISTS (SELECT 1 FROM issues c WHERE c.parent_id = i.id AND c.archived_at IS NULL AND c.status = 'done')
  AND NOT EXISTS (SELECT 1 FROM issues c WHERE c.parent_id = i.id AND c.archived_at IS NULL AND c.status NOT IN ('done', 'canceled')))`;

// ブロック元 b がまだブロックしている条件。完了・取り消し・アーカイブ済みのブロック元は数えない
export const OPEN_BLOCKER = "b.status NOT IN ('done', 'canceled') AND b.archived_at IS NULL";

export const ISSUE_SELECT = `SELECT i.*, w.key AS ws_key, pw.key AS parent_key, pi.number AS parent_number, pr.name AS project_name, ms.name AS milestone_name, NULL AS cycle_id, NULL AS cycle_name,
  (SELECT json_group_array(json_object('id',sr.id,'number',sr.number,'name',sr.name,
      'workspaceId',sr.workspace_id,'phase',sr.phase,'association',CASE WHEN sr.phase='imported' THEN 'imported'
        WHEN EXISTS (SELECT 1 FROM sprint_items sa WHERE sa.sprint_id=sr.id AND sa.issue_id=i.id AND sa.added_by IS NOT NULL AND sa.added_at IS NOT NULL) THEN 'added'
        ELSE 'adopted' END,
      'inAdoptedPlan',CASE WHEN EXISTS (SELECT 1 FROM sprint_items si JOIN sprints s ON s.id=si.sprint_id
        JOIN sprint_plan_items pi ON pi.item_id=si.id JOIN sprint_plans p ON p.id=pi.plan_id
        WHERE si.sprint_id=sr.id AND si.issue_id=i.id AND ${AGREED_SPRINT_PLAN}) THEN json('true') ELSE json('false') END))
    FROM (SELECT sr_outer.id,sr_outer.number,sr_outer.name,sr_outer.workspace_id,sr_outer.phase
      FROM sprints sr_outer WHERE EXISTS (${SPRINT_MEMBERSHIP} AND s.id=sr_outer.id)
      ORDER BY sr_outer.number) sr) AS sprint_refs,
  (SELECT group_concat(l.label, char(10)) FROM issue_labels l WHERE l.issue_id = i.id) AS labels,
  (SELECT group_concat(blocker_id, char(10)) FROM (
    SELECT bw.key || '-' || b.number AS blocker_id FROM relations r
    JOIN issues b ON b.id = r.from_id JOIN workspaces bw ON bw.id = b.workspace_id
    WHERE r.to_id = i.id AND r.type = 'blocks' AND ${OPEN_BLOCKER}
    ORDER BY bw.key, b.number
  )) AS blocked_by,
  (SELECT count(*) FROM questions q WHERE q.issue_id = i.id) AS question_total,
  (SELECT count(*) FROM questions q WHERE q.issue_id = i.id AND q.answer IS NOT NULL) AS question_answered,
  ${COMPLETION_CANDIDATE_SQL} AS completion_candidate
FROM issues i
JOIN workspaces w ON w.id = i.workspace_id
LEFT JOIN issues pi ON pi.id = i.parent_id
LEFT JOIN workspaces pw ON pw.id = pi.workspace_id
LEFT JOIN projects pr ON pr.id = i.project_id
LEFT JOIN milestones ms ON ms.id = i.milestone_id`;

// 着手できる Issue の条件のうち、ブロック元に関係しないもの。? には現在時刻を渡す。
// ブロック元を別に1回で読む画面（Project のフロー）は、これとまだ止めているブロック元がないことを合わせて Ready とする
export const READY_UNLESS_BLOCKED_WHERE = `(i.status = 'todo'
  AND i.archived_at IS NULL
  AND NOT (EXISTS (SELECT 1 FROM workspaces sw WHERE sw.id = i.workspace_id AND sw.spec_assessment_enabled = 1) AND COALESCE(json_extract(i.spec_assessment, '$.suspended'), 0) = 0 AND COALESCE(json_extract(i.spec_assessment, '$.recordOnly'), 0) = 0 AND COALESCE(json_extract(i.spec_assessment, '$.status'), 'completed') <> 'completed')
  AND (i.snoozed_until IS NULL OR i.snoozed_until <= ?)
  AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.issue_id = i.id AND q.answer IS NULL))`;

// 着手できる Issue の条件（web の Ready）。? には現在時刻を渡す。
export const READY_WHERE = `(${READY_UNLESS_BLOCKED_WHERE}
  AND NOT EXISTS (
    SELECT 1 FROM relations r JOIN issues b ON b.id = r.from_id
    WHERE r.to_id = i.id AND r.type = 'blocks' AND ${OPEN_BLOCKER}
  ))`;

const REF_RE = /^([A-Za-z0-9]{2,6})-(\d+)$/;

export function formatIssueId(key: string, number: number): string {
  return `${key}-${number}`;
}

// ID の表記ゆれ（大文字小文字・前後の空白・番号の先頭の 0）を畳んだ形。ID の形でなければ null
export function canonicalIssueRef(ref: string): string | null {
  const m = REF_RE.exec(ref.trim());
  return m ? `${(m[1] ?? "").toUpperCase()}-${Number(m[2])}` : null;
}

export function findIssueRow(db: Database, ref: string): IssueRow {
  const m = REF_RE.exec(ref.trim());
  if (!m) throw new NodError("INVALID_ARGS", `${ref} は Issue の ID ではありません（例: API-12）`);
  const row = db
    .query(`${ISSUE_SELECT} WHERE w.key = ? AND i.number = ?`)
    .get((m[1] ?? "").toUpperCase(), Number(m[2])) as IssueRow | null;
  if (!row) throw new NodError("NOT_FOUND", `Issue ${ref} はありません`);
  return row;
}

// 書き込む操作のための findIssueRow。アーカイブ済みの Issue は復元するまで変えられない
export function findWritableIssueRow(db: Database, ref: string): IssueRow {
  return assertWritable(findIssueRow(db, ref));
}

export function assertWritable(row: IssueRow): IssueRow {
  if (row.archived_at !== null) {
    const id = formatIssueId(row.ws_key, row.number);
    throw new NodError("ISSUE_ARCHIVED", `${id} はアーカイブ済みです。変更するには先に nod issue unarchive ${id} で復元してください`);
  }
  return row;
}

export function issueRowById(db: Database, id: number): IssueRow {
  const row = db.query(`${ISSUE_SELECT} WHERE i.id = ?`).get(id) as IssueRow | null;
  if (!row) throw new NodError("NOT_FOUND", `Issue（内部 ID ${id}）はありません`);
  return row;
}

export function toIssue(r: IssueRow): Issue {
  return {
    specAssessment: r.spec_assessment ? JSON.parse(r.spec_assessment) : null,
    specDecision: r.spec_decision ? JSON.parse(r.spec_decision) : null,
    id: formatIssueId(r.ws_key, r.number),
    workspace: r.ws_key,
    number: r.number,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    estimate: r.estimate,
    dueDate: r.due_date,
    agentState: r.agent_state,
    parentId: r.parent_key && r.parent_number !== null ? formatIssueId(r.parent_key, r.parent_number) : null,
    project: r.project_id !== null && r.project_name !== null ? { id: r.project_id, name: r.project_name } : null,
    milestone: r.milestone_id !== null && r.milestone_name !== null ? { id: r.milestone_id, name: r.milestone_name } : null,
    sprints: JSON.parse(r.sprint_refs),
    cycle: r.cycle_id !== null && r.cycle_name !== null ? { id: r.cycle_id, name: r.cycle_name } : null,
    labels: r.labels ? r.labels.split("\n").sort() : [],
    blockedBy: r.blocked_by ? r.blocked_by.split("\n") : [],
    questionCount: { answered: r.question_answered, total: r.question_total },
    completionCandidate: r.completion_candidate === 1,
    snoozedUntil: r.snoozed_until,
    prUrl: r.pr_url,
    branch: r.branch,
    worktree: r.worktree,
    closeReason: r.close_reason,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    startedAt: r.started_at,
    closedAt: r.closed_at,
    archivedAt: r.archived_at,
  };
}

export function selectIssues(db: Database, where: string, params: SQLQueryBindings[]): Issue[] {
  return (db.query(`${ISSUE_SELECT} ${where}`).all(...params) as IssueRow[]).map(toIssue);
}

export interface QuestionRow {
  id: number;
  issue_id: number;
  question: string;
  asked_by: string;
  asked_at: string;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
}

export function toQuestion(r: QuestionRow, issueId: string): Question {
  return {
    id: r.id,
    issueId,
    question: r.question,
    askedBy: r.asked_by,
    askedAt: r.asked_at,
    answer: r.answer,
    answeredBy: r.answered_by,
    answeredAt: r.answered_at,
  };
}

export function loadPlan(db: Database, issueId: number, source: string | null): Plan {
  const tasks = db.query("SELECT id, title, status FROM plan_tasks WHERE issue_id = ? ORDER BY position").all(issueId) as {
    id: number;
    title: string;
    status: StepStatus;
  }[];
  const steps = db.query("SELECT title, status FROM plan_steps WHERE task_id = ? ORDER BY position");
  return {
    source,
    tasks: tasks.map((t) => ({ title: t.title, status: t.status, steps: steps.all(t.id) as PlanStep[] })),
  };
}

export function loadDocuments(db: Database, target: { issueId: number } | { projectId: number }): DocumentRef[] {
  const [column, id] = "issueId" in target ? ["issue_id", target.issueId] : ["project_id", target.projectId];
  return db
    .query(
      `SELECT d.id, d.path, d.title, d.kind FROM documents d JOIN document_links l ON l.document_id = d.id WHERE l.${column} = ? ORDER BY d.id`,
    )
    .all(id) as DocumentRef[];
}

// 現在のlinkだけを起点に、同じIssue/Documentの最新添付操作を読む。
export function loadIssueDocuments(db: Database, issueId: number): IssueDocumentRef[] {
  return loadDocuments(db, { issueId }).map(doc => {
    const event = db.query(`SELECT actor, created_at, type FROM events
      WHERE issue_id = ? AND type IN ('document_attached', 'document_detached')
      AND json_extract(data, '$.document_id') = ? ORDER BY id DESC LIMIT 1`).get(issueId, doc.id) as
      { actor: string; created_at: string; type: string } | null;
    const attached = event?.type === "document_attached" ? event : null;
    return { ...doc, attachedBy: attached?.actor || null,
      attachedAt: attached && recordedTimestamp(attached.created_at) !== null ? attached.created_at : null };
  });
}

export interface CommentRow {
  id: number;
  issue_id: number;
  parent_id: number | null;
  author: string;
  body: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  log_kind: WorkLogKind | null;
}

export function loadActivity(db: Database, issueId: number): ActivityItem[] {
  const events = (
    db.query("SELECT actor, type, data, created_at FROM events WHERE issue_id = ? ORDER BY id").all(issueId) as {
      actor: string;
      type: string;
      data: string;
      created_at: string;
    }[]
  ).map((e): ActivityItem => ({ kind: "event", at: e.created_at, actor: e.actor, type: e.type, data: JSON.parse(e.data) }));
  const rows = db
    .query("SELECT * FROM comments WHERE issue_id = ? ORDER BY id")
    .all(issueId) as CommentRow[];
  // 返信はスレッドの親の replies に入れ、Activity の時系列には親だけを親の時刻で並べる
  const threads = new Map<number, Extract<ActivityItem, { kind: "comment" }>>();
  for (const c of rows) {
    if (c.parent_id === null) {
      threads.set(c.id, {
        kind: "comment",
        id: c.id,
        at: c.created_at,
        actor: c.author,
        body: c.body,
        replies: [],
        resolvedAt: c.resolved_at,
        resolvedBy: c.resolved_by,
        logKind: c.log_kind,
      });
    } else {
      threads.get(c.parent_id)?.replies.push({ id: c.id, at: c.created_at, actor: c.author, body: c.body });
    }
  }
  const comments: ActivityItem[] = [...threads.values()];
  const questions = (
    db.query("SELECT * FROM questions WHERE issue_id = ? ORDER BY id").all(issueId) as QuestionRow[]
  ).map(
    (q): ActivityItem => ({
      kind: "question",
      at: q.asked_at,
      actor: q.asked_by,
      question: q.question,
      answer: q.answer,
      answeredBy: q.answered_by,
      answeredAt: q.answered_at,
    }),
  );
  // sort は安定なので、同じ時刻なら events、comments、questions の順に並ぶ
  return [...events, ...comments, ...questions].sort((a, b) => a.at.localeCompare(b.at));
}
