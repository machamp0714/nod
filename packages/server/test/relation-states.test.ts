import { expect, test } from "bun:test";
import { archiveIssue, createIssue, relateIssue, unrelateIssue, updateIssue } from "@nod/core";
import { call, setup } from "./helpers";

test("GET /api/issues/:id は、関係の相手の状態を relationStates で返す（#203）", async () => {
  const { app, me, ws } = setup();
  const make = (title: string) => createIssue(me, { workspaceId: ws.id, title });
  const target = make("ブロックされる");
  const archived = make("アーカイブするブロック元");
  const done = make("完了するブロック元");
  const canceled = make("キャンセルするブロック元");
  const open = make("残るブロック元");
  const related = make("アーカイブする関連");
  for (const b of [archived, done, canceled, open]) relateIssue(me, b.id, { blocks: target.id });
  relateIssue(me, target.id, { related: related.id });
  archiveIssue(me, archived.id);
  archiveIssue(me, related.id);
  updateIssue(me, done.id, { status: "done" });
  updateIssue(me, canceled.id, { status: "canceled" });

  const detail = (await call(app, "GET", `/api/issues/${target.id}`)).json;
  // relations は相手を落とさず、数えないブロック元は relationStates で見分ける
  expect(detail.relations.blockedBy).toEqual([archived.id, done.id, canceled.id, open.id]);
  expect(detail.relationStates).toEqual({
    [archived.id]: { status: "todo", archived: true },
    [done.id]: { status: "done", archived: false },
    [canceled.id]: { status: "canceled", archived: false },
    [open.id]: { status: "todo", archived: false },
    [related.id]: { status: "todo", archived: true },
  });
  // 数えるブロック元（一覧・ボードに出るもの）は open だけ
  expect(detail.blockedBy).toEqual([open.id]);
});

test("GET /api/issues/:id は外した関係を両側から除き、登録元の Activity に記録を返す", async () => {
  const { app, me, ws } = setup();
  const make = (title: string) => createIssue(me, { workspaceId: ws.id, title });
  const source = make("関係の登録元");
  const target = make("関係を外す相手");
  const other = make("関係が残る相手");
  const pair = { blocks: target.id, related: target.id };
  relateIssue(me, source.id, pair);
  relateIssue(me, source.id, { related: other.id });

  unrelateIssue(me, source.id, pair);

  const from = await call(app, "GET", `/api/issues/${source.id}`);
  expect(from.status).toBe(200);
  expect(from.json.relations).toMatchObject({ blocks: [], related: [other.id] });
  expect(from.json.relationStates).toEqual({ [other.id]: { status: "todo", archived: false } });
  expect(from.json.activity).toContainEqual(expect.objectContaining({
    kind: "event", type: "relation_removed", actor: "me", data: { type: "blocks", to: target.id },
  }));

  const to = await call(app, "GET", `/api/issues/${target.id}`);
  expect(to.status).toBe(200);
  expect(to.json.blockedBy).toEqual([]);
  expect(to.json.relations).toMatchObject({ blockedBy: [], related: [] });
  expect(to.json.relationStates).toEqual({});
  expect(to.json.activity).not.toContainEqual(expect.objectContaining({ type: "relation_removed" }));
});
