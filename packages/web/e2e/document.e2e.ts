import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { region } from "./helpers";
import { DOC, ISSUE, MISSING_FILE, SPEC_FILE } from "./issue-detail-data";

test.use({ dataset: "issue-detail" });

// 本文のエディタ（Markdown の原文を常に編集できる contenteditable）
const bodyEditor = (page: Page) => page.getByRole("textbox", { name: "本文" });
// ページ上部のタイトルの入力（h1 の中の contenteditable）
const titleInput = (page: Page) => page.getByRole("textbox", { name: "タイトル" });
// spec の Document のタイトル（ファイルの先頭の # 見出し）
const TITLE = "検索 API の高速化 設計";
// SPEC_BODY の「## 目的」の段落の1行目と2行目
const LINE = "/search の p95 を 200ms 以下にする。";
const NEXT_LINE = "計測は本番相当のデータで行う。";

test("Document はタイトル、パス、本文を描画した見た目で出す", async ({ page }) => {
  await page.goto(`/documents/${DOC.spec}`);
  await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible();
  await expect(page.getByRole("heading", { name: TITLE })).toHaveCount(1);
  await expect(page.getByText(SPEC_FILE, { exact: false })).toBeVisible();
  const editor = bodyEditor(page);
  // ファイルの先頭のタイトルの行は、ページ上部のタイトルが受け持ち、本文には重ねて出さない（NOD-225）
  await expect(editor).not.toContainText(TITLE);
  // フォーカスが無いときは、見出しや箇条書きの記号を隠して描画した見た目で出す
  await expect(editor.getByText("方針", { exact: true })).toBeVisible();
  await expect(editor).not.toContainText("## 方針");
  await expect(editor).toContainText("(workspace_id, created_at) の複合インデックスを足す");
  await expect(editor).not.toContainText("- (workspace_id");
  // 段落の中の改行は、原文の行のまま改行して見せる（1段落につながない。NOD-225）
  const first = await editor.getByText(LINE, { exact: true }).boundingBox();
  const second = await editor.getByText(NEXT_LINE, { exact: true }).boundingBox();
  expect(second?.y).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1);
});

// 完了条件：ファイルがなければタイトルと「ファイルが見つかりません」
test("ファイルが見つからない Document はタイトルと「ファイルが見つかりません」を出す", async ({ page }) => {
  await page.goto(`/documents/${DOC.missing}`);
  await expect(page.getByRole("heading", { level: 1, name: "nod 設計" })).toBeVisible();
  await expect(page.getByText(MISSING_FILE, { exact: false })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("ファイルが見つかりません");
  // タイトルは表示だけで、編集できない
  await expect(titleInput(page)).toHaveCount(0);
});

test("Issue 詳細から Document に移り、再読み込みしても同じ画面が出る", async ({ page }) => {
  await page.goto(`/issues/${ISSUE.main}`);
  await region(page, "Documents").getByRole("link", { name: "nod 設計" }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${DOC.missing}$`));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "nod 設計" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("ファイルが見つかりません");

  await page.goBack();
  await region(page, "Documents").getByRole("link", { name: "検索 API の N+1 解消 実装計画" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "検索 API の N+1 解消 実装計画" })).toBeVisible();
  await expect(bodyEditor(page).getByText("Task 2: インデックス設計", { exact: true })).toBeVisible();
});

test("数字でない Document の ID は、API を呼ばずに見つかりませんと出す", async ({ page }) => {
  await page.goto("/documents/abc");
  await expect(page.getByRole("heading", { level: 1, name: "Document が見つかりません" })).toBeVisible();
});

test.describe("存在しない Document", () => {
  test.use({ allowedConsoleErrors: [/status of 404/] });

  test("再試行を待たずに見つかりませんと出す", async ({ page }) => {
    await page.goto("/documents/999");
    await expect(page.getByRole("heading", { level: 1, name: "Document が見つかりません" })).toBeVisible({ timeout: 2_000 });
  });
});

const specPath = (nod: { repo(name: string): string }) => join(nod.repo("api-server"), SPEC_FILE);
const readSpec = (nod: { repo(name: string): string }) => readFileSync(specPath(nod), "utf8");

// 本文の行の右端をクリックして、その行の末尾にカーソルを置く
async function clickLineEnd(page: Page, text: string) {
  const box = await bodyEditor(page).getByText(text, { exact: true }).boundingBox();
  if (!box) throw new Error(`${text} の行が見えない`);
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
}

// blur と Cmd+S はすぐ保存する。自動保存（入力が止まって 1 秒後）より前に書かれたことを確かめる待ち時間
const IMMEDIATE = { timeout: 600 };

// NOD-225：本文はクリックでフォームに切り替えず、Markdown の原文をその場で編集して自動で保存する
test.describe("本文の編集", () => {
  test("本文をクリックした位置にそのまま入力でき、枠つきの入力欄に切り替わらない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await expect(editor).toBeFocused();
    await expect(page.locator("textarea")).toHaveCount(0);
    await page.keyboard.type("（追記）");
    await expect(editor).toContainText(`${LINE}（追記）`);
    await editor.blur();
    // 編集していない行は変わらない
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（追記）`));
    await page.reload();
    await expect(bodyEditor(page)).toContainText(`${LINE}（追記）`);
  });

  test("本文にフォーカスしても（クリックでも Tab でも）本文の枠・背景・書体・余白・位置が変わらない", async ({ page }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    // 本文から main までの各要素の見た目と位置
    const look = () =>
      editor.evaluate((el) => {
        const rows: string[] = [];
        for (let e: Element | null = el; e && e.tagName !== "MAIN"; e = e.parentElement) {
          const c = getComputedStyle(e);
          const r = e.getBoundingClientRect();
          rows.push(
            [
              c.outlineStyle,
              c.outlineWidth,
              c.borderTopWidth,
              c.borderRightWidth,
              c.borderBottomWidth,
              c.borderLeftWidth,
              c.borderTopColor,
              c.boxShadow,
              c.backgroundColor,
              c.fontFamily,
              c.fontSize,
              c.lineHeight,
              c.padding,
              r.x,
              r.y,
              r.width,
              r.height,
            ].join("|"),
          );
        }
        return rows;
      });
    const before = await look();
    await editor.getByText(LINE, { exact: true }).click();
    await expect(editor).toBeFocused();
    expect(await look()).toEqual(before);

    await page.getByRole("button", { name: "Issue をリンク" }).focus();
    for (let i = 0; i < 20 && !(await editor.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(editor).toBeFocused();
    expect(await look()).toEqual(before);
  });

  test("入力が止まると、本文から離れなくても自動で保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（自動）");
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}（自動）`));
    await expect(bodyEditor(page)).toBeFocused();
  });

  test("Cmd+S（Ctrl+S）ですぐ保存し、ブラウザの保存を止める", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key === "s") document.body.dataset.savePrevented = String(e.defaultPrevented);
      });
    });
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（保存）");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（保存）`));
    await expect(page.locator("body")).toHaveAttribute("data-save-prevented", "true");
  });

  test("日本語の変換中の Cmd+S（Ctrl+S）は、変換中の文字を保存せずに、ブラウザの保存も止める", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key === "s") document.body.dataset.savePrevented = String(e.defaultPrevented);
      });
    });
    await clickLineEnd(page, LINE);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
    await expect(bodyEditor(page)).toContainText(`${LINE}へんかん`);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.locator("body")).toHaveAttribute("data-save-prevented", "true");
    await page.waitForTimeout(300);
    expect(readSpec(nod)).toBe(original);
  });

  test("番号付きリストの項目の末尾で Enter を押すと次の番号の項目が続き、後ろの項目の番号は書き換えない", async ({ page, nod }) => {
    const original = "# 題\n\n1. 一\n2. 二\n3. 三\n";
    writeFileSync(specPath(nod), original);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "1. 一");
    await page.keyboard.press("Enter");
    await page.keyboard.type("追加");
    await bodyEditor(page).blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 題\n\n1. 一\n2. 追加\n2. 二\n3. 三\n");
  });

  test("Cmd+Z（Ctrl+Z）で入力を戻せ、保存済みのファイルからも消える", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（戻す）");
    await expect.poll(() => readSpec(nod)).toContain("（戻す）");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(bodyEditor(page)).not.toContainText("（戻す）");
    await expect.poll(() => readSpec(nod)).toBe(original);
  });

  test("Esc では入力を取り消さない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（残す）");
    await page.keyboard.press("Escape");
    const editor = bodyEditor(page);
    await expect(editor).toContainText(`${LINE}（残す）`);
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（残す）`));
  });

  test("日本語の変換中の Esc・Enter では入力を消さず、改行もしない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("変換");
    const editor = bodyEditor(page);
    // 変換の確定・取り消しの Enter・Esc は isComposing が立った keydown として届く
    for (const key of ["Escape", "Enter"]) {
      await editor.evaluate((el, k) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, isComposing: true, bubbles: true, cancelable: true })), key);
    }
    await expect(editor).toBeFocused();
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}変換`));
  });

  test("日本語の変換中は、入力が止まっても変換中の文字を保存しない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
    await expect(bodyEditor(page)).toContainText(`${LINE}へんかん`);
    // 自動保存の待ち時間（1 秒）を過ぎても、変換中の文字はファイルに書かない
    await page.waitForTimeout(2_000);
    expect(readSpec(nod)).toBe(original);
    await cdp.send("Input.insertText", { text: "変換" });
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}変換`));
  });

  test("保存の送信中に続けた入力は、送信が終わったあとに保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    let first = true;
    await page.route(`**/api/documents/${DOC.spec}/content`, async (route) => {
      if (first) {
        first = false;
        await held;
      }
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("一");
    await page.keyboard.press("ControlOrMeta+s");
    await page.keyboard.type("二");
    await page.keyboard.press("ControlOrMeta+s");
    release();
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}一二`));
  });

  // NOD-225：自分の保存の応答で、エディタの内容・カーソル・Undo の履歴を作り直さない
  test("先頭の行の前で改行して保存したあとも、カーソルはその位置のまま続けて入力できる", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "# 題\n\n本文の行。\n");
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "本文の行。");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 題\n\n\n本文の行。\n");
    // 保存の応答を受けて Document の詳細が更新されるのを待つ
    await page.waitForTimeout(300);
    await page.keyboard.type("前");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 題\n\n\n前本文の行。\n");
  });

  test("本文の先頭の行を消して保存したあとも、Cmd+Z（Ctrl+Z）で消した行が戻り、保存できる", async ({ page, nod }) => {
    const original = "# 題\n\n消す行。\n残す行。\n";
    writeFileSync(specPath(nod), original);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "消す行。");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 題\n\n\n残す行。\n");
    await page.waitForTimeout(300);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(bodyEditor(page)).toContainText("消す行。");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original);
  });

  test("ファイルがない Document は編集できない", async ({ page }) => {
    await page.goto(`/documents/${DOC.missing}`);
    await page.getByRole("status").click();
    await expect(bodyEditor(page)).toHaveCount(0);
  });
});

