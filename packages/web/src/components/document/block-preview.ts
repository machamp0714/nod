import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, Prec, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { autolinkHref, linkAttributes, linkTarget, openLinkOnModifiedClick } from "./link";

// 表とコードブロックの描画（NOD-225）。カーソルが無いときは描画した見た目で出し、カーソル（選択範囲）がブロックに
// 入ったら、ブロック全体（表は | の区切りと区切りの行、コードは開始・終了の記号）を原文で見せる。
// 本文にフォーカスが無いときはすべてのブロックを描画する。行をまたぐ置き換えは ViewPlugin からは出せないため、
// StateField から出す。装飾は Decoration だけで行い、文書（保存する原文）は変えない

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

// 本文のフォーカスの有無。EditorState からは読めないため、フォーカスが変わるたびに効果として流す
const setFocus = StateEffect.define<boolean>();

// 原文に無いセル（行の | が足りない）を押したときの、そのセルの位置（行の末尾）と、そこでの入力の前に足す区切り。
// 文書が変わるか（入力が始まったら）、カーソルがその位置から動いたら忘れる
interface PendingCell {
  at: number;
  prefix: string;
}
const setPendingCell = StateEffect.define<PendingCell | null>();
const pendingCell = StateField.define<PendingCell | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPendingCell)) return effect.value;
    const moved = tr.selection && !(tr.selection.ranges.length === 1 && tr.selection.main.empty && tr.selection.main.head === value?.at);
    return tr.docChanged || moved ? null : value;
  },
});

// 描画するブロック。from・to は、ブロックの最初の行の頭から最後の行の末尾まで
interface Block {
  node: SyntaxNode;
  from: number;
  to: number;
}

// 隠した範囲（from〜to）の端をクリックしたら、カーソルを at（隠していない中身の側）に置く
interface Snap {
  from: number;
  to: number;
  at: number;
}

interface Blocks {
  focused: boolean;
  blocks: Block[];
  // 原文で見せるブロック（blocks と同じ並び）
  raw: boolean[];
  decorations: DecorationSet;
  snaps: Snap[];
  // 描画した表の範囲
  tables: { from: number; to: number }[];
}

// 文書の中の表とコードブロック。引用とリストの中も探す
function findBlocks(state: EditorState): Block[] {
  const blocks: Block[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      switch (n.name) {
        case "Document":
        case "Blockquote":
        case "BulletList":
        case "OrderedList":
        case "ListItem":
          return true;
        case "Table":
        case "FencedCode":
        case "CodeBlock":
          blocks.push({ node: n.node, from: state.doc.lineAt(n.from).from, to: state.doc.lineAt(n.to).to });
      }
      return false;
    },
  });
  return blocks;
}

// 表の描画のもと。位置はすべて表の先頭（最初の行の頭）からの距離
interface TextPiece {
  text: string;
  // text の原文の範囲。エスケープ（\|）では原文が text より長い
  from: number;
  to: number;
}
type Inline = TextPiece | { tag: string; className?: string; attributes?: Record<string, string>; children: Inline[] } | { image: string; alt: string };
interface Cell {
  from: number;
  to: number;
  content: Inline[];
  // 原文に無いセル（行の | が足りない）だけ。このセルを押して入力したときに、入力の前に足す区切り
  prefix?: string;
}
type Align = "left" | "center" | "right" | null;
interface TableModel {
  aligns: Align[];
  header: Cell[];
  rows: Cell[][];
}

interface Context {
  state: EditorState;
  base: number;
  resolveImage: (destination: string) => string | null;
}

const textPiece = ({ state, base }: Context, from: number, to: number, text = state.sliceDoc(from, to)): TextPiece => ({
  text,
  from: from - base,
  to: to - base,
});

// node の子のうち from〜to にあるものを、記号を隠した部品にする。子の間は文字のまま
function inlines(cx: Context, node: SyntaxNode, from: number, to: number): Inline[] {
  const out: Inline[] = [];
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
    if (pos < child.from) out.push(textPiece(cx, pos, child.from));
    const piece = inline(cx, child);
    if (piece) out.push(piece);
    pos = child.to;
  }
  if (pos < to) out.push(textPiece(cx, pos, to));
  return out;
}

