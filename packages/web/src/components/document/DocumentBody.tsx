import { invertedEffects, isolateHistory, redo, undo, undoDepth } from "@codemirror/commands";
import {
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  type StateCommand,
  type Text,
  Transaction,
} from "@codemirror/state";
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
// Cmd+S（Ctrl+S）
const isSaveKey = (e: { metaKey: boolean; ctrlKey: boolean; key: string }) => (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s";

// 進行中の画像のアップロード。仮の文字列（placeholder）と、仮の文字列とそのために足した区切りの改行（unit。失敗したら
// まとめて消す）と、入れたときの Undo の履歴の深さ（depth。その後に履歴に入る編集が無い間は、Cmd+Z で画像を入れたことを取り消す）
interface PendingUpload {
  placeholder: string;
  unit: string;
  depth: number;
}

// 本文に戻った、アップロードが終わったか取り消した仮の文字列の位置と、置き換え先。inserted は、仮の文字列がまるごと1つの変更で
// 入ったか（崩した仮の文字列が元どおりになったのではないか）
interface ReturnedUpload {
  from: number;
  to: number;
  insert: string;
  inserted: boolean;
}

// 本文の先頭の # 見出しの行を上部のタイトルに移したこと。値は移したときのファイルの頭（見出しの行と前後の空行）と本文と見出しの文字
interface TitleMove {
  head: string;
  body: string;
  title: string;
}
const titleMoved = StateEffect.define<TitleMove>();
// 見出しを移したことを Undo で戻し、見出しの行を本文に戻したこと
const titleReturned = StateEffect.define<TitleMove>();
// 見出しを移したことと戻したことを Undo の履歴に載せる（Undo で本文に戻し、Redo でまた移す）
const titleHistory = invertedEffects.of((tr) =>
  tr.effects.flatMap((e) => (e.is(titleMoved) ? [titleReturned.of(e.value)] : e.is(titleReturned) ? [titleMoved.of(e.value)] : [])),
);

// 「読み直す」の取得中の本文。キー入力・貼り付け・ドロップ・Undo・Redo・チェックボックスの切り替えなど、利用者の操作による変更を
// 受け付けない（アップロードの結果を入れるなど、利用者の操作でない変更は受け付ける）
const lockedInput = [EditorState.readOnly.of(true), EditorState.changeFilter.of((tr) => tr.annotation(Transaction.userEvent) === undefined)];

// Undo・Redo の次の1歩（反映する前の変更）。無ければ null
function historyStep(state: EditorState, command: StateCommand): Transaction | null {
  const steps: Transaction[] = [];
  command({ state, dispatch: (tr) => steps.push(tr) });
  return steps[0] ?? null;
}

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
          const split = saved.current;
          const result = await save(body, keepalive);
          // 送信中に見出しを上部のタイトルに移したか本文に戻したなら、頭と本文の分け方はそれに従う（送ったときの分け方に戻さない）
          if (saved.current === split) saved.current = sent;
          return result;
        },
        confirmed: () => {
          titled.current = saved.current.head === "" && splitLeadingTitle(saver.saved.content).title !== null;
          moveTitleFromBody();
        },
        report: setFailure,
      }),
  );
  useEffect(() => () => saver.dispose(), [saver]);

  // 未保存の変更があるか。保存の流れの状態（未保存・送信中・失敗のあと・アップロード中・変換中）に加えて、タイトルを空にして
  // 打ち直している途中（保存する中身では最後に保存したタイトルのまま）も含める
  const unsaved = () => saver.pending() || (titleField.current !== null && (titleField.current.textContent ?? "").trim() === "");

  // 見出しの無かったファイルに、本文の先頭を # 見出しにして保存したことで見出しができた（上部のタイトルに移すのを待っている）
  const titled = useRef(false);

  // 本文の先頭に書いて保存した # 見出しの行を、上部のタイトルに移す（本文に重ねて出さず、タイトルで編集できるようにする）。
  // 未保存の変更があるとき（保存した中身と違う）と、カーソルや選択範囲がその見出しの行（後ろの空行を含み、見出しの後に改行が無ければ
  // 行の終わりも含む）に掛かっているとき（入力の途中で行を動かさず、入力先や選択範囲を変えない）は待つ。
  // 移したことは Undo の履歴に入れる（Undo で見出しの行を本文に戻し、その前の編集の履歴を壊さない）
  function moveTitleFromBody() {
    const view = editor.current?.view;
    if (!titled.current || !view || unsaved()) return;
    const { head, body, title } = splitLeadingTitle(saver.saved.content);
    if (title === null) return;
    const end = view.state.toText(head).length;
    const reach = /[\r\n]$/.test(head) ? end : end + 1;
    if (view.hasFocus && view.state.selection.ranges.some((r) => r.from < reach)) return;
    // 見出しの行（と後ろの空行）だけをエディタから除く。残りの入力・カーソルはそのまま
    view.dispatch({ changes: { from: 0, to: end }, effects: titleMoved.of({ head, body, title }), annotations: isolateHistory.of("full") });
  }

  // 見出しを上部のタイトルに移したこと（Redo を含む）と、Undo で本文に戻したことを、ファイルの頭と本文の分け方と上部のタイトルに
  // 反映する（ファイルの中身は変えない）
  function applyTitleEffects(tr: Transaction) {
    for (const effect of tr.effects) {
      if (effect.is(titleMoved)) {
        const { head, body, title } = effect.value;
        saved.current = { head, body, eol: saved.current.eol };
        titled.current = false;
        setHeading((h) => ({ title, version: h.version + 1 }));
      } else if (effect.is(titleReturned)) {
        const { head, body, eol } = saved.current;
        saved.current = { head: "", body: joinLeadingTitle(head, body, eol), eol };
        titled.current = true;
        setHeading((h) => ({ title: null, version: h.version + 1 }));
      }
    }
  }

  const uploads = useRef<PendingUpload[]>([]);
  // アップロードが終わったか取り消した仮の文字列と、その置き換え先（画像の参照。失敗と取り消しは空）。
  // 仮の文字列が Undo などで本文に戻っても、置き換え先にする（仮の文字列をファイルに書かない）
  const settledUploads = useRef(new Map<string, string>());

  // 本文に戻った、アップロードが終わったか取り消した仮の文字列と、その置き換え先。changes の変更の範囲の周り（仮の文字列の長さの分）
  // だけを、変更の後の本文 doc で調べる（一部を消した仮の文字列が Undo で元どおりになったときも見つける）
  function returnedUploads(changes: ChangeSet, doc: Text): ReturnedUpload[] {
    const settled = settledUploads.current;
    if (changes.empty || settled.size === 0) return [];
    const found = new Map<number, ReturnedUpload>();
    changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      for (const [placeholder, insert] of settled) {
        const start = Math.max(0, fromB - placeholder.length);
        const near = doc.sliceString(start, Math.min(doc.length, toB + placeholder.length));
        for (let at = near.indexOf(placeholder); at >= 0; at = near.indexOf(placeholder, at + placeholder.length)) {
          const from = start + at;
          const to = from + placeholder.length;
          const inserted = (fromB <= from && to <= toB) || (found.get(from)?.inserted ?? false);
          found.set(from, { from, to, insert, inserted });
        }
      }
    });
    return [...found.values()];
  }

  // 仮の文字列を消す。そのために足した区切りの改行がまだ隣にあれば一緒に消す。位置ではなく文字列で探す（アップロードの間に
  // 入力が続いて位置がずれても壊れない）。仮の文字列は Undo の履歴に入れない
  function removePlaceholder(view: EditorView, upload: PendingUpload) {
    const doc = view.state.sliceDoc();
    const unit = doc.indexOf(upload.unit);
    const from = unit >= 0 ? unit : doc.indexOf(upload.placeholder);
    if (from < 0) return; // アップロードの間に消された
    const to = from + (unit >= 0 ? upload.unit : upload.placeholder).length;
    view.dispatch({ changes: { from, to }, annotations: Transaction.addToHistory.of(false) });
  }

  // 仮の文字列を画像の参照にする。仮の文字列を消し（履歴に入れない）、同じ位置に画像の参照を入れる（1回の編集として履歴に入れ、
  // Cmd+Z で画像を入れたことだけを戻せるようにする）。仮の文字列の後ろにあったカーソルは画像の参照の後ろに置く
  function placeImage(view: EditorView, placeholder: string, image: string) {
    const from = view.state.sliceDoc().indexOf(placeholder);
    if (from < 0) return; // アップロードの間に消された
    const to = from + placeholder.length;
    const map = (pos: number) => (pos <= from ? pos : pos >= to ? pos - placeholder.length + image.length : from + image.length);
    const { ranges, mainIndex } = view.state.selection;
    const selection = EditorSelection.create(
      ranges.map((r) => EditorSelection.range(map(r.anchor), map(r.head))),
      mainIndex,
    );
    view.dispatch({ changes: { from, to }, annotations: Transaction.addToHistory.of(false) });
    view.dispatch({ changes: { from, insert: image }, selection, annotations: isolateHistory.of("full") });
  }

  // 画像を順に1つずつ送り、仮の文字列を ![](images/x.png) にする。失敗したらその画像のために足したものだけを消す。
  // Cmd+Z で取り消した画像は、送り終わっても入れない
  async function uploadImages(files: File[], pasted: boolean, added: PendingUpload[]) {
    saver.beginUpload();
    try {
      for (const [i, file] of files.entries()) {
        const upload = added[i] as PendingUpload;
        let image = "";
        try {
          image = imageMarkdown((await uploadDocumentAsset(id, file, pasted)).path);
        } catch (e) {
          setUploadError(`画像を保存できませんでした：${errorMessage(e)}`);
        }
        uploads.current = uploads.current.filter((u) => u !== upload);
        const view = editor.current?.view;
        if (!view || settledUploads.current.has(upload.placeholder)) continue; // ページを離れていたか、取り消した
        settledUploads.current.set(upload.placeholder, image);
        if (image) placeImage(view, upload.placeholder, image);
        else removePlaceholder(view, upload);
      }
    } finally {
      saver.endUpload();
    }
  }

  // 本文にフォーカスがあればカーソル位置に、無ければ本文の末尾に1行ずつ仮の文字列を入れる。末尾では、改行で終わる本文なら
  // 各行の後ろに、終わらない本文なら各行の前に改行を足す。仮の文字列は Undo の履歴に入れない（アップロードが終わったときに、
  // 画像の参照を入れたことを履歴に入れる）。「読み直す」の取得中は入れない
  function addImages(files: File[], pasted: boolean) {
    const view = editor.current?.view;
    if (!view || view.state.readOnly) return;
    const placeholders = files.map(() => uploadPlaceholder());
    const end = view.state.doc.length;
    const ended = end === 0 || view.state.sliceDoc(end - 1, end) === "\n";
    const units = view.hasFocus
      ? placeholders.map((p, i) => (i === 0 ? p : `\n${p}`))
      : placeholders.map((p) => (ended ? `${p}\n` : `\n${p}`));
    const text = units.join("");
    const at = view.hasFocus ? view.state.selection.main.from : end;
    view.dispatch({
      changes: { from: at, insert: text },
      selection: view.hasFocus ? { anchor: at + text.length } : undefined,
      annotations: [Transaction.addToHistory.of(false), isolateHistory.of("full")],
    });
    const depth = undoDepth(view.state);
    const added = placeholders.map((placeholder, i) => ({ placeholder, unit: units[i] as string, depth }));
    uploads.current.push(...added);
    setUploadError(null);
    void uploadImages(files, pasted, added);
  }

  // Cmd+Z（Undo）。アップロード中の画像を入れたあとに履歴に入る編集が無ければ、最後に入れた画像の仮の文字列を消して、
  // 画像を入れたことを取り消す（アップロードが終わっても入れない）。取り消すものが無ければ false（いつもの Undo）
  function undoUpload(view: EditorView): boolean {
    const depth = undoDepth(view.state);
    const doc = view.state.sliceDoc();
    for (let i = uploads.current.length - 1; i >= 0; i--) {
      const upload = uploads.current[i] as PendingUpload;
      if (upload.depth !== depth || !doc.includes(upload.placeholder)) continue;
      settledUploads.current.set(upload.placeholder, "");
      removePlaceholder(view, upload);
      return true;
    }
    return false;
  }

  // Undo・Redo の1歩を反映する。Undo・Redo は transactionFilter を通らないので、戻ったアップロード済みの仮の文字列はこの後で
  // 置き換え先にする（Undo の履歴には入れない）。仮の文字列がまるごとこの1歩で戻ったなら、反対の1歩（Undo の後の Redo、Redo の後の
  // Undo）を、置き換え先も一緒に出し入れする変更に書き直す（置き換え先だけが本文に残らないように）
  function applyHistoryStep(view: EditorView, step: Transaction) {
    view.dispatch(step);
    const handle = editor.current;
    const returned = returnedUploads(step.changes, step.newDoc);
    if (!handle || returned.length === 0) return;
    const side = step.isUserEvent("undo") ? "undone" : "done";
    const opposite = returned.every((r) => r.inserted) ? handle.history()[side] : [];
    const settle = ChangeSet.of(returned, step.newDoc.length);
    view.dispatch({ changes: settle, annotations: Transaction.addToHistory.of(false) });
    const top = opposite[opposite.length - 1];
    if (!top) return;
    // 反対の1歩は、置き換えたあとの本文から、この1歩の前の本文に戻す
    const changes = settle.invert(step.newDoc).compose(step.changes.invert(step.startState.doc));
    const branch = [...opposite.slice(0, -1), { ...top, json: { ...top.json, changes: changes.toJSON() } }];
    const history = handle.history();
    handle.setHistory(side === "undone" ? { done: history.done, undone: branch } : { done: branch, undone: history.undone });
  }

  // Cmd+Z（Undo）。アップロード中の画像を入れたことを先に取り消す。見出しを上部のタイトルに移したことを戻したら、続けて見出しに
  // した編集も戻す（利用者からは1回の Undo で見出しにする前に戻る）。移したあとにタイトルを直していたら、移す前には戻さない
  // （本文に戻す見出しの行が、今のタイトルと違う）
  function undoBody(view: EditorView): boolean {
    if (view.state.readOnly) return false;
    if (undoUpload(view)) return true;
    const step = historyStep(view.state, undo);
    if (!step) return false;
    const returned = step.effects.find((e) => e.is(titleReturned))?.value;
    if (returned && retitle(saved.current.head, titleField.current?.textContent ?? "") !== returned.head) return true;
    applyHistoryStep(view, step);
    const earlier = returned && historyStep(view.state, undo);
    if (earlier) applyHistoryStep(view, earlier);
    return true;
  }

  // Cmd+Shift+Z（Redo）。見出しにした編集をやり直したら、続けて見出しを上部のタイトルに移したこともやり直す（Undo の逆順）
  function redoBody(view: EditorView): boolean {
    if (view.state.readOnly) return false;
    const step = historyStep(view.state, redo);
    if (!step) return false;
    applyHistoryStep(view, step);
    const moved = historyStep(view.state, redo);
    if (moved?.effects.some((e) => e.is(titleMoved))) applyHistoryStep(view, moved);
    return true;
  }

  // 「読み直す」の取得中は本文に入力を受け付けない。置き換えた本文は受け付ける状態から始まる
  const [inputLock] = useState(() => new Compartment());
  const [extensions] = useState(() => [
    livePreview(id),
    inputLock.of([]),
    titleHistory,
    Prec.highest(
      EditorView.domEventHandlers({
        // 日本語の変換中の Enter・Esc などは変換の操作。改行や保存など本文の操作に使わない
        keydown: (e, view) => e.isComposing || view.composing,
        // 画像の貼り付け・ドロップは document と本文の枠で受ける。ここでは CodeMirror の既定の扱い（文字として入れる）を止める
        paste: (e) => imagesOf(e.clipboardData).length > 0,
        drop: (e) => carriesFiles(e.dataTransfer),
        // 編集のメニューなどからの Undo・Redo も、Cmd+Z・Cmd+Shift+Z と同じに扱う
        beforeinput: (e, view) => {
          const command = e.inputType === "historyUndo" ? undoBody : e.inputType === "historyRedo" ? redoBody : null;
          if (!command) return false;
          e.preventDefault();
          command(view);
          return true;
        },
      }),
    ),
    Prec.high(
      keymap.of([
        { key: "Mod-z", preventDefault: true, run: undoBody },
        { key: "Mod-y", mac: "Mod-Shift-z", preventDefault: true, run: redoBody },
        { linux: "Ctrl-Shift-z", preventDefault: true, run: redoBody },
        {
          key: "Mod-s",
          preventDefault: true, // ブラウザの保存の画面を出さない
          run: () => {
            void saver.flush("explicit");
            return true;
          },
        },
      ]),
    ),
    // アップロードが終わったか取り消した仮の文字列が本文に戻ったら（貼り付けや、崩した仮の文字列を打ち直したときなど）、
    // 同じ編集の中で置き換え先にする
    EditorState.transactionFilter.of((tr) => {
      const returned = returnedUploads(tr.changes, tr.newDoc);
      return returned.length === 0 ? tr : [tr, { changes: returned, sequential: true }];
    }),
    EditorView.updateListener.of((u) => {
      for (const tr of u.transactions) applyTitleEffects(tr);
      if (u.docChanged) saver.changed();
      if (u.focusChanged && !u.view.hasFocus) void saver.flush("blur").then(moveTitleFromBody);
      // カーソルが本文の先頭の見出しの行から出たら、その見出しを上部のタイトルに移す（更新の途中では本文を変えられない）
      else if (u.selectionSet && titled.current) queueMicrotask(moveTitleFromBody);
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
    load({ content: d.content, mtime: d.mtime }, force);
  }

  function load(base: SavedContent, force: boolean) {
    const handle = editor.current;
    if (!handle) return;
    // 最後に保存した中身（自分の保存の応答を含む）と同じなら、エディタは今のまま（タイトルの行と本文を分け直さない。
    // 入力・カーソル・Undo の履歴を保つ）にし、変更日時だけを進める。見出しをタイトルに移すのは moveTitleFromBody が受け持つ
    if (!force && base.content === saver.saved.content) {
      if (base.mtime !== saver.saved.mtime) saver.replaced(base);
      return;
    }
    const next = splitLeadingTitle(base.content);
    const { view } = handle;
    if (force || !view.state.toText(next.body).eq(view.state.doc)) handle.replace(next.body);
    const title = splitLeadingTitle(saved.current.head).title;
    saved.current = { head: next.head, body: next.body, eol: lineEnding(base.content) };
    titled.current = false;
    if (force || next.title !== title) setHeading((h) => ({ title: next.title, version: h.version + 1 }));
    saver.replaced(base);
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

  // 「読み直す」の取得中か。この間はタイトルにも入力を受け付けない
  const [locked, setLocked] = useState(false);
  function lockInput(lock: boolean) {
    setLocked(lock);
    editor.current?.view.dispatch({ effects: inputLock.reconfigure(lock ? lockedInput : []) });
  }

  // 読み直す: 入力を破棄し、ファイルの最新の内容と mtime を比較元にする。置き換える前の入力には Cmd+Z で戻れない。
  // 破棄する入力は送らず、送信中の保存があればその応答を受けてから読む（読み直した内容を後から届いた応答で上書きしない）。
  // 押してから置き換えるまでは本文とタイトルに入力を受け付けない（受け付けた入力を置き換えで失わない）。読み直せなければ、
  // 破棄しようとした入力を残して、また入力を受け付ける
  async function reload() {
    const sent = saver.discard();
    lockInput(true);
    // タイトルの入力から本文に移っても、破棄する入力は保存しない
    editor.current?.view.focus();
    await sent;
    let d: DocumentDetail;
    try {
      d = await apiFetch<DocumentDetail>(`/documents/${id}`);
    } catch (e) {
      lockInput(false);
      saver.keep();
      setFailure(`読み直せませんでした：${errorMessage(e)}`);
      return;
    }
    await storeDocument(queryClient, d);
    adopt(d, true);
    lockInput(false);
  }

  // 見出しの無いファイルではタイトルは表示だけ（行を足さない）。見出しがあれば、ファイルの見出しの文字を編集できるように出す
  const titleNode =
    heading.title === null ? (
      <h1 className={s.title}>{doc.title}</h1>
    ) : (
      <EditableTitle
        key={heading.version}
        initial={heading.title}
        locked={locked}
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
      // 日本語の変換中のキーは CodeMirror が扱わない（保存もしない）。変換中の Cmd/Ctrl+S でも、ブラウザの保存の画面は出さない
      onKeyDown={(e) => {
        if (isSaveKey(e) && (e.nativeEvent.isComposing || editor.current?.view.composing)) e.preventDefault();
      }}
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
          {/* 失敗（409 を含む）の後は入力を残し、読み直す手段を出す。押しても本文・タイトルからフォーカスを外さない
              （外したときの blur で、破棄する入力を保存しない） */}
          <Button title="編集中の内容は破棄されます" onMouseDown={(e) => e.preventDefault()} onClick={() => void reload()}>
            読み直す
          </Button>
        </div>
      )}
    </div>,
  );
}

// ページ上部のタイトル。h1 の文字をその場で編集し（フォームに切り替えない）、本文と同じ saver で保存する。
// 改行は入れさせず、Enter で編集を終える。文字は作ったときにだけ入れ、保存の応答で Document のタイトルが変わっても
// 入力中の値を置き換えない。空（空白だけ）のまま編集を終えたら、最後に保存したタイトルに戻す。locked の間（「読み直す」の取得中）は
// 入力を受け付けない
function EditableTitle({
  initial,
  locked,
  field,
  composing,
  saver,
  savedTitle,
}: {
  initial: string;
  locked: boolean;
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
        aria-readonly={locked || undefined}
        contentEditable={locked ? "false" : "plaintext-only"}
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
          // 日本語の変換中の Enter・Esc などは変換の操作。編集の終わりや保存に使わない。
          // Cmd/Ctrl+S は変換中の文字を保存しないが、ブラウザの保存の画面も出さない
          if (e.nativeEvent.isComposing || composing.current) {
            if (isSaveKey(e)) e.preventDefault();
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (isSaveKey(e)) {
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
