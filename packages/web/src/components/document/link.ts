import { defaultUrlTransform } from "react-markdown";

// 本文のリンク（NOD-225）。描画したリンクの要素に開く先を属性で持たせ、ただのクリックはカーソルを置くのに任せ、
// Cmd+クリック（Ctrl+クリック）でだけ新しいタブに開く

const HREF = "data-href";

// リンクの要素に付ける属性。開く先は Markdown の表示（react-markdown）と同じく、危険なスキームを空にしたもの
export const linkAttributes = (href: string) => ({ [HREF]: defaultUrlTransform(href) });

// リンク・画像の参照先。<> で囲んだもの（空白を含むパス）は外し、\ のエスケープを戻す
export function destination(raw: string): string {
  const inner = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  return inner.replace(/\\([!-/:-@[-`{-~])/g, "$1");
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