// セルの中の強調・コード・リンク・画像は本文の行と同じ見た目にする。生の HTML は文字のまま
function inline(cx: Context, node: SyntaxNode): Inline | null {
  const slice = (n: { from: number; to: number }) => cx.state.sliceDoc(n.from, n.to);
  switch (node.name) {
    case "EmphasisMark":
    case "StrikethroughMark":
    case "CodeMark":
      return null;
    case "StrongEmphasis":
      return { tag: "strong", children: inlines(cx, node, node.from, node.to) };
    case "Emphasis":
      return { tag: "em", children: inlines(cx, node, node.from, node.to) };
    case "Strikethrough":
      return { tag: "del", children: inlines(cx, node, node.from, node.to) };
    case "InlineCode":
      return { tag: "code", className: "cm-md-code", children: inlines(cx, node, node.from, node.to) };
    case "Link": {
      // インラインのリンクと、定義のある参照の形のリンク。定義の無い参照の形は原文のまま。開く先は本文の行のリンクと同じ
      const target = linkTarget(cx.state, node);
      if (target) return { tag: "span", className: "cm-md-link", attributes: linkAttributes(target.href), children: inlines(cx, node, target.from, target.to) };
      break;
    }
    case "Image": {
      const target = linkTarget(cx.state, node);
      const src = target && cx.resolveImage(target.href);
      if (target && src) return { image: src, alt: cx.state.sliceDoc(target.from, target.to) };
      break;
    }
    case "Autolink": {
      const url = node.getChild("URL");
      if (url) return { tag: "span", className: "cm-md-link", attributes: linkAttributes(autolinkHref(slice(url))), children: [textPiece(cx, url.from, url.to)] };
      break;
    }
    case "URL":
      return { tag: "span", className: "cm-md-link", attributes: linkAttributes(autolinkHref(slice(node))), children: [textPiece(cx, node.from, node.to)] };
    case "Escape":
      return textPiece(cx, node.from, node.to, cx.state.sliceDoc(node.from + 1, node.to));
    case "Comment":
      return { tag: "span", className: "cm-md-comment", children: [textPiece(cx, node.from, node.to)] };
  }
  return textPiece(cx, node.from, node.to);
}

// 行（見出しの行か本文の行）のセル。空のセルは TableCell が無いので、| の間から作る（@lezer/markdown と同じ数え方。
// 行の頭の | の前は数えない）。空のセルの位置は、| の後ろの空白1つの後ろ
function rowCells(cx: Context, row: SyntaxNode): Cell[] {
  const cells: Cell[] = [];
  let leading = true;
  let filled = false;
  let after = row.from;
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableCell") {
      cells.push({ from: child.from - cx.base, to: child.to - cx.base, content: inlines(cx, child, child.from, child.to) });
      filled = true;
    } else if (child.name === "TableDelimiter") {
      if (!leading && !filled) {
        const at = after + Math.min(1, child.from - after) - cx.base;
        cells.push({ from: at, to: at, content: [] });
      }
      leading = false;
      filled = false;
      after = child.to;
    }
  }
  return cells;
}

// 区切りの行（| :--- | ---: | :---: |）の列のそろえ
function aligns(delimiter: string): Align[] {
  return delimiter
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((spec) => {
      const s = spec.trim();
      if (s.startsWith(":") && s.endsWith(":")) return "center";
      if (s.endsWith(":")) return "right";
      if (s.startsWith(":")) return "left";
      return null;
    });
}

