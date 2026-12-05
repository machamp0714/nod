import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkup, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { type ChangeSpec, EditorSelection, EditorState, type Extension, Prec, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useEffect, useRef } from "react";

// 本文のエディタを外から操作する手段。replace は読み直しなどで本文を丸ごと置き換え、Undo の履歴も捨てる
// （置き換える前の入力に Cmd+Z で戻れないようにする）
export interface DocumentEditorHandle {
  view: EditorView;
  replace(content: string): void;
}

// フォーカスしても枠・背景・書体・余白・位置を変えない。書体・大きさ・行の高さ・色は Markdown の表示
// （components/markdown/markdown.module.css の .markdown）に合わせる
const theme = EditorView.theme({
  "&": { color: "var(--ink)", fontSize: "14px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-sans)", lineHeight: "1.7" },
  ".cm-content": { padding: "0", caretColor: "var(--ink)" },
  ".cm-line": { padding: "0" },
});

// Enter でリスト・引用の記号を続ける（lang-markdown の Enter と同じ）。ただし、後ろの番号付きの項目の番号を振り直す変更は除き、
// カーソルの行とその前の行だけを変える（編集していない行を書き換えない）
function continueMarkup(view: EditorView): boolean {
  const { state } = view;
  const continued: Transaction[] = [];
  if (!insertNewlineContinueMarkup({ state, dispatch: (tr) => continued.push(tr) })) return false;
  const [tr] = continued;
  if (!tr) return false;
  const near = state.selection.ranges.map((r) => ({ from: state.doc.lineAt(Math.max(0, state.doc.lineAt(r.from).from - 1)).from, to: state.doc.lineAt(r.to).to }));
  const kept: ChangeSpec[] = [];
  const dropped: ChangeSpec[] = [];
  tr.changes.iterChanges((from, to, _fromB, _toB, insert) => {
    (near.some((l) => l.from <= from && to <= l.to) ? kept : dropped).push({ from, to, insert });
  });
  if (dropped.length === 0) {
    view.dispatch(tr);
    return true;
  }
  const changes = state.changes(kept);
  // 除いた変更の分だけ、カーソルを戻す
  const rest = state.changes(dropped).map(changes);
  const selection = tr.newSelection.map(rest.invert(changes.apply(state.doc)));
  view.dispatch({ changes, selection, scrollIntoView: true, userEvent: "input" });
  return true;
}

// 原文の行のまま改行して見せ、画面の幅に収まらない行だけ折り返す。Tab は字下げに使わず、フォーカスの移動に残す
function baseExtensions(): Extension {
  return [
    history(),
    Prec.high(
      keymap.of([
        { key: "Enter", run: continueMarkup },
        { key: "Backspace", run: deleteMarkupBackward },
      ]),
    ),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage, addKeymap: false }),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "本文" }),
    theme,
  ];
}

// Markdown の原文を常に編集できるエディタ。extensions で振る舞い（保存・貼り付け・描画など）を足す。
// 原文は initialContent で作ったときにだけ入れ、その後の props の変化では入れ直さない（置き換えは handle の replace）
export function DocumentEditor({
  initialContent,
  extensions,
  handleRef,
}: {
  initialContent: string;
  extensions: Extension;
  handleRef: React.RefObject<DocumentEditorHandle | null>;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const initial = useRef({ initialContent, extensions });

  useEffect(() => {
    const { initialContent: doc, extensions: extra } = initial.current;
    const all = [baseExtensions(), extra];
    const view = new EditorView({ parent: parent.current as HTMLDivElement, state: EditorState.create({ doc, extensions: all }) });
    handleRef.current = {
      view,
      replace(content) {
        // エディタは改行を \n にそろえて持つので、カーソルは原文（CRLF を含みうる）ではなくそろえた後の長さに収める
        const doc = view.state.toText(content);
        const head = Math.min(view.state.selection.main.head, doc.length);
        view.setState(EditorState.create({ doc, extensions: all, selection: EditorSelection.cursor(head) }));
        // setState で作り直した状態はフォーカスが無いものとして始まる。フォーカスがあるまま置き換えたら、フォーカスを得たことを
        // 流し直す（フォーカスの有無で原文を見せるかを決める描画が、フォーカスとずれないように）
        if (!view.hasFocus) return;
        const effects = view.state.facet(EditorView.focusChangeEffect).flatMap((effect) => effect(view.state, true) ?? []);
        if (effects.length > 0) view.dispatch({ effects });
      },
    };
    return () => {
      handleRef.current = null;
      view.destroy();
    };
  }, [handleRef]);

  return <div ref={parent} />;
}
