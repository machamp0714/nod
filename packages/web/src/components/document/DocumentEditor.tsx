import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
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

// 原文の行のまま改行して見せ、画面の幅に収まらない行だけ折り返す。Tab は字下げに使わず、フォーカスの移動に残す
function baseExtensions(): Extension {
  return [
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage }),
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
