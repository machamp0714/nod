import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateField } from "@codemirror/state";
import { defaultUrlTransform } from "react-markdown";

// 本文のリンク（NOD-225）。描画したリンクの要素に開く先を属性で持たせ、ただのクリックはカーソルを置くのに任せ、
// Cmd+クリック（Ctrl+クリック）でだけ新しいタブに開く

const HREF = "data-href";

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

// リンクの要素に付ける属性。開く先は Markdown の表示（react-markdown）と同じく、危険なスキームを空にしたもの
export const linkAttributes = (href: string) => ({ [HREF]: defaultUrlTransform(href) });

// \ のエスケープと文字参照（&amp;・&#38;・&#x26; など）。CommonMark と同じく、名前の文字参照は ; で終わるものだけ
const ESCAPE_OR_REFERENCE = /\\([!-/:-@[-`{-~])|&(#[xX][\da-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z\d]{1,31});/g;

// 名前の文字参照は、HTML の文字参照の表を持つブラウザに読ませる（textarea の中身は要素にならない）
let decoder: HTMLTextAreaElement | null = null;
function characterReference(body: string): string | null {
  if (body.startsWith("#")) {
    const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? "\uFFFD" : String.fromCodePoint(code);
  }
  decoder ??= document.createElement("textarea");
  decoder.innerHTML = `&${body};`;
  return decoder.value === `&${body};` ? null : decoder.value;
}

// リンク・画像の参照先。<> で囲んだもの（空白を含むパス）は外し、\ のエスケープと文字参照を戻す（Markdown の表示と同じ開く先にする）
export function destination(raw: string): string {
  const inner = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  return inner.replace(ESCAPE_OR_REFERENCE, (all, escaped: string | undefined, reference: string | undefined) =>
    escaped !== undefined ? escaped : (characterReference(reference as string) ?? all),
  );
}

// 参照のラベルの比べ方（mdast の normalizeIdentifier と同じ）。前後の空白を除き、空白の並びを1つにし、大文字と小文字を区別しない
const labelKey = (label: string) => label.replace(/[\t\n\r ]+/g, " ").trim().toLowerCase().toUpperCase();

// 文書の参照の定義（[ラベル]: 参照先）。同じラベルは最初の定義を使う（Markdown の表示と同じ）
function collectDefinitions(state: EditorState): Map<string, string> {
  const definitions = new Map<string, string>();
  syntaxTree(state).iterate({
    enter: (n) => {
      switch (n.name) {
        case "Document":
        case "Blockquote":
        case "BulletList":
        case "OrderedList":
        case "ListItem":
          return true;
        case "LinkReference": {
          const label = n.node.getChild("LinkLabel");
          const url = n.node.getChild("URL");
          const key = label && labelKey(state.sliceDoc(label.from + 1, label.to - 1));
          if (key && url && !definitions.has(key)) definitions.set(key, destination(state.sliceDoc(url.from, url.to)));
        }
      }
      return false;
    },
  });
  return definitions;
}

// 参照の定義。構文木が変わったら（入力のほか、解析が進んだときも）読み直す
export const linkDefinitions = StateField.define<Map<string, string>>({
  create: collectDefinitions,
  update: (value, tr) => (tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? collectDefinitions(tr.state) : value),
});

// リンク（Link）・画像（Image）の文字（画像では代わりの文字）の範囲と参照先。インラインの [文字](参照先) と、定義のある
// 参照の形（[文字][ラベル]・[文字][]・[ラベル]）を扱う。定義の無い参照の形は null（Markdown の表示と同じく文字のまま）
export function linkTarget(state: EditorState, node: SyntaxNode): { from: number; to: number; href: string } | null {
  const [open, close, paren] = node.getChildren("LinkMark");
  if (!open || !close) return null;
  const text = { from: open.to, to: close.from };
  if (paren && state.sliceDoc(paren.from, paren.to) === "(") {
    const url = node.getChild("URL");
    return { ...text, href: url ? destination(state.sliceDoc(url.from, url.to)) : "" };
  }
  const label = node.getChild("LinkLabel");
  const name = label && label.to - label.from > 2 ? state.sliceDoc(label.from + 1, label.to - 1) : state.sliceDoc(text.from, text.to);
  const href = state.field(linkDefinitions, false)?.get(labelKey(name));
  return href === undefined ? null : { ...text, href };
}

// <URL> と文中の URL（GFM の自動リンク）の開く先。Markdown の表示（remark-gfm）と同じく、
// www. で始まるものには http:// を、スキームの無いもの（メールアドレス）には mailto: を付ける
export function autolinkHref(url: string): string {
  if (/^www\./i.test(url)) return `http://${url}`;
  return /^[a-z][a-z\d+.-]*:/i.test(url) ? url : `mailto:${url}`;
}

// 修飾キー（Cmd か Ctrl）付きの左クリックがリンクの上なら、新しいタブに開いて true を返す（カーソルを置かない）。
// 開く先が空（危険なスキームなど）なら開かない
export function openLinkOnModifiedClick(event: MouseEvent): boolean {
  if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false;
  const href = event.target instanceof Element ? event.target.closest(`[${HREF}]`)?.getAttribute(HREF) : null;
  if (typeof href !== "string") return false;
  event.preventDefault();
  if (href) window.open(href, "_blank", "noopener,noreferrer");
  return true;
}
