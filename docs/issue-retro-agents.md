# Issue の実装を振り返るエージェントの配置

`issue-retro` は、`issue-implementer` で実装した Issue の記録を読み、次の実装でも同じつまずきが起きないように、環境の改善候補を出す。
PR を人がレビューしたあと、利用者が必要に応じて起動する。PR が無い Issue や途中で止まった Issue も対象になる。

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `issue-retro` | 材料を集め、根拠を照合し、深刻度順の報告を保存して親に返す主担当 | `@plan` |
| `issue-retro-reader` | 渡されたセッションの記録1つから、つまずきの場所と観測した損失を拾う担当 | `@task` |

## 定義の置き場

定義は [`omp/content/agents/`](../omp/content/agents/) に置く。
`~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` が登録済みなら、追加の登録は要らない。
利用者の置き場 `~/.omp/agent/agents/` に同じ名前の定義があるとそちらが優先されるため、同名の定義は置かない。

メインセッションから `issue-retro`、さらに `issue-retro` から読む担当を起動するには、`task.maxRecursionDepth` が `2` 以上（または無制限の `-1`）である必要がある。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
task:
  maxRecursionDepth: 2
```

主担当は `~/.agents/mattpocock-skills` の clone で `retro` と `writing-for-agents` の本文を読む。
nod の読み取りには SQLite の一時バックアップを使うので `sqlite3` が要る。PR が登録されている場合は `gh` でその PR を読めること、記録が Studio にある場合は `ssh studio` で読み出せることも確かめておく。

## 初回に渡すもの

メインセッションから task で `issue-retro` を起動し、依頼の本文に元の Issue の ID を書く。

```text
issue-retro を task で起動し、NOD-123 の実装を振り返ってください。
報告を保存したら、全文・パス・SHA-256 と起動し直すときの依頼の書き方を返して止まってください。
```

## 材料と報告

主担当は、次の4種類だけを候補の材料にする。

1. `issue-implementer` と、その子の `task-implementer` の OMP のセッション記録。まず手元を探し、対象の起動が見つからない場合だけ Studio を探す。記録1つを読む担当1体に渡し、主担当は候補の根拠に使う箇所だけを元の記録で確かめる。
2. nod の Activity のうち作業ログ。
3. Issue に添付されたレビューの指摘一覧の Document。
4. 登録された PR の review、行のコメント、会話のコメント。

登録された PR が無い場合や、取得できた一覧が0件の場合は、その事実を報告し、ほかの材料で続ける。
材料を取得できなかった場合は、失敗した操作と再開の方法を親に返し、報告は作らない。
記録を特定できなかった場合は、親への返答に示された `issue-implementer` の記録の元のホストと絶対パスを、Issue ID とともに書いて新しく起動する。

候補は高・中・低の順に並び、観測した損失、根拠の場所、改善先、起票先が付く。
根拠のある候補が無ければ0件と報告する。
報告は `~/.local/state/issue-retro/` に保存する。
ファイル名は、元の Issue ID を小文字にしたものと、作成日時を分まで表した `<YYYYMMDDHHMM>` をつないだ `<小文字の Issue ID>-<YYYYMMDDHHMM>.md`。
同じ分の報告が既にあれば上書きせず、次の分になってから、そのときの日時で保存する。

主担当は報告の全文、絶対パス、SHA-256 をメインセッションに返して止まる。ここまではリポジトリ、設定、nod の Issue を変更しない。
報告には `元の Issue: <ID>` の行と、各候補の `候補 <番号>: <題>` の見出しがある。利用者が番号を選んだあとに起動し直す場合は、元の Issue ID、返された報告の絶対パスと SHA-256、選んだ番号を引き継ぐ。
