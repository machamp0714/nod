import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import type { Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { defaultUrlTransform } from "react-markdown";
import { documentAssetSrc } from "../../lib/document";
import { isUploadPlaceholder } from "../../lib/document-paste";
import { blockPreview } from "./block-preview";
import { autolinkHref, linkAttributes, linkDefinitions, linkTarget, openLinkOnModifiedClick } from "./link";

// ライブプレビュー（NOD-225）。カーソルの無い行は Markdown の記号を隠して描画した見た目で出し、
// カーソル（選択範囲を含む）のある行だけ記号を見せる。本文にフォーカスが無いときはすべての行を描画した見た目にする。
// 装飾は Decoration だけで行い、文書（保存する原文）は変えない。
// 行の高さや書体の大きさはカーソルの有無で変えない（見出しの大きさ・引用の行の装飾は常に付ける）。
// 段落の中の改行は原文の行のまま見せ、行をつないだり置き換えたりしない。
// 表とコードブロックは block-preview.ts が描画する（カーソルが入ったらブロックごと原文で見せる）

const hidden = Decoration.replace({});

// 描画した部品をクリックしたら、その位置にカーソルを置く（その行の記号を見せ、原文を直せるようにする）
abstract class PlacingWidget extends WidgetType {
  override ignoreEvent() {
    return false;
  }
}

class BulletWidget extends PlacingWidget {
  override eq() {
    return true;
  }
  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-md-bullet";
    bullet.textContent = "•";
    return bullet;
  }
}

// タスクのチェックボックス。押すとその項目の [ ] と [x] を切り替える（[X] も完了）。切り替えは文字の入力と同じく
// 本文への1回の編集で、Undo の履歴に入り、自動保存される。押してもカーソルは動かさず、チェックボックスを描画したまま
// 結果を見せる。本文にフォーカスが無ければ本文に移す（続く Cmd+Z で戻せるように）。
// at はこの部品の頭（箇条書きの記号）から、[ ] の中の文字までの距離。label は項目の文字（支援技術と e2e が項目で指すため）
class TaskWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly at: number,
    readonly label: string,
  ) {
    super();
  }
  override eq(other: TaskWidget) {
    return other.checked === this.checked && other.at === this.at && other.label === this.label;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-task";
    box.checked = this.checked;
    box.tabIndex = -1;
    box.setAttribute("aria-label", this.label);
    box.addEventListener("mousedown", (e) => e.preventDefault());
    // チェックの見た目は文書から描画し直すので、ブラウザには切り替えさせない
    box.addEventListener("click", (e) => {
      e.preventDefault();
      const from = view.posAtDOM(box) + this.at;
      view.focus();
      view.dispatch({
        changes: { from, to: from + 1, insert: this.checked ? " " : "x" },
        userEvent: "input.toggle",
        annotations: isolateHistory.of("full"),
      });
    });
    return box;
  }
}

class RuleWidget extends PlacingWidget {
  override eq() {
    return true;
  }
  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-md-hr";
    return rule;
  }
}

class ImageWidget extends PlacingWidget {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  override eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM() {
    const image = document.createElement("img");
    image.className = "cm-md-image";
    image.src = this.src;
    image.alt = this.alt;
    return image;
  }
}

// アップロード中の仮の文字列は、画像を読みに行かず（壊れた画像を出さず）代わりの文字（alt）を出す
class UploadingWidget extends PlacingWidget {
  constructor(readonly alt: string) {
    super();
  }
  override eq(other: UploadingWidget) {
    return other.alt === this.alt;
  }
  toDOM() {
    const label = document.createElement("span");
    label.className = "cm-md-uploading";
    label.textContent = this.alt;
    return label;
  }
}

const line = (className: string) => Decoration.line({ class: className });
const headingLines = [1, 2, 3, 4, 5, 6].map((level) => line(`cm-md-heading cm-md-h${level}`));
const quoteLine = line("cm-md-quote");
const mark = (className: string) => Decoration.mark({ class: className });
const strong = mark("cm-md-strong");
const em = mark("cm-md-em");
const strike = mark("cm-md-strike");
const code = mark("cm-md-code");
// リンクは開く先を持たせ、Cmd+クリック（Ctrl+クリック）で開けるようにする
const link = (href: string) => Decoration.mark({ class: "cm-md-link", attributes: linkAttributes(href) });
const comment = mark("cm-md-comment");

