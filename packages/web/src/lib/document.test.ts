import { describe, expect, test } from "bun:test";
import {
  displayPath,
  documentAssetSrc,
  joinLeadingTitle,
  lineEnding,
  normalizeIssueRef,
  parseDocumentId,
  restoreLineEndings,
  retitle,
  splitLeadingTitle,
} from "./document";

describe("parseDocumentId", () => {
  test("正の整数だけを ID とする", () => {
    expect(parseDocumentId("3")).toBe(3);
    expect(parseDocumentId("0")).toBeNull();
    expect(parseDocumentId("abc")).toBeNull();
    expect(parseDocumentId("1.5")).toBeNull();
    expect(parseDocumentId("-1")).toBeNull();
  });
});

describe("splitLeadingTitle", () => {
  test("最初の空でない行の # 見出しを、前後の空行ごと頭に分け、残りを本文にする", () => {
    expect(splitLeadingTitle("\n# 設計\n\n## 目的\n")).toEqual({ head: "\n# 設計\n\n", title: "設計", body: "## 目的\n" });
    expect(splitLeadingTitle("# 設計\n本文")).toEqual({ head: "# 設計\n", title: "設計", body: "本文" });
    expect(splitLeadingTitle("  \n# 設計\n \n\n\n本文\n\n続き")).toEqual({ head: "  \n# 設計\n \n\n\n", title: "設計", body: "本文\n\n続き" });
  });

  test("# の後の空白が複数やタブでも、行末に空白があっても見出しとし、タイトルは前後の空白を除く", () => {
    expect(splitLeadingTitle("#  題 \t\n\n本文")).toEqual({ head: "#  題 \t\n\n", title: "題", body: "本文" });
    expect(splitLeadingTitle("#\t題\n本文")).toEqual({ head: "#\t題\n", title: "題", body: "本文" });
  });

  test("見出しだけのファイルは本文を空にし、末尾の改行の有無を頭に残す", () => {
    expect(splitLeadingTitle("# 題")).toEqual({ head: "# 題", title: "題", body: "" });
    expect(splitLeadingTitle("# 題\n")).toEqual({ head: "# 題\n", title: "題", body: "" });
    expect(splitLeadingTitle("# 題\n\n")).toEqual({ head: "# 題\n\n", title: "題", body: "" });
  });

  test("CRLF の改行も、そのまま頭と本文に分ける", () => {
    expect(splitLeadingTitle("\r\n# 題\r\n\r\n本文\r\n")).toEqual({ head: "\r\n# 題\r\n\r\n", title: "題", body: "本文\r\n" });
  });

  test("最初の空でない行が # 見出しでなければ、頭を空にしてすべてを本文にする", () => {
    for (const content of ["", "\n\n", "## 目的\n\n本文\n", "#見出し\n本文", "#   \n本文", "  # 字下げ\n", "前書き\n\n# 設計\n"]) {
      expect(splitLeadingTitle(content)).toEqual({ head: "", title: null, body: content });
    }
  });

  test("分けた頭と本文をつなぐと、元のファイルにバイトどおり戻る", () => {
    for (const content of [
      "# 題\n\n本文\n",
      "\n\n#  題  \n\n\n本文\n続き",
      "# 題",
      "# 題\n",
      "\r\n#\t題\r\n\r\n本文\r\n",
      "",
      "## 目的\n",
      "#見出し\n本文",
    ]) {
      const { head, title, body } = splitLeadingTitle(content);
      const eol = lineEnding(content);
      expect(joinLeadingTitle(head, body, eol)).toBe(content);
      // タイトルを変えずに書き戻しても、見出しの行の書き方は変わらない
      expect(joinLeadingTitle(retitle(head, title ?? ""), body, eol)).toBe(content);
    }
  });
});