// NOD-225：ページ上部のタイトルはその場で編集し、ファイルの最初の空でない行の # 見出しに書き戻す
test.describe("タイトルの編集", () => {
  test("タイトルをクリックした位置にそのまま入力でき、ファイルの見出しの行だけが書き換わり、ページと一覧のタイトルも変わる", async ({ page, nod }) => {
    // 見出しの書き方の揺れ（先頭の空行、# の後のタブ、行末の空白、見出しの後の2つの空行）
    const varied = `\n#\t${TITLE}  \n\n${readSpec(nod).slice(`# ${TITLE}\n`.length)}`;
    writeFileSync(specPath(nod), varied);
    await page.goto(`/documents/${DOC.spec}`);
    const title = titleInput(page);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveAccessibleName(TITLE);
    await expect(title).toHaveText(TITLE);
    // 本文のエディタには先頭のタイトルの行を出さない
    await expect(bodyEditor(page)).not.toContainText(TITLE);
    // タイトルから main までの各要素の見た目と位置
    const look = () =>
      title.evaluate((el) => {
        const rows: string[] = [];
        for (let e: Element | null = el; e && e.tagName !== "MAIN"; e = e.parentElement) {
          const c = getComputedStyle(e);
          const r = e.getBoundingClientRect();
          rows.push([c.outlineStyle, c.borderTopWidth, c.borderBottomWidth, c.boxShadow, c.backgroundColor, c.fontSize, c.fontWeight, c.padding, r.x, r.y, r.width, r.height].join("|"));
        }
        return rows;
      });
    const before = await look();
    expect(before[0]).toContain("|26px|600|");

    // 「高速化」の直前をクリックして入力する。フォームに切り替えず、見た目も変えない
    await clickBeforeChar(page, title, TITLE.indexOf("高速化"));
    await expect(title).toBeFocused();
    expect(await look()).toEqual(before);
    await expect(page.locator("input, textarea")).toHaveCount(0);
    await page.keyboard.type("超");
    const renamed = "検索 API の超高速化 設計";
    // 入力が止まると自動で保存し、ファイルの最初の空でない行だけを # <新しいタイトル> にする
    await expect.poll(() => readSpec(nod)).toBe(varied.replace(`#\t${TITLE}  `, `# ${renamed}`));
    await expect(heading).toHaveAccessibleName(renamed);
    // 保存の応答で Document のタイトルが変わっても、入力中の値を置き換えない
    await expect(title).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type(" 改");
    await expect(title).toHaveText(`${renamed} 改`);
    // Enter は改行せずに編集を終え、すぐ保存する
    await page.keyboard.press("Enter");
    await expect(title).not.toBeFocused();
    await expect(title).toHaveText(`${renamed} 改`);
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(varied.replace(`#\t${TITLE}  `, `# ${renamed} 改`));
    await expect(heading).toHaveAccessibleName(`${renamed} 改`);

    await page.reload();
    await expect(titleInput(page)).toHaveText(`${renamed} 改`);
    await expect(bodyEditor(page)).not.toContainText(renamed);
    await page.getByRole("link", { name: "Documents", exact: true }).first().click();
    await expect(page.getByRole("row").filter({ hasText: `${renamed} 改` })).toHaveCount(1);
    await expect(page.getByRole("row").filter({ hasText: TITLE })).toHaveCount(0);
  });

  test("タイトルと本文を続けて直すと、Cmd+S（Ctrl+S）で両方が1つのファイルに保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key === "s") document.body.dataset.savePrevented = String(e.defaultPrevented);
      });
    });
    const title = titleInput(page);
    await clickBeforeChar(page, title, TITLE.indexOf("設計"));
    await page.keyboard.type("新");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(`# ${TITLE}`, "# 検索 API の高速化 新設計"));
    await expect(page.locator("body")).toHaveAttribute("data-save-prevented", "true");
    await page.keyboard.type("しい");
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（追記）");
    await page.keyboard.press("ControlOrMeta+s");
    await expect
      .poll(() => readSpec(nod), IMMEDIATE)
      .toBe(original.replace(`# ${TITLE}`, "# 検索 API の高速化 新しい設計").replace(LINE, `${LINE}（追記）`));
  });

  test("日本語の変換中の Enter・Esc では編集を終えず、改行もしない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    const title = titleInput(page);
    await title.click();
    await page.keyboard.press("End");
    await page.keyboard.type("変換");
    for (const key of ["Escape", "Enter"]) {
      await title.evaluate((el, k) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, isComposing: true, bubbles: true, cancelable: true })), key);
    }
    await expect(title).toBeFocused();
    await expect(title).toHaveText(`${TITLE}変換`);
    await title.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(`# ${TITLE}`, `# ${TITLE}変換`));
  });

  test("タイトルを空にしても待つだけでは戻さず保存もせず、空のまま離れると最後に保存したタイトルに戻り、本文の変更は保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    const title = titleInput(page);
    // まずタイトルを「新しい題」にして保存する
    await title.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("新しい題");
    await page.keyboard.press("Enter");
    const saved = original.replace(`# ${TITLE}`, "# 新しい題");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(saved);

    // 空にして自動保存の待ち時間を過ぎても、入力を戻さず、空のタイトルを保存しない
    await title.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(1_500);
    await expect(title).toHaveText("");
    await expect(title).toBeFocused();
    expect(readSpec(nod)).toBe(saved);
    // 空のまま本文へ移ると、最後に保存したタイトルに戻り、見出しの行は変わらない。本文の変更は保存する
    await clickLineEnd(page, LINE);
    await expect(title).toHaveText("新しい題");
    await page.keyboard.type("（本文）");
    await bodyEditor(page).blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(saved.replace(LINE, `${LINE}（本文）`));

    // 空のまま Enter で終えても同じ
    await title.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await expect(title).not.toBeFocused();
    await expect(title).toHaveText("新しい題");
    await page.waitForTimeout(1_500);
    expect(readSpec(nod)).toBe(saved.replace(LINE, `${LINE}（本文）`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("新しい題");
  });

  test("先頭に # 見出しの無いファイルでは、タイトルは表示だけで、ファイルに行を足さない", async ({ page, nod }) => {
    for (const content of ["", "\n\n", "## 目的\n\n本文\n", "#見出し\n\n本文\n", "前書き\n\n# 設計\n"]) {
      writeFileSync(specPath(nod), content);
      await page.goto(`/documents/${DOC.spec}`);
      // タイトルは Document のタイトル（ファイルの見出しが無いので登録したときのもの）を出す
      await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible();
      await expect(bodyEditor(page)).toBeVisible();
      await expect(titleInput(page)).toHaveCount(0);
    }
    // 見出しの無いファイルの先頭の行も本文に出し、本文の編集はその位置に入る
    await expect(bodyEditor(page)).toContainText("前書き");
    await page.getByRole("heading", { level: 1 }).click();
    await page.keyboard.type("足さない");
    await clickLineEnd(page, "前書き");
    await page.keyboard.type("（追記）");
    await bodyEditor(page).blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("前書き（追記）\n\n# 設計\n");
    await expect(page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible();
  });

  test("日本語の変換中の Cmd+S（Ctrl+S）は、変換中の文字を保存せずに、ブラウザの保存も止める", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key === "s") document.body.dataset.savePrevented = String(e.defaultPrevented);
      });
    });
    const title = titleInput(page);
    await title.click();
    await page.keyboard.press("End");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
    await expect(title).toHaveText(`${TITLE}へんかん`);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.locator("body")).toHaveAttribute("data-save-prevented", "true");
    await page.waitForTimeout(300);
    expect(readSpec(nod)).toBe(original);
  });

  test("見出しの無いファイルの本文の先頭を # 見出しにして保存すると、その見出しを上部のタイトルで編集でき、本文には重ねて出さない", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "新しい題\n\n本文の行。\n");
    await page.goto(`/documents/${DOC.spec}`);
    await expect(titleInput(page)).toHaveCount(0);
    await clickLineEnd(page, "新しい題");
    await page.keyboard.press("Home");
    await page.keyboard.type("# ");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 新しい題\n\n本文の行。\n");
    // 本文から離れると、先頭の見出しは上部のタイトルが受け持つ
    await bodyEditor(page).blur();
    const title = titleInput(page);
    await expect(title).toHaveText("新しい題");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(bodyEditor(page)).not.toContainText("新しい題");
    await expect(bodyEditor(page)).toContainText("本文の行。");
    // タイトルを直すと見出しの行が、本文を直すと本文の行が書き換わる
    await title.click();
    await page.keyboard.press("End");
    await page.keyboard.type("改");
    await page.keyboard.press("Enter");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 新しい題改\n\n本文の行。\n");
    await clickLineEnd(page, "本文の行。");
    await page.keyboard.type("（追記）");
    await bodyEditor(page).blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 新しい題改\n\n本文の行。（追記）\n");
  });

  test("見出しの無いファイルの本文の先頭に # を打って自動で保存されても、続けた入力はその見出しの行に入る", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "新しい題\n\n本文の行。\n");
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "新しい題");
    await page.keyboard.press("Home");
    await page.keyboard.type("# ");
    await expect.poll(() => readSpec(nod)).toBe("# 新しい題\n\n本文の行。\n");
    // 保存の応答を受けて Document の詳細が更新されるのを待つ
    await page.waitForTimeout(300);
    await page.keyboard.type("改めて");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 改めて新しい題\n\n本文の行。\n");
    // 本文から離れると、先頭の見出しは上部のタイトルが受け持つ
    await bodyEditor(page).blur();
    await expect(titleInput(page)).toHaveText("改めて新しい題");
    await expect(bodyEditor(page)).not.toContainText("新しい題");
  });

  test("見出しの無い空のファイルに、改行の無い # 見出しを打って自動で保存されても、続けた入力はその見出しの行に入る", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "");
    await page.goto(`/documents/${DOC.spec}`);
    await bodyEditor(page).click();
    await page.keyboard.type("# New");
    await expect.poll(() => readSpec(nod)).toBe("# New");
    // 保存の応答を受けて Document の詳細が更新されるのを待つ
    await page.waitForTimeout(300);
    await page.keyboard.type("Title");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# NewTitle");
  });

  test("見出しの無いファイルの先頭を # 見出しにして保存したあと、見出しから本文の先頭まで選んで入力すると、選んだ範囲がその入力になる", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "Title\n\nBODY\n");
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "Title");
    await page.keyboard.press("Home");
    await page.keyboard.type("# ");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# Title\n\nBODY\n");
    await page.waitForTimeout(300);
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.type("NEWTEXT");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("NEWTEXTBODY\n");
  });

  test("先頭を # 見出しにして上部のタイトルに移ったあとの Cmd+Z（Ctrl+Z）1回で見出しにする前に戻り、前の本文の入力は残り、やり直すと見出しに戻る", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "Title\n\nBODY\n");
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await clickLineEnd(page, "BODY");
    await page.keyboard.type("-earlier");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("Title\n\nBODY-earlier\n");
    await clickLineEnd(page, "Title");
    await page.keyboard.press("Home");
    await page.keyboard.type("# ");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# Title\n\nBODY-earlier\n");
    await page.waitForTimeout(300);
    // カーソルが見出しの行から出ると、見出しは上部のタイトルが受け持つ
    await clickLineEnd(page, "BODY-earlier");
    await expect(titleInput(page)).toHaveText("Title");
    await expect(editor).not.toContainText("Title");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("Title\n\nBODY-earlier\n");
    await expect(titleInput(page)).toHaveCount(0);
    await expect(editor).toContainText("Title");
    // やり直すと見出しに戻り、上部のタイトルが受け持つ
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# Title\n\nBODY-earlier\n");
    await expect(titleInput(page)).toHaveText("Title");
    await expect(editor).not.toContainText("Title");
    // 戻し続けると、見出しにする前に戻り、次に前の本文の入力が戻る
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("Title\n\nBODY-earlier\n");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("Title\n\nBODY\n");
  });

  test("先頭の行を直して # 見出しにし、上部のタイトルに移ったあとに Cmd+Z（Ctrl+Z）を続けても、直していない本文の行を変えない", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "新しい題X\n\n本文の行。\n");
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "新しい題X");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Home");
    await page.keyboard.type("# ");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 新しい題\n\n本文の行。\n");
    await page.waitForTimeout(300);
    await clickLineEnd(page, "本文の行。");
    await expect(titleInput(page)).toHaveText("新しい題");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("新しい題\n\n本文の行。\n");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("新しい題X\n\n本文の行。\n");
  });
});

