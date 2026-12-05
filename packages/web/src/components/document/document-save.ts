import { ApiError } from "../../api/client";
import { errorMessage } from "../../api/errors";

// 入力が止まってから自動で保存するまでの待ち時間
export const AUTOSAVE_DELAY_MS = 1000;

// 保存のきっかけ。auto は入力が止まったとき、blur は本文から離れたとき、explicit は Cmd/Ctrl+S
export type SaveTrigger = "auto" | "blur" | "explicit";

export interface SavedContent {
  content: string;
  mtime: number;
}

export interface DocumentSaverDeps {
  base: SavedContent; // 最後に保存が確定した原文と、そのときのファイルの mtime（次の保存の比較元）
  read: () => string | null; // エディタの今の原文。エディタが無くなっていれば null（保存しない）
  composing: () => boolean; // 日本語の変換中か
  send: (body: SavedContent) => Promise<{ mtime: number | null }>; // PUT /api/documents/:id/content
  report: (failure: string | null) => void; // 失敗の文言。null は失敗を消す
}

// 本文の保存の流れ（NOD-225）。エディタの部品から分け、きっかけ（自動・blur・Cmd/Ctrl+S）・送信中・アップロード中・
// 失敗の状態をここだけで持つ。「未保存」は、エディタの原文が最後に保存が確定した原文と違うこと。
// 送信を始めただけでは保存済みとせず、応答で確定してから比較元を進める
export class DocumentSaver {
  private base: SavedContent;
  private sending = false;
  private queued: SaveTrigger | null = null; // 送信中に来たきっかけ。送信が終わったら続けて保存する
  private failed = false; // 失敗の後は自動保存と blur では送り直さず、Cmd/Ctrl+S を待つ
  private uploads = 0; // 進行中の画像のアップロード。0 でない間は保存しない（仮の文字列をファイルに書かない）
  private timer: number | undefined;

  constructor(private readonly deps: DocumentSaverDeps) {
    this.base = deps.base;
  }

  // 本文が変わるたびに呼ぶ。入力が止まって AUTOSAVE_DELAY_MS 経ったら保存する
  changed(): void {
    if (this.failed) return;
    this.schedule();
  }

  async flush(trigger: SaveTrigger): Promise<void> {
    clearTimeout(this.timer);
    if (this.uploads > 0) return;
    if (trigger === "explicit") {
      this.failed = false;
      this.deps.report(null);
    } else if (this.failed) {
      return;
    } else if (this.deps.composing()) {
      // 変換中の途中の文字は書かない。変換が終わるのを待って自動保存に回す
      this.schedule();
      return;
    }
    if (this.sending) {
      if (this.queued !== "explicit") this.queued = trigger;
      return;
    }
    const content = this.deps.read();
    if (content === null || content === this.base.content) return;
    this.sending = true;
    try {
      const saved = await this.deps.send({ content, mtime: this.base.mtime });
      this.base = { content, mtime: saved.mtime ?? this.base.mtime };
    } catch (e) {
      this.failed = true;
      this.queued = null;
      const conflict = e instanceof ApiError && e.status === 409;
      this.deps.report(conflict ? "ファイルがほかで変更されています。読み直してください" : `保存できませんでした：${errorMessage(e)}`);
      return;
    } finally {
      this.sending = false;
    }
    const next = this.queued;
    this.queued = null;
    if (next) await this.flush(next);
  }

  beginUpload(): void {
    this.uploads += 1;
  }

  // アップロードがすべて終わったら、blur を待たずに自動保存に載せる
  endUpload(): void {
    this.uploads -= 1;
    if (this.uploads === 0) this.changed();
  }

  // 読み直しなどで本文をファイルの内容に置き換えたとき、それを保存済みの比較元にする
  replaced(base: SavedContent): void {
    clearTimeout(this.timer);
    this.base = base;
    this.failed = false;
    this.queued = null;
    this.deps.report(null);
  }

  dispose(): void {
    clearTimeout(this.timer);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush("auto"), AUTOSAVE_DELAY_MS);
  }
}
