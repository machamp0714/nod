import { describe, expect, test } from "bun:test";
import { slugify } from "./slugify";

describe("slugify", () => {
  test("英字を小文字にする", () => {
    expect(slugify("Hello")).toBe("hello");
  });

  test("連続した空白を1つのハイフンにする", () => {
    expect(slugify("a  b   c")).toBe("a-b-c");
  });

  test("英字・数字・ハイフン以外の文字を取り除く", () => {
    expect(slugify("Hello, World!")).toBe("hello-world");
    expect(slugify("a/東_9")).toBe("a9");
    expect(slugify("aK9")).toBe("a9");
    expect(slugify("!-a-!")).toBe("a");
  });

  test("先頭と末尾のハイフンを取り除く", () => {
    expect(slugify("-a b-")).toBe("a-b");
  });
});
