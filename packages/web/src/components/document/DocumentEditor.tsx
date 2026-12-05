import { defaultKeymap, history, historyField, historyKeymap } from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkup, markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { type ChangeSpec, EditorSelection, EditorState, type Extension, Prec, type StateEffect, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useEffect, useRef } from "react";

// Undo の履歴の1つの出来事。json は @codemirror/commands の履歴の JSON の形（changes・mapped・startSelection・selectionsAfter）、
// effects はその出来事を戻す・やり直すときに一緒に流す効果（JSON には入らない）
export interface HistoryEvent {
  json: { changes?: unknown; [key: string]: unknown };
  effects: readonly StateEffect<unknown>[];
}

// Undo の履歴。done は Undo で戻すもの、undone は Redo でやり直すもの（どちらも最後が次に使うもの）
export type HistoryBranches = Record<"done" | "undone", HistoryEvent[]>;

// @codemirror/commands の履歴の値のうち、各出来事の効果（内部の形。JSON の done・undone と同じ並び）。
// 履歴の JSON から作り直すと効果が落ちるので、作り直した出来事に移すために使う
type HistoryValue = Record<"done" | "undone", { effects: readonly StateEffect<unknown>[] }[]>;

// 本文のエディタを外から操作する手段。replace は読み直しなどで本文を丸ごと置き換え、Undo の履歴も捨てる
// （置き換える前の入力に Cmd+Z で戻れないようにする）。history と setHistory は Undo の履歴を読み、書き換えたもので入れ直す
// （本文・カーソルはそのまま）
export interface DocumentEditorHandle {
  view: EditorView;
  replace(content: string): void;
  history(): HistoryBranches;
  setHistory(branches: HistoryBranches): void;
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
    // 状態を作り直す。作り直した状態はフォーカスが無いものとして始まるので、フォーカスがあるまま作り直したら、フォーカスを得たことを
    // 流し直す（フォーカスの有無で原文を見せるかを決める描画が、フォーカスとずれないように）
    const reset = (state: EditorState) => {
      view.setState(state);
      if (!view.hasFocus) return;
      const effects = view.state.facet(EditorView.focusChangeEffect).flatMap((effect) => effect(view.state, true) ?? []);
      if (effects.length > 0) view.dispatch({ effects });
    };
    handleRef.current = {
      view,
      replace(content) {
        // エディタは改行を \n にそろえて持つので、カーソルは原文（CRLF を含みうる）ではなくそろえた後の長さに収める
        const doc = view.state.toText(content);
        const head = Math.min(view.state.selection.main.head, doc.length);
        reset(EditorState.create({ doc, extensions: all, selection: EditorSelection.cursor(head) }));
      },
      history() {
        const { history: json } = view.state.toJSON({ history: historyField }) as { history: Record<"done" | "undone", HistoryEvent["json"][]> };
        const value = view.state.field(historyField) as HistoryValue;
        return {
          done: value.done.map(({ effects }, i) => ({ json: json.done[i] as HistoryEvent["json"], effects })),
          undone: value.undone.map(({ effects }, i) => ({ json: json.undone[i] as HistoryEvent["json"], effects })),
        };
      },
      setHistory(branches) {
        const history = { done: branches.done.map((e) => e.json), undone: branches.undone.map((e) => e.json) };
        const state = EditorState.fromJSON({ ...view.state.toJSON(), history }, { extensions: all }, { history: historyField });
        const value = state.field(historyField) as HistoryValue;
        for (const side of ["done", "undone"] as const) {
          value[side].forEach((event, i) => {
            event.effects = (branches[side][i] as HistoryEvent).effects;
          });
        }
        reset(state);
      },
    };
    return () => {
      handleRef.current = null;
      view.destroy();
    };
  }, [handleRef]);

  return <div ref={parent} />;
}
