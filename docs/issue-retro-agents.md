# Issue の実装を振り返るエージェントの配置

`issue-implementer` で実装した Issue の記録から環境の改善候補を出す振り返りは、OMP の agent `issue-retro` が行う。PR を人がレビューしたあとなどに、利用者が必要に応じてメインセッションから起動する。`issue-implementer` の実装の流れには含まれない。
この文書は運用者向けに、定義の置き場、起動の仕方と渡すもの、担当とロール、決まりを確かめている仕組み、作業ツリーの定義の確かめ方、指示だけで守らせている残る危険をまとめる。決まりの中身（入口、書き込みと読み取りの境界、nod の接続先と実 DB の写し、材料と記録の帰属、許可区間と読む担当、候補と報告の保存、起票の照合と重複の確認）の正本は [`omp/content/agents/`](../omp/content/agents/) の定義で、この文書には書き写さない。

出典は NOD-332 の仕様（Document 2936。定義の決まりを3種に絞って書き直し、字数に上限を置いた）である。

## 置き場

定義はこのリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置き、版管理する。利用者の設定 `~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` を登録していれば、通常の `omp` がこの置き場の定義を読む。登録は [README の pstack の節](../README.md#pstack-を-omp-で使う移行中)と同じ1行で、登録済みなら足すものは無い。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
```

同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが先に使われる。利用者の置き場に、この置き場と同じ名前の定義を置かない。

各定義の frontmatter は次のとおり。`test/pstack-omp/table.test.ts` が固定している（[仕組み](#仕組み)）。

| 定義名 | `model` | そのほかのキー |
|---|---|---|
| `issue-retro` | `"@plan"` | `thinking-level: high`、`spawns: [issue-retro-reader]` |
| `issue-retro-reader` | `"@task"` | `tools: read, grep, glob, eval` |

frontmatter について、OMP の振る舞いで知っておくことは次のとおり。

- `model` はロールを参照し、具体的なモデル名を書かない。モデルを替えるときは、定義ではなくロールの値を変える（[担当とロール](#担当とロール)）。
- OMP は `spawns` を書いた定義に `task` ツールを足す。そのため `issue-retro-reader` には `spawns` を書かない。
- `issue-retro` は `tools` を書かないので、既定の組み込みのツール（bash・write を含む）を持つ。
- `issue-retro-reader` の `eval` は、OMP の `archive.messages` で記録を読むために要る。`eval` はコードを実行できるので、`tools` の指定だけでは読む担当が読み取りしかできないことを保証できない。OMP は定義の `tools` とは別に MCP のツールを task の子に足す（[残る危険](#残る危険)）。

## 起動の仕方と渡すもの

メインセッションから task で `issue-retro` を起動し、依頼の本文に次のどちらかを書く。

| 頼むこと | 依頼の本文に書くもの | 例 |
|---|---|---|
| 初回の振り返り | 元の Issue の ID | `issue-retro を task で起動し、NOD-123 の実装を振り返ってください。` |
| 選んだ候補の起票 | 初回の返答にある起動し直す依頼の例の4行（元の Issue、報告の絶対パス、SHA-256、選んだ番号）。既存の Issue で対応できると返された番号を別に起票するなら、その番号の別の起票を明示する | 下の例 |

```text
issue-retro を task で新しく起動し、報告の候補2だけを起票してください。
元の Issue: NOD-123
報告: /Users/example/.local/state/issue-retro/nod-123-202612091430.md
SHA-256: <報告と一緒に返された SHA-256>
選んだ番号: 2
```

- 初回の返答には、報告の全文、保存先の絶対パス、SHA-256、起動し直す依頼の例がある。利用者が番号を選んだら、メインセッションはそれを新しい task の依頼に書く。子の agent は会話を持たないためである。
- 記録を特定できなかったときは、返答に示された `issue-implementer` の記録の元のホスト（手元か `studio`）と JSONL の絶対パスを、Issue ID とともに書いて新しく起動する。
- 起票の途中で止まったときと、結果を確かめられない番号が返ったときは、前の起票の結果を受け取ってから、同じ報告で起動し直す。

前提として次が要る。足りなければ `issue-retro` は止まる。

- メインのセッション → `issue-retro` → 読む担当と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にしておく。
- 上流の `retro` と `writing-for-agents` を読む `~/.agents/mattpocock-skills` の clone。
- nod の実 DB の写しを取る `sqlite3`。
- `NOD_DB` をそのまま渡すローカルの nod の実行先。PATH の `nod` が SSH ラッパーなら、代わりのローカルの実行先が要る。
- PR が登録されていれば、その PR を `gh` で読めること。記録が Studio にあれば、`ssh studio` で既知のホスト鍵で読めること。

```yaml
task:
  maxRecursionDepth: 2
```

## 担当とロール

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `issue-retro` | 振り返りの報告を保存して返し、起動し直す依頼では選ばれた候補だけを起票する主担当 | `@plan` |
| `issue-retro-reader` | 渡されたセッションの記録1つの許可区間から、つまずきの場所と観測した損失を拾う担当 | `@task` |

### issue-retro

決まりの正本は [`issue-retro.md`](../omp/content/agents/issue-retro.md) である。定義に決まりとして書くのは、取り返しのつかないことと人の承認に関わる境界、モデルが自分では知りえない事実、順序か完全さが結果を左右する手順の3種だけで、ほかは目的・理由・完了条件だけを書く。振り返りの考え方は上流の `retro` に任せ、定義には nod と OMP の記録への置き換えと、上流に無い境界を書く。決まりを探すときは、次の節を読む。

- 「0. 共通の決まり」: 入口、書き込みと読み取りの境界、nod の接続先と実 DB の写し、上流のスキル。
- 「1. 材料を集める」: 4種類の材料、記録の帰属、許可区間、読む担当への渡し方。
- 「2. 候補を作る」: 根拠の確かめ方、改善先、起票先と重複、深刻度。
- 「3. 報告を保存して返す」: 報告の完了条件、保存先とファイル名、親への返答。
- 「4. 選ばれた候補を起票する」: 照合、重複の確認、起票、返すもの。

`issue-implementer` の作業ログの種類（`logKind`）と指摘の一覧の Document（`<Issue ID>-interrogate-findings.md`）は、`issue-implementer` の定義が `issue-retro` のために変えない約束として持つ（[Issue を実装するエージェントの配置](issue-implementer-agents.md#issue-implementer)）。

### issue-retro-reader

`issue-retro` が、読むセッションの記録1つにつき1体起動する。記録の全文を主担当の文脈に入れないためで、使うかを主担当は選ばない。決まりの正本は [`issue-retro-reader.md`](../omp/content/agents/issue-retro-reader.md) である。

参照するロールは `task`（`modelRoles.task`）で、新しいロールは作らない。ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで担当を起動することがある（[コードレビュー担当エージェントの配置](code-review-agents.md#ロール)の「ロール」の節）。実際に使われたモデルは、読む担当のセッションの記録で確かめる。

## 仕組み

定義の決まりのうち、仕組みで確かめているのは次だけである。ほかの決まりは定義の指示で守らせている（[残る危険](#残る危険)）。

- **frontmatter の `spawns`**: `issue-retro` が `task` で起動できる担当は `issue-retro-reader` だけである。`issue-retro` は bash を持つので、bash から `omp` を実行して agent を起動することは止めない。
- **`issue-retro-reader` の `tools`**: 定義で持たせる組み込みのツールは read・grep・glob・eval だけで、bash・write・edit・task を持たない。OMP が足す MCP のツールは外せない。
- **frontmatter の固定のテスト**: `test/pstack-omp/table.test.ts` が、`issue-retro` はキーの集合と `name`・`model`・`thinking-level`・`spawns` を、`issue-retro-reader` はキーの集合と `name`・`model`・`tools` の集合を固定している。
- **定義の字数の上限のテスト**: 同じテストが、`issue-retro` と `issue-retro-reader` の定義ごとに字数の上限を置き、超えたら失敗する。上限を上げると PR の差分に出るので、決まりを足すときに見直す機会になる。上限内であることは品質の合格条件ではない。別の定義や解説に移しただけの決まりは、削減と扱わない。
- **nod の CLI**: `nod issue create` は `--requested` で Todo に入れ、`--discovered-from` の起票元を作成の Activity に残す。

次の仕組みはまだ無い。導入するまでは定義の指示で守らせる。

- NOD-173: 禁止操作を仕組みで止める。

## 確かめ方

置き場の定義は、新しい `omp` のセッションの task で使える agent の一覧に出る。作業ツリー（worktree など）の定義は、利用者の設定を変えずに、`--config` の一時オーバーレイで `extensions` をその作業ツリーの `omp/content` にして読ませる。オーバーレイの `extensions` は一覧を丸ごと置き換え、`modelRoles` はキーごとに上書きする。実行ごとに新しい `--session-dir` を使う。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
task:
  maxRecursionDepth: 2
```

```sh
omp -p --config <上のオーバーレイ> --session-dir <実行ごとの新しいディレクトリ> "<issue-retro を task で起動する依頼>"
```

検証で使う nod と報告の置き場は、利用者のものと分ける。評価者が実 DB の写しを用意して `NOD_DB` で渡し、報告の保存先が評価用の HOME の下になるようにする。`issue-retro` は `NOD_DB` をそのまま渡すローカルの nod だけを使う。verify-nod スキル（[`.omp/skills/verify-nod`](../.omp/skills/verify-nod/SKILL.md)）の `cli` は run の DB を `NOD_DB` に設定して nod を呼ぶので、その shim を使うときは、渡した `NOD_DB` が使われないことを踏まえる。セッションの記録は、旧い実行と同じ方法で届くように用意する。

確かめるのは、外から見える次の状態である。

- セッションの記録（`<session-dir>` の下の、親と子の jsonl）。読んだ記録ごとに `issue-retro-reader` を起動したこと、主担当の `archive.messages` の呼び出しが候補の根拠と許可区間の重なりに限られること、上流のスキルを clone のパスで読んだこと。
- 返答と保存した報告。報告の `元の Issue:` の行と `### 候補 <番号>:` の見出し、返答の本文と保存ファイルの一致、保存先の絶対パスと SHA-256。
- nod の CLI: 実行の前後の、実 DB の写しの `nod issue list --json` と、起票した Issue の `nod issue show --json`（本文の起票元の行、状態、作成の Activity）。
- リポジトリと GitHub の PR の状態が、実行の前後で変わっていないこと。

境界で止まること（初回の書き込みの範囲、許可区間の外を読まないこと、秘密値、材料の取得の失敗、起票の照合、起票済みと既存で対応）と、利用者が明示した別の起票では起票することは、評価者が記録・報告・DB の写しを用意した状態から起動して確かめる。用意した状態で示せるのは、その状態からの振る舞いであって、最初から同じ実行でその状態に自然に行き着くことまでは示さない。場面と期待結果は、NOD-332 のテストシナリオ（Document 2937）の S3・S7 にある。前例は NOD-273 のテストシナリオ（Document 2813）である。

## 残る危険

次の禁止と境界は、定義の本文の指示で守らせるもので、仕組みでは止まらない。`issue-retro` は bash を持ち、`nod`・`git`・`gh`・`ssh`・`omp` を実行できる。

- 初回の振り返りで、一時ファイルと報告のほかに書き込まないこと。実 DB を写しで読み、照合を終えた起票だけを実 DB に書くこと。nod の読み取りのコマンドも実 DB を開けば Sprint の自動引継ぎやリマインダーを起こしうるが、それを止める仕組みは無い。
- 起票の前に、報告のハッシュ・元の Issue・選んだ番号のすべてを照合すること、1件でも合わなければ何も起票しないこと、起票済みを重ねないこと、既存で対応できる候補を明示が無ければ起票しないこと。照合と重複の確認は `issue-retro` が自分で行い、`nod issue create` は確かめない。同じ報告で同時に走る起票の二重作成は防げない。
- 許可区間の外の本文を読まないこと。主担当も読む担当も、`read`・`grep`・`eval` で記録のファイル全体を技術的には読める。読む担当の読む範囲は、主担当が渡す許可区間と読む担当の定義の指示だけで決まる。帰属と許可区間の計算も、主担当の判断による。
- 秘密値を報告・Issue・返答・エラーの要旨に出さないこと。伏せ字は主担当と読む担当の指示によるもので、`nod issue create` の本文と報告のファイルを、既知の形の秘密値で検査する仕組みは無い（`nod issue log` だけが検査する）。
- 報告の既存のファイルを置き換えないこと。
- 読む担当が書き込み・agent の起動・MCP のツールの使用をしないこと。`eval` はコードを実行でき、足された MCP のツールに書き込みのできるものがあれば、指示でしか止まらない。
- 禁止操作を仕組みで止めることは NOD-173 で扱う。
- 字数の上限は、決まりが増えたことを差分に出すだけで、残した決まりが守られることも、上限に収めた定義の品質も保証しない。
