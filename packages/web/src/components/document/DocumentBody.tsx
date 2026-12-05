import { Prec, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { apiFetch } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { storeDocument, uploadDocumentAsset, useSaveDocumentContent } from "../../api/hooks/document";
import type { DocumentDetail } from "../../api/types";
import { joinLeadingTitle, lineEnding, restoreLineEndings, retitle, splitLeadingTitle } from "../../lib/document";
import { imageMarkdown, uploadPlaceholder } from "../../lib/document-paste";
import s from "../../pages/document.module.css";
import { Button, Icon } from "../ui";
import { DocumentEditor, type DocumentEditorHandle } from "./DocumentEditor";
import { DocumentSaver, type SavedContent } from "./document-save";
import { livePreview } from "./live-preview";

// 貼り付け・ドロップされたもののうち画像だけ。画像とテキストの両方があれば画像だけを扱う
const imagesOf = (data: DataTransfer | null) => Array.from(data?.files ?? []).filter((f) => f.type.startsWith("image/"));
// dragover の時点では files が空なので、ファイルを運んでいるかを types で見る
const carriesFiles = (data: DataTransfer | null) => data?.types.includes("Files") ?? false;

// ページ上部のタイトルと本文をページの並び（layout）に渡す。ファイルの先頭の `# 見出し` の行はタイトルが受け持ち、
// 本文のエディタには出さない。ファイルが見つからなければタイトルは表示だけにし、エディタを出さない（無いファイルを作り直さない）
export function DocumentBody({ doc, layout }: { doc: DocumentDetail; layout: (title: ReactNode, body: ReactNode) => ReactNode }) {
  return <DocumentFile key={doc.id} doc={doc} layout={layout} />;
}

function DocumentFile({ doc, layout }: { doc: DocumentDetail; layout: (title: ReactNode, body: ReactNode) => ReactNode }) {
  // エディタに入れたファイルの中身（null はファイルが見つからないとして出している）。開いたときは Document の詳細のとおりにし、
  // その後ファイルが無くなったことは、未保存の変更が無いときにだけエディタが取り込む（書いている途中の入力を失わせない）
  const [opened, setOpened] = useState<SavedContent | null>(() =>
    doc.content === null || doc.mtime === null ? null : { content: doc.content, mtime: doc.mtime },
  );
  // ファイルがまた見つかったら、その中身でエディタを作る
  if (opened === null && doc.content !== null && doc.mtime !== null) setOpened({ content: doc.content, mtime: doc.mtime });
  if (opened === null) {
    return layout(
      <h1 className={s.title}>{doc.title}</h1>,
      <div className={s.missing} role="status">
        <Icon name="circle-alert" />
        ファイルが見つかりません
      </div>,
    );
  }
  return <EditableBody doc={doc} opened={opened} layout={layout} onMissing={() => setOpened(null)} />;
}

// タイトルと本文を常に編集でき、自動・blur・Cmd/Ctrl+S で1つのファイルの中身として保存する（NOD-225）。
// 原文は開いたとき・「読み直す」・未保存の変更が無いときの外の変更の取り込みでだけ入れる
function EditableBody({
  doc,
  opened,
  layout,
  onMissing,
}: {
  doc: DocumentDetail;
  opened: SavedContent;
  layout: (title: ReactNode, body: ReactNode) => ReactNode;
  onMissing: () => void;
}) {
  const id = doc.id;
  const queryClient = useQueryClient();
  const save = useSaveDocumentContent(id);
  const editor = useRef<DocumentEditorHandle | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [file] = useState(() => ({ ...splitLeadingTitle(opened.content), eol: lineEnding(opened.content) }));
  // 最後に保存が確定したファイルの頭（先頭のタイトルの行と前後の空行）と本文の原文と、ファイルの改行コード。
  // 空のタイトルの間はこの見出しのまま保存し、エディタの原文（改行を \n にそろえたもの）の改行コードはこの本文に合わせて戻す
  const saved = useRef({ head: file.head, body: file.body, eol: file.eol });
  const reading = useRef(saved.current); // 送信中の中身の頭と本文。保存が確定したら saved にする
  const titleField = useRef<HTMLSpanElement | null>(null);
  const titleComposing = useRef(false);
  // ファイルの見出しの文字（null は見出しが無く、タイトルを表示だけにする）。version は読み直しでタイトルの入力を作り直すため
  const [heading, setHeading] = useState({ title: file.title, version: 0 });
  const [saver] = useState(
    () =>
      new DocumentSaver({
        base: opened,
        read: () => {
          const view = editor.current?.view;
          if (!view) return null;
          const { head, body, eol } = saved.current;
          reading.current = {
            head: retitle(head, titleField.current?.textContent ?? ""),
            body: restoreLineEndings(body, view.state.doc.toString(), eol),
            eol,
          };
          return joinLeadingTitle(reading.current.head, reading.current.body, eol);
        },
        composing: () => (editor.current?.view.composing ?? false) || titleComposing.current,
        send: async (body, keepalive) => {
          const sent = reading.current;
          const result = await save(body, keepalive);
          saved.current = sent;
          return result;
        },
        report: setFailure,
      }),
  );
  useEffect(() => () => saver.dispose(), [saver]);

  // 未保存の変更があるか。保存の流れの状態（未保存・送信中・失敗のあと・アップロード中・変換中）に加えて、タイトルを空にして
  // 打ち直している途中（保存する中身では最後に保存したタイトルのまま）も含める
  const unsaved = () => saver.pending() || (titleField.current !== null && (titleField.current.textContent ?? "").trim() === "");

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

  // ファイルの中身を本文とタイトルに入れ、比較元にする（Undo の履歴に入れない）。「読み直す」と、未保存の変更が無いときの外の変更の
  // 取り込みで共有する。force は入力を破棄して入れ直す（読み直す）。force でなければ、本文やタイトルが同じならそのままにし
  // （カーソルを動かさない）、変更日時だけを進める
  function adopt(d: DocumentDetail, force: boolean) {
    if (d.content === null || d.mtime === null) {
      onMissing();
      return;
    }
    const handle = editor.current;
    if (!handle) return;
    if (!force && d.content === saver.saved.content && d.mtime === saver.saved.mtime) return;
    const next = splitLeadingTitle(d.content);
    if (force || !handle.view.state.toText(next.body).eq(handle.view.state.doc)) handle.replace(next.body);
    const title = splitLeadingTitle(saved.current.head).title;
    saved.current = { head: next.head, body: next.body, eol: lineEnding(d.content) };
    if (force || next.title !== title) setHeading((h) => ({ title: next.title, version: h.version + 1 }));
    saver.replaced({ content: d.content, mtime: d.mtime });
  }

  // 外の変更を取り込む。未保存の変更があれば取り込まず、比較元の mtime も変えない（その後の保存は 409 になる）
  function sync(d: DocumentDetail) {
    if (!unsaved()) adopt(d, false);
  }

  // ページを開いたとき（前に開いたときの古い中身から始めても、取り直した最新が届いたとき）と、Document の詳細が取り直されたとき
  useEffect(() => sync(doc), [doc]);

  // ウィンドウに戻ったときに読み直す（ファイルの変更は監視しない）。未保存の変更があれば取りに行かない
  useEffect(() => {
    const onFocus = async () => {
      if (unsaved()) return;
      const since = saver.saved;
      let d: DocumentDetail;
      try {
        d = await apiFetch<DocumentDetail>(`/documents/${id}`);
      } catch {
        return; // 読み直せなければ今の中身のまま。保存できないことは保存のときに出す
      }
      // 取得中に保存が確定していたら、届いた中身はそれより古いかもしれないので取り込まない
      if (saver.saved !== since) return;
      await storeDocument(queryClient, d);
      sync(d);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  });

  // アプリの中でページを移るとき（リンク・ブラウザの戻るなど）は、未保存の変更を待ち時間を待たずに保存し、確定してから移る。
  // アップロード中は終わるのを待ってから保存する。保存に失敗したら（409 を含む）、入力とエラーを出したまま留まる
  const [leave] = useState(() => async () => !(await saver.settle()));
  useBlocker({ shouldBlockFn: leave, enableBeforeUnload: false });

  // 再読み込みやタブ・ウィンドウを閉じるとき: 未保存の入力をすぐ送り（ページが消えても送信を続ける）、最新の入力の保存が終わって
  // いない間とアップロード中は、離れてよいかを確かめる（ブラウザが対応していれば）。留まったら、送った保存の結果をいつもどおり受ける。
  // アップロード中は仮の文字列を書かないので送らない。離れたあとの保存の完了は保証しない
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      void saver.flush("unload");
      if (!unsaved()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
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
    await storeDocument(queryClient, d);
    adopt(d, true);
    editor.current?.view.focus();
  }

  // 見出しの無いファイルではタイトルは表示だけ（行を足さない）。見出しがあれば、ファイルの見出しの文字を編集できるように出す
  const titleNode =
    heading.title === null ? (
      <h1 className={s.title}>{doc.title}</h1>
    ) : (
      <EditableTitle
        key={heading.version}
        initial={heading.title}
        field={titleField}
        composing={titleComposing}
        saver={saver}
        savedTitle={() => splitLeadingTitle(saved.current.head).title ?? ""}
      />
    );

  return layout(
    titleNode,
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
      <DocumentEditor initialContent={file.body} extensions={extensions} handleRef={editor} />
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
    </div>,
  );
}

// ページ上部のタイトル。h1 の文字をその場で編集し（フォームに切り替えない）、本文と同じ saver で保存する。
// 改行は入れさせず、Enter で編集を終える。文字は作ったときにだけ入れ、保存の応答で Document のタイトルが変わっても
// 入力中の値を置き換えない。空（空白だけ）のまま編集を終えたら、最後に保存したタイトルに戻す
function EditableTitle({
  initial,
  field,
  composing,
  saver,
  savedTitle,
}: {
  initial: string;
  field: React.RefObject<HTMLSpanElement | null>;
  composing: React.RefObject<boolean>;
  saver: DocumentSaver;
  savedTitle: () => string;
}) {
  useLayoutEffect(() => {
    if (field.current) field.current.textContent = initial;
  }, [field, initial]);

  return (
    <h1 className={s.title}>
      <span
        ref={field}
        className={s.titleField}
        role="textbox"
        aria-label="タイトル"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck={false}
        onInput={() => saver.changed()}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={(e) => {
          // 日本語の変換中の Enter・Esc などは変換の操作。編集の終わりや保存に使わない
          if (e.nativeEvent.isComposing || composing.current) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault(); // ブラウザの保存の画面を出さない
            void saver.flush("explicit");
          }
        }}
        onPaste={(e) => {
          // 改行を含む文字は1行にして入れる（タイトルの行を分けない）
          const text = e.clipboardData.getData("text/plain");
          if (!/[\r\n]/.test(text)) return;
          e.preventDefault();
          document.execCommand("insertText", false, text.replace(/[\r\n]+/g, " "));
        }}
        onBlur={(e) => {
          if ((e.currentTarget.textContent ?? "").trim() === "") e.currentTarget.textContent = savedTitle();
          void saver.flush("blur");
        }}
      />
    </h1>
  );
}