test.describe("本文の編集の競合", () => {
  test.use({ allowedConsoleErrors: [/status of 409/] });

  test("ほかで書き換えられていたら入力を残して「読み直す」を出し、読み直すと最新の mtime で保存できる", async ({ page, nod }) => {
    const external = "# 外で直した題\n\nほかの変更\n";
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("私の入力");
    writeFileSync(specPath(nod), external);
    utimesSync(specPath(nod), new Date(), new Date(Date.now() + 5_000));
    await page.keyboard.press("ControlOrMeta+s");
    const editor = bodyEditor(page);
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    await expect(editor).toContainText("私の入力");
    expect(readSpec(nod)).toBe(external);
    // 外の変更を上書きする手段は出さない
    await expect(page.getByRole("button", { name: /上書き/ })).toHaveCount(0);

    // 409 の後は、入力が止まっても本文から離れても送り直さない（外の変更を上書きしない）
    const failed = puts;
    await page.keyboard.type("続き");
    await page.waitForTimeout(1_500);
    await editor.blur();
    await page.waitForTimeout(300);
    expect(puts).toBe(failed);
    // 送り直すのは Cmd+S（Ctrl+S）。失敗した入力は保存済みとして扱わないので、送り直して再び 409 になる
    await editor.focus();
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => puts).toBe(failed + 1);
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    expect(readSpec(nod)).toBe(external);

    // タイトルの入力も、409 の後は送り直さない
    await titleInput(page).click();
    await page.keyboard.type("私の題");
    await page.getByRole("button", { name: "読み直す" }).click();
    expect(puts).toBe(failed + 1);
    await expect(editor).toContainText("ほかの変更");
    await expect(editor).not.toContainText("私の入力");
    await expect(page.getByRole("alert")).toHaveCount(0);
    // 読み直すとタイトルの入力も破棄し、ファイルの見出しをタイトルに出して、本文には重ねない
    await expect(titleInput(page)).toHaveText("外で直した題");
    await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("外で直した題");
    await expect(editor).not.toContainText("外で直した題");
    // 読み直す前の入力には Cmd+Z で戻らない
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).not.toContainText("私の入力");
    // 読み直した後の mtime で送るので、今度は 409 にならずに保存できる
    await clickLineEnd(page, "ほかの変更");
    await page.keyboard.type("と読み直した後の変更");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 外で直した題\n\nほかの変更と読み直した後の変更\n");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});

// 「読み直す」を押してから最新の内容に置き換わるまで（取得中）は、本文とタイトルに入力を受け付けない（受け付けた入力を置き換えで失わない）
test.describe("読み直しの取得中の入力", () => {
  test.use({ allowedConsoleErrors: [/status of 409/] });

  // 本文の入力の保存を 409 にして「読み直す」を出し、読み直しの取得を止めたまま押す。返す関数で取得を通す
  async function holdReload(page: Page, nod: { repo(name: string): string }): Promise<() => void> {
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("破棄する入力");
    writeExternally(nod, EXTERNAL);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: requested, resolve: arrived } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}`, async (route) => {
      if (route.request().method() === "GET") {
        arrived();
        await held;
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "読み直す" }).click();
    await requested;
    return release;
  }

  test("本文には入力・貼り付け・Undo を受け付けず、置き換わったらすぐ入力でき、その入力は保存される", async ({ page, nod }) => {
    const release = await holdReload(page, nod);
    const editor = bodyEditor(page);
    await expect(editor).toBeFocused();
    await page.keyboard.type("取得中の入力");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ControlOrMeta+z");
    await pasteImage(editor);
    await page.waitForTimeout(300);
    await expect(editor).toContainText(`${LINE}破棄する入力`);
    await expect(editor).not.toContainText("取得中の入力");
    await expect(editor).not.toContainText(/アップロード中|images\//);
    release();
    await expect(editor).toContainText("ほかの変更");
    await expect(editor).not.toContainText("破棄する入力");
    await expect(editor).toBeFocused();
    await clickLineEnd(page, "ほかの変更");
    await page.keyboard.type("と続き");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 外で直した題\n\nほかの変更と続き\n");
  });

  test("タイトルには入力を受け付けず、置き換わったら入力して保存できる", async ({ page, nod }) => {
    const release = await holdReload(page, nod);
    const title = titleInput(page);
    await title.click();
    await page.keyboard.type("取得中の題");
    await expect(title).toHaveText(TITLE);
    release();
    await expect(title).toHaveText("外で直した題");
    await title.click();
    await page.keyboard.press("End");
    await page.keyboard.type("改");
    await page.keyboard.press("Enter");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 外で直した題改\n\nほかの変更\n");
  });

  test("取得中にアプリの中で移っても、受け付けた入力は無く、ファイルを変えずに移る", async ({ page, nod }) => {
    const release = await holdReload(page, nod);
    await page.keyboard.type("取得中の入力");
    await expect(bodyEditor(page)).not.toContainText("取得中の入力");
    await documentsLink(page).click();
    await expect(page).toHaveURL(/\/documents$/);
    release();
    await page.waitForTimeout(300);
    expect(readSpec(nod)).toBe(EXTERNAL);
  });
});

// 競合（409）でない一時的な失敗（ネットワークの失敗や 500 など）は、次の入力が止まったときと本文から離れたときに送り直す
test.describe("本文の保存の一時的な失敗", () => {
  test.use({ allowedConsoleErrors: [/status of 500/] });

  test("500 の後も、入力が止まれば自動で、本文から離れればすぐ保存を試み、通ればエラーを消す", async ({ page, nod }) => {
    const original = readSpec(nod);
    // 本文の保存を次の1回だけ 500 にする
    let failNext = true;
    await page.route(`**/api/documents/${DOC.spec}/content`, (route) => {
      if (route.request().method() !== "PUT" || !failNext) return route.continue();
      failNext = false;
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "書けません" } }) });
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await page.keyboard.type("（一）");
    // 自動保存が 500 になる
    await expect(page.getByRole("alert")).toHaveText("保存できませんでした：書けません");
    expect(readSpec(nod)).toBe(original);

    // 次の入力が止まったら、自動で保存する
    await page.keyboard.type("（二）");
    await expect.poll(() => readSpec(nod), { timeout: 3_000 }).toBe(original.replace(LINE, `${LINE}（一）（二）`));
    await expect(page.getByRole("alert")).toHaveCount(0);

    // Cmd+S の保存が 500 になった後、本文から離れたら、すぐ保存する
    failNext = true;
    await page.keyboard.type("（三）");
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("alert")).toHaveText("保存できませんでした：書けません");
    expect(readSpec(nod)).toBe(original.replace(LINE, `${LINE}（一）（二）`));
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（一）（二）（三）`));
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  // 本文とタイトルのどちらに入力していても、「読み直す」を押したときは入力を送らずに破棄する
  for (const field of ["本文", "タイトル"] as const) {
    test(`500 の後に「読み直す」を押すと、${field}の入力を送らずに破棄し、ファイルと画面をファイルの内容のままにする`, async ({ page, nod }) => {
      const original = readSpec(nod);
      // 最初の保存だけ 500 にし、その後の保存は遅らせて通す（押すときに保存を送ると、読み直しの後に書かれる）
      let puts = 0;
      await page.route(`**/api/documents/${DOC.spec}/content`, async (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        puts++;
        if (puts === 1) {
          return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "書けません" } }) });
        }
        const { promise: delayed, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 400);
        await delayed;
        return route.continue();
      });
      await page.goto(`/documents/${DOC.spec}`);
      const editor = bodyEditor(page);
      const title = titleInput(page);
      if (field === "本文") {
        await clickLineEnd(page, LINE);
      } else {
        await title.click();
        await page.keyboard.press("End");
      }
      await page.keyboard.type("破棄する入力");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.getByRole("alert")).toHaveText("保存できませんでした：書けません");
      await expect(field === "本文" ? editor : title).toBeFocused();
      await page.getByRole("button", { name: "読み直す" }).click();
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(editor).toContainText(LINE);
      // 押したときに送った保存があれば、遅れて書かれるのを待つ
      await page.waitForTimeout(1_000);
      expect(puts).toBe(1);
      expect(readSpec(nod)).toBe(original);
      await expect(editor).not.toContainText("破棄する入力");
      await expect(title).toHaveText(TITLE);
      await expect(page.getByRole("alert")).toHaveCount(0);
      // 読み直した後の入力は 409 にならずに保存できる
      await clickLineEnd(page, LINE);
      await page.keyboard.type("（読み直した後）");
      await page.keyboard.press("ControlOrMeta+s");
      await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}（読み直した後）`));
    });
  }

  test.describe("送信中の読み直し", () => {
    test.use({ allowedConsoleErrors: [/status of (500|409)/] });

    test("本文から離れたときの保存の送信中に「読み直す」を押すと、その応答を受けてから読み直し、遅れて届いた失敗で読み直した後の保存を止めない", async ({ page, nod }) => {
      const original = readSpec(nod);
      // 最初の保存は 500、本文から離れたときの保存は遅れて 409 にし、その後の保存は通す
      let puts = 0;
      await page.route(`**/api/documents/${DOC.spec}/content`, async (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        puts++;
        if (puts === 1) {
          return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "書けません" } }) });
        }
        if (puts === 2) {
          const { promise: delayed, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 400);
          await delayed;
          return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code: "CONFLICT", message: "変更されています" } }) });
        }
        return route.continue();
      });
      await page.goto(`/documents/${DOC.spec}`);
      const editor = bodyEditor(page);
      await clickLineEnd(page, LINE);
      await page.keyboard.type("破棄する入力");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.getByRole("alert")).toHaveText("保存できませんでした：書けません");
      // キーボードで「読み直す」に移ると、本文から離れたので保存を送る。その送信中に押す
      await page.getByRole("button", { name: "読み直す" }).focus();
      await expect.poll(() => puts).toBe(2);
      await page.keyboard.press("Enter");
      await expect(editor).not.toContainText("破棄する入力");
      await page.waitForTimeout(600);
      await expect(page.getByRole("alert")).toHaveCount(0);
      expect(readSpec(nod)).toBe(original);
      // 読み直した後の入力は、入力が止まれば自動で保存される
      await clickLineEnd(page, LINE);
      await page.keyboard.type("（読み直した後）");
      await expect.poll(() => readSpec(nod), { timeout: 3_000 }).toBe(original.replace(LINE, `${LINE}（読み直した後）`));
    });
  });
});

// 外のエディタや LLM の CLI でファイルを書き換える。変更日時は、開いたときに読んだものと確かに違う値にする
function writeExternally(nod: { repo(name: string): string }, content: string) {
  writeFileSync(specPath(nod), content);
  utimesSync(specPath(nod), new Date(), new Date(Date.now() + 5_000));
}

// ウィンドウのフォーカスを外して戻す（ほかのアプリからこのウィンドウに戻ったとき）
const refocusWindow = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });

const EXTERNAL = "# 外で直した題\n\nほかの変更\n";

// NOD-225：未保存の変更が無いときは、ページを開いたときとウィンドウに戻ったときに外での変更を読み直す。
// 未保存の変更があるときは取り込まず、比較元の mtime も変えない（その後の保存は 409 になる）
test.describe("外での変更の読み直し", () => {
  test("未保存の変更が無ければ、ウィンドウに戻ったときに本文とタイトルを外の内容にし、その後の入力は 409 にならずに保存できる", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await expect(editor).toContainText(LINE);
    writeExternally(nod, EXTERNAL);
    await refocusWindow(page);
    await expect(editor).toContainText("ほかの変更");
    await expect(editor).not.toContainText(LINE);
    await expect(titleInput(page)).toHaveText("外で直した題");
    await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName("外で直した題");
    await expect(editor).not.toContainText("外で直した題");
    // 読み直した中身は Undo の履歴に入れない（Cmd+Z で読み直す前の本文に戻らない）
    await clickLineEnd(page, "ほかの変更");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).not.toContainText(LINE);
    // 読み直した mtime を比較元にするので、409 にならずに保存できる
    await page.keyboard.type("と続き");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 外で直した題\n\nほかの変更と続き\n");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("本文にカーソルがあるまま読み直しても、カーソルの位置と、カーソルのあるブロックを原文で見せることを保つ", async ({ page, nod }) => {
    writeFileSync(specPath(nod), BLOCKS);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await clickLineEnd(page, CODE_FIRST);
    await expect(editor).toContainText("```ts");
    const external = BLOCKS.replace("最後の段落。", "外で直した段落。");
    writeExternally(nod, external);
    await refocusWindow(page);
    await expect(editor).toContainText("外で直した段落。");
    await expect(editor).toBeFocused();
    await expect(editor).toContainText("```ts");
    await page.keyboard.type(" // 続き");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(external.replace(CODE_FIRST, `${CODE_FIRST} // 続き`));
  });

  test("開き直したときは、前に開いたときの古い中身から始めても、取り直した外の内容にする", async ({ page, nod }) => {
    await page.goto("/documents");
    await page.getByRole("link", { name: TITLE, exact: true }).click();
    const editor = bodyEditor(page);
    await expect(editor).toContainText(LINE);
    await page.goBack();
    await expect(page).toHaveURL(/\/documents$/);
    writeExternally(nod, EXTERNAL);
    await page.goForward();
    await expect(editor).toContainText("ほかの変更");
    await expect(titleInput(page)).toHaveText("外で直した題");
    await clickLineEnd(page, "ほかの変更");
    await page.keyboard.type("と続き");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 外で直した題\n\nほかの変更と続き\n");
  });
});