// 列の数は見出しの行で決まる。多いセルは出さない（GFM と同じ）。足りないセルは空のセルとして出し、位置はその行の末尾にする。
// 押して入力したら、入力の前にそのセルまでの区切りを足す（直前のセルの文字に混ぜない）
function tableModel(cx: Context, table: SyntaxNode): TableModel | null {
  const header = table.getChild("TableHeader");
  const delimiter = table.getChild("TableDelimiter");
  if (!header || !delimiter) return null;
  const head = rowCells(cx, header);
  const rows = table.getChildren("TableRow").map((row) => {
    const cells = rowCells(cx, row).slice(0, head.length);
    // 行の末尾が | なら、最初の足りないセルはその | の後ろから始まる
    const open = /\|\s*$/.test(cx.state.sliceDoc(row.from, row.to)) ? 0 : 1;
    for (let missing = 0; cells.length < head.length; missing++) {
      cells.push({ from: row.to - cx.base, to: row.to - cx.base, content: [], prefix: `${" |".repeat(missing + open)} ` });
    }
    return cells;
  });
  return { aligns: aligns(cx.state.sliceDoc(delimiter.from, delimiter.to)), header: head, rows };
}

// 描画したセルの文字（Text）と、その原文の範囲。セルをクリックした位置を原文の位置にするために使う
const textSources = new WeakMap<Node, TextPiece>();
const cellSources = new WeakMap<Element, Cell>();

function renderInlines(parent: HTMLElement, pieces: Inline[]) {
  for (const piece of pieces) {
    if ("text" in piece) {
      const text = document.createTextNode(piece.text);
      textSources.set(text, piece);
      parent.append(text);
    } else if ("image" in piece) {
      const image = document.createElement("img");
      image.className = "cm-md-image";
      image.src = piece.image;
      image.alt = piece.alt;
      parent.append(image);
    } else {
      const element = document.createElement(piece.tag);
      if (piece.className) element.className = piece.className;
      for (const [name, value] of Object.entries(piece.attributes ?? {})) element.setAttribute(name, value);
      renderInlines(element, piece.children);
      parent.append(element);
    }
  }
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    return position && { node: position.offsetNode, offset: position.offset };
  }
  const range = document.caretRangeFromPoint(x, y);
  return range && { node: range.startContainer, offset: range.startOffset };
}

// クリックした位置に対応する原文の位置（表の先頭からの距離）。セルの文字の上ならその文字の位置、
// セルの余白や罫線ならそのセルの文字の端（文字の左半分より左なら頭、それ以外は末尾）
function offsetAt(event: MouseEvent): number {
  const cellElement = event.target instanceof Element ? event.target.closest("th, td") : null;
  const cell = cellElement && cellSources.get(cellElement);
  if (!cellElement || !cell) return 0;
  const caret = caretAt(event.clientX, event.clientY);
  const source = caret && cellElement.contains(caret.node) ? textSources.get(caret.node) : undefined;
  if (caret && source) {
    if (source.to - source.from === source.text.length) return source.from + caret.offset;
    return caret.offset === 0 ? source.from : source.to;
  }
  const content = (cellElement.firstElementChild ?? cellElement).getBoundingClientRect();
  return event.clientX < content.left + content.width / 2 ? cell.from : cell.to;
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly model: TableModel,
    readonly quotes: number, // 表を囲む引用の深さ
  ) {
    super();
  }
  // 原文が同じなら、表の先頭からの位置も描画も同じ（引用の記号も原文に含まれる）
  override eq(other: TableWidget) {
    return other.source === this.source;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap";
    const table = document.createElement("table");
    table.className = "cm-md-table";
    const section = (tag: "thead" | "tbody", rows: Cell[][], cellTag: "th" | "td") => {
      const element = document.createElement(tag);
      for (const row of rows) {
        const tr = document.createElement("tr");
        row.forEach((cell, column) => {
          const td = document.createElement(cellTag);
          const align = this.model.aligns[column];
          if (align) td.style.textAlign = align;
          const content = document.createElement("span");
          renderInlines(content, cell.content);
          td.append(content);
          cellSources.set(td, cell);
          tr.append(td);
        });
        element.append(tr);
      }
      table.append(element);
    };
    section("thead", [this.model.header], "th");
    if (this.model.rows.length > 0) section("tbody", this.model.rows, "td");
    wrap.append(table);
    // 引用の中の表は、引用の行と同じ見た目の枠に入れる
    let root = wrap;
    for (let i = 0; i < this.quotes; i++) {
      const quote = document.createElement("div");
      quote.className = "cm-md-quote-block";
      quote.append(root);
      root = quote;
    }
    // セルを押したら、そのセルの文字に対応する原文の位置にカーソルを置く（表は原文になる）。
    // 表の先頭は押した時点の位置で求める（表より前の編集で位置がずれても、同じ原文の表は描画を使い回すため）。
    // 原文に無いセルを押したら、続く入力の前にそのセルまでの区切りを足す。
    // セルの中のリンクの Cmd+クリック（Ctrl+クリック）は、本文の行のリンクと同じく新しいタブに開き、カーソルを置かない
    root.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || openLinkOnModifiedClick(event)) return;
      event.preventDefault();
      const anchor = view.posAtDOM(root) + offsetAt(event);
      const cellElement = event.target instanceof Element ? event.target.closest("th, td") : null;
      const prefix = cellElement ? cellSources.get(cellElement)?.prefix : undefined;
      view.focus();
      view.dispatch({ selection: { anchor }, effects: setPendingCell.of(prefix ? { at: anchor, prefix } : null), userEvent: "select.pointer" });
    });
    return root;
  }
}

