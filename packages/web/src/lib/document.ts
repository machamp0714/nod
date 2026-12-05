import type { DocKind } from "../api/types";
import type { Tone } from "./meta";

export const KIND_LABELS: Record<DocKind, string> = { spec: "Spec", plan: "Plan", doc: "Doc" };
export const KIND_TONES: Record<DocKind, Tone> = { spec: "accent", plan: "ready", doc: "muted" };

// 一覧や表示画面の日付（例: 9月27日）。読めない値は「記録なし」
export function documentDate(iso: string): string {
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? at.toLocaleDateString("ja-JP", { month: "long", day: "numeric" }) : "記録なし";
}

// Documents ディレクトリの下のファイルは、ルートからの相対パスで見せる
export function displayPath(path: string, root: string | undefined): string {
  if (!root) return path;
  const base = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

// Issue ID の入力を正規化する（例: " api-8 " → "API-8"）。形が違えば null
export function normalizeIssueRef(raw: string): string | null {
  const value = raw.trim().toUpperCase();
  return /^[A-Z0-9]{2,6}-\d+$/.test(value) ? value : null;
}

// 正の整数でない ID は、API を呼ばずに「見つかりません」を出す
export function parseDocumentId(raw: string): number | null {
  return /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : null;
}

// ファイルの先頭のタイトルの行と本文の分け方（NOD-225）。ページ上部のタイトルが先頭の `# 見出し` の行を受け持ち、
// 本文のエディタにはその行を出さない。head は先頭の空行・見出しの行・その後の空行（本文の先頭に空行が並ばないように）で、
// 見出しが無ければ空。head と body をつなぐと元のファイルにバイトどおり戻る。改行コード（LF・CRLF）はそのまま残す
export interface LeadingTitle {
  head: string;
  title: string | null; // 見出しの文字。見出しが無ければ null（タイトルは表示だけにする）
  body: string;
}

export function splitLeadingTitle(content: string): LeadingTitle {
  const line = firstFilledLine(content);
  const title = headingText(line.text);
  if (title === null) return { head: "", title: null, body: content };
  let end = line.end;
  for (let next = lineAt(content, end); next.end > end && next.text.trim() === ""; next = lineAt(content, end)) end = next.end;
  return { head: content.slice(0, end), title, body: content.slice(end) };
}

// head の見出しの行だけを `# <title>` に書き換える。title が空（空白だけ）か、今の見出しと同じなら head をそのまま返す
// （書き方の揺れのある見出しの行もバイトどおり残す）。見出しの無い head（空）には行を足さない
export function retitle(head: string, title: string): string {
  const next = title.replace(/[\r\n]+/g, " ").trim();
  const line = firstFilledLine(head);
  const current = headingText(line.text);
  if (current === null || next === "" || next === current) return head;
  return `${head.slice(0, line.start)}# ${next}${head.slice(line.start + line.text.length)}`;
}

// head と本文をつなぐ。見出しだけで改行で終わるファイル（例: `# 題`）に本文を書いたときだけ、空行を1つ挟む
export function joinLeadingTitle(head: string, body: string): string {
  if (head === "" || body === "" || head.endsWith("\n")) return head + body;
  const eol = head.includes("\r\n") || body.includes("\r\n") ? "\r\n" : "\n";
  return `${head}${eol}${eol}${body}`;
}

// core の leadingTitle と同じ規則（# の後の空白は何文字でも・タブでもよく、前後の空白は無視する）
function headingText(line: string): string | null {
  return /^#\s+(.+?)\s*$/.exec(line)?.[1]?.trim() || null;
}

// 最初の空でない行。すべて空行ならファイルの末尾の空の行
function firstFilledLine(content: string): { start: number; text: string; end: number } {
  let line = lineAt(content, 0);
  while (line.end > line.start && line.text.trim() === "") line = lineAt(content, line.end);
  return line;
}

// start から始まる1行。text は改行コード（\n・\r\n）を含まず、end は改行コードの次（最後の行はファイルの末尾）
function lineAt(content: string, start: number): { start: number; text: string; end: number } {
  const nl = content.indexOf("\n", start);
  if (nl < 0) return { start, text: content.slice(start), end: content.length };
  return { start, text: content.slice(start, content[nl - 1] === "\r" ? nl - 1 : nl), end: nl + 1 };
}

// Document の本文の画像の src。.md からの相対パス（images/x.png・./images/x.png）だけを server の配信 URL にする。
// スキーム付き・/ 始まり・../ 始まり（.md より上を指すもの。spec で表示しないと決めた）はそのまま返す。
// 本文の原文の src は生のこともあれば encode 済みのこともある（例: 画面・%E7...）。server は各セグメントを1回だけ decode するため、
// 各セグメントを decode してから encode し、生でも encode 済みでも結果を1回 encode した形にそろえる
export function documentAssetSrc(documentId: number, src: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("/") || src.startsWith("../")) return src;
  const rel = src.replace(/^(\.\/)+/, "");
  if (rel.startsWith("../")) return src;
  return `/api/documents/${documentId}/assets/${rel.split("/").map((seg) => encodeURIComponent(decodeSegment(seg))).join("/")}`;
}

function decodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}