describe("retitle", () => {
  test("頭の見出しの行だけを # <新しいタイトル> にし、前後の空行と改行コードはそのまま", () => {
    expect(retitle("\n#  題  \n\n\n", "新しい題")).toBe("\n# 新しい題\n\n\n");
    expect(retitle("# 題", "新しい題")).toBe("# 新しい題");
    expect(retitle("\r\n#\t題\r\n\r\n", "新しい題")).toBe("\r\n# 新しい題\r\n\r\n");
  });

  test("新しいタイトルの前後の空白は除き、改行は空白にして1行に収める", () => {
    expect(retitle("# 題\n", "  新しい題 ")).toBe("# 新しい題\n");
    expect(retitle("# 題\n", "一\n二\r\n三")).toBe("# 一 二 三\n");
  });

  test("空（空白だけを含む）のタイトルでは見出しの行を変えない", () => {
    expect(retitle("#  題 \n\n", "")).toBe("#  題 \n\n");
    expect(retitle("#  題 \n\n", " \t ")).toBe("#  題 \n\n");
  });

  test("見出しの無い頭（空）には行を足さない", () => {
    expect(retitle("", "新しい題")).toBe("");
  });
});

describe("joinLeadingTitle", () => {
  test("頭が改行で終わっていなければ、本文との間にファイルの改行コードで空行を1つ挟む", () => {
    expect(joinLeadingTitle("# 題", "本文\n", "\n")).toBe("# 題\n\n本文\n");
    expect(joinLeadingTitle("\r\n# 題", "本文\r\n", "\r\n")).toBe("\r\n# 題\r\n\r\n本文\r\n");
    expect(joinLeadingTitle("# 題", "", "\n")).toBe("# 題");
  });

  test("頭が改行で終わっていれば、そのままつなぐ", () => {
    expect(joinLeadingTitle("# 題\n\n", "本文", "\r\n")).toBe("# 題\n\n本文");
    expect(joinLeadingTitle("", "本文", "\r\n")).toBe("本文");
  });
});

describe("lineEnding", () => {
  test("ファイルで最も多い改行コード（\\r\\n・\\n・単独の \\r）を返す", () => {
    expect(lineEnding("a\nb\n")).toBe("\n");
    expect(lineEnding("a\r\nb\r\n")).toBe("\r\n");
    expect(lineEnding("a\rb\r")).toBe("\r");
    expect(lineEnding("a\r\nb\r\nc\n")).toBe("\r\n");
    expect(lineEnding("a\nb\nc\r\n")).toBe("\n");
  });

  test("同じ数なら \\r\\n・\\n・\\r の順に選び、改行の無いファイルは \\n", () => {
    expect(lineEnding("a\nb\r\n")).toBe("\r\n");
    expect(lineEnding("a\rb\n")).toBe("\n");
    expect(lineEnding("")).toBe("\n");
    expect(lineEnding("一行")).toBe("\n");
  });
});