const hidden = Decoration.replace({});
const codeLine = Decoration.line({ class: "cm-md-code-block" });
const codeFirst = Decoration.line({ class: "cm-md-code-block cm-md-code-first" });
const codeLast = Decoration.line({ class: "cm-md-code-block cm-md-code-last" });
const codeOnly = Decoration.line({ class: "cm-md-code-block cm-md-code-first cm-md-code-last" });

// コードブロック。描画するときは、開始の記号の行を中身の1行目に、終了の記号の行を中身の最後の行に寄せて隠す
// （中身は原文の文字のまま出すので、クリックした位置にそのままカーソルが置かれる）。リストの記号の後ろの開始の記号
// （- ```js など）は、リストの記号を残して開始の記号と言語名を隠す（記号の行の下にコードブロックを出す）。
// 字下げのコードは、最も外側のものだけ各行の字下げ（4桁）を隠す
function decorateCode(state: EditorState, block: Block, raw: boolean, out: Range<Decoration>[], snaps: Snap[]) {
  const { doc } = state;
  const first = doc.lineAt(block.from);
  const last = doc.lineAt(block.to);
  let starts: number[] = [];
  for (let n = first.number; n <= last.number; n++) starts.push(doc.line(n).from);
  const marks = block.node.name === "FencedCode" ? block.node.getChildren("CodeMark") : [];
  const open = marks[0];
  const close = marks.length > 1 ? marks[marks.length - 1] : undefined;
  const before = open ? doc.sliceString(first.from, open.from) : "";
  const closeLine = close && doc.lineAt(close.from);
  const contentEnd = closeLine ? closeLine.number - 1 : last.number;
  if (!raw && open && /^[\s>]*$/.test(before)) {
    if (contentEnd > first.number) {
      const contentFirst = doc.line(first.number + 1);
      const contentLast = doc.line(contentEnd);
      out.push(hidden.range(first.from, contentFirst.from));
      snaps.push({ from: first.from, to: contentFirst.from, at: contentFirst.from });
      if (closeLine) {
        out.push(hidden.range(contentLast.to, closeLine.to));
        snaps.push({ from: contentLast.to, to: closeLine.to, at: contentLast.to });
      }
      starts = [first.from, ...starts.slice(2, contentEnd - first.number + 1)];
    } else {
      // 中身の無いコードブロックは、空の1行のブロックにする
      out.push(hidden.range(first.from, closeLine ? closeLine.to : first.to));
      starts = [first.from];
    }
  } else if (!raw && open && /^[\s>]*(?:[-+*]|\d{1,9}[.)])[ \t]+$/.test(before)) {
    out.push(hidden.range(open.from, first.to));
    if (contentEnd > first.number) {
      const contentLast = doc.line(contentEnd);
      if (closeLine) {
        out.push(hidden.range(contentLast.to, closeLine.to));
        snaps.push({ from: contentLast.to, to: closeLine.to, at: contentLast.to });
      }
      starts = starts.slice(1, contentEnd - first.number + 1);
    } else {
      // 中身の無いコードブロックは、リストの記号だけの行にする
      if (closeLine) out.push(hidden.range(first.to, closeLine.to));
      starts = [];
    }
  }
  if (!raw && block.node.name === "CodeBlock" && block.node.parent?.name === "Document") {
    for (let n = first.number; n <= last.number; n++) {
      const line = doc.line(n);
      let end = line.from;
      for (let column = 0; column < 4 && end < line.to; end++) {
        const char = line.text[end - line.from];
        if (char === " ") column++;
        else if (char === "\t") column = 4;
        else break;
      }
      if (end > line.from) out.push(hidden.range(line.from, end));
    }
  }
  starts.forEach((from, i) => {
    const deco = starts.length === 1 ? codeOnly : i === 0 ? codeFirst : i === starts.length - 1 ? codeLast : codeLine;
    out.push(deco.range(from));
  });
}