function build(view: EditorView, documentId: number): DecorationSet {
  const { state } = view;
  const { doc } = state;
  // 記号を見せる範囲: カーソル（選択範囲）の掛かる行。行をまたぐ要素は、その行のどれかにカーソルがあれば見せる
  const active = view.hasFocus ? state.selection.ranges.map((r) => ({ from: doc.lineAt(r.from).from, to: doc.lineAt(r.to).to })) : [];
  const shown = (from: number, to: number) => active.some((r) => from <= r.to && to >= r.from);
  const out: Range<Decoration>[] = [];
  // 行をまたぐ範囲は置き換えない（行の構成を変えない）
  const replace = (from: number, to: number, deco: Decoration = hidden) => {
    if (from < to && !state.sliceDoc(from, to).includes("\n")) out.push(deco.range(from, to));
  };
  // リンクの文字に開く先を持たせる。文字の無いリンク（[](参照先)）には付けない（空の範囲の装飾は作れない）
  const linkMark = (href: string, from: number, to: number) => {
    if (from < to) out.push(link(href).range(from, to));
  };
  const { from: top, to: bottom } = view.viewport;
  // from〜to の各行（画面に出ている範囲だけ）に行の装飾を付ける
  const eachLine = (from: number, to: number, deco: Decoration) => {
    const end = Math.min(to, bottom);
    for (let pos = Math.max(from, top); pos <= end; ) {
      const l = doc.lineAt(pos);
      out.push(deco.range(l.from));
      pos = l.to + 1;
    }
  };

  syntaxTree(state).iterate({
    from: top,
    to: bottom,
    enter: (n) => {
      const parent = n.node.parent;
      switch (n.name) {
        case "ATXHeading1":
        case "ATXHeading2":
        case "ATXHeading3":
        case "ATXHeading4":
        case "ATXHeading5":
        case "ATXHeading6":
          // 本文の見出しはページの見出しと重ならないよう1段下げた大きさにする（Markdown の表示と同じ）
          out.push((headingLines[Number(n.name.slice(-1)) - 1] as Decoration).range(doc.lineAt(n.from).from));
          break;
        case "SetextHeading1":
        case "SetextHeading2":
          // 下線（=== や ---）の行を除いた行が見出しの文字
          eachLine(n.from, doc.lineAt(n.to).from - 1, headingLines[Number(n.name.slice(-1)) - 1] as Decoration);
          break;
        case "HeaderMark": {
          if (!parent || shown(parent.from, parent.to)) break;
          if (parent.name.startsWith("Setext")) replace(n.from, n.to);
          // 行頭の # は後ろの空白ごと、閉じの # は前の空白ごと隠す
          else if (n.from === parent.from) replace(n.from, n.to + (/^[ \t]*/.exec(state.sliceDoc(n.to, parent.to))?.[0].length ?? 0));
          else replace(n.from - (/[ \t]*$/.exec(state.sliceDoc(parent.from, n.from))?.[0].length ?? 0), n.to);
          break;
        }
        case "StrongEmphasis":
          out.push(strong.range(n.from, n.to));
          break;
        case "Emphasis":
          out.push(em.range(n.from, n.to));
          break;
        case "Strikethrough":
          out.push(strike.range(n.from, n.to));
          break;
        case "InlineCode":
          out.push(code.range(n.from, n.to));
          break;
        case "EmphasisMark":
        case "StrikethroughMark":
        case "CodeMark":
          if (parent && !shown(parent.from, parent.to)) replace(n.from, n.to);
          break;
        case "Link": {
          // インラインのリンク（[文字](参照先)）と、定義のある参照の形（[文字][ラベル] など）。定義の無い参照の形は原文のまま
          // （Markdown の表示でも文字のまま出るため）
          const target = linkTarget(state, n.node);
          if (!target) break;
          linkMark(target.href, target.from, target.to);
          if (!shown(n.from, n.to)) {
            replace(n.from, target.from);
            replace(target.to, n.to);
          }
          break;
        }
        case "Autolink":
          if (!shown(n.from, n.to)) for (const m of n.node.getChildren("LinkMark")) replace(m.from, m.to);
          break;
        case "URL":
          // 文中の URL（GFM の自動リンク）と <URL> はリンクの見た目にする。リンク・画像・参照の定義の参照先は除く
          if (parent?.name !== "Link" && parent?.name !== "Image" && parent?.name !== "LinkReference") {
            linkMark(autolinkHref(state.sliceDoc(n.from, n.to)), n.from, n.to);
          }
          break;
        case "Image": {
          const target = linkTarget(state, n.node);
          if (target && !shown(n.from, n.to)) {
            const alt = state.sliceDoc(target.from, target.to);
            const resolved = defaultUrlTransform(documentAssetSrc(documentId, target.href));
            if (isUploadPlaceholder(target.href)) replace(n.from, n.to, Decoration.replace({ widget: new UploadingWidget(alt) }));
            else if (resolved) replace(n.from, n.to, Decoration.replace({ widget: new ImageWidget(resolved, alt) }));
          }
          return false;
        }
        case "ListMark": {
          if (shown(n.from, n.to)) break;
          const task = n.node.nextSibling;
          const marker = task?.name === "Task" ? task.getChild("TaskMarker") : null;
          // タスクは箇条書きの記号を出さず、- [ ] をチェックボックスにする（Markdown の表示と同じ）
          if (marker) {
            const checked = /x/i.test(state.sliceDoc(marker.from, marker.to));
            const label = state.sliceDoc(marker.to, doc.lineAt(marker.to).to).trim();
            replace(n.from, marker.to, Decoration.replace({ widget: new TaskWidget(checked, marker.from + 1 - n.from, label) }));
          } else if (parent?.parent?.name === "BulletList") replace(n.from, n.to, Decoration.replace({ widget: new BulletWidget() }));
          break;
        }
        case "Blockquote":
          eachLine(n.from, n.to, quoteLine);
          break;
        case "QuoteMark":
          if (!shown(n.from, n.to)) replace(n.from, n.to + (state.sliceDoc(n.to, n.to + 1) === " " ? 1 : 0));
          break;
        case "HorizontalRule":
          if (!shown(n.from, n.to)) replace(n.from, n.to, Decoration.replace({ widget: new RuleWidget() }));
          break;
        case "Escape":
          if (!shown(n.from, n.to)) replace(n.from, n.from + 1);
          break;
        // 表とコードブロックは block-preview.ts が描画する。カーソルが入って原文で見せる表でも、リンクは Cmd+クリック
        // （Ctrl+クリック）で開けるように開く先を持たせる（描画した表では、表の描画がこの範囲を置き換える）
        case "Table":
          syntaxTree(state).iterate({
            from: n.from,
            to: n.to,
            enter: (m) => {
              if (m.name === "Link") {
                const target = linkTarget(state, m.node);
                if (target) linkMark(target.href, target.from, target.to);
              } else if (m.name === "URL" && m.node.parent?.name !== "Link" && m.node.parent?.name !== "Image") {
                linkMark(autolinkHref(state.sliceDoc(m.from, m.to)), m.from, m.to);
              }
            },
          });
          return false;
        case "FencedCode":
        case "CodeBlock":
          return false;
        // HTML コメントは記号も含めて隠さず、本文と見分けられる色で出す
        case "Comment":
        case "CommentBlock":
          out.push(comment.range(n.from, n.to));
          return false;
        // 生の HTML は文字のまま（描画しない）。参照の定義は原文のまま
        case "HTMLBlock":
        case "HTMLTag":
        case "ProcessingInstruction":
        case "ProcessingInstructionBlock":
        case "LinkReference":
          return false;
      }
      return undefined;
    },
  });
  return Decoration.set(out, true);
}

