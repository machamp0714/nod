import { expect, test } from "bun:test";
import { slugify } from "./slugcase.ts";

test("英大文字（A〜Z）を小文字にする", () => {
  expect(slugify("ABCDEFGHIJKLMNOPQRSTUVWXYZ")).toBe("abcdefghijklmnopqrstuvwxyz");
  expect(slugify("Hello World")).toBe("hello-world");
});

test("スペース・タブ・改行の並びを1つの - にする", () => {
  expect(slugify("a b\t\tc\n d")).toBe("a-b-c-d");
});

test("先頭と末尾の - を取り除く", () => {
  expect(slugify("  a b  ")).toBe("a-b");
  expect(slugify("--a-b--")).toBe("a-b");
});