// 表は、最初の行の表の前に字下げと引用の記号のほかがある（- | a | など）ものは原文のままにする
function tableRenderable(state: EditorState, block: Block): boolean {
  return /^[\s>]*$/.test(state.sliceDoc(block.from, block.node.from));
}

function decorate(state: EditorState, blocks: Block[], raw: boolean[], resolveImage: Context["resolveImage"]) {
  const out: Range<Decoration>[] = [];
  const snaps: Snap[] = [];
  const tables: { from: number; to: number }[] = [];
  blocks.forEach((block, i) => {
    if (block.node.name !== "Table") {
      decorateCode(state, block, raw[i] ?? false, out, snaps);
      return;
    }
    if (raw[i] || !tableRenderable(state, block)) return;
    const model = tableModel({ state, base: block.from, resolveImage }, block.node);
    if (!model) return;
    let quotes = 0;
    for (let p = block.node.parent; p; p = p.parent) if (p.name === "Blockquote") quotes++;
    const widget = new TableWidget(state.sliceDoc(block.from, block.to), model, quotes);
    out.push(Decoration.replace({ widget, block: true }).range(block.from, block.to));
    tables.push(block);
  });
  return { decorations: Decoration.set(out, true), snaps, tables };
}

// カーソル（選択範囲）の掛かるブロックを原文で見せる
function rawBlocks(state: EditorState, focused: boolean, blocks: Block[]): boolean[] {
  return blocks.map((block) => focused && state.selection.ranges.some((r) => r.from <= block.to && r.to >= block.from));
}

