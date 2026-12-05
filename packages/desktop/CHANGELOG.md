# 変更履歴

## 未リリース

- Desktop の Board でカードのドロップが HTML に届かない問題に対し、動的ウィンドウのネイティブ D&D ハンドラを無効化した。
  既存の状態更新APIと操作保護は維持する。
  実機の受入結果は NOD-51 の実装記録 Document 825 で追跡する。
- `desktop:deploy` が、ビルドの前に `bun install --frozen-lockfile` を実行し、依存を lockfile どおりに入れるようにした。
  依存の導入に失敗したら、何も入れ替えずに中止する。
