import { describe, expect, test } from "bun:test";
import { slugify } from "./slugify";

describe("slugify", () => {
  test("英字を小文字にする", () => {
    expect(slugify("Hello")).toBe("hello");
  });

  test("連続した空白を1つのハイフンにする", () => {
    expect(slugify("a  b   c")).toBe("a-b-c");
  });

  test("英小文字・数字・ハイフン以外を取り除く", () => {
    expect(slugify("Hello, World!")).toBe("hello-world");
    expect(slugify("!-v2/日本語-!")).toBe("v2");
  });

  test("小文字化で英字に変わる非ASCII文字も取り除く", () => {
    expect(slugify("A\u0130B\u212AC")).toBe("abc");
  });

  test("先頭と末尾のハイフンを取り除く", () => {
    expect(slugify("-a b-")).toBe("a-b");
  });
});
