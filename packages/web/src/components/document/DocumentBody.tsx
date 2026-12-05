import { Prec, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { uploadDocumentAsset, useUpdateDocumentContent } from "../../api/hooks/document";
import { queryKeys } from "../../api/query-keys";
import type { DocumentDetail } from "../../api/types";
import { imageMarkdown, uploadPlaceholder } from "../../lib/document-paste";
import s from "../../pages/document.module.css";
import { Button, Icon } from "../ui";
import { DocumentEditor, type DocumentEditorHandle } from "./DocumentEditor";
import { DocumentSaver } from "./document-save";
import { livePreview } from "./live-preview";

// 貼り付け・ドロップされたもののうち画像だけ。画像とテキストの両方があれば画像だけを扱う
const imagesOf = (data: DataTransfer | null) => Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
// dragover の時点では files が空なので、ファイルを運んでいるかを types で見る
const carriesFiles = (data: DataTransfer | null) => data?.types.includes("Files") ?? false;

// 本文。ファイルが見つからなければエディタを出さない（無いファイルを作り直さない）
export function DocumentBody({ doc }: { doc: DocumentDetail }) {
  if (doc.content === null || doc.mtime === null) {
    return (
      <div className={s.missing} role="status">
        <Icon name="circle-alert" />
        ファイルが見つかりません
      </div>
    );
  }
  return <EditableBody key={doc.id} id={doc.id} content={doc.content} mtime={doc.mtime} />;
}

// 本文を Markdown の原文のまま常に編集でき、自動・blur・Cmd/Ctrl+S で保存する（NOD-225）。
// 原文は開いたときと「読み直す」でだけ入れ、保存の応答などで Document の詳細が変わっても入れ直さない
function EditableBody({ id, content, mtime }: { id: number; content: string; mtime: number }) {
  const queryClient = useQueryClient();
  const update = useUpdateDocumentContent(id);
  const editor = useRef<DocumentEditorHandle | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [saver] = useState(
    () =>
      new DocumentSaver({
        base: { content, mtime },
        read: () => editor.current?.view.state.doc.toString() ?? null,
        composing: () => editor.current?.view.composing ?? false,
        send: (body) => update.mutateAsync(body),
        report: setFailure,
      }),
  );
  useEffect(() => () => saver.dispose(), [saver]);

  // 仮の文字列を位置ではなく文字列で探して置き換える（アップロードの間に入力が続いて位置がずれても壊れない）。
  // 置き換えは Undo の履歴に入れない（Cmd+Z で仮の文字列が戻り、ファイルに書かれることのないように）
  function replacePlaceholder(placeholder: string, replacement: string) {
    const view = editor.current?.view;
    if (!view) return; // アップロードの間にページを離れていた
    const from = view.state.sliceDoc().indexOf(placeholder);
    if (from < 0) return; // アップロードの間に消された
    view.dispatch({ changes: { from, to: from + placeholder.length, insert: replacement }, annotations: Transaction.addToHistory.of(false) });
  }

  // 画像を順に1つずつ送り、仮の文字列を ![](images/x.png) に置き換える。失敗したらその仮の文字列だけを消す
  async function uploadImages(files: File[], pasted: boolean, placeholders: string[]) {
    saver.beginUpload();
    try {
      for (const [i, file] of files.entries()) {
        const p = placeholders[i] as string;
        try {
          const { path } = await uploadDocumentAsset(id, file, pasted);
          replacePlaceholder(p, imageMarkdown(path));
        } catch (e) {
          replacePlaceholder(p, "");
          setUploadError(`画像を保存できませんでした：${errorMessage(e)}`);
        }
      }
    } finally {
      saver.endUpload();
    }
  }

  // 本文にフォーカスがあればカーソル位置に、無ければ本文の末尾に（改行を1つ挟んで）仮の文字列を入れる
  function addImages(files: File[], pasted: boolean) {
    const view = editor.current?.view;
    if (!view) return;
    const placeholders = files.map(() => uploadPlaceholder());
    const text = placeholders.join("\n");
    if (view.hasFocus) {
      const at = view.state.selection.main.from;
      view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
    } else {
      const end = view.state.doc.length;
      const sep = view.state.sliceDoc(end - 1, end) === "\n" ? "" : "\n";
      view.dispatch({ changes: { from: end, insert: `${sep}${text}\n` } });
    }
    setUploadError(null);
    void uploadImages(files, pasted, placeholders);
  }

  const [extensions] = useState(() => [
    livePreview(id),
    Prec.highest(
      EditorView.domEventHandlers({
        // 日本語の変換中の Enter・Esc などは変換の操作。改行や保存など本文の操作に使わない
        keydown: (e, view) => e.isComposing || view.composing,
        // 画像の貼り付け・ドロップは document と本文の枠で受ける。ここでは CodeMirror の既定の扱い（文字として入れる）を止める
        paste: (e) => imagesOf(e.clipboardData).length > 0,
        drop: (e) => carriesFiles(e.dataTransfer),
      }),
    ),
    keymap.of([
      {
        key: "Mod-s",
        preventDefault: true, // ブラウザの保存の画面を出さない
        run: () => {
          void saver.flush("explicit");
          return true;
        },
      },
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) saver.changed();
      if (u.focusChanged && !u.view.hasFocus) void saver.flush("blur");
    }),
  ]);

  // 画像の貼り付けは document で受ける。本文にフォーカスが無いとき（本文の外が対象のとき）も末尾に入れるためである
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const inBody = target !== null && (editor.current?.view.contentDOM.contains(target) ?? false);
      // ほかの入力（関連 Issue の入力欄など）への貼り付けは邪魔しない
      if (!inBody && target?.closest("input, textarea, [contenteditable]:not([contenteditable='false'])")) return;
      const files = imagesOf(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      addImages(files, true);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  });

  // 読み直す: 入力を破棄し、ファイルの最新の内容と mtime を比較元にする。置き換える前の入力には Cmd+Z で戻れない
  async function reload() {
    let d: DocumentDetail;
    try {
      d = await apiFetch<DocumentDetail>(`/documents/${id}`);
    } catch (e) {
      setFailure(`読み直せませんでした：${errorMessage(e)}`);
      return;
    }
    queryClient.setQueryData(queryKeys.document(id), d);
    // ファイルが無くなっていれば、DocumentBody が「ファイルが見つかりません」に切り替える
    if (d.content === null || d.mtime === null || !editor.current) return;
    editor.current.replace(d.content);
    saver.replaced({ content: d.content, mtime: d.mtime });
    editor.current.view.focus();
  }

  return (
    <div
      className={s.body}
      onDragOver={(e) => {
        if (carriesFiles(e.dataTransfer)) e.preventDefault();
      }}
      onDrop={(e) => {
        // dragover で受け付けたので、画像以外のファイルでもブラウザの既定動作（ページ遷移）は止める
        if (!carriesFiles(e.dataTransfer)) return;
        e.preventDefault();
        const files = imagesOf(e.dataTransfer);
        if (files.length > 0) addImages(files, false);
      }}
    >
      <DocumentEditor initialContent={content} extensions={extensions} handleRef={editor} />
      {uploadError && (
        <div className={s.editError}>
          <p role="alert" className={s.error}>
            <Icon name="circle-alert" size={13} />
            {uploadError}
          </p>
        </div>
      )}
      {failure && (
        <div className={s.editError}>
          <p role="alert" className={s.error}>
            <Icon name="circle-alert" size={13} />
            {failure}
          </p>
          {/* 失敗（409 を含む）の後は入力を残し、読み直す手段を出す。押すときの blur は失敗の後なので送り直さない */}
          <Button title="編集中の内容は破棄されます" onClick={() => void reload()}>
            読み直す
          </Button>
        </div>
      )}
    </div>
  );
}