test.describe("未保存の変更があるときの外での変更", () => {
  test.use({ allowedConsoleErrors: [/status of 409/] });

  test("未保存の変更があれば、ウィンドウに戻っても外の内容を取り込まず、保存すると入力を残して「読み直す」を出す", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("私の入力");
    writeExternally(nod, EXTERNAL);
    await refocusWindow(page);
    await page.waitForTimeout(500);
    const editor = bodyEditor(page);
    await expect(editor).toContainText(`${LINE}私の入力`);
    await expect(titleInput(page)).toHaveText(TITLE);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    await expect(editor).toContainText(`${LINE}私の入力`);
    expect(readSpec(nod)).toBe(EXTERNAL);
    await expect(page.getByRole("button", { name: "読み直す" })).toBeVisible();
  });

  test("読み直しの取得中に入力を始めたら、届いた外の内容を取り込まない", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await expect(editor).toContainText(LINE);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: requested, resolve: arrived } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}`, async (route) => {
      if (route.request().method() === "GET") {
        arrived();
        await held;
      }
      await route.continue();
    });
    writeExternally(nod, EXTERNAL);
    await refocusWindow(page);
    await requested;
    await clickLineEnd(page, LINE);
    await page.keyboard.type("私の入力");
    release();
    await page.waitForTimeout(500);
    await expect(editor).toContainText(`${LINE}私の入力`);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    expect(readSpec(nod)).toBe(EXTERNAL);
  });
});

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// クリップボードの画像の貼り付けを、ClipboardEvent を送って再現する
async function pasteImage(target: Locator) {
  await target.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG_BASE64);
}

// ファイルのドロップを、DragEvent を送って再現する
async function dropImage(target: Locator, name: string) {
  await target.evaluate(
    (el, [b64, fileName]) => {
      const bytes = Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], fileName as string, { type: "image/png" }));
      el.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    },
    [PNG_BASE64, name],
  );
}

const IMAGE = /!\[\]\((images\/\d{8}-\d{6}-[a-z0-9]{4}\.png)\)/;

// NOD-3：画像を貼り付け・ドロップすると .md の横の images/ に保存して本文に入れる
test.describe("本文への画像の貼り付け・ドロップ", () => {
  test("本文にカーソルがあるときに画像を貼ると、カーソル位置に入り、images/ に保存されて自動で保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText(new RegExp(`${literal(LINE)}${IMAGE.source}`));
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`${literal(LINE)}${IMAGE.source}\n${literal(NEXT_LINE)}`));
    const saved = readSpec(nod);
    const rel = IMAGE.exec(saved)?.[1] as string;
    expect(existsSync(join(dirname(specPath(nod)), rel))).toBe(true);
    expect(saved.replace(IMAGE, "")).toBe(original);
  });

  test("本文にフォーカスが無いときに画像を貼ると、本文の末尾に入る", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await pasteImage(page.locator("main"));
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`^${literal(original)}${IMAGE.source}\n$`));
  });

  test("本文にカーソルがあるときに画像をドロップすると、空白を - にしたファイル名でカーソル位置に入る", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await dropImage(bodyEditor(page), "my shot.png");
    await expect.poll(() => readSpec(nod)).toContain(`${LINE}![](images/my-shot.png)\n`);
    expect(existsSync(join(dirname(specPath(nod)), "images/my-shot.png"))).toBe(true);
  });

  test("本文にフォーカスが無いときに画像をドロップすると、本文の末尾に入る", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await dropImage(bodyEditor(page).getByText(LINE, { exact: true }), "dropped.png");
    await expect.poll(() => readSpec(nod)).toBe(`${original}![](images/dropped.png)\n`);
  });

  test("アップロード中は自動保存・Cmd+S・blur のどれでも保存せず、終わったら blur を待たずに保存する", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText(/!\[アップロード中…\]\(uploading-[a-z0-9]{8}\)/);
    // 仮の文字列より前に入力して、仮の文字列の位置をずらす
    await page.keyboard.press("Home");
    await page.keyboard.type("前置き");
    await page.keyboard.press("ControlOrMeta+s");
    await page.waitForTimeout(1_500);
    await editor.blur();
    // 本文から離れると仮の文字列の行も描画した見た目にするが、壊れた画像は出さない
    await expect(editor).toContainText("アップロード中…");
    await expect(editor.locator("img[src]")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(puts).toBe(0);
    expect(readSpec(nod)).toBe(original);
    release();
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`前置き${literal(LINE)}${IMAGE.source}\n`));
    expect(readSpec(nod)).not.toContain("uploading-");
    // 終わったら画像の参照に置き換わり、カーソルの無い行なので画像として読み込まれる
    await expect.poll(() => editor.locator("img[src]").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(editor).not.toBeFocused();
  });

  test("画像を貼ったあとの Cmd+Z（Ctrl+Z）は画像の挿入だけを戻して前の入力を残し、やり直すと画像が戻る", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（前）");
    const typed = original.replace(LINE, `${LINE}（前）`);
    await expect.poll(() => readSpec(nod)).toBe(typed);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    const pasted = new RegExp(`${literal(LINE)}（前）${IMAGE.source}\n${literal(NEXT_LINE)}`);
    await expect.poll(() => readSpec(nod)).toMatch(pasted);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).not.toContainText("images/");
    await expect(editor).toContainText(`${LINE}（前）`);
    await expect.poll(() => readSpec(nod)).toBe(typed);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => readSpec(nod)).toMatch(pasted);
  });

  test("アップロード中に Cmd+Z（Ctrl+Z）で戻した画像は、アップロードが終わってからやり直しても、仮の文字列をファイルに書かない", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText("アップロード中…");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).not.toContainText("アップロード中…");
    const uploaded = page.waitForResponse((res) => res.url().endsWith(`/api/documents/${DOC.spec}/assets`));
    release();
    await uploaded;
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.keyboard.press("ControlOrMeta+s");
    await page.waitForTimeout(1_500);
    expect(readSpec(nod)).not.toContain("uploading-");
    expect(readSpec(nod).replace(IMAGE, "")).toBe(original);
  });

  test("アップロード中の画像の行を消し、アップロードが終わってから Cmd+Z（Ctrl+Z）で戻すと、仮の文字列ではなく画像の参照を保存する", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText("アップロード中…");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Backspace");
    await expect(editor).not.toContainText(LINE);
    const uploaded = page.waitForResponse((res) => res.url().endsWith(`/api/documents/${DOC.spec}/assets`));
    release();
    await uploaded;
    // アップロードが終わったら、行を消したことが自動で保存される
    await expect.poll(() => readSpec(nod)).not.toContain(LINE);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toContainText(LINE);
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toContain(LINE);
    const saved = readSpec(nod);
    expect(saved).not.toContain("uploading-");
    expect(saved).toMatch(new RegExp(`${literal(LINE)}${IMAGE.source}\n${literal(NEXT_LINE)}`));
    expect(saved.replace(IMAGE, "")).toBe(original);
    await expect(editor).not.toContainText("アップロード中…");
  });

  // 仮の文字列の一部だけを変えてから戻すと、戻した編集で仮の文字列が元どおりになる
  for (const variant of ["閉じ括弧を消す", "中に1文字入れる"] as const) {
    test(`アップロード中に仮の文字列の${variant}編集をし、アップロードが終わってから Cmd+Z（Ctrl+Z）で戻すと、仮の文字列ではなく画像の参照を保存する`, async ({ page, nod }) => {
      const original = readSpec(nod);
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(`/documents/${DOC.spec}`);
      await clickLineEnd(page, LINE);
      const editor = bodyEditor(page);
      await pasteImage(editor);
      await expect(editor).toContainText("アップロード中…");
      if (variant === "閉じ括弧を消す") {
        await page.keyboard.press("Backspace");
      } else {
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.type("x");
      }
      const uploaded = page.waitForResponse((res) => res.url().endsWith(`/api/documents/${DOC.spec}/assets`));
      release();
      await uploaded;
      // アップロードの終わりを受け終えるのを待つ
      await page.waitForTimeout(300);
      await page.keyboard.press("ControlOrMeta+z");
      await page.keyboard.press("ControlOrMeta+s");
      await expect.poll(() => readSpec(nod), IMMEDIATE).toMatch(new RegExp(`${literal(LINE)}${IMAGE.source}\n${literal(NEXT_LINE)}`));
      const saved = readSpec(nod);
      expect(saved).not.toContain("uploading-");
      expect(saved.replace(IMAGE, "")).toBe(original);
    });
  }

  test("アップロード中の画像の行を消し、終わってから Cmd+Z（Ctrl+Z）で戻してやり直すと画像の参照も一緒に消え、また戻すと画像の参照が1つ戻る", async ({ page, nod }) => {
    const original = readSpec(nod);
    const deleted = original.replace(LINE, "");
    const restored = new RegExp(`${literal(LINE)}${IMAGE.source}\n${literal(NEXT_LINE)}`);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText("アップロード中…");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Backspace");
    await expect(editor).not.toContainText(LINE);
    release();
    await expect.poll(() => readSpec(nod)).toBe(deleted);
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toMatch(restored);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(deleted);
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toMatch(restored);
    const saved = readSpec(nod);
    expect(saved.match(new RegExp(IMAGE.source, "g"))).toHaveLength(1);
    expect(saved.replace(IMAGE, "")).toBe(original);
  });

  test("関連 Issue の入力欄への貼り付けは本文に取らない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.getByRole("button", { name: "Issue をリンク" }).click();
    await pasteImage(page.getByRole("textbox", { name: "リンクする Issue ID" }));
    await expect(bodyEditor(page)).not.toContainText("アップロード中");
    await expect(page.getByRole("textbox", { name: "リンクする Issue ID" })).toBeFocused();
    expect(readSpec(nod)).toBe(original);
  });
});

test.describe("本文への画像のアップロードの失敗", () => {
  test.use({ allowedConsoleErrors: [/status of 400/] });

  test("アップロードに失敗したらその画像の仮の文字列だけを消してエラーを出し、ほかの入力は残す", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.route(`**/api/documents/${DOC.spec}/assets`, (route) =>
      route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: { code: "INVALID", message: "画像ではありません" } }) }),
    );
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（残る）");
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(page.getByRole("alert")).toHaveText("画像を保存できませんでした：画像ではありません");
    await expect(editor).not.toContainText("uploading-");
    await expect(editor).toContainText(`${LINE}（残る）`);
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}（残る）`));
  });

  test("本文にフォーカスが無いときに貼った画像のアップロードに失敗したら、そのために足した改行も消し、ファイルを変えない", async ({ page, nod }) => {
    await page.route(`**/api/documents/${DOC.spec}/assets`, (route) =>
      route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: { code: "INVALID", message: "画像ではありません" } }) }),
    );
    // 改行で終わるファイルと、改行で終わらないファイル
    for (const content of [readSpec(nod), "# 検索 API の高速化 設計\n\n改行で終わらない行"]) {
      writeFileSync(specPath(nod), content);
      await page.goto(`/documents/${DOC.spec}`);
      await expect(bodyEditor(page)).toBeVisible();
      await pasteImage(page.locator("main"));
      await expect(page.getByRole("alert")).toHaveText("画像を保存できませんでした：画像ではありません");
      await page.waitForTimeout(1_500);
      expect(readSpec(nod)).toBe(content);
    }
  });
});

