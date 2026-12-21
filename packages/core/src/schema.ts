import { addInReview } from "./migrations/add-in-review";
import { importSprintHistory } from "./migrations/sprint-history";
import { prepareSprintPlanning } from "./migrations/sprint-planning";
import { prepareSprintExecutionStorage } from "./migrations/sprint-execution";
import { prepareSprintStartObservation } from "./migrations/sprint-start-observation";
import { prepareSprintNotifications } from "./migrations/sprint-notifications";
import { removeReview } from "./migrations/remove-review";
import type { Database } from "bun:sqlite";
import { renameDuplicateCycleNames } from "./migrations/global-cycle-names";
import { migrateWorkspaceColorsV2 } from "./migrations/workspace-colors-v2";
import { now } from "./ctx";
import { dueDateAtNine } from "./due-date-time";

export type MigrationStep = string | ((db: Database) => void);

function removeAssigneeViewDisplay(db: Database, table: "views" | "page_displays"): void {
  const rows = db.query(`SELECT rowid AS row_id, display FROM ${table}`).all() as { row_id: number; display: string }[];
  const update = db.query(`UPDATE ${table} SET display = ? WHERE rowid = ?`);
  for (const row of rows) {
    const display = JSON.parse(row.display) as Record<string, unknown>;
    const hasColumn = Array.isArray(display.columns) && display.columns.includes("assignee");
    if (!hasColumn && display.groupBy !== "assignee" && display.subGroupBy !== "assignee") continue;
    if (Array.isArray(display.columns)) display.columns = display.columns.filter((column) => column !== "assignee");
    if (display.groupBy === "assignee") delete display.groupBy;
    if (display.subGroupBy === "assignee") delete display.subGroupBy;
    update.run(JSON.stringify(display), row.row_id);
  }
}

