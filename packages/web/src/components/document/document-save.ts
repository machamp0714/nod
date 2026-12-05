import { ApiError } from "../../api/client";
import { errorMessage } from "../../api/errors";

// 入力が止まってから自動で保存するまでの待ち時間
export const AUTOSAVE_DELAY_MS = 1000;

// 保存のきっかけ。auto は入力が止まったとき、blur は本文から離れたとき、explicit は Cmd/Ctrl+S とアプリの中でページを移るとき、
// unload は再読み込みやタブ・ウィンドウを閉じるとき（ページが消えても送信を続ける）。explicit と unload は 409 の後も送り直す
export type SaveTrigger = "auto" | "blur" | "explicit" | "unload";

const retries = (trigger: SaveTrigger | null) => trigger === "explicit" || trigger === "unload";

export interface SavedContent {
  content: string;
  mtime: number;
}

export interface DocumentSaverDeps {
  base: SavedContent; // 最後に保存が確定した原文と、そのときのファイルの mtime（次の保存の比較元）
  read: () => string | null; // エディタの今の原文。エディタが無くなっていれば null（保存しない）
  composing: () => boolean; // 日本語の変換中か
  // PUT /api/documents/:id/content。keepalive はページが消えても送信を続ける
  send: (body: SavedContent, keepalive: boolean) => Promise<{ mtime: number | null }>;
  confirmed: () => void; // 保存が確定したとき（比較元を進めたあと）
  report: (failure: string | null) => void; // 失敗の文言。null は失敗を消す
}

// 本文の保存の流れ（NOD-225）。エディタの部品から分け、きっかけ（自動・blur・Cmd/Ctrl+S・ページを離れるとき）・送信中・
// アップロード中・失敗の状態をここだけで持つ。「未保存」は、エディタの原文が最後に保存が確定した原文と違うこと。
// 送信を始めただけでは保存済みとせず、応答で確定してから比較元を進める
export class DocumentSaver {
  private base: SavedContent;
  private sending = false;
  private inflight: Promise<void> = Promise.resolve(); // 今の送信と、その後に続けて送る保存が終わるまで
  private queued: SaveTrigger | null = null; // 送信中に来たきっかけ。送信が終わったら続けて保存する
  private failed = false; // 失敗のあと、保存が確定するか読み直すまで（この間は外の変更を取り込まない）
  // 409 のあとか。外の変更を上書きしないよう、自動保存と blur では送り直さず、Cmd/Ctrl+S かページを離れるときか読み直すのを待つ。
  // ほかの失敗（ネットワークの失敗や 500 など）のあとは、次の入力が止まったときと blur でも送り直す
  private conflict = false;
  // 読み直す（入力を破棄する）途中か。置き換えるまで、破棄する入力を保存しない
  private discarding = false;
  private uploads = 0; // 進行中の画像のアップロード。0 でない間は保存しない（仮の文字列をファイルに書かない）
  private uploaded: (() => void)[] = []; // アップロードがすべて終わるのを待っているもの
  private timer: number | undefined;

  constructor(private readonly deps: DocumentSaverDeps) {
    this.base = deps.base;
  }

  // 最後に保存が確定した原文と mtime。保存が確定するか置き換えるたびに別のものになる
  get saved(): SavedContent {
    return this.base;
  }

  // 本文が変わるたびに呼ぶ。入力が止まって AUTOSAVE_DELAY_MS 経ったら保存する
  changed(): void {
    if (this.conflict || this.discarding) return;
    this.schedule();
  }