// 上下の矢印のキーで描画した表を飛び越すときは、表に入れる（表は原文になる）。下へは表の頭、上へは表の末尾
function enterTable(field: StateField<Blocks>, forward: boolean) {
  return (view: EditorView) => {
    const { selection } = view.state;
    if (selection.ranges.length > 1 || !selection.main.empty) return false;
    const { head } = selection.main;
    const moved = view.moveVertically(selection.main, forward).head;
    const skipped = view.state.field(field).tables.find((t) => (forward ? head < t.from && moved > t.to : head > t.to && moved < t.from));
    if (!skipped) return false;
    view.dispatch({ selection: { anchor: forward ? skipped.from : skipped.to }, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

// resolveImage は画像の参照先を描画に使う src にする。描画しないもの（アップロード中など）は null
export function blockPreview(resolveImage: Context["resolveImage"]) {
  const field = StateField.define<Blocks>({
    create(state) {
      const blocks = findBlocks(state);
      const raw = blocks.map(() => false);
      return { focused: false, blocks, raw, ...decorate(state, blocks, raw, resolveImage) };
    },
    update(value, tr) {
      let focused = value.focused;
      for (const effect of tr.effects) if (effect.is(setFocus)) focused = effect.value;
      // 構文木は入力のほか、解析が進んだときにも変わる
      const reparsed = tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state);
      if (!reparsed && !tr.selection && focused === value.focused) return value;
      const blocks = reparsed ? findBlocks(tr.state) : value.blocks;
      const raw = rawBlocks(tr.state, focused, blocks);
      if (!reparsed && raw.every((r, i) => r === value.raw[i])) return { ...value, focused };
      return { focused, blocks, raw, ...decorate(tr.state, blocks, raw, resolveImage) };
    },
    provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
  });
  return [
    field,
    pendingCell,
    EditorView.focusChangeEffect.of((_, focusing) => setFocus.of(focusing)),
    // 原文に無いセルを押したあと、その位置で入力が始まったら、入力の前にそのセルまでの区切りを足す。改行は区切りを足さずに
    // そのまま入れる。日本語の変換は、変換の途中の文字の前に足すと変換の範囲がずれるので、変換を始める前に足す
    EditorState.transactionFilter.of((tr) => {
      const pending = tr.startState.field(pendingCell);
      if (!pending || !tr.docChanged || !tr.isUserEvent("input") || tr.isUserEvent("input.type.compose")) return tr;
      let typed = true;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        typed &&= fromA === pending.at && toA === pending.at && inserted.length > 0 && inserted.sliceString(0, 1) !== "\n";
      });
      return typed ? [tr, { changes: { from: pending.at, insert: pending.prefix }, sequential: true }] : tr;
    }),
    EditorView.domEventHandlers({
      compositionstart: (_event, view) => {
        const pending = view.state.field(pendingCell);
        const { main } = view.state.selection;
        if (pending && main.empty && main.head === pending.at) {
          const anchor = pending.at + pending.prefix.length;
          view.dispatch({ changes: { from: pending.at, insert: pending.prefix }, selection: { anchor }, effects: setPendingCell.of(null) });
        }
        return false;
      },
    }),
    // 描画したコードブロックの、隠した記号の端をクリックしたら、カーソルを中身の側に置く
    // （行の右の余白をクリックして、隠した終了の記号の後ろにカーソルが置かれないように）
    EditorState.transactionFilter.of((tr) => {
      if (!tr.selection || tr.docChanged || !tr.isUserEvent("select.pointer") || !tr.selection.main.empty) return tr;
      const head = tr.selection.main.head;
      const snap = tr.startState.field(field).snaps.find((s) => s.from <= head && head <= s.to);
      return snap && snap.at !== head ? [tr, { selection: EditorSelection.cursor(snap.at), sequential: true }] : tr;
    }),
    Prec.high(
      keymap.of([
        { key: "ArrowDown", run: enterTable(field, true) },
        { key: "ArrowUp", run: enterTable(field, false) },
      ]),
    ),
    theme,
  ];
}

// 書体・大きさ・色は Markdown の表示（components/markdown/markdown.module.css の pre・table）に合わせる
const theme = EditorView.theme({
  ".cm-line.cm-md-code-block": {
    padding: "0 14px",
    background: "var(--sunken)",
    fontFamily: "var(--font-mono)",
    fontSize: "12.5px",
  },
  ".cm-line.cm-md-code-first": {
    paddingTop: "12px",
    borderTopLeftRadius: "var(--radius-md)",
    borderTopRightRadius: "var(--radius-md)",
  },
  ".cm-line.cm-md-code-last": {
    paddingBottom: "12px",
    borderBottomLeftRadius: "var(--radius-md)",
    borderBottomRightRadius: "var(--radius-md)",
  },
  ".cm-md-table-wrap": { overflowX: "auto" },
  ".cm-md-quote-block": { paddingLeft: "12px", borderLeft: "3px solid var(--line)", color: "var(--ink2)" },
  ".cm-md-table": { borderCollapse: "collapse", whiteSpace: "normal", cursor: "text" },
  ".cm-md-table th, .cm-md-table td": { padding: "4px 8px", border: "1px solid var(--line)", fontSize: "13px" },
});