// サイドバーの Documents（アプリの中のページの移動）
const documentsLink = (page: Page) => page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "Documents" });
const DOC_URL = new RegExp(`/documents/${DOC.spec}$`);

// NOD-225：アプリの中でページを移るときは、未保存の変更を保存してから移る。保存に失敗したら元のページに留まる
test.describe("ページを移るときの保存", () => {
  test("自動保存の待ち時間の前にサイドバーで移ると、保存が確定してから移る", async ({ page, nod }) => {
    const original = readSpec(nod);
    // 保存の応答を遅らせる（確定を待たずに移ると、移った時点ではファイルに入力が無い）
    await page.route(`**/api/documents/${DOC.spec}/content`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（移る前）");
    await documentsLink(page).click();
    await expect(page).toHaveURL(/\/documents$/);
    expect(readSpec(nod)).toBe(original.replace(LINE, `${LINE}（移る前）`));
  });

  test("画像のアップロード中に移ろうとすると、仮の文字列を保存せず、終わるのを待って保存してから移る", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await pasteImage(bodyEditor(page));
    await expect(bodyEditor(page)).toContainText(/!\[アップロード中…\]\(uploading-[a-z0-9]{8}\)/);
    await documentsLink(page).click();
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(DOC_URL);
    expect(readSpec(nod)).toBe(original);
    release();
    await expect(page).toHaveURL(/\/documents$/);
    expect(readSpec(nod).replace(IMAGE, "")).toBe(original);
    expect(readSpec(nod)).toMatch(new RegExp(`${literal(LINE)}${IMAGE.source}\n`));
  });
});

test.describe("ページを移るときの保存の失敗", () => {
  // 2つ以上の要素を並べると Playwright が [値, 設定] と読むので、1つの正規表現にまとめる
  test.use({ allowedConsoleErrors: [/status of (500|409)/] });

  test("保存に失敗したら入力とエラーを出したまま留まり、失敗のまま移ろうとしても保存を試み、通るようになれば保存して移る", async ({ page, nod }) => {
    const original = readSpec(nod);
    let puts = 0;
    await page.route(`**/api/documents/${DOC.spec}/content`, (route) => {
      puts++;
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "書けません" } }) });
    });
    await page.goto("/documents");
    await page.getByRole("link", { name: TITLE, exact: true }).click();
    await expect(page).toHaveURL(DOC_URL);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（残す）");
    await documentsLink(page).click();
    const editor = bodyEditor(page);
    await expect(page.getByRole("alert")).toHaveText("保存できませんでした：書けません");
    await expect(page).toHaveURL(DOC_URL);
    await expect(editor).toContainText(`${LINE}（残す）`);
    expect(readSpec(nod)).toBe(original);

    // 失敗のまま移ろうとしても（ブラウザの戻るでも）、保存を試み、通らなければ留まる
    const failed = puts;
    await page.goBack();
    await expect.poll(() => puts).toBe(failed + 1);
    await expect(page.getByRole("alert")).toHaveText("保存できませんでした：書けません");
    await expect(page).toHaveURL(DOC_URL);
    await expect(editor).toContainText(`${LINE}（残す）`);
    expect(readSpec(nod)).toBe(original);

    // 保存が通るようになれば、保存してから移る
    await page.unroute(`**/api/documents/${DOC.spec}/content`);
    await documentsLink(page).click();
    await expect(page).toHaveURL(/\/documents$/);
    expect(readSpec(nod)).toBe(original.replace(LINE, `${LINE}（残す）`));
  });

  test("ほかでファイルが変わっていて保存が 409 になったら、入力と「読み直す」を出したまま留まる", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("私の入力");
    writeExternally(nod, EXTERNAL);
    await documentsLink(page).click();
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    await expect(page).toHaveURL(DOC_URL);
    await expect(bodyEditor(page)).toContainText(`${LINE}私の入力`);
    await expect(page.getByRole("button", { name: "読み直す" })).toBeVisible();
    expect(readSpec(nod)).toBe(EXTERNAL);
  });
});

// ページで出た確認の種類を記録し、離れるのを取り消す（ページに留まる）
function dismissDialogs(page: Page): string[] {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  return dialogs;
}

// 再読み込みする。離れるのを取り消すと再読み込みは終わらないので、終わりを待たない
const startReload = (page: Page) => page.evaluate(() => void setTimeout(() => location.reload()));

// NOD-225：再読み込みやタブを閉じるとき、未保存の入力かアップロード中があれば、すぐ保存を試みて離れてよいかを確かめる。
// Chromium は利用者の操作のあったページでしか確かめないので、どのテストもクリックと入力のあとに再読み込みする
test.describe("再読み込みやタブを閉じるとき", () => {
  test("保存が終わっていれば、確かめずに再読み込みする", async ({ page }) => {
    const dialogs = dismissDialogs(page);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const saved = page.waitForResponse((res) => res.request().method() === "PUT" && res.url().endsWith(`/api/documents/${DOC.spec}/content`));
    await page.keyboard.type("（保存済み）");
    await saved;
    await page.reload();
    await expect(bodyEditor(page)).toContainText(`${LINE}（保存済み）`);
    expect(dialogs).toEqual([]);
  });

  test("自動保存の待ち時間の前に再読み込みすると、すぐ保存を試みて確かめ、留まると入力が残り、保存の結果を受けて続きも保存できる", async ({ page, nod }) => {
    const original = readSpec(nod);
    const dialogs = dismissDialogs(page);
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（離れる前）");
    await startReload(page);
    await expect.poll(() => dialogs).toEqual(["beforeunload"]);
    // 離れる直前に、自動保存の待ち時間を待たずに送っている
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（離れる前）`));
    const editor = bodyEditor(page);
    await expect(page).toHaveURL(DOC_URL);
    await expect(editor).toContainText(`${LINE}（離れる前）`);
    // 自動保存と二重に送らない（同じ中身を古い mtime で送って 409 にならない）
    await page.waitForTimeout(1_500);
    expect(puts).toBe(1);
    await expect(page.getByRole("alert")).toHaveCount(0);
    // 送った保存の応答で比較元を進めているので、続きも 409 にならずに保存できる
    await clickLineEnd(page, `${LINE}（離れる前）`);
    await page.keyboard.type("と続き");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（離れる前）と続き`));
  });

  test("画像のアップロード中に再読み込みすると、仮の文字列を保存せずに確かめる", async ({ page, nod }) => {
    const original = readSpec(nod);
    const dialogs = dismissDialogs(page);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText(/!\[アップロード中…\]\(uploading-[a-z0-9]{8}\)/);
    await startReload(page);
    await expect.poll(() => dialogs).toEqual(["beforeunload"]);
    await page.waitForTimeout(300);
    expect(readSpec(nod)).toBe(original);
    release();
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`${literal(LINE)}${IMAGE.source}\n`));
    expect(readSpec(nod)).not.toContain("uploading-");
  });
});

// NOD-225：改行が CRLF のファイルは CRLF のまま保存する（エディタは改行を \n にそろえて持つ）。
// LF のファイルが LF のままであることは、ファイル全体を比べるほかのテストで確かめている
function writeCrlf(nod: { repo(name: string): string }): string {
  const content = readSpec(nod).replace(/\n/g, "\r\n");
  writeFileSync(specPath(nod), content);
  return content;
}

test.describe("CRLF のファイルの保存", () => {
  test("1語を直すと直した行だけが変わり、足した行も含めてすべての行が CRLF のまま保存される", async ({ page, nod }) => {
    const original = writeCrlf(nod);
    await page.goto(`/documents/${DOC.spec}`);
    // 「200ms」の「200」を「150」に直す
    await clickBeforeChar(page, bodyEditor(page).getByText(LINE, { exact: true }), LINE.indexOf("200ms"));
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.type("150");
    const fixed = LINE.replace("200ms", "150ms");
    await bodyEditor(page).blur();
    // ファイル全体のバイトを比べる。直した行のほかは変わらず、どの行の改行も CRLF のまま
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, fixed));

    await clickLineEnd(page, fixed);
    await page.keyboard.press("Enter");
    await page.keyboard.type("足した行");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${fixed}\r\n足した行`));
  });

  test("タイトルを直しても、すべての行が CRLF のまま保存される", async ({ page, nod }) => {
    const original = writeCrlf(nod);
    await page.goto(`/documents/${DOC.spec}`);
    const title = titleInput(page);
    await clickBeforeChar(page, title, TITLE.indexOf("設計"));
    await page.keyboard.type("新");
    await page.keyboard.press("Enter");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(`# ${TITLE}`, "# 検索 API の高速化 新設計"));
  });

  test("画像を貼って本文の末尾に入る行も CRLF で保存される", async ({ page, nod }) => {
    const original = writeCrlf(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await pasteImage(page.locator("main"));
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`^${literal(original)}${IMAGE.source}\r\n$`));
  });

  test("開いて本文とタイトルに入って離れただけでは、保存しない", async ({ page, nod }) => {
    const original = writeCrlf(nod);
    const past = new Date(Date.now() - 60_000);
    utimesSync(specPath(nod), past, past);
    const mtime = statSync(specPath(nod)).mtimeMs;
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await titleInput(page).click();
    await titleInput(page).blur();
    await page.waitForTimeout(1_500);
    expect(puts).toBe(0);
    expect(readSpec(nod)).toBe(original);
    expect(statSync(specPath(nod)).mtimeMs).toBe(mtime);
  });
});

