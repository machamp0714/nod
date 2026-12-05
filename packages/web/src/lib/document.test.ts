import { describe, expect, test } from "bun:test";
import { displayPath, documentAssetSrc, joinLeadingTitle, normalizeIssueRef, parseDocumentId, retitle, splitLeadingTitle } from "./document";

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
      expect(joinLeadingTitle(head, body)).toBe(content);
      // タイトルを変えずに書き戻しても、見出しの行の書き方は変わらない
      expect(joinLeadingTitle(retitle(head, title ?? ""), body)).toBe(content);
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
  test("頭が改行で終わっていなければ、本文との間に空行を1つ挟む", () => {
    expect(joinLeadingTitle("# 題", "本文\n")).toBe("# 題\n\n本文\n");
    expect(joinLeadingTitle("\r\n# 題", "本文\r\n")).toBe("\r\n# 題\r\n\r\n本文\r\n");
    expect(joinLeadingTitle("# 題", "")).toBe("# 題");
  });

  test("頭が改行で終わっていれば、そのままつなぐ", () => {
    expect(joinLeadingTitle("# 題\n\n", "本文")).toBe("# 題\n\n本文");
    expect(joinLeadingTitle("", "本文")).toBe("本文");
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