  // 保存する。送信中なら今の送信の後に続けて送り、その保存まで終わるのを待てる
  flush(trigger: SaveTrigger): Promise<void> {
    clearTimeout(this.timer);
    if (this.uploads > 0 || this.discarding) return Promise.resolve();
    if (retries(trigger)) {
      this.failed = false;
      this.conflict = false;
      this.deps.report(null);
    } else if (this.conflict) {
      return Promise.resolve();
    } else if (this.deps.composing()) {
      // 変換中の途中の文字は書かない。変換が終わるのを待って自動保存に回す
      this.schedule();
      return Promise.resolve();
    }
    if (this.sending) {
      if (!retries(this.queued)) this.queued = trigger;
      return this.inflight;
    }
    const content = this.deps.read();
    if (content === null || content === this.base.content) return Promise.resolve();
    this.inflight = this.send(content, trigger === "unload");
    return this.inflight;
  }

  // 最新の入力の保存が終わっていないか（未保存・送信中・失敗のあと・アップロード中・変換中）。
  // この間は外の変更を取り込まず、ページを離れるときに確認を出す
  pending(): boolean {
    return this.sending || this.failed || this.uploads > 0 || this.deps.composing() || this.unsaved();
  }

  // ページを離れる前に、最新の入力の保存を終える。アップロード中は終わるのを待ち（仮の文字列は書かない）、送信中はその応答を待ってから、
  // 残りを待ち時間を待たずに送る。失敗の後も送り直す。保存が確定したら true、失敗したら false
  async settle(): Promise<boolean> {
    for (;;) {
      // 読み直している途中の入力は破棄するので、保存しないで離れてよい
      if (this.discarding) return true;
      if (this.uploads > 0) await new Promise<void>((resolve) => this.uploaded.push(resolve));
      await this.flush("explicit");
      if (this.failed) return false;
      if (this.uploads === 0 && !this.sending && !this.unsaved()) return true;
    }
  }

  beginUpload(): void {
    this.uploads += 1;
  }

  // アップロードがすべて終わったら、blur を待たずに自動保存に載せる
  endUpload(): void {
    this.uploads -= 1;
    if (this.uploads > 0) return;
    for (const resolve of this.uploaded.splice(0)) resolve();
    this.changed();
  }

  // 読み直す前に呼ぶ。入力を破棄するので、置き換える（replaced）か残す（keep）までは保存しない。
  // 送信中の保存があれば、その応答（とエラー）を受け終わるまで待つ（読み直した内容を後から届いた応答で上書きしない）
  discard(): Promise<void> {
    clearTimeout(this.timer);
    this.discarding = true;
    this.queued = null;
    return this.inflight;
  }

  // 読み直せなかったとき、破棄しようとした入力を残し、また保存できるようにする
  keep(): void {
    this.discarding = false;
  }

  // 読み直しなどで本文をファイルの内容に置き換えたとき、それを保存済みの比較元にする
  replaced(base: SavedContent): void {
    clearTimeout(this.timer);
    this.base = base;
    this.failed = false;
    this.conflict = false;
    this.discarding = false;
    this.queued = null;
    this.deps.report(null);
  }

  dispose(): void {
    clearTimeout(this.timer);
  }

  private unsaved(): boolean {
    const content = this.deps.read();
    return content !== null && content !== this.base.content;
  }

  private async send(content: string, keepalive: boolean): Promise<void> {
    this.sending = true;
    try {
      const saved = await this.deps.send({ content, mtime: this.base.mtime }, keepalive);
      this.base = { content, mtime: saved.mtime ?? this.base.mtime };
      // 失敗のあとに自動保存か blur で送り直して通ったら、失敗の表示を消す
      if (this.failed) {
        this.failed = false;
        this.deps.report(null);
      }
    } catch (e) {
      this.failed = true;
      this.queued = null;
      this.conflict = e instanceof ApiError && e.status === 409;
      this.deps.report(this.conflict ? "ファイルがほかで変更されています。読み直してください" : `保存できませんでした：${errorMessage(e)}`);
      return;
    } finally {
      this.sending = false;
    }
    this.deps.confirmed();
    const next = this.queued;
    this.queued = null;
    if (next) await this.flush(next);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush("auto"), AUTOSAVE_DELAY_MS);
  }
}