function removeAssigneeSprintCopies(db: Database): void {
  const copies = [
    ["sprint_items", "snapshot"],
    ["sprint_legacy_issue_evidence", "snapshot"],
    ["sprint_migration_source", "snapshot"],
    ["sprint_sessions", "payload"],
    ["sprint_mutation_receipts", "result"],
  ] as const;
  for (const [table, column] of copies) {
    const rows = db.query(`SELECT rowid AS row_id, ${column} AS json FROM ${table}`).all() as { row_id: number; json: string }[];
    const update = db.query(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`);
    for (const row of rows) {
      let changed = false;
      // JSONオブジェクトのキーだけを消し、本文や履歴の文字列を再解釈しない。
      const value: unknown = JSON.parse(row.json, (key, value: unknown) => {
        if (key !== "assignee") return value;
        changed = true;
        return undefined;
      });
      if (changed) update.run(JSON.stringify(value), row.row_id);
    }
  }
}

// MIGRATIONS[n] は、スキーマの版 n から n + 1 に上げる SQL・移行関数の並び
export const MIGRATIONS: MigrationStep[][] = [
  [
    `CREATE TABLE workspaces (
      id INTEGER PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      path TEXT NOT NULL UNIQUE,
      next_number INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE projects (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'started', 'completed', 'canceled')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE issues (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL CHECK (status IN ('triage', 'backlog', 'needs_clarification', 'todo', 'in_progress', 'in_review', 'done', 'canceled')),
      priority INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 4),
      assignee TEXT,
      agent_state TEXT CHECK (agent_state IN ('working', 'awaiting_input', 'error', 'done')),
      parent_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      snoozed_until TEXT,
      pr_url TEXT,
      branch TEXT,
      worktree TEXT,
      plan_source TEXT,
      close_reason TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      closed_at TEXT,
      UNIQUE (workspace_id, number)
    )`,
    `CREATE TABLE issue_labels (
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      PRIMARY KEY (issue_id, label)
    )`,
    `CREATE TABLE relations (
      from_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      to_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('blocks', 'related', 'duplicate')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (from_id, to_id, type)
    )`,
    `CREATE TABLE plan_tasks (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'doing', 'done', 'skipped'))
    )`,
    `CREATE TABLE plan_steps (
      id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES plan_tasks(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'doing', 'done', 'skipped'))
    )`,
    `CREATE TABLE documents (
      id INTEGER PRIMARY KEY,
      path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('spec', 'plan', 'doc')),
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE document_links (
      document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      issue_id INTEGER REFERENCES issues(id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      CHECK ((issue_id IS NULL) <> (project_id IS NULL))
    )`,
    `CREATE UNIQUE INDEX document_links_issue ON document_links (document_id, issue_id) WHERE issue_id IS NOT NULL`,
    `CREATE UNIQUE INDEX document_links_project ON document_links (document_id, project_id) WHERE project_id IS NOT NULL`,
    `CREATE TABLE questions (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      asked_by TEXT NOT NULL,
      asked_at TEXT NOT NULL,
      answer TEXT,
      answered_by TEXT,
      answered_at TEXT
    )`,
    `CREATE TABLE comments (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE events (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE views (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      color TEXT,
      filter TEXT NOT NULL DEFAULT '{}',
      position INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE templates (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX issues_status ON issues (status)`,
    `CREATE INDEX events_issue ON events (issue_id, id)`,
  ],
  [migrateWorkspaceColorsV2],
  // スレッド返信。既存コメントは parent_id = NULL のスレッド親になる
  [
    `ALTER TABLE comments ADD COLUMN parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE`,
    `CREATE INDEX comments_issue ON comments (issue_id, id)`,
  ],
  // スレッドの解決済み化。スレッドの親の行にだけ値を持つ
  [`ALTER TABLE comments ADD COLUMN resolved_at TEXT`, `ALTER TABLE comments ADD COLUMN resolved_by TEXT`],
  // 購読（#45）と通知（#42）。kind に CHECK を付けないのは、後から LLM の完了通知・リマインダーを足すため。
  // snoozed_until（#43）と deleted_at（#44）は列だけ先に用意し、一覧はこれらを見て絞る
  [
    `CREATE TABLE subscriptions (
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      subscriber TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (issue_id, subscriber)
    )`,
    `CREATE TABLE notifications (
      id INTEGER PRIMARY KEY,
      recipient TEXT NOT NULL,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
      comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      read_at TEXT,
      snoozed_until TEXT,
      deleted_at TEXT,
      UNIQUE (recipient, event_id),
      UNIQUE (recipient, comment_id)
    )`,
    `CREATE INDEX notifications_recipient ON notifications (recipient, read_at, created_at)`,
  ],
  // Workspace・Issue を消すとき、ON DELETE CASCADE / SET NULL が参照元を全件走査しないよう、参照列に索引を付ける。
  // 通知の3列に加え、コメントの返信先（parent_id）と子 Issue の親（parent_id）も対象にする
  [
    `CREATE INDEX notifications_issue ON notifications (issue_id)`,
    `CREATE INDEX notifications_event ON notifications (event_id)`,
    `CREATE INDEX notifications_comment ON notifications (comment_id)`,
    `CREATE INDEX comments_parent ON comments (parent_id)`,
    `CREATE INDEX issues_parent ON issues (parent_id)`,
  ],
  [
    // 見積もり（ポイント 1〜100 の整数）と期限（時刻なしの暦日 YYYY-MM-DD）。既存の Issue は NULL（未設定）
    `ALTER TABLE issues ADD COLUMN estimate INTEGER
      CHECK (estimate IS NULL OR (typeof(estimate) = 'integer' AND estimate BETWEEN 1 AND 100))`,
    `ALTER TABLE issues ADD COLUMN due_date TEXT
      CHECK (due_date IS NULL OR (typeof(due_date) = 'text' AND length(due_date) = 10 AND date(due_date) = due_date))`,
  ],
  // Workspace ごとの作業規約（LLM に守らせる Markdown）。未登録は rules = NULL
  [
    `ALTER TABLE workspaces ADD COLUMN rules TEXT`,
    `ALTER TABLE workspaces ADD COLUMN rules_updated_at TEXT`,
    `ALTER TABLE workspaces ADD COLUMN rules_updated_by TEXT`,
  ],
  // 分析の集計。完了した Issue を期間で引き、event を種類と時刻で引く
  [
    `CREATE INDEX issues_closed ON issues (status, closed_at)`,
    `CREATE INDEX events_type_created ON events (type, created_at)`,
  ],
  // アーカイブは status と別の属性。NULL ならアーカイブされていない
  [`ALTER TABLE issues ADD COLUMN archived_at TEXT`],
  // Workspace ごとのラベル定義（色・説明）と、ステータスの表示名。Issue のラベル自体は issue_labels の自由入力のまま
  [
    `CREATE TABLE workspace_labels (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, name)
    )`,
    `CREATE TABLE workspace_status_names (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('triage','backlog','needs_clarification','todo','in_progress','in_review','done','canceled')),
      name TEXT NOT NULL,
      PRIMARY KEY (workspace_id, status)
    )`,
  ],
  // 作業ログ（nod issue log）の種類。通常のコメントと既存のログは NULL（種類なし）
  [
    `ALTER TABLE comments ADD COLUMN log_kind TEXT
      CHECK (log_kind IS NULL OR log_kind IN ('progress', 'plan', 'rationale', 'command', 'test', 'blocker'))`,
  ],
  // PR 状態（#67）。人・LLM が明示的に更新したときだけ gh から取得して保存する。
  // 最後の成功結果（data は JSON）と最後の失敗を別に持ち、失敗しても前回の結果を残す。
  // started_at は保存済みの取得を始めた時刻で、遅れて終わった古い取得が新しい結果を上書きしないために比べる
  [
    `CREATE TABLE pr_statuses (
      issue_id INTEGER PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
      pr_url TEXT,
      data TEXT,
      fetched_at TEXT,
      fetched_by TEXT,
      error_url TEXT,
      error_code TEXT,
      error_message TEXT,
      error_at TEXT,
      started_at TEXT NOT NULL
    )`,
  ],
  // Workspace ごとの自動化（#71 自動クローズ・#72 自動アーカイブ）。日数が NULL ならそのルールは無効
  [
    `ALTER TABLE workspaces ADD COLUMN auto_close_days INTEGER`,
    `ALTER TABLE workspaces ADD COLUMN auto_archive_days INTEGER`,
    `ALTER TABLE workspaces ADD COLUMN automation_updated_at TEXT`,
    `ALTER TABLE workspaces ADD COLUMN automation_updated_by TEXT`,
    // 最後の活動（停滞の診断・自動クローズ）で Issue ごとに質問を引くため
    `CREATE INDEX questions_issue ON questions (issue_id)`,
  ],
  // 期間の要約（#63・#76）。種類つきの作業ログを種類と時刻で引く
  [`CREATE INDEX comments_log_kind ON comments (log_kind, created_at) WHERE log_kind IS NOT NULL`],
  // Issue の添付（#28）。リンクは URL、ファイルは添付ディレクトリ（NOD_ATTACHMENTS_DIR）の下にコピーした実体への相対パスを持つ。
  // Markdown を nod で読む・複数の Issue で共有するものは従来どおり documents に置く
  [
    `CREATE TABLE issue_attachments (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('link','file')),
      title TEXT,
      url TEXT,
      file_path TEXT,
      file_name TEXT,
      size INTEGER,
      mime TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      CHECK ((kind = 'link' AND url IS NOT NULL AND file_path IS NULL)
        OR (kind = 'file' AND url IS NULL AND file_path IS NOT NULL AND file_name IS NOT NULL AND size IS NOT NULL AND mime IS NOT NULL))
    )`,
    `CREATE INDEX issue_attachments_issue ON issue_attachments (issue_id, id)`,
  ],
  // Issue のリマインダー（#47）。1 Issue・1受け手に1件。期限が来たら通知一覧の取得時に kind='reminder' の通知へ変えて行を消す
  [
    `CREATE TABLE reminders (
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      recipient TEXT NOT NULL,
      remind_at TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (issue_id, recipient)
    )`,
    `CREATE INDEX reminders_due ON reminders (remind_at)`,
  ],
  // LLM の Triage 提案（#62）。提案は Triage の状態・event・通知を変えず、確定は人が accept / decline / duplicate で行う。
  // 1つの Issue に書き手ごとに1件で、同じ書き手の再提案は上書きする。人の確定後も行は残す
  [
    `CREATE TABLE triage_proposals (
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('accept', 'decline', 'duplicate')),
      duplicate_of_id INTEGER REFERENCES issues(id) ON DELETE CASCADE,
      labels TEXT NOT NULL DEFAULT '[]',
      assignee TEXT,
      priority INTEGER CHECK (priority IS NULL OR priority BETWEEN 0 AND 4),
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (issue_id, actor),
      CHECK ((decision = 'duplicate') = (duplicate_of_id IS NOT NULL))
    )`,
  ],
  // PR の差分（#55）。pr_statuses と同じく、明示的に更新したときだけ gh から取得して Issue ごとに最新1件を保存する。
  // head_sha は取得した差分の HEAD で、PR 状態の取得で別の HEAD を知ったら古い差分として表示しない
  [
    `CREATE TABLE pr_diffs (
      issue_id INTEGER PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
      pr_url TEXT,
      head_sha TEXT,
      base_sha TEXT,
      data TEXT,
      fetched_at TEXT,
      fetched_by TEXT,
      error_url TEXT,
      error_code TEXT,
      error_message TEXT,
      error_at TEXT,
      started_at TEXT NOT NULL
    )`,
  ],
  // PR・コミットによる自動のステータス遷移（#66 PR 連動）。既定は無効（0）。
  // auto_transitions は同じ Issue・同じ PR URL（コミット SHA）で二度遷移させないための記録で、取消後も残す。
  // pr_linked_at は現在の PR を付けた日時。それ以降に一度でも in_review になった Issue は PR 連動の対象にしない（既存行は NULL）
  [
    `ALTER TABLE workspaces ADD COLUMN pr_review_enabled INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE issues ADD COLUMN pr_linked_at TEXT`,
    `CREATE TABLE auto_transitions (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('pr', 'commit')),
      source_key TEXT NOT NULL,
      from_status TEXT NOT NULL,
      to_status TEXT NOT NULL,
      merge_candidate INTEGER NOT NULL DEFAULT 0,
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      reverted_at TEXT,
      reverted_by TEXT,
      UNIQUE (issue_id, source, source_key)
    )`,
  ],
  // コミット連動（#68 nod git sync）。既定は無効（0）。記録は auto_transitions（source = 'commit'、source_key はコミット SHA）
  [`ALTER TABLE workspaces ADD COLUMN commit_review_enabled INTEGER NOT NULL DEFAULT 0`],
  // 定期Issue（#32）。常駐はせず、人が nod recurring run か web の「今すぐ実行」で1回ずつ起票する。
  // 発生日（ルールのタイムゾーンの暦日）ごとに1件だけ作るよう、作成済みの発生日を occurrences に残す
  [
    `CREATE TABLE recurring_issues (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      template TEXT,
      project_id INTEGER REFERENCES projects(id),
      labels TEXT NOT NULL DEFAULT '[]',
      priority INTEGER NOT NULL DEFAULT 0,
      assignee TEXT,
      cadence TEXT NOT NULL CHECK (cadence IN ('daily', 'weekly', 'monthly')),
      weekday INTEGER CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6),
      month_day INTEGER CHECK (month_day IS NULL OR month_day BETWEEN 1 AND 31),
      start_date TEXT NOT NULL,
      time_zone TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX recurring_issues_workspace ON recurring_issues (workspace_id)`,
    `CREATE TABLE recurring_issue_occurrences (
      recurring_id INTEGER NOT NULL REFERENCES recurring_issues(id) ON DELETE CASCADE,
      occurrence_date TEXT NOT NULL,
      issue_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (recurring_id, occurrence_date)
    )`,
  ],
  // Project の進捗報告（#83）。追記のみで、Project を消すと一緒に消える。Project・Issue の状態には連動しない
  [
    `CREATE TABLE project_updates (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX project_updates_project ON project_updates (project_id, created_at, id)`,
  ],
  // ステータスの遷移ルール（#73）。8状態は固定のまま、Workspace ごとに許可しない遷移を人が設定する。行が無ければ制限なし。
  // 禁止する from→to の組と、名前で保存するプリセット（展開しないので違反時にどのルールかを示せる）。needs_clarification は core が切り替えるため対象外
  [
    `CREATE TABLE workspace_transition_rules (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      from_status TEXT NOT NULL CHECK (from_status IN ('triage','backlog','todo','in_progress','in_review','done','canceled')),
      to_status TEXT NOT NULL CHECK (to_status IN ('triage','backlog','todo','in_progress','in_review','done','canceled')),
      PRIMARY KEY (workspace_id, from_status, to_status),
      CHECK (from_status <> to_status)
    )`,
    `CREATE TABLE workspace_transition_presets (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      preset TEXT NOT NULL,
      PRIMARY KEY (workspace_id, preset)
    )`,
  ],
  // 他ツールからの Issue 取り込み（#77 nod import github）。取り込み元の Issue と nod の Issue の対応表。
  // 同じ Workspace に同じ取り込み元の Issue を二度作らないために使う。source_key は 'owner/repo#123'（owner/repo は小文字）。
  // Issue を永久削除しても行は残し（issue_id が NULL）、再取り込みで削除した Issue を復活させない
  [
    `CREATE TABLE issue_imports (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('github')),
      source_key TEXT NOT NULL,
      issue_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
      imported_by TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      UNIQUE (workspace_id, source, source_key)
    )`,
  ],
  // Issue の永久削除（#30）の監査ログ。Issue の行は消えるので、ID・タイトルは削除時の値を写して残す。
  // Workspace 単位の記録なので、Workspace を削除すると一緒に消える
  [
    `CREATE TABLE issue_deletions (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      issue_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      archived_at TEXT NOT NULL,
      deleted_by TEXT NOT NULL,
      deleted_at TEXT NOT NULL
    )`,
    `CREATE INDEX issue_deletions_workspace ON issue_deletions (workspace_id, id)`,
  ],
  // Project の健全性（#79）。進捗報告に添える。現在の健全性は健全性つきの最新の報告の値で、projects には持たない
  [
    `ALTER TABLE project_updates ADD COLUMN health TEXT CHECK (health IS NULL OR health IN ('on_track', 'at_risk', 'off_track'))`,
  ],
  // Project の中間目標（#80）。Issue は同じ Project の Milestone に最大1つ属する。
  // Milestone を消すと Issue は外れるだけで、Project を消すと Milestone も消える
  [
    `CREATE TABLE milestones (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_date TEXT,
      description TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, name)
    )`,
    `ALTER TABLE issues ADD COLUMN milestone_id INTEGER REFERENCES milestones(id) ON DELETE SET NULL`,
    `CREATE INDEX issues_milestone ON issues (milestone_id)`,
  ],
  // LLM への追加指示（#51）と差し戻しの対応依頼（#58）。本文は comments に通常のコメント（log_kind NULL）として残し、
  // 種類と Orca の端末への送信状態をこの表に持つ。送信は人の明示操作でだけ行い、同じ指示を二重に送らないよう send_state で管理する。
  // send_request_id は orca terminal send の受付 ID で、結果が分からないときの再試行（--retry-request）にだけ使う。
  // acknowledged_at は LLM が nod issue start で受け取った、または担当の LLM が nod issue show で読んだ日時（未確認の指示を pendingInstructions で渡す）
  [
    `CREATE TABLE agent_instructions (
      id INTEGER PRIMARY KEY,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      comment_id INTEGER NOT NULL UNIQUE REFERENCES comments(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('instruction', 'review_fix', 'rebase')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      send_state TEXT NOT NULL DEFAULT 'unsent' CHECK (send_state IN ('unsent', 'sending', 'sent', 'unconfirmed', 'failed')),
      send_attempted_at TEXT,
      sent_at TEXT,
      sent_by TEXT,
      sent_terminal TEXT,
      sent_agent TEXT,
      send_request_id TEXT,
      send_error_code TEXT,
      send_error_message TEXT,
      acknowledged_at TEXT,
      acknowledged_by TEXT
    )`,
    `CREATE INDEX agent_instructions_issue ON agent_instructions (issue_id, id)`,
  ],
  // 上位目標 Initiative（#81）。Project と同じく Workspace 横断で、Project とは多対多。
  // 状態は Project と同じ4値で、Project・Issue の状態には連動しない。進捗は配下 Project の Issue から数える
  [
    `CREATE TABLE initiatives (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      target_date TEXT CHECK (target_date IS NULL OR (typeof(target_date) = 'text' AND length(target_date) = 10 AND date(target_date) = target_date)),
      status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'started', 'completed', 'canceled')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE initiative_projects (
      initiative_id INTEGER NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (initiative_id, project_id)
    )`,
    `CREATE INDEX initiative_projects_project ON initiative_projects (project_id)`,
  ],
  // 期間 Cycle（#82）。Workspace ごとで、同じ Workspace の Cycle は期間が重ならない（作成・更新時に検査する）。
  // 期間は時刻なしの暦日で両端を含み、状態（upcoming/current/completed）は保存せず今日の暦日から求める。
  // Issue は Cycle を1つだけ持ち、Cycle を消すと Cycle なしに戻る。終了時の未完了 Issue は自動では移さない
  [
    `CREATE TABLE cycles (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      start_date TEXT NOT NULL CHECK (typeof(start_date) = 'text' AND length(start_date) = 10 AND date(start_date) = start_date),
      end_date TEXT NOT NULL CHECK (typeof(end_date) = 'text' AND length(end_date) = 10 AND date(end_date) = end_date),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, name),
      CHECK (start_date <= end_date)
    )`,
    `CREATE INDEX cycles_workspace ON cycles (workspace_id, start_date)`,
    `ALTER TABLE issues ADD COLUMN cycle_id INTEGER REFERENCES cycles(id) ON DELETE SET NULL`,
    `CREATE INDEX issues_cycle ON issues (cycle_id)`,
  ],
  // Triage 提案の重複先（#145）。重複先の Issue を永久削除しても提案（ラベル・優先度・Project・理由）を消さず、重複先だけを外す。
  // SQLite は外部キーの動作を変えられないので表を作り直す。重複先の外れた duplicate の提案（duplicate_of_id が NULL）を許すよう CHECK も緩める
  // （提案の書き込み時は、これまでどおり duplicate に重複先を必須にする）。
  // triage_proposals を参照する表・索引・トリガーは無いので、foreign_keys = ON のまま（migration の tx の中では変えられない）作り直せる
  [
    `CREATE TABLE triage_proposals_new (
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('accept', 'decline', 'duplicate')),
      duplicate_of_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
      labels TEXT NOT NULL DEFAULT '[]',
      assignee TEXT,
      priority INTEGER CHECK (priority IS NULL OR priority BETWEEN 0 AND 4),
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (issue_id, actor),
      CHECK (decision = 'duplicate' OR duplicate_of_id IS NULL)
    )`,
    `INSERT INTO triage_proposals_new (issue_id, actor, decision, duplicate_of_id, labels, assignee, priority, project_id, reason, created_at, updated_at)
     SELECT issue_id, actor, decision, duplicate_of_id, labels, assignee, priority, project_id, reason, created_at, updated_at FROM triage_proposals`,
    `DROP TABLE triage_proposals`,
    `ALTER TABLE triage_proposals_new RENAME TO triage_proposals`,
  ],
  // 健全性を未設定に戻す進捗報告（#154）。既存の health の CHECK は変えず、戻した報告を印で持つ（戻した報告は health を持たない）
  [
    `ALTER TABLE project_updates ADD COLUMN health_cleared INTEGER NOT NULL DEFAULT 0 CHECK (health_cleared IN (0, 1) AND (health_cleared = 0 OR health IS NULL))`,
  ],
  // View に一覧の表示設定（タブ・グループ化・並び順・列など）を保存する（#175）。既存の View は空（画面の既定の表示）
  [
    `ALTER TABLE views ADD COLUMN display TEXT NOT NULL DEFAULT '{}'`,
  ],
  // 「Orca で作業を始める」で起動する既定のエージェント（#210）。既存の Workspace は claude。
  // NOD-61 で起動先を Omp に固定し、この列はどこからも読まない（列は残す）
  [
    `ALTER TABLE workspaces ADD COLUMN default_agent TEXT NOT NULL DEFAULT 'claude' CHECK (default_agent IN ('claude', 'codex'))`,
  ],
  // Issue 一覧の表示設定をページごとに保存する（#218）。page は issues・my-issues・project:<id>・cycle:<id>。
  // Project・Cycle を消しても行は残す（外部キーを持たず、読むページがないだけ）
  [
    `CREATE TABLE page_displays (
      page TEXT PRIMARY KEY,
      display TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    )`,
  ],
  // Cycle を全体で1系列にする（NOD-2）。Workspace を外し、名前は全体で一意。期間が重ならないことは作成・更新時に検査する。
  // 既存の名前が Workspace 間で重なるときは「名前 · キー」に改名する。周期の設定（行は最大1つ）と、自動持ち越しの印も足す。
  // ID は AUTOINCREMENT にし、消した Cycle の ID を使い回さない（記録の Cycle ID が新しい Cycle を指さないため）
  [
    renameDuplicateCycleNames,
    // 外部キーが有効なまま古い cycles を DROP すると issues.cycle_id が ON DELETE SET NULL で消えるため、所属を控えて戻す
    `CREATE TEMP TABLE cycle_members AS SELECT id, cycle_id FROM issues WHERE cycle_id IS NOT NULL`,
    `CREATE TABLE cycles_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      start_date TEXT NOT NULL CHECK (typeof(start_date) = 'text' AND length(start_date) = 10 AND date(start_date) = start_date),
      end_date TEXT NOT NULL CHECK (typeof(end_date) = 'text' AND length(end_date) = 10 AND date(end_date) = end_date),
      carried_over_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (start_date <= end_date)
    )`,
    `INSERT INTO cycles_new (id, name, start_date, end_date, created_by, created_at, updated_at)
     SELECT id, name, start_date, end_date, created_by, created_at, updated_at FROM cycles`,
    `DROP INDEX cycles_workspace`,
    `DROP TABLE cycles`,
    `ALTER TABLE cycles_new RENAME TO cycles`,
    `UPDATE issues SET cycle_id = (SELECT m.cycle_id FROM cycle_members m WHERE m.id = issues.id) WHERE id IN (SELECT id FROM cycle_members)`,
    `DROP TABLE cycle_members`,
    `CREATE INDEX cycles_start ON cycles (start_date)`,
    `CREATE TABLE cycle_cadence (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      weeks INTEGER NOT NULL CHECK (weeks BETWEEN 1 AND 4),
      auto_carry_over INTEGER NOT NULL DEFAULT 1 CHECK (auto_carry_over IN (0, 1)),
      anchor_date TEXT NOT NULL CHECK (length(anchor_date) = 10 AND date(anchor_date) = anchor_date),
      next_number INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  ],
  // nod の Issue を GitHub Issue として作成する。Workspace の公開先 repo、対応の登録経路（取り込み・作成・紐付け）、送信の試行。
  // 送信権は github_publishes の部分 UNIQUE（sending・unknown は Issue ごとに1件）で取る。issue_imports の issue_id は1つの Issue に1件
  [
    `ALTER TABLE workspaces ADD COLUMN github_repo TEXT`,
    `ALTER TABLE workspaces ADD COLUMN github_repo_updated_at TEXT`,
    `ALTER TABLE workspaces ADD COLUMN github_repo_updated_by TEXT`,
    `ALTER TABLE issue_imports ADD COLUMN origin TEXT NOT NULL DEFAULT 'import' CHECK (origin IN ('import', 'publish', 'link'))`,
    `CREATE UNIQUE INDEX issue_imports_issue ON issue_imports (issue_id) WHERE issue_id IS NOT NULL`,
    `CREATE TABLE github_publishes (
      id INTEGER PRIMARY KEY,
      attempt_id TEXT NOT NULL UNIQUE,
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      repo TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      gh_login TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'unknown', 'failed', 'cleared')),
      result_number INTEGER,
      result_url TEXT,
      error TEXT,
      started_by TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      cleared_by TEXT,
      cleared_at TEXT
    )`,
    `CREATE UNIQUE INDEX github_publishes_pending ON github_publishes (issue_id) WHERE state IN ('sending', 'unknown')`,
    `CREATE INDEX github_publishes_issue ON github_publishes (issue_id)`,
  ],
  [
    `ALTER TABLE workspaces ADD COLUMN spec_assessment_enabled INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE issues ADD COLUMN spec_assessment TEXT`,
  ],
  // 版40: mainで導入済みのレビュー状態撤去。通知の追加は、この版の後に続ける。
  [removeReview],
  // 版41: デスクトップ通知の設定と配信履歴。
  [
    `CREATE TABLE desktop_notification_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)), last_enabled_at TEXT
    )`,
    `INSERT INTO desktop_notification_settings (id) VALUES (1)`,
    `CREATE TABLE desktop_notification_deliveries (
      notification_id INTEGER PRIMARY KEY REFERENCES notifications(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK (state IN ('claimed', 'sent', 'failed', 'excluded')),
      reason TEXT, claimed_at TEXT NOT NULL, finished_at TEXT
    )`,
  ],
  [
    // 版42: 既存期日の導入判定と、期日ごとの通知履歴。
    `CREATE TABLE due_date_notification_settings (id INTEGER PRIMARY KEY CHECK (id = 1), introduced_at TEXT NOT NULL)`,
    `CREATE TABLE due_date_occurrences (
      issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      due_date TEXT NOT NULL, set_at TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending', 'notified', 'excluded')),
      notification_id INTEGER REFERENCES notifications(id) ON DELETE SET NULL,
      PRIMARY KEY (issue_id, due_date)
    )`,
    (db) => {
      const introducedAt = now();
      db.query("INSERT INTO due_date_notification_settings (id, introduced_at) VALUES (1, ?)").run(introducedAt);
      const issues = db.query("SELECT id, due_date FROM issues WHERE due_date IS NOT NULL").all() as { id: number; due_date: string }[];
      const insert = db.query("INSERT INTO due_date_occurrences (issue_id, due_date, state) VALUES (?, ?, ?)");
      // SQLのUTC日付ではなく、導入時の端末ローカル09:00で古い既存期日を除外する。
      for (const issue of issues) insert.run(issue.id, issue.due_date, dueDateAtNine(issue.due_date) < introducedAt ? "excluded" : "pending");
    },
  ],
  // 版43: Cycleの保存原本をSprint履歴へ移し、旧所属を撤去する。
  [importSprintHistory],
  // 版44: Workspaceの方向設定とローカル変更の再送結果。
  [
    (db) => {
      // 本番の版43はレビュー状態の追加で、Sprint履歴はまだ導入されていない。
      // 版を戻さず、計画表の移行と同じtransaction内で未実施の履歴移行を補う。
      const table = (name: string) => db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      if (table("cycles") && !table("sprints")) importSprintHistory(db);
    },
    prepareSprintPlanning,
    `CREATE TABLE scrum_workspaces (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), problem TEXT NOT NULL,
      product_goal TEXT NOT NULL, priority_rationale TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE sprint_mutation_receipts (
      target TEXT NOT NULL, operation TEXT NOT NULL, request_key TEXT NOT NULL, input_hash TEXT NOT NULL,
      result TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(target,operation,request_key)
    )`,
    `CREATE TRIGGER scrum_workspace_receipts_cleanup BEFORE DELETE ON workspaces
      BEGIN DELETE FROM sprint_mutation_receipts WHERE target='workspace:' || OLD.id; END`,
    `CREATE TABLE sprint_plan_contents (
      plan_id TEXT PRIMARY KEY REFERENCES sprint_plans(id) ON DELETE RESTRICT,
      schema_version INTEGER NOT NULL CHECK(schema_version=1), base_plan_id TEXT REFERENCES sprint_plans(id) ON DELETE RESTRICT,
      content TEXT NOT NULL, change_reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      agreement_source TEXT
    )`,
    `CREATE TRIGGER sprint_plan_content_immutable BEFORE UPDATE OF schema_version,base_plan_id,content,change_reason,created_by,created_at ON sprint_plan_contents
      BEGIN SELECT RAISE(ABORT,'Sprint計画の本文は追記のみです'); END`,
    `CREATE TRIGGER sprint_plan_identity_immutable BEFORE UPDATE OF sprint_id,revision,content_hash ON sprint_plans
      BEGIN SELECT RAISE(ABORT,'Sprint計画の版とhashは変更できません'); END`,
  ],
  // 版45: 監督世代・主試行の予約と外部操作の照合記録。
  [prepareSprintExecutionStorage],
  // 版46: 観測済み同担当への開始通知を外部操作として保持する。
  [prepareSprintStartObservation],
  [prepareSprintNotifications],
  // 版48: 終了・中止を記録した時点の残件を保持する。
  [`ALTER TABLE sprints ADD COLUMN closure_record TEXT`],
  // 版49: 成果・感想・振り返りの短い追記記録。計画や終了記録とは独立して保持する。
  [`CREATE TABLE sprint_records (
    id TEXT PRIMARY KEY, sprint_id TEXT NOT NULL REFERENCES sprints(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL, content TEXT NOT NULL, recorded_by TEXT NOT NULL, recorded_at TEXT NOT NULL,
    corrects_record_id TEXT REFERENCES sprint_records(id) ON DELETE RESTRICT,
    request_key TEXT NOT NULL, input_hash TEXT NOT NULL,
    UNIQUE(sprint_id, recorded_by, request_key)
  )`,
  `CREATE INDEX sprint_records_sprint ON sprint_records(sprint_id)`,
  `CREATE TRIGGER sprint_record_immutable BEFORE UPDATE ON sprint_records
    BEGIN SELECT RAISE(ABORT,'Sprint記録は追記のみです'); END`],
  // 版50: Sprint導入済みDBにも本番のPRレビュー状態を追加する。
  [addInReview],
  // 版51: Sprintへの追加の記録。両方が入ったitemを所属とする。既存itemは推定で埋めない。
  [`ALTER TABLE sprint_items ADD COLUMN added_by TEXT`, `ALTER TABLE sprint_items ADD COLUMN added_at TEXT`],
  // 版52: 期限到来時の自動引継ぎ。Workspaceの設定（既定は有効）、前Sprintとの対応（前Sprintから後継は1件）、
  // 自動開始の記録、引継ぎ元のitem。既存行は変えない（既存のSprintは引継ぎ元なし、既存の設定は有効）。
  [
    `ALTER TABLE scrum_workspaces ADD COLUMN auto_rollover INTEGER NOT NULL DEFAULT 1 CHECK(auto_rollover IN (0,1))`,
    `ALTER TABLE sprints ADD COLUMN rollover_from_sprint_id TEXT REFERENCES sprints(id) ON DELETE RESTRICT`,
    `CREATE UNIQUE INDEX sprints_rollover_from ON sprints(rollover_from_sprint_id) WHERE rollover_from_sprint_id IS NOT NULL`,
    `ALTER TABLE sprints ADD COLUMN activated_by TEXT`,
    `ALTER TABLE sprint_items ADD COLUMN rollover_from_item_id TEXT REFERENCES sprint_items(id) ON DELETE RESTRICT`,
  ],
  // 版53: 担当の廃止に伴い委任中の条件とMy Issuesの表示設定を撤去する。
  [
    `UPDATE views SET filter = json_remove(filter, '$.delegated')`,
    `DELETE FROM page_displays WHERE page = 'my-issues'`,
  ],
  // 版54: 保存済みの一覧から担当の条件・列・グループだけを撤去する。
  [
    `UPDATE views SET filter = json_remove(filter, '$.assignee') WHERE json_type(filter, '$.assignee') IS NOT NULL`,
    (db) => {
      removeAssigneeViewDisplay(db, "views");
      removeAssigneeViewDisplay(db, "page_displays");
    },
  ],
  // 版55: Issue・定期Issue・Triage提案と、Sprintの保存済みの写しから担当を撤去する。
  [
    `ALTER TABLE issues DROP COLUMN assignee`,
    `ALTER TABLE recurring_issues DROP COLUMN assignee`,
    `ALTER TABLE triage_proposals DROP COLUMN assignee`,
    removeAssigneeSprintCopies,
  ],
  // 版56: Inbox操作の記録。既存の通知・購読・リマインダーの行は変えない。
  [`CREATE TABLE inbox_operations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, operation TEXT NOT NULL, actor TEXT NOT NULL, recipient TEXT NOT NULL,
    input TEXT NOT NULL, result TEXT NOT NULL, recorded_at TEXT NOT NULL
  )`],
  // 版57: 起票者が起票時に決めた仕様の要否。既存の Issue は NULL のままで埋め戻さない。
  [`ALTER TABLE issues ADD COLUMN spec_decision TEXT`],
];