test.describe("CRLF のファイルの読み直し", () => {
  test.use({ allowedConsoleErrors: [/status of 409/] });

  test("読み直した後も、離れただけでは保存せず、直すと CRLF のまま保存される", async ({ page, nod }) => {
    writeCrlf(nod);
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("私の入力");
    const external = "# 外で直した題\r\n\r\nほかの変更\r\n続きの行\r\n";
    writeFileSync(specPath(nod), external);
    utimesSync(specPath(nod), new Date(), new Date(Date.now() + 5_000));
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    await page.getByRole("button", { name: "読み直す" }).click();
    const editor = bodyEditor(page);
    await expect(editor).toContainText("ほかの変更");
    const failed = puts;
    // 読み直した本文とタイトルに入って離れても、改行コードの違いだけで保存しない
    await clickLineEnd(page, "ほかの変更");
    await titleInput(page).click();
    await titleInput(page).blur();
    await page.waitForTimeout(1_500);
    expect(puts).toBe(failed);
    expect(readSpec(nod)).toBe(external);

    await clickLineEnd(page, "ほかの変更");
    await page.keyboard.type("と直した");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 外で直した題\r\n\r\nほかの変更と直した\r\n続きの行\r\n");
  });
});

// NOD-225：カーソルの無い行は記号を隠して描画した見た目で出し、カーソルのある行だけ記号を見せる
const RICH_PLAIN = ["一行目の文。", "二行目の文。", "三行目の文。"];
const RICH_MARKED = "本文の**太字の語**と*斜体の語*と~~消した語~~と`コードの語`を含む行。";
const RICH_LINK = "[リンクの文字](https://example.com/)を含む行。";
const RICH = `# 検索 API の高速化 設計

## 描画の確認

${RICH_PLAIN.join("\n")}

${RICH_MARKED}
${RICH_LINK}

- 箇条書きの項目
- [ ] 未完了のタスク
- [x] 完了したタスク

1. 番号付きの項目

> 引用の行

---

![図](images/fig.png)

![空白を含む図](<images/my shot.png>)

<!-- 公開前に消す -->

<b>太字のタグ</b>はそのまま。
`;

// spec の Document のファイルを、描画する要素をそろえた本文と、それが参照する画像に書き換える
function writeRich(nod: { repo(name: string): string }) {
  writeFileSync(specPath(nod), RICH);
  const images = join(dirname(specPath(nod)), "images");
  mkdirSync(images, { recursive: true });
  for (const name of ["fig.png", "my shot.png"]) writeFileSync(join(images, name), Buffer.from(PNG_BASE64, "base64"));
}

const css = (target: Locator, property: string) => target.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);

