import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { ApiError, apiFetch } from "../client";
import { queryKeys } from "../query-keys";
import type { DocKind, DocumentDetail, DocumentRef, DocumentSummary } from "../types";
import { useApiMutation } from "./shared";

// spec：web が表示のたびにファイルを読む。server は登録済みの Document のパスだけを読む
export function useDocument(id: number | null) {
  return useQuery({
    // id が null のときは enabled で止めるため、キーの 0 は取得に使われない
    queryKey: queryKeys.document(id ?? 0),
    queryFn: () => apiFetch<DocumentDetail>(`/documents/${id}`),
    enabled: id !== null,
  });
}

export function useDocuments() {
  return useQuery({ queryKey: queryKeys.documentList(), queryFn: () => apiFetch<DocumentSummary[]>("/documents") });
}

export interface CreateDocumentInput {
  path: string; // Documents ディレクトリからの相対パス
  title?: string;
  kind?: DocKind;
  body?: string;
  issueRefs?: string[];
}

export const useCreateDocument = () =>
  useApiMutation((body: CreateDocumentInput) => apiFetch<DocumentRef>("/documents", { method: "POST", body }));

export const useLinkDocument = (id: number) =>
  useApiMutation((body: { issueRef: string }) => apiFetch<DocumentDetail>(`/documents/${id}/link`, { method: "POST", body }));

export const useUnlinkDocument = (id: number) =>
  useApiMutation((body: { issueRef: string }) => apiFetch<DocumentDetail>(`/documents/${id}/unlink`, { method: "POST", body }));

// Document の詳細をキャッシュに入れる。取得中の読み直しは止める（ここで入れたものより古い中身で、あとから上書きしないように）
export async function storeDocument(queryClient: QueryClient, doc: DocumentDetail): Promise<void> {
  await queryClient.cancelQueries({ queryKey: queryKeys.document(doc.id), exact: true });
  queryClient.setQueryData(queryKeys.document(doc.id), doc);
}

// fetch の keepalive は、送信中の本文の合計をブラウザが 64KiB までに限る（超えると送れない）ので、収まるときだけ付ける
const KEEPALIVE_LIMIT = 64 * 1024;

// 本文の保存。useApiMutation は終わるたびに全 query を無効にして Document を読み直すため使わない。
// 返った詳細をそのまま入れ、タイトルが変わりうる一覧だけを読み直す。送信は呼んだその場で始める
// （ページを離れる直前の beforeunload から呼んでも、離れる前に送り出す）。keepalive はページが消えても送信を続ける
export function useSaveDocumentContent(id: number) {
  const queryClient = useQueryClient();
  return useCallback(
    async (body: { content: string; mtime: number }, keepalive: boolean): Promise<DocumentDetail> => {
      const fits = keepalive && new Blob([JSON.stringify(body)]).size <= KEEPALIVE_LIMIT;
      const doc = await apiFetch<DocumentDetail>(`/documents/${id}/content`, { method: "PUT", body, keepalive: fits });
      await storeDocument(queryClient, doc);
      void queryClient.invalidateQueries({ queryKey: queryKeys.documentList() });
      return doc;
    },
    [id, queryClient],
  );
}

// 本文に貼る画像のアップロード。apiFetch は JSON 専用なので FormData で直接送る。失敗の読み方は apiFetch と同じ
export async function uploadDocumentAsset(id: number, file: File, pasted: boolean): Promise<{ path: string }> {
  const form = new FormData();
  form.append("file", file);
  if (pasted) form.append("pasted", "1");
  const res = await fetch(`/api/documents/${id}/assets`, { method: "POST", body: form });
  const body = (await res.json().catch(() => null)) as { path?: string; error?: { code?: string; message?: string } } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? "HTTP_ERROR", body?.error?.message ?? `HTTP ${res.status}`);
  return body as { path: string };
}

export function useDocumentsRoot() {
  return useQuery({ queryKey: queryKeys.documentsRoot(), queryFn: () => apiFetch<{ docsDir: string }>("/documents/root"), staleTime: Infinity });
}
