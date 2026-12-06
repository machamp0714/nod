import { expect, test } from "bun:test";
import { parseTags } from "./tagparse";

test("要求2: 空白で区切った # で始まる語の名前を出現順に返す", () => {
  expect(parseTags("hello #b world\t#a\n#c")).toEqual(["b", "a", "c"]);
});

test("要求3: 名前を小文字にそろえ、末尾の句読点を除く", () => {
  expect(parseTags("#Foo!! #Bar.")).toEqual(["foo", "bar"]);
});

test("要求4: 同じ名前のタグは最初のものだけを返す", () => {
  expect(parseTags("#foo #FOO #foo.")).toEqual(["foo"]);
});