describe("restoreLineEndings", () => {
  test("編集していなければ、元のファイルにバイトどおり戻る", () => {
    for (const content of ["", "\n", "\r\n", "一行", "a\nb\n", "a\r\nb\r\n", "a\r\nb", "\r\n\r\na\r\n\r\n", "a\r\nb\nc\rd\r\n", "a\rb\r"]) {
      // エディタは改行を \n にそろえて持つ（\r\n・単独の \r も行の区切りとして読む）
      const edited = content.split(/\r\n?|\n/).join("\n");
      expect(restoreLineEndings(content, edited, lineEnding(content))).toBe(content);
    }
  });

  test("CRLF のファイルは、直した行も足した行も消した行の前後も CRLF のまま", () => {
    expect(restoreLineEndings("a\r\nb\r\nc\r\n", "a\nB2\nc\n", "\r\n")).toBe("a\r\nB2\r\nc\r\n");
    expect(restoreLineEndings("a\r\nb\r\n", "a\nx\ny\nb\nz\n", "\r\n")).toBe("a\r\nx\r\ny\r\nb\r\nz\r\n");
    expect(restoreLineEndings("a\r\nb\r\nc", "a\nc", "\r\n")).toBe("a\r\nc");
  });

  test("末尾の改行を足しても消しても、ファイルの改行コードを使う", () => {
    expect(restoreLineEndings("a\r\nb", "a\nb\n", "\r\n")).toBe("a\r\nb\r\n");
    expect(restoreLineEndings("a\r\nb\r\n", "a\nb", "\r\n")).toBe("a\r\nb");
    expect(restoreLineEndings("", "a\nb", "\r\n")).toBe("a\r\nb");
  });

  test("LF のファイルは LF のまま", () => {
    expect(restoreLineEndings("a\nb\n", "a\nx\nB\n", "\n")).toBe("a\nx\nB\n");
  });

  test("改行コードの混ざったファイルでは、行の数が変わらなければ各行の改行コードを残す", () => {
    expect(restoreLineEndings("a\r\nb\nc\rd\r\n", "A\nb\nC\nd\n", "\r\n")).toBe("A\r\nb\nC\rd\r\n");
  });

  test("改行コードの混ざったファイルで行を足し引きしたら、変わらない前と後ろの行の改行コードを残し、間の行はファイルの改行コードにする", () => {
    expect(restoreLineEndings("a\r\nb\nc\r\nd\n", "a\nb\nnew\nc\nd\n", "\r\n")).toBe("a\r\nb\nnew\r\nc\r\nd\n");
    expect(restoreLineEndings("a\r\nb\nc\rd\n", "a\nd\n", "\r\n")).toBe("a\r\nd\n");
  });
});

describe("displayPath", () => {
  test("Documents ディレクトリの下なら相対パス、外なら絶対パスのまま", () => {
    expect(displayPath("/d/docs/specs/a.md", "/d/docs")).toBe("specs/a.md");
    expect(displayPath("/d/docs/specs/a.md", "/d/docs/")).toBe("specs/a.md");
    expect(displayPath("/d/docs2/a.md", "/d/docs")).toBe("/d/docs2/a.md");
    expect(displayPath("/x/a.md", undefined)).toBe("/x/a.md");
  });
});

describe("normalizeIssueRef", () => {
  test("大文字にそろえ、形が違えば null", () => {
    expect(normalizeIssueRef(" api-8 ")).toBe("API-8");
    expect(normalizeIssueRef("API")).toBeNull();
    expect(normalizeIssueRef("")).toBeNull();
  });
});

describe("documentAssetSrc", () => {
  test("相対パスだけを Document の assets の URL にする", () => {
    expect(documentAssetSrc(3, "images/a.png")).toBe("/api/documents/3/assets/images/a.png");
    expect(documentAssetSrc(3, "./images/画面 1.png")).toBe(`/api/documents/3/assets/images/${encodeURIComponent("画面 1.png")}`);
  });
  test("スキーム付き・/ 始まり・../ 始まりはそのまま", () => {
    for (const src of ["https://example.com/a.png", "http://x/a.png", "data:image/png;base64,AA", "/abs.png", "../assets/a.png"]) {
      expect(documentAssetSrc(3, src)).toBe(src);
    }
  });
  test("react-markdown が encode 済みで渡す src も、1回だけ encode した URL にする", () => {
    const jp = encodeURIComponent("画面-1.png");
    expect(documentAssetSrc(3, `images/${jp}`)).toBe(`/api/documents/3/assets/images/${jp}`);
    expect(documentAssetSrc(3, "images/画面-1.png")).toBe(`/api/documents/3/assets/images/${jp}`);
    expect(documentAssetSrc(3, "images/a%20b.png")).toBe("/api/documents/3/assets/images/a%20b.png");
  });
  test("不正な % の並びは生の文字として encode する", () => {
    expect(documentAssetSrc(3, "images/%E7.png")).toBe("/api/documents/3/assets/images/%25E7.png");
  });
  test("./ を除いた後に ../ が残るものはそのまま", () => {
    expect(documentAssetSrc(3, "./../x.png")).toBe("./../x.png");
  });
});