// 書体・大きさ・色は Markdown の表示（components/markdown/markdown.module.css）に合わせる
const theme = EditorView.theme({
  ".cm-line.cm-md-heading": { fontWeight: "600" },
  ".cm-line.cm-md-h1": { fontSize: "20px" },
  ".cm-line.cm-md-h2": { fontSize: "15px" },
  ".cm-md-strong": { fontWeight: "600" },
  ".cm-md-em": { fontStyle: "italic" },
  ".cm-md-strike": { textDecoration: "line-through" },
  ".cm-md-code": {
    padding: "1px 4px",
    borderRadius: "4px",
    background: "var(--sunken)",
    fontFamily: "var(--font-mono)",
    fontSize: "12.5px",
  },
  ".cm-md-link": { color: "var(--accent)" },
  ".cm-line.cm-md-quote": { paddingLeft: "12px", borderLeft: "3px solid var(--line)", color: "var(--ink2)" },
  // 本文（--ink）と違い、背景（--surface）に対して読めるコントラスト（4.5 以上）の色
  ".cm-md-comment": { color: "var(--ink2)" },
  ".cm-md-task": { margin: "0 2px 0 0", verticalAlign: "-1px" },
  ".cm-md-hr": { display: "inline-block", width: "100%", verticalAlign: "middle", borderTop: "1px solid var(--line)" },
  ".cm-md-image": { maxWidth: "100%", verticalAlign: "bottom" },
  ".cm-md-uploading": { color: "var(--ink2)" },
});

// documentId は画像の src を .md からの相対パスとして server の配信 URL に解決するために使う
export function livePreview(documentId: number) {
  return [
    ViewPlugin.define(
      (view) => {
        const plugin = {
          decorations: build(view, documentId),
          update(u: ViewUpdate) {
            // 記号を見せる行は、文書・選択範囲・フォーカス・画面の範囲・構文木（解析の進み）で変わる
            const changed = u.docChanged || u.selectionSet || u.focusChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state);
            if (changed) plugin.decorations = build(u.view, documentId);
          },
        };
        return plugin;
      },
      { decorations: (plugin) => plugin.decorations },
    ),
    theme,
    // リンクの Cmd+クリック（Ctrl+クリック）は新しいタブに開き、カーソルの移動や選択の追加をしない
    EditorView.domEventHandlers({ mousedown: openLinkOnModifiedClick }),
    // 表のセルの画像は、本文の行の画像と同じ規則で src を解決する。アップロード中の仮の文字列は描画しない
    blockPreview((src) => (isUploadPlaceholder(src) ? null : defaultUrlTransform(documentAssetSrc(documentId, src)) || null)),
    linkDefinitions,
  ];
}