// 文字の色と、その要素の後ろにある背景の色とのコントラスト比（WCAG の相対輝度で計算する）
function contrastRatio(target: Locator): Promise<number> {
  return target.evaluate((el) => {
    const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
    const luminance = ([r = 0, g = 0, b = 0]: number[]) => {
      const linear = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    let background = [255, 255, 255];
    for (let e: Element | null = el; e; e = e.parentElement) {
      const c = channels(getComputedStyle(e).backgroundColor);
      if (c.length === 3 || (c[3] ?? 0) > 0) {
        background = c.slice(0, 3);
        break;
      }
    }
    const [a, b] = [luminance(channels(getComputedStyle(el).color)), luminance(background)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

test.describe("本文の描画", () => {
  test("カーソルの無い行は、記号を隠して見出し・強調・リンク・リスト・タスク・引用・区切り線・画像を描画した見た目で出す", async ({ page, nod }) => {
    writeRich(nod);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    const plain = editor.getByText(RICH_PLAIN[0] as string, { exact: true });
    await expect(plain).toBeVisible();
    for (const mark of ["## 描画の確認", "**", "~~", "`", "[リンクの文字]", "](https://example.com/)", "- 箇条書き", "[ ]", "[x]", "> 引用", "---", "![図]"]) {
      await expect(editor).not.toContainText(mark);
    }
    await expect(editor).toContainText("本文の太字の語と斜体の語と消した語とコードの語を含む行。");
    await expect(editor).toContainText("リンクの文字を含む行。");
    await expect(editor).toContainText("1. 番号付きの項目");

    const headingSize = Number.parseFloat(await css(editor.getByText("描画の確認", { exact: true }), "font-size"));
    expect(headingSize).toBeGreaterThan(Number.parseFloat(await css(plain, "font-size")));
    expect(Number(await css(editor.getByText("太字の語", { exact: true }), "font-weight"))).toBeGreaterThanOrEqual(600);
    expect(await css(editor.getByText("斜体の語", { exact: true }), "font-style")).toBe("italic");
    expect(await css(editor.getByText("消した語", { exact: true }), "text-decoration-line")).toContain("line-through");
    expect(await css(editor.getByText("コードの語", { exact: true }), "font-family")).toContain("IBM Plex Mono");
    const ink = await css(plain, "color");
    expect(await css(editor.getByText("リンクの文字", { exact: true }), "color")).not.toBe(ink);
    expect(await css(editor.getByText("引用の行", { exact: true }), "color")).not.toBe(ink);

    const tasks = editor.getByRole("checkbox");
    await expect(tasks).toHaveCount(2);
    await expect(tasks.nth(0)).not.toBeChecked();
    await expect(tasks.nth(1)).toBeChecked();

    // 画像の src は .md からの相対パスとして server の配信 URL に解決する（<> で囲んだ空白を含むパスも）
    for (const name of ["図", "空白を含む図"]) {
      const image = editor.getByRole("img", { name, exact: true });
      await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }

    // HTML コメントは記号も含めて隠さず、本文と違う、背景に対して読める色で出す
    const comment = editor.getByText("<!-- 公開前に消す -->", { exact: true });
    await expect(comment).toBeVisible();
    expect(await css(comment, "color")).not.toBe(ink);
    expect(await contrastRatio(comment)).toBeGreaterThanOrEqual(4.5);
    // 生の HTML は文字のまま出し、要素として描画しない
    await expect(editor.getByText("<b>太字のタグ</b>はそのまま。", { exact: true })).toBeVisible();
    await expect(editor.locator("b")).toHaveCount(0);
  });

  test("カーソルのある行だけ記号を見せ、本文から離れるとすべての行を描画した見た目に戻り、ファイルは変わらない", async ({ page, nod }) => {
    writeRich(nod);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await clickLineEnd(page, "本文の太字の語と斜体の語と消した語とコードの語を含む行。");
    await expect(editor).toContainText(RICH_MARKED);
    await expect(editor).not.toContainText("## 描画の確認");
    await expect(editor).not.toContainText("[リンクの文字]");

    await page.keyboard.press("ArrowDown");
    await expect(editor).toContainText(RICH_LINK);
    await expect(editor).not.toContainText("**");
    // 画像をクリックすると、その行にカーソルが置かれて原文が見える
    await editor.getByRole("img", { name: "図", exact: true }).click();
    await expect(editor).toContainText("![図](images/fig.png)");
    await expect(editor).not.toContainText("[リンクの文字]");

    await editor.blur();
    await expect(editor).not.toContainText("[リンクの文字]");
    await expect(editor.getByText("リンクの文字", { exact: true })).toBeVisible();
    // 記号を出し入れしても文書は変えないので、自動保存の待ち時間を過ぎてもファイルは原文のまま
    await page.waitForTimeout(1_500);
    expect(readSpec(nod)).toBe(RICH);
  });

  test("記号を隠した行を編集して保存しても、記号は原文のまま残り、編集した所だけが変わる", async ({ page, nod }) => {
    writeRich(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "本文の太字の語と斜体の語と消した語とコードの語を含む行。");
    await page.keyboard.type("（追記）");
    await bodyEditor(page).blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(RICH.replace(RICH_MARKED, `${RICH_MARKED}（追記）`));
  });

  test("カーソルを段落に出し入れしても、段落の各行の位置と高さが変わらない", async ({ page, nod }) => {
    writeRich(nod);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    const boxes = () => Promise.all(RICH_PLAIN.map((line) => editor.getByText(line, { exact: true }).boundingBox()));
    const before = await boxes();
    // 原文の行のまま、1行ずつ下に並ぶ
    for (const [i, box] of before.entries()) {
      if (i > 0) expect(box?.y).toBeGreaterThanOrEqual((before[i - 1]?.y ?? 0) + (before[i - 1]?.height ?? 0));
    }
    await editor.getByText(RICH_PLAIN[1] as string, { exact: true }).click();
    await expect(editor).toBeFocused();
    expect(await boxes()).toEqual(before);
    // 段落の外（記号を見せる見出しの行）にカーソルを移す
    await clickLineEnd(page, "描画の確認");
    await expect(editor).toContainText("## 描画の確認");
    expect(await boxes()).toEqual(before);
    await editor.blur();
    await expect(editor).not.toContainText("## 描画の確認");
    expect(await boxes()).toEqual(before);
  });

  test("ラベルの空のリンクがあっても、ほかの行を描画した見た目で出す", async ({ page, nod }) => {
    writeFileSync(specPath(nod), "# 検索 API の高速化 設計\n\n## 描画の確認\n\n[](/issues)を含む行。\n\n- [ ] 報告\n");
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await expect(editor.getByRole("checkbox", { name: "報告" })).toHaveCount(1);
    await expect(editor).not.toContainText("## 描画の確認");
    await expect(editor).not.toContainText("[](/issues)");
    await expect(editor).toContainText("を含む行。");
  });

  test("引用の中の表と、リストの項目の中のコードブロックも描画し、引用の中の表のセルを押すとその原文の位置に入力される", async ({ page, nod }) => {
    const content = "# 検索 API の高速化 設計\n\n前の段落。\n\n> | 引用の表 | 値 |\n> | --- | --- |\n> | 中の項目 | はい |\n\n- ```js\n  const nested = 1;\n  ```\n\n後の段落。\n";
    writeFileSync(specPath(nod), content);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    const table = editor.getByRole("table");
    await expect(table).toHaveCount(1);
    await expect(table.getByRole("columnheader")).toHaveText(["引用の表", "値"]);
    await expect(table.getByRole("cell")).toHaveText(["中の項目", "はい"]);
    await expect(editor).not.toContainText("| 引用の表");
    await expect(editor).not.toContainText("```");
    const code = editor.getByText("const nested = 1;", { exact: true });
    await expect(code).toBeVisible();
    expect(await css(code, "font-family")).toContain("IBM Plex Mono");

    await clickBeforeChar(page, table.getByRole("cell", { name: "中の項目", exact: true }), 1);
    await expect(editor).toContainText("> | 中の項目 | はい |");
    await page.keyboard.type("X");
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(content.replace("中の項目", "中Xの項目"));
  });
});

// NOD-225：表とコードブロックは、カーソルが無いときは描画し、カーソルが入ったらブロックごと原文で見せる
const TABLE_ROW = "| 検索件数 | 1\\|2 |  |";
const CODE_FIRST = "const limit = 200;";
const CODE_LAST = "const offset = 0;";
const INDENTED = "indented_code();";
const BLOCKS = `# 検索 API の高速化 設計

## 表とコード

表の前の段落。

| 項目 | 値 | 備考 |
| :--- | ---: | :---: |
${TABLE_ROW}
| **速度** | \`p95\` | [詳細](https://example.com/) |
件数なし | 3

コードの前の段落。

\`\`\`ts
${CODE_FIRST}
${CODE_LAST}
\`\`\`

最後の段落。

    ${INDENTED}
`;

// 要素の文字の index 番目の1文字が画面に占める範囲（セルの罫線や余白を含まない、文字そのものの位置）
function charBox(target: Locator, index: number) {
  return target.evaluate((el, i) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let rest = i;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (rest < length) {
        const range = document.createRange();
        range.setStart(node, rest);
        range.setEnd(node, rest + 1);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y, width, height };
      }
      rest -= length;
    }
    throw new Error(`${i} 文字目が無い`);
  }, index);
}

// 要素の index 番目の文字の左寄り（その文字の直前にカーソルが置かれる位置）をクリックする
async function clickBeforeChar(page: Page, target: Locator, index: number) {
  const box = await charBox(target, index);
  await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2);
}

test.describe("本文の表とコードブロック", () => {
  test.beforeEach(({ nod }) => writeFileSync(specPath(nod), BLOCKS));

  test("カーソルが無いとき、表は列のそろった表で、コードブロックは記号を隠した等幅のブロックで出す", async ({ page }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    const table = editor.getByRole("table");
    await expect(table).toBeVisible();
    await expect(table.getByRole("columnheader")).toHaveText(["項目", "値", "備考"]);
    const rows = table.getByRole("row");
    await expect(rows).toHaveCount(4);
    // エスケープした \| は | として、空のセルと、端の | の無い行の足りないセルは空のセルとして出す
    await expect(rows.nth(1).getByRole("cell")).toHaveText(["検索件数", "1|2", ""]);
    await expect(rows.nth(2).getByRole("cell")).toHaveText(["速度", "p95", "詳細"]);
    await expect(rows.nth(3).getByRole("cell")).toHaveText(["件数なし", "3", ""]);
    for (const mark of ["| 項目", ":---", "---:", "**速度**", "`p95`", "[詳細]", "```"]) await expect(editor).not.toContainText(mark);

    // 列ごとに左端がそろい、区切りの行の :--- ---: :---: のとおりにそろえる
    const left = async (row: number, column: number) => (await rows.nth(row).getByRole(row === 0 ? "columnheader" : "cell").nth(column).boundingBox())?.x;
    for (const column of [0, 1, 2]) {
      for (const row of [1, 2, 3]) expect(await left(row, column)).toBe(await left(0, column));
    }
    expect(await css(rows.nth(1).getByRole("cell").nth(0), "text-align")).toBe("left");
    expect(await css(rows.nth(1).getByRole("cell").nth(1), "text-align")).toBe("right");
    expect(await css(rows.nth(1).getByRole("cell").nth(2), "text-align")).toBe("center");

    // セルの中の強調・インラインのコード・リンクは、本文の行と同じく描画する
    const ink = await css(editor.getByText("表の前の段落。", { exact: true }), "color");
    expect(Number(await css(table.getByText("速度", { exact: true }), "font-weight"))).toBeGreaterThanOrEqual(600);
    expect(await css(table.getByText("p95", { exact: true }), "font-family")).toContain("IBM Plex Mono");
    expect(await css(table.getByText("詳細", { exact: true }), "color")).not.toBe(ink);

    // コードブロックは、開始・終了の記号と言語名を隠し、中身を等幅の書体と背景で出す。字下げのコードは字下げを隠し、
    // フェンスのコードの中身と同じ位置から出す
    for (const text of [CODE_FIRST, CODE_LAST, INDENTED]) {
      const code = editor.getByText(text, { exact: true });
      await expect(code).toBeVisible();
      expect(await css(code, "font-family")).toContain("IBM Plex Mono");
      expect(await css(code, "background-color")).not.toBe(await css(editor.getByText("表の前の段落。", { exact: true }), "background-color"));
    }
    const textLeft = async (text: string) => {
      const code = editor.getByText(text, { exact: true });
      return (await charBox(code, (await code.textContent())?.indexOf(text) ?? 0)).x;
    };
    expect(await textLeft(INDENTED)).toBe(await textLeft(CODE_FIRST));
  });

  test("表の2行目のセルの文字をクリックすると表全体が原文になり、入力はファイルのそのセルの位置に入る", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    // 「検索件数」の「件」の直前をクリックする
    await clickBeforeChar(page, editor.getByRole("cell", { name: "検索件数", exact: true }), 2);
    await expect(editor).toBeFocused();
    await expect(editor.getByRole("table")).toHaveCount(0);
    for (const raw of ["| 項目 | 値 | 備考 |", "| :--- | ---: | :---: |", TABLE_ROW, "| **速度** | `p95` | [詳細](https://example.com/) |", "件数なし | 3"]) {
      await expect(editor).toContainText(raw);
    }
    // コードブロックは描画したまま
    await expect(editor).not.toContainText("```");
    await page.keyboard.type("（新）");
    await editor.blur();
    // 本文から離れると表の描画に戻り、ファイルはそのセルの位置だけが変わる
    await expect(editor.getByRole("cell", { name: "検索（新）件数", exact: true })).toBeVisible();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(BLOCKS.replace(TABLE_ROW, "| 検索（新）件数 | 1\\|2 |  |"));
  });

  test("表の空のセル、エスケープした | の隣、セルの余白をクリックしても、そのセルの原文の位置に入力される", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    const row = () => editor.getByRole("row").nth(1).getByRole("cell");
    // 空のセル
    await row().nth(2).click();
    await page.keyboard.type("空");
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(BLOCKS.replace(TABLE_ROW, "| 検索件数 | 1\\|2 | 空 |"));
    // 「1|2」の「2」の直前（原文では \| の後ろ）
    await clickBeforeChar(page, row().nth(1), 2);
    await page.keyboard.type("x");
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(BLOCKS.replace(TABLE_ROW, "| 検索件数 | 1\\|x2 | 空 |"));
    // セルの文字の右の余白はそのセルの文字の末尾
    const cell = await row().nth(0).boundingBox();
    if (!cell) throw new Error("セルが見えない");
    await page.mouse.click(cell.x + cell.width - 3, cell.y + cell.height / 2);
    await page.keyboard.type("末");
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(BLOCKS.replace(TABLE_ROW, "| 検索件数末 | 1\\|x2 | 空 |"));
  });

  test("コードブロックの中をクリックすると開始・終了の記号を含む原文になり、入力はファイルの対応する位置に入り、外に出ると描画に戻る", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    // 最後の行の末尾（隠した終了の記号の手前）と、1行目の文字の間
    await clickLineEnd(page, CODE_LAST);
    await expect(editor.getByText("```ts", { exact: true })).toBeVisible();
    await expect(editor.getByText("```", { exact: true })).toBeVisible();
    // 表は描画したまま
    await expect(editor.getByRole("table")).toBeVisible();
    await page.keyboard.type(" // 末尾");
    await editor.blur();
    await expect(editor).not.toContainText("```");
    await clickBeforeChar(page, editor.getByText(CODE_FIRST, { exact: true }), "const ".length);
    await page.keyboard.type("new_");
    await expect(editor.getByText("```ts", { exact: true })).toBeVisible();
    // 矢印でブロックの外（終了の記号の次の空行）に出ると描画に戻る
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(editor).not.toContainText("```");
    await expect(editor).toBeFocused();
    await editor.blur();
    await expect
      .poll(() => readSpec(nod), IMMEDIATE)
      .toBe(BLOCKS.replace(CODE_FIRST, `const new_limit = 200;`).replace(CODE_LAST, `${CODE_LAST} // 末尾`));
  });

  test("矢印のキーで表やコードブロックに入っても、ブロックごと原文になる", async ({ page }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await clickLineEnd(page, "表の前の段落。");
    await page.keyboard.press("ArrowDown");
    await expect(editor.getByRole("table")).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(editor.getByRole("table")).toHaveCount(0);
    await expect(editor).toContainText("| :--- | ---: | :---: |");
    // 下から上へ入るときも同じ
    await clickLineEnd(page, "コードの前の段落。");
    await expect(editor.getByRole("table")).toBeVisible();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(editor.getByRole("table")).toHaveCount(0);

    await clickLineEnd(page, "コードの前の段落。");
    await page.keyboard.press("ArrowDown");
    await expect(editor).not.toContainText("```");
    await page.keyboard.press("ArrowDown");
    await expect(editor.getByText("```ts", { exact: true })).toBeVisible();
    await clickLineEnd(page, "最後の段落。");
    await page.keyboard.press("ArrowUp");
    await expect(editor).not.toContainText("```");
    await page.keyboard.press("ArrowUp");
    await expect(editor.getByText("```ts", { exact: true })).toBeVisible();
  });

  test("原文にセルの足りない行の空のセルを押して入力すると、隣のセルの文字に混ぜず、そのセルに入る", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    // 「件数なし | 3」の行（端の | が無く、3つめのセルが原文に無い）の3つめのセル。日本語の変換で入れる
    await editor.getByRole("row").nth(3).getByRole("cell").nth(2).click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "した", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "下" });
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(BLOCKS.replace("件数なし | 3\n", "件数なし | 3 | 下\n"));
    await expect(editor.getByRole("row").nth(3).getByRole("cell")).toHaveText(["件数なし", "3", "下"]);

    // 端の | のある行で、2つ足りないセルの後ろのほう
    const short = "| 一 | 二 | 三 |\n| --- | --- | --- |\n| あ |\n";
    writeFileSync(specPath(nod), short);
    await page.goto(`/documents/${DOC.spec}`);
    await editor.getByRole("row").nth(1).getByRole("cell").nth(2).click();
    await page.keyboard.type("Y");
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("| 一 | 二 | 三 |\n| --- | --- | --- |\n| あ | | Y\n");
    await expect(editor.getByRole("row").nth(1).getByRole("cell")).toHaveText(["あ", "", "Y"]);
  });
});

// NOD-225：リンクのただのクリックはカーソルを置き、Cmd+クリック（Ctrl+クリック）で新しいタブに開く。
// 外部に出ないよう、リンク先はこのアプリの画面にする
const TARGET = `/issues/${ISSUE.main}`;
const ANGLE_TARGET = `/documents/${DOC.plan}`;
const BARE_TARGET = `/documents/${DOC.missing}`;
const linked = (origin: string) => `# 検索 API の高速化 設計

## リンクとタスク

[文中のリンク](${TARGET})を含む行。
山括弧のリンク <${origin}${ANGLE_TARGET}> を含む行。
文中の URL ${origin}${BARE_TARGET} を含む行。
[危険なリンク](javascript:alert(1))を含む行。

- [ ] 未完了のタスク
- [X] 大文字で完了したタスク
- [ ] [タスクのリンク](${TARGET})

> [引用のリンク](${TARGET})を含む行。

| 名前 | 先 |
| --- | --- |
| 課題 | [表のリンク](${TARGET}) |
`;

