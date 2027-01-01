# Issue の実装を振り返るエージェントの配置

`issue-implementer` で実装した Issue の記録から環境の改善候補を出す振り返りは、OMP の agent `issue-retro` が行う。PR を人がレビューしたあとなどに、利用者が必要に応じてメインセッションから起動する。`issue-implementer` の実装の流れには含まれない。

この文書は運用者向けに、起動の仕方、担当とスクリプトの分担、確かめ方、残る危険をまとめる。動作の正本は [`issue-retro.md`](../omp/content/agents/issue-retro.md) と [`issue-retro-reader.md`](../omp/content/agents/issue-retro-reader.md) である。

## 起動の仕方

メインセッションから task で `issue-retro` を起動する。

| 頼むこと | 依頼の例 |
|---|---|
| 振り返り | `issue-retro を task で起動し、NOD-123 の実装を振り返ってください。` |
| 選んだ候補の起票 | `issue-retro を task で起動し、報告 ~/.local/state/issue-retro/nod-123-202612091430.md の候補2と3を起票してください。` |

報告は `~/.local/state/issue-retro/` に残る。起票は、報告を読んで番号を選んでから、新しい task で頼む。同じ報告の起票を同時に2つ走らせると、重複を防げない。

前提として次が要る。

- 定義の置き場 [`omp/content`](../omp/content/) が利用者の設定の `extensions` にあること（[`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)）。
- メインのセッション、`issue-retro`、読む担当と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にすること。
- `bun` と、上流の `retro`・`writing-for-agents` を読む `~/.agents/mattpocock-skills` の clone。
- PR のコメントを読む `gh` と、Mac Studio の記録を読む `ssh studio`。使えないときは、取得できなかったことを報告に書いて続ける。

Mac Studio から起動すると、手元の Mac の記録は探せない。手元の Mac から起動する。

## 分担

| 担当 | 役目 | `model` |
|---|---|---|
| [`scripts/issue-retro-collect.ts`](../scripts/issue-retro-collect.ts) | 材料を集め、読む部分だけを一時ディレクトリに書き出す | 使わない |
| `issue-retro-reader` | 書き出した実装の記録から、つまずきの場面を拾う | `@task` |
| `issue-retro` | 候補と報告を作る。起票の依頼では、選ばれた候補を起票する | `@plan` |

スクリプトは単独でも使える。

```sh
bun scripts/issue-retro-collect.ts NOD-123
```

- **対象の記録の決め方**: 手元と Mac Studio の OMP の記録から、`issue-implementer` への依頼で最初に挙がる Issue ID が対象と一致するものと、その子の `task-implementer` の記録を選ぶ。1つの記録には1つの Issue の実装だけがある前提で、行の範囲では絞らない。2026年12月の記録173件で、この前提に反するものは無かった。
- **別の Issue の記録**: 対象に触れているだけの記録は、本文を書き出さず、パスだけを一覧に出す。1回の依頼で2つの Issue を実装したときの2つ目はここに入るので、`--session <パス>` で加える。
- **同じ起動の写し**: セッションの再開などで同じ記録が複数の場所にあれば、いちばん長いものを使う。
- **行番号**: 書き出した各項目には元の記録の行番号が付く。報告の根拠はこの番号で元の記録をたどれる。
- **省略と分割**: 長い中身は先頭と末尾だけを残し、省略した字数を示す。それでも40万字を超える記録は、複数のファイルに分ける。
- **伏せ字**: 作業ログの検査と同じ、既知の形の秘密値を伏せる。

作業ログの種類と指摘の一覧の名前は、`issue-implementer` が変えない約束として持つ（[Issue を実装するエージェントの配置](issue-implementer-agents.md)）。

## 確かめ方

スクリプトの振る舞いは `test/issue-retro-collect.test.ts` が確かめる。定義の frontmatter と字数の上限は `test/pstack-omp/table.test.ts` が固定する。`issue-retro` の上限を引き上げるには、オーナーの承認が要る。

作業ツリーの定義を試すときは、利用者の設定を変えずに、一時のオーバーレイで `extensions` をその作業ツリーに向ける。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
task:
  maxRecursionDepth: 2
```

```sh
omp -p --config <オーバーレイ> --session-dir <新しいディレクトリ> "<issue-retro を task で起動する依頼>"
```

起票を試すときは、nod の実 DB ではなく写しを `NOD_DB` で渡す。

## 残る危険

次は定義の指示だけで守らせており、仕組みでは止まらない。

- 振り返りでリポジトリ・nod・GitHub を変えないこと。`issue-retro` は bash を持つ。
- 選ばれた番号だけを、重複せずに起票すること。`nod issue create` は報告や番号を確かめない。
- 既知の形でない秘密値を、報告と Issue に出さないこと。
- 根拠の行と要約が合っていること。