test.describe("本文のリンク", () => {
  test("リンクをただクリックするとページを離れず新しいタブも開かずに、カーソルが置かれてその行の原文が見える", async ({ page, nod, context, baseURL }) => {
    const origin = baseURL as string;
    writeFileSync(specPath(nod), linked(origin));
    const opened: Page[] = [];
    context.on("page", (p) => opened.push(p));
    await page.goto(`/documents/${DOC.spec}`);
    const url = page.url();
    const editor = bodyEditor(page);
    for (const [text, raw] of [
      ["文中のリンク", `[文中のリンク](${TARGET})を含む行。`],
      [`${origin}${ANGLE_TARGET}`, `山括弧のリンク <${origin}${ANGLE_TARGET}> を含む行。`],
      ["タスクのリンク", `- [ ] [タスクのリンク](${TARGET})`],
      ["引用のリンク", `> [引用のリンク](${TARGET})を含む行。`],
      ["表のリンク", `| 課題 | [表のリンク](${TARGET}) |`],
    ] as const) {
      await editor.getByText(text, { exact: true }).click();
      await expect(editor).toBeFocused();
      await expect(editor).toContainText(raw);
    }
    await editor.getByText(`${origin}${BARE_TARGET}`, { exact: true }).click();
    await expect(editor).toBeFocused();
    await page.waitForTimeout(300);
    expect(page.url()).toBe(url);
    expect(opened).toHaveLength(0);
  });

  test("Cmd+クリック（Ctrl+クリック）でリンク先を新しいタブに開き、元のページに残ってカーソルを動かさない", async ({ page, nod, context, baseURL }) => {
    const origin = baseURL as string;
    writeFileSync(specPath(nod), linked(origin));
    await page.goto(`/documents/${DOC.spec}`);
    const url = page.url();
    const editor = bodyEditor(page);
    for (const [text, target] of [
      ["文中のリンク", TARGET],
      [`${origin}${ANGLE_TARGET}`, ANGLE_TARGET],
      [`${origin}${BARE_TARGET}`, BARE_TARGET],
      ["タスクのリンク", TARGET],
      ["引用のリンク", TARGET],
      ["表のリンク", TARGET],
    ] as const) {
      const [popup] = await Promise.all([context.waitForEvent("page"), editor.getByText(text, { exact: true }).click({ modifiers: ["ControlOrMeta"] })]);
      await expect(popup).toHaveURL(`${origin}${target}`);
      // 今の Markdown の表示のリンク（rel=noreferrer）と同じく、開いたページから元のページを操作させない
      expect(await popup.evaluate(() => window.opener)).toBeNull();
      await popup.close();
      expect(page.url()).toBe(url);
      // カーソルを置かない（本文にフォーカスが移らず、すべての行が描画した見た目のまま）
      await expect(editor).not.toBeFocused();
      await expect(editor).not.toContainText("](");
      await expect(editor.getByRole("table")).toBeVisible();
    }
    // javascript: など危険なスキームのリンクは開かない
    const pages = context.pages().length;
    await editor.getByText("危険なリンク", { exact: true }).click({ modifiers: ["ControlOrMeta"] });
    await page.waitForTimeout(300);
    expect(context.pages()).toHaveLength(pages);
    expect(page.url()).toBe(url);

    // 本文にカーソルがあるときも、カーソルを動かさず選択も足さない（続けて打った文字は元の位置にだけ入る）
    await clickLineEnd(page, "引用のリンクを含む行。");
    const [popup] = await Promise.all([context.waitForEvent("page"), editor.getByText("文中のリンク", { exact: true }).click({ modifiers: ["ControlOrMeta"] })]);
    await popup.close();
    await expect(editor).not.toContainText(`[文中のリンク](${TARGET})`);
    await page.keyboard.type("末");
    await editor.blur();
    const quote = `> [引用のリンク](${TARGET})を含む行。`;
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(linked(origin).replace(quote, `${quote}末`));
  });

  test("表を押して原文にしたあとも、表の中のリンクを Cmd+クリック（Ctrl+クリック）で開ける", async ({ page, nod, context, baseURL }) => {
    const origin = baseURL as string;
    writeFileSync(specPath(nod), linked(origin));
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await editor.getByText("表のリンク", { exact: true }).click();
    await expect(editor.getByRole("table")).toHaveCount(0);
    const [popup] = await Promise.all([context.waitForEvent("page"), editor.getByText("表のリンク", { exact: true }).click({ modifiers: ["ControlOrMeta"] })]);
    await expect(popup).toHaveURL(`${origin}${TARGET}`);
    await popup.close();
  });

  test("定義のある参照形式のリンクと画像を描画し、Cmd+クリック（Ctrl+クリック）で定義の先を開く。定義の無いものは文字のまま", async ({ page, nod, context, baseURL }) => {
    const origin = baseURL as string;
    const content = [
      "# 検索 API の高速化 設計",
      "",
      "[参照のリンク][ref]を含む行。",
      "[ref]の短い形の行。",
      "[大文字の参照][REF]と[空のラベル][]の行。",
      "[未定義の参照][none]は文字のまま。",
      "",
      "![参照の図][fig]",
      "",
      "| 名前 | 先 |",
      "| --- | --- |",
      "| 課題 | [表の参照][ref] |",
      "",
      `[ref]: ${TARGET}`,
      "[fig]: images/fig.png",
      `[空のラベル]: <${TARGET}>`,
      "",
    ].join("\n");
    writeFileSync(specPath(nod), content);
    const images = join(dirname(specPath(nod)), "images");
    mkdirSync(images, { recursive: true });
    writeFileSync(join(images, "fig.png"), Buffer.from(PNG_BASE64, "base64"));
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    await expect(editor).toContainText("参照のリンクを含む行。");
    await expect(editor).toContainText("refの短い形の行。");
    await expect(editor).toContainText("大文字の参照と空のラベルの行。");
    await expect(editor).toContainText("[未定義の参照][none]は文字のまま。");
    await expect(editor.getByRole("table").getByRole("cell", { name: "表の参照", exact: true })).toBeVisible();
    const image = editor.getByRole("img", { name: "参照の図", exact: true });
    await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    for (const text of ["参照のリンク", "ref", "大文字の参照", "空のラベル", "表の参照"]) {
      const [popup] = await Promise.all([context.waitForEvent("page"), editor.getByText(text, { exact: true }).click({ modifiers: ["ControlOrMeta"] })]);
      await expect(popup).toHaveURL(`${origin}${TARGET}`);
      await popup.close();
    }
  });

  test("リンク先の文字参照とエスケープを戻して開く", async ({ page, nod, context, baseURL }) => {
    const origin = baseURL as string;
    await context.route("**/entity-check**", (route) => route.fulfill({ contentType: "text/plain", body: "ok" }));
    writeFileSync(
      specPath(nod),
      "# 検索 API の高速化 設計\n\n[文字参照のリンク](/entity-check?q=a&amp;layout=board&#38;x=&#x31;)の行。\n[エスケープのリンク](/entity-check?q=a\\_b\\&amp;)の行。\n",
    );
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    for (const [text, target] of [
      ["文字参照のリンク", "/entity-check?q=a&layout=board&x=1"],
      ["エスケープのリンク", "/entity-check?q=a_b&amp;"],
    ] as const) {
      const [popup] = await Promise.all([context.waitForEvent("page"), editor.getByText(text, { exact: true }).click({ modifiers: ["ControlOrMeta"] })]);
      await expect(popup).toHaveURL(`${origin}${target}`);
      await popup.close();
    }
  });
});

// NOD-225：タスクのチェックボックスは押して [ ] と [x] を切り替え、文字の入力と同じく保存・Undo・競合の検知が働く
test.describe("本文のタスクのチェックボックス", () => {
  test("未完了のチェックボックスを押すとチェックが付いてその項目だけが [x] で保存され、Cmd+Z（Ctrl+Z）で戻る", async ({ page, nod, baseURL }) => {
    const original = linked(baseURL as string);
    writeFileSync(specPath(nod), original);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    const open = editor.getByRole("checkbox", { name: "未完了のタスク" });
    await expect(open).not.toBeChecked();
    // 本文にフォーカスが無いときに押しても、本文への編集になる
    await open.click();
    await expect(open).toBeChecked();
    await expect.poll(() => readSpec(nod)).toBe(original.replace("- [ ] 未完了のタスク", "- [x] 未完了のタスク"));
    await page.keyboard.press("ControlOrMeta+z");
    await expect(open).not.toBeChecked();
    await expect.poll(() => readSpec(nod)).toBe(original);

    // [X] も完了として扱い、押すと外れる
    const upper = editor.getByRole("checkbox", { name: "大文字で完了したタスク" });
    await expect(upper).toBeChecked();
    await upper.click();
    await expect(upper).not.toBeChecked();
    await expect.poll(() => readSpec(nod)).toBe(original.replace("- [X] 大文字で完了したタスク", "- [ ] 大文字で完了したタスク"));
  });

  test("チェックボックスの隣の文字を押すと切り替わらず、その位置にカーソルが置かれる", async ({ page, nod, baseURL }) => {
    const original = linked(baseURL as string);
    writeFileSync(specPath(nod), original);
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    // 「未完了のタスク」の最初の文字（チェックボックスのすぐ右）の直前
    const item = editor.getByText("未完了のタスク", { exact: true });
    await clickBeforeChar(page, item, (await item.textContent())?.indexOf("未完了") ?? 0);
    await expect(editor).toContainText("- [ ] 未完了のタスク");
    await page.keyboard.type("今は");
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace("- [ ] 未完了のタスク", "- [ ] 今は未完了のタスク"));
    await expect(editor.getByRole("checkbox", { name: "今は未完了のタスク" })).not.toBeChecked();
  });
});

test.describe("本文のタスクのチェックボックスの競合", () => {
  test.use({ allowedConsoleErrors: [/status of 409/] });

  test("ほかで書き換えられたあとにチェックボックスを押すと、切り替えを残して「読み直す」を出す", async ({ page, nod, baseURL }) => {
    writeFileSync(specPath(nod), linked(baseURL as string));
    await page.goto(`/documents/${DOC.spec}`);
    const open = bodyEditor(page).getByRole("checkbox", { name: "未完了のタスク" });
    await expect(open).not.toBeChecked();
    const external = "# 検索 API の高速化 設計\n\nほかの変更\n";
    // 開いたあと未保存の変更が無い間に書き換えると、読み直して取り込む。切り替えの保存が届く直前に外で書き換える
    await page.route(`**/api/documents/${DOC.spec}/content`, async (route) => {
      writeExternally(nod, external);
      await route.continue();
    });
    await open.click();
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    await expect(page.getByRole("button", { name: "読み直す" })).toBeVisible();
    await expect(open).toBeChecked();
    expect(readSpec(nod)).toBe(external);
  });
});

// 原文を正規表現の中にそのまま入れる
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
