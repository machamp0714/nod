# Issue を実装するエージェントの配置

nod の Issue の実装は、OMP の agent `issue-implementer` が進める。`issue-implementer` は着手条件を確かめてから `nod issue start` で着手し、Task ごとに担当の `task-implementer` を新しく起動して実装させ、Task ごとにコミットして、進みと判断を nod に残す。最終成果物は PR である。
この文書は、実装とレビューの担当の置き場、`issue-implementer` への渡し方、着手条件と止まり方、Task ごとの実装と記録、最後の Task のあとのレビュー、指摘への対応、PR の提出、CI の確認と再開をまとめる。

着手と実装の出典は NOD-170 の仕様（Document 2010）、レビューから CI の確認までの出典は NOD-155 の仕様、レビューの回での仕様の照合（Spec の照合）の出典は NOD-195 の仕様（Document 2235）である。

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `issue-implementer` | 着手条件を確かめて着手し、Task ごとに担当に実装させてコミットし、nod に記録し、最終成果物の PR を作る主担当 | `@task` |
| `task-implementer` | Task ごと、または指摘への対応の往復ごとに新しく起動され、上流の `tdd` の進め方で実装する担当 | `@implement-task` |
| `interrogate-reviewer` | 初回のレビューと再レビューで、`issue-implementer` が `/interrogate` の手順に従って起動するレビュー担当 | `/interrogate` の専用ロール（[README の pstack の節](../README.md#pstack-を-omp-で使う移行中)） |
| `spec-conformance-reviewer` | レビューの回ごとに、`/interrogate` のあとで `issue-implementer` が起動し、上流の `code-review` の Spec の軸で PR 全体と仕様の充足を照合する Spec の担当 | `@review-spec` |

## 定義の置き場

定義はこのリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置き、版管理する。利用者の設定 `~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` を登録していれば、通常の `omp` がこの置き場の定義を読む（登録は [README の pstack の節](../README.md#pstack-を-omp-で使う移行中)と同じ1行で、登録済みなら足すものは無い）。同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが先に使われるので、利用者の置き場に同じ名前の定義を置かない。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
```

`issue-implementer` の frontmatter は次のとおり。

```md
---
name: issue-implementer
model: "@task"
thinking-level: medium
spawns: [task-implementer, interrogate-reviewer, spec-conformance-reviewer]
---
```

- `model`: ロール `task` を参照する。具体的なモデル名は書かない。
- `thinking-level: medium`: 現行の `implementer` と同じ値にする。
- `spawns`: task で起動できる agent は `task-implementer`・`interrogate-reviewer`・`spec-conformance-reviewer` に限る。OMP は `spawns` を書いた定義に `task` ツールを足す。

## 現行の implementer と別の名前にしたこと

同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが `extensions` の置き場の定義より先に使われる。利用者の置き場には、`nod:implement` を手順の正本にする現行の `implementer` がある。新しい定義を確実に使い、現行の流れも動かし続けるため、新しい定義は `issue-implementer` という別の名前にした。

現行の `implementer` は、この定義を置く Issue では変えず、外さない。外すのは後続の Issue で行う。

## 渡すもの

メインセッションから task で起動し、依頼の本文に実装の依頼と Issue の ID を書く（例: `NOD-123 を実装する`）。

- Issue の ID は必須である。明示の依頼と ID が無ければ、着手せずに対象を聞き返す。`nod issue next` などで別の Issue を自分で選ばない。
- 作業ブランチを先に用意してから渡す。デフォルトのブランチ（main・develop など）の上で頼むと、何もせずに止まる。作業ブランチの名前の候補は `nod issue branch-name <id>` で得られる。GitHub に出るブランチ名に nod の Issue ID を書かない。
- 止まったあとに続けるときは、Issue の ID と利用者の回答を依頼の本文に書いて新しく起動する。子の agent は会話を持たず、利用者と直接は話せないためである。

## 着手条件

`issue-implementer` は、着手の前に次を確かめる。

1. 今のブランチがデフォルトのブランチでない。
2. 上流の `implement` を、clone の `~/.agents/mattpocock-skills/skills/engineering/implement/SKILL.md` から read で読める。名前（`skill://`）では読まない。名前だけの `implement` は nod プラグインのものを指すためである。
3. `nod issue show <id> --json` で、本文・ラベル・`specAssessment`・計画（Task と Step の状態）・Documents・Activity を読む。`kind=spec` の Document は `nod doc show` で全文読む。
4. 仕様判定: Issue の Workspace の `nod workspace spec-assessment show --json` で `enabled` を確かめる。Workspace が有効で、`specAssessment` の `status` が `pending` か `failed` で、`suspended` でも `recordOnly` でもないときだけ、`nod issue assess <id> --json` で回復を1回だけ試み、確かめ直す。なお未完了か失敗なら、同じ Issue ID と安全な失敗の種別だけを示して止まる。`specAssessment` が無い・`suspended`・`recordOnly` は止まる理由にしない。設定の無効化やラベルの削除で制限を迂回しない。
5. `needs-spec` が付いていない。付いていれば、仕様書が添付済みでも `nod issue start` を呼ばずに、`spec-planner` での仕様づくりへ案内して止まる。`needs-spec` を自分で外さない。

初回は、条件を満たすと `nod issue start <id>` で着手し、出力に追加指示があれば先に読んで反映する。
既存の仕様と計画があれば、それを使う。
計画が無ければ、本文から実装・検証できる範囲の軽い Task を `nod issue plan <id> --step "..."` で作業の追跡のために記録する。
計画の Document の作成や別の工程の承認は増やさない。
仕様が無ければ、本文の要求と完了条件を正本にする。

## 上流の implement の置き換え

`issue-implementer` は上流の `implement` を読み、その各文を次のとおり置き換える。

| 上流の文 | 置き換え |
|---|---|
| Call the Skill tool with "tdd" where possible, at pre-agreed seams. | Task ごとに起動する `task-implementer` が、上流の `tdd` を自動で読み込み、合意済みの seam で行う。 |
| Run typechecking regularly, single test files regularly | Task 中の確認を型検査と変更に関係するテストに絞る。 |
| and the full test suite once at the end. | 手元の全テストは実行しない。CI の合否は PR に付いたチェックで判断する。 |
| Once done, call the Skill tool with "code-review" to review the work. | 最後の Task のあと、`issue-implementer` が自分のセッションで `/interrogate` を行い、そのあとに上流の `code-review` の Spec の軸を `spec-conformance-reviewer` に行わせる（[Spec の照合](#spec-の照合)）。 |
| Commit your work to the current branch. | `issue-implementer` が Task ごとに、その Task の自分の変更だけをコミットする。 |

## task-implementer

`issue-implementer` が Task ごと、または指摘への対応の往復ごとに task で新しく起動する担当で、ほかの用途には使わない。
渡された1つの Task または対象の指摘だけを、自動で読み込んだ上流の `tdd` の進め方で実装し、結果を返す。
コミット、Step の完了の判断、nod への記録は `issue-implementer` が行う。
定義の要点は次のとおり。

```md
---
name: task-implementer
model: "@implement-task"
tools: read, write, edit, bash, grep, glob, lsp, ast_edit
autoload-skills: tdd
---
```

- `model`: ロール `implement-task` を参照する。具体的なモデル名は書かない。
- `thinking-level` は書かない。effort はロール `implement-task` の値で決め、定義に重ねて固定しない。
- `tools`: 組み込みのツールを、読み書きと確認に要るものだけにする。`tools` を省くと既定の組み込み一式になり、`task` を持ちうるので明示する。`task` と、agent を起動できる `eval` を含めない。`tools` に `task` を含めると、OMP は `spawns` を `*` として扱う。
- `autoload-skills: tdd`: 最初の依頼の前に、名前だけの `tdd` を読み込む。名前だけの `tdd` は利用者の置き場の上流（`~/.agents/skills/tdd`、mattpocock の `engineering/tdd`）に解決される。nod プラグインには `tdd` が無い。OMP は見つからない名前を黙って無視するので、読み込んだことはセッションの記録で確かめる（下の「確かめ方」）。
- `spawns` は書かない。OMP は `spawns` を書いた定義に `task` ツールを足すためである。
- `advisor` は書かない。

### 渡されるもの

`issue-implementer` は依頼の本文に次を書く。

- Issue ID。
- Task N のタイトルと Step、または対応する指摘とその再現コマンド、状態、要求。
- 仕様書の場所。仕様書が無ければ、Issue 本文の全文と、それが正本であること。
- 仕様の Testing Decisions で合意したテストの seam。仕様が無ければ、完了条件と既存のテストに沿って外から観測できる既存の境界を選び、その選択を報告すること。
- 確認を型検査と変更に関係するテストに絞ること。
- 禁止事項と、報告するもの。
- 同じ Task の続きなら、前の担当の報告の要点と、足りないこと。

### 進め方

- 上流の `tdd` の進め方で red → green で実装する。上流の `tdd` はテストを書く前に seam を利用者と確かめるとするが、合意済みの seam が渡されるので聞き直さない。
- 合意した seam では確かめられない境界が本当に要るときだけ、テストを書く前に止まり、既存の seam で何が観測できず候補の seam で何を確かめられるかを親に返す。
- 仕様が無ければ、完了条件と既存のテストに沿って外から観測できる既存の境界を選び、その選択を報告する。
- 確認は型検査と変更に関係するテストに絞る。実行方法はリポジトリの `CLAUDE.md` / `AGENTS.md` に従う。全体のテストスイートは回さない。
- nod を操作できないので、止まるときは理由を親に返すだけにする。作業ログは `issue-implementer` が残す。

### 禁止事項

- コミット・push・PR・nod の操作・外部への書き込みをしない。
- git の状態を変える操作（add・commit・stash・reset・checkout など）をしない。無関係な未コミットの変更に触れない。
- `issue-implementer` とレビュー（nod プラグインのスキルと、現行の3つのレビュー担当を含む）を呼ばない。
- agent を増やさない。

### 返すもの

変更（ファイルごと）・テスト（検査の名前・コマンド・対象・成否）・Step ごとの成否・判断（使った seam か選んだ境界と、決めた細部の理由）・懸念。

## ロール implement-task

`~/.omp/agent/config.yml` の `modelRoles` に `implement-task` を1行足す。既定の値は `anthropic/claude-opus-5-5:high` とする。

```yaml
modelRoles:
  task: <今の値>
  implement-task: anthropic/claude-opus-5-5:high
```

- 担当のモデルと effort を替えるときは、agent 定義ではなくこの値を変える。コードを書く担当のモデルと effort の比較（NOD-122）の結果も、この値で反映する。
- ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで担当を起動することがある（[コードレビュー担当エージェントの配置](code-review-agents.md#ロール)の「ロール」の節）。実際に使われたモデルは、担当のセッションの記録で確かめる。

## spec-conformance-reviewer

`issue-implementer` が仕上げのレビューの回ごとに、`/interrogate` のあとで task で新しく起動する Spec の担当で、ほかの用途には使わない。
上流の `code-review`（mattpocock）の2軸のうち Spec の軸だけを行い、渡された範囲と材料を照らして報告を返す。
指摘を確かめて採るか、記録、修正は `issue-implementer` が行う。
定義の要点は次のとおり。

```md
---
name: spec-conformance-reviewer
model: "@review-spec"
tools: read, grep, glob, bash
---
```

- `model`: 既存のロール `review-spec` を参照する。新しいロールは作らない。現行の `code-reviewer-spec` を外すことがあっても、ロールは残す（[コードレビュー担当エージェントの配置](code-review-agents.md#ロール)の「ロール」の節）。
- `tools`: 読むためのツール（read・grep・glob・bash）だけにする。`tools` を省くと既定の組み込み一式になり、`task` を持ちうるので明示する。`task` と、agent を起動できる `eval` を含めない。
- `spawns` は書かない。OMP は `spawns` を書いた定義に `task` ツールを足すためである。ほかの agent を起動させないのは、上流で、サブエージェントが `/code-review` を再び呼んで agent が増える不具合が知られているためでもある。
- `thinking-level`・`autoload-skills`・`advisor` は書かない。
- OMP は、定義の `tools` とは別に、拡張のツールを担当に足すことがある。`tools` の指定で、担当が読み取りしかできないことを保証できるとは限らない。ファイルの変更・git の状態の変更・push・PR・nod の操作・外部への書き込みをしないことは、定義の本文の指示で守らせる（[残る危険](#残る危険)）。
- ロールの解決には、エージェント別の上書きや、ロールが解決できないときのフォールバックが関わる（[コードレビュー担当エージェントの配置](code-review-agents.md#ロール)の「ロール」の節）。設定の値だけでは担当の実際のモデルを保証できないので、実際のモデルは回ごとの記録で確かめる。

### 渡されるものと返すもの

- 渡されるもの: PR の merge-base と固定した head の完全な SHA、差分のコマンド、コミットの一覧、固定した head をチェックアウトした一時 worktree のパス、材料（Issue 本文、添付の `kind=spec` の Document の全文すべて、計画の要求と完了条件）の原文。
- 照合は渡された範囲と材料だけで行う。材料が足りないときに自分でほかの仕様を探さず、Spec の照合を省かず、足りないものを親に返す。`kind=spec` の Document が無い Issue では、Issue 本文と計画の要求を材料にする。
- 返すもの: 上流の Spec の担当への指示の3分類（(a) 欠けた要求と一部だけの要求、(b) 頼まれていない振る舞い、(c) 誤って実装した要求）ごとの指摘（題、引用した仕様の行とその出典、コードの場所、理由）と、満たしているかを確かめられなかった要求の未確認の一覧。上流の400語の上限は使わず、見つけた指摘を省かない。「X してはならない」という明文の禁止に反する変更は (c) とする。指摘が0件でも、仕様全体を満たしたとは書かない。
- 禁止事項: `/code-review` やほかのスキルのレビューを呼ばない。agent を起動しない。ファイルを変えず、git の状態を変えない。push・PR・nod の操作・外部への書き込みをせず、本番や利用者の稼働中のサービスに接続しない。bash は読むためだけに使う。

## Task ごとの流れと記録

Task は1つずつ直列に進める。1つの Task は次の順に進む。

1. `nod issue step <id> <N> doing` にし、担当に渡す未完了の各 Step も `nod issue step <id> <N.M> doing` にする。`done` と `skipped` の Step は変えない。今の HEAD の SHA を基点として `progress` の作業ログ（`Task N 開始: 基点の SHA <sha>`）に残す。
2. `task-implementer` を新しく起動する。前の Task の担当を再利用しない。起動できなければ自分で実装せず、`blocker` の作業ログを残して止まる。
3. 担当の報告を受け取ったら、完了・停止にかかわらず、実行済みの確認を `test` の作業ログに残す（下の書き方）。自分で追加の確認を実行したときも、結果が分かった時点で記録する。そのあと報告と差分（未追跡のファイルを含む）から、差分が Task の範囲に収まるか、Step を満たすかを確かめる。足りなければ、新しい担当に足りないことを渡して同じ Task を続けさせる。担当が止まったときは、確認の記録を確かめてから `blocker` を残して止まる。
4. その Task の自分の変更だけを、ファイルを指定してコミットする。コミットの前に `progress` の作業ログに「Task N コミット準備」として基点の SHA、変更したファイルと変更内容、Step ごとの成否、実行した確認の名前・コマンド・対象・成否、あとで `rationale` に残す判断と理由（無ければ「判断なし」）を残す。コミットしたら、ほかの Task に進む前に「Task N コミット: 基点の SHA <sha>。対応先のコミット <sha>」を記録する。メッセージはリポジトリの既存の書き方に合わせ、nod の Issue ID を書かない。対応する GitHub Issue が同じリポジトリにあるときだけ、作業が済んだ最後のコミットに `Fixes #<番号>` を書く。
5. 未記録の確認があれば `test` の作業ログに残し、記録済みの検査と実行対象に対応するコミットの SHA を `test` の作業ログに追記する。確認結果そのものは重複させない。
6. 満たした Step を `nod issue step <id> <N.M> done`、すべての Step を満たした Task を `nod issue step <id> <N> done` にする。満たせなかった Step は `skipped` にせず `doing` のまま残し、理由を作業ログに書く。
7. `progress` の作業ログに `Task N 完了: <何ができたか>。コミット <短い sha>。次: Task M` の形で残す。

選んだ案と理由は `rationale`、進められない Task は `blocker` に原因と要るものを残す。進められない Task に依存する Task も飛ばし、依存しない Task は続ける。ただし、進められない Task の未コミットの変更が残るときは、次の Task の変更と混ざるので、そこで止まる。作業ログは要点だけにし（1件 4000 字まで）、秘密値を書かない。

### test の作業ログの書き方

手元で実行した確認（担当が実行したものと `issue-implementer` が実行したもの）ごとに、検査の名前・コマンド・対象・成否を書く。Task 中のテストは、担当が編集したあと、`issue-implementer` がコミットする前に動く。そのため、動かした時点の HEAD を「確かめた SHA」と書かず、「基点の SHA <sha> と Task N の未コミットの差分で実行」と書く。まだコミットしていなければ「対応先のコミットなし（未コミット）」と明記する。停止した Task の結果も、再委譲や停止の判断より先に記録する。コミット後は、先の記録の検査と実行対象を示して対応先のコミットの SHA を追記する。前の試行や差分での結果を、そのコミットで再実行した結果に読み替えない。

```text
型検査: bun run typecheck（対象: リポジトリ全体の型）→ 成功。基点の SHA abc1234 と Task 2 の未コミットの差分で実行。対応先のコミット def5678
```

手元の確認と PR の CI は別である。手元で全テストを通しても、PR の CI の成功とはしない。

### テストの seam

- 仕様の Testing Decisions で合意した seam は聞き直さない。
- 本当に別の seam が要るときだけ、テストを書く前に、既存の seam で観測できないことと候補の seam で確かめられることを `blocker` の作業ログに残して止まり、親に返す。担当がそう報告してきたときも同じにする。再開の依頼で受けた回答は `rationale` の作業ログに残す。
- 仕様が無いときは、完了条件と既存のテストに沿って外から観測できる既存の境界を選び、`rationale` の作業ログに残す。

## 再開

中断したあと、別のセッションで同じ Issue を渡すと、`issue-implementer` は「着手条件」のとおりに確かめる。
In Review でなければ `nod issue start` を呼んでから続ける。
In Review なら `start` で In Progress に戻さず、[提出済みの PR を照合して](#提出の再開)続ける。

- `skipped` の Task は飛ばす。`done` の Task は飛ばす前に「Task N 完了」の `progress` と、コミット準備に残した判断に対応する `rationale` を確かめる。不足があれば、下と同じ方法でコミットの帰属と全 Step の充足を照合し、確認とコミットの対応・完了・判断の未記録の分だけを補ってから飛ばす。最後の Step を `done` にすると Task も自動で `done` になるため、`doing` だけを調べない。
- `doing` の Task は、先に最後の `blocker` が解けたかを確かめる。解けていなければ `doing` のまま飛ばし、後のコミットの有無でこの判断を省かない。
- 基点の SHA より後にコミットがあるだけでは、その Task の成果と見なさない。「Task N コミット準備」の記録と、候補のコミットの親・差分を照合し、基点、変更内容、Step ごとの成否、確認の結果がその Task に対応すると確かめる。「Task N コミット」の対応先の記録があれば、それも照合する。別の Task のログに対応するコミットは除く。
- その Task のコミットと全 Step の充足を確かめられ、記録に不足があれば、照合できた確認の結果・コミット・判断と理由で未記録の分だけを補う。完了の `progress` があっても `rationale` の不足を確かめる。判断はコミット準備の記録や担当の報告から確かめ、判断が無かったと推測しない。候補の帰属や Step の充足、補う記録の根拠が不明なら、完了にせず（既に `done` なら状態を戻さず）`blocker` に不足を残して止まる。その Task のコミットが無いと確かめられたときは、`doing` の Task は「Task ごとの流れと記録」の 1 から続け、`done` の Task は `blocker` に不足を残して止まる。
- その Task の未コミットの変更を続けるときは、対応する「Task N 開始」の基点を使う。この Issue の変更か判断できない変更には触れない。前の試行にその Task の変更もコミットも無く、別の Task のコミットなどで HEAD が進んでいれば、今の HEAD を新しい試行の基点にして「Task N 開始」を記録し直す。
- 残りの Task のうち、依存先（Task のタイトルの末尾の「依存: …」）がすべて `done` のものから、番号の小さいものを選ぶ。
- 止まったあとの再開では、依頼の本文の回答を、続ける前に `rationale` の作業ログに残す。
- 仕上げのレビューや往復の途中からの再開は、[レビューや往復の途中から再開する場合](#レビューや往復の途中から再開する場合)に従う。

## 止まり方

- `nod issue ask` を使わない。止まるときは、`blocker` の作業ログに止まった理由と要るもの（問いがあれば問い・番号付きの選択肢・推奨と理由）を残し、呼び出した親に返す。
- デフォルトのブランチの上での停止だけは、何も書かずに止まる。
- 重要な利用者向けの仕様を決めないと進められないときも、`blocker` の作業ログを残して止まる。
- 仕上げのレビューで担当（`/interrogate` の3体か Spec の担当）が使えない回は、完了にせずに `blocker` を残して止まる。やり直しは、利用者が親を通して明示したときだけ行う（[最後の Task のあとのレビュー](#最後の-task-のあとのレビュー)）。
- 利用者の回答は再開の依頼の本文で受け取り、続ける前に `rationale` の作業ログに残す。

## 最後の Task のあとのレビュー

レビューの回は、どの種類の回（初回、往復の再レビュー、CI 修正後の再レビュー、その他の差分の再レビュー、PR 全体の再レビュー）も、`/interrogate` と、そのあとの [Spec の照合](#spec-の照合)からなる。

`issue-implementer` が自分のセッションで `skill://interrogate` を読み、生成されたスキルの事前確認・起動・照合の手順に従って、3体の `interrogate-reviewer` を起動する。事前に、pstack の生成物、専用ロール、`extensions`、子がさらに子を起動できる `task.maxRecursionDepth` を [README の pstack の節](../README.md#pstack-を-omp-で使う移行中)に従って用意する。生成物が古いときは同期、本文が新しく確認ツールが無いときは `extensions` の確認が必要で、担当を起動せずに止まる。`issue-implementer` は自分で設定変更・同期・再起動をしない。

初回は基点のブランチとの merge-base から head までのコミットした変更だけを対象にする。担当に渡す意図は Issue 本文・仕様・計画の要求と完了条件だけから組み立てる。担当の再現作業はリポジトリ外の別々の worktree で行い、`issue-implementer` が指摘を自分で実行して確かめ、結論を出す。

`/interrogate` の部分は、事前確認を通り、今回の担当3体すべてが有効な結果を返してモデルと effort の照合が一致し、`issue-implementer` の検証と結論が出たときにそろう。Spec の部分は、上流の `code-review` を読んで版を取り、今回の `spec-conformance-reviewer` が有効な結果を返し、`issue-implementer` の検証と結論が出たときにそろう。Spec の担当のモデルの一致は条件にしない。両方の部分と、指摘の一覧の Document（`/interrogate` と Spec の両方の記録）と同じ回の `progress` の両方の記録がそろったときだけ、その回を完了とする。未確認は0件でも記録する。`/interrogate` のレビューは受入評価を経ていない試用である。

担当が使えない回は完了にしない。
`/interrogate` の担当では、確認ツールが無いか問題を返した、起動できない、結果が欠けるか有効でない、モデルの照合が一致しないか確かめられないときが当たる。
Spec の担当では、起動できない、結果が空、または有効でないときが当たる。Spec の担当のモデルの不一致や取得できないことは、使えない理由にしない。
どの担当がなぜ使えなかったかを `blocker` に残して親に返す。前回レビューした版を進めず、往復を数えず、指摘への対応・PR・状態変更に進まない。自分ではやり直さない。
Spec の担当が使えずに止まる回と、上流の `code-review` を読めずに止まる回では、`/interrogate` の部分（3体の有効な結果、モデルの照合、検証と結論）を、指摘の一覧のその回の節に未完了として残す。回の完了の `progress` は書かない。
完了していない回では指摘への対応や PR に進まない。

利用者が親を通してやり直しを明示したときだけ、やり直す。どちらの場合も、前の起動の結果は混ぜない。

- 同じ回の範囲、head、merge-base、要求、送付先が変わっておらず、`/interrogate` の3体の有効な結果、モデルの照合、検証と結論を、指摘の一覧の節と元のセッションの記録から確かめられるときだけ、`/interrogate` の部分を残し、Spec の部分だけを新しい `spec-conformance-reviewer` でやり直す。記録は同じ回の節に足し、残した `/interrogate` の起動とやり直した Spec の起動の両方の参照を残す。
- `/interrogate` の部分が使えなかったか、記録から確かめられないときは、同じ回を3体とも新しく起動し、Spec の照合はそのあとに新しく行う。
- 範囲や head などが変わっていれば、その回はやり直さず、[レビューや往復の途中から再開する場合](#レビューや往復の途中から再開する場合)の決まりで今の版のレビューを決める。

### Spec の照合

同じ回の `/interrogate` の検証と結論のあとに、同じ固定した head・PR の merge-base・要求の識別値・送付先に対して行う。

- **上流の読み方と版の記録**: 回ごとに、上流の `code-review` を clone の `~/.agents/mattpocock-skills/skills/engineering/code-review/SKILL.md` から read で読む。名前だけの `code-review` は nod プラグインのものを指すので、名前（`skill://` を含む）では読まない。版は固定しない。読んだ本文の版として、`git -C ~/.agents/mattpocock-skills rev-parse HEAD` の SHA と、`git -C ~/.agents/mattpocock-skills status --porcelain -- skills/engineering/code-review/SKILL.md` によるファイルのローカルの変更の有無を記録する。HEAD の SHA だけでは、読んだ本文の版を確かめたことにしない。読めないか版を取得できなければ、Spec の担当を起動せず、`blocker` を残して止まる。
- **使う軸**: 上流の2軸のうち Spec の軸だけを使う。Standards の担当は起動しない。上流のトラッカーの設定の案内、仕様を探す順、仕様が無ければ Spec を省く決まり、400語の上限、2体の並列起動と集約は使わず、`spec-conformance-reviewer` を1体起動して `issue-implementer` が確かめる手順に置き換える。現行の `code-reviewer-spec` と名前だけの `code-review` は使わない。
- **材料**: 常に、要求の識別値の対象と同じもの（Issue 本文、添付の `kind=spec` の Document の全文すべて、計画の要求と完了条件）を原文で渡す。`kind=spec` の無い Issue では、Issue 本文と計画の要求が材料になる。実装担当の報告・作業ログ・コミットのメッセージ・PR の本文・既出の指摘は渡さない。要求から意図を決められないときは、`/interrogate` と同じく止まる。
- **範囲**: 回の種類によらず、PR の merge-base から head までとする。差分の再レビューでも PR 全体を渡す。固定した head をリポジトリの外の一時 worktree にチェックアウトして渡し、検証のあとで外す。
- **起動**: 回ごとに新しい `spec-conformance-reviewer` を、`issue-implementer` が自分の task で起動する。
- **検証**: `issue-implementer` が、指摘ごとに引用された仕様の行と固定した head のコードを照らし、確かめたものだけを採る。実行での証明は求めない（`/interrogate` の指摘の実行での証明の決まりは変えない）。確かめられないものは未確認、捨てたものは件数と理由を残す。既出の Spec の指摘は担当に渡さず、`issue-implementer` が確かめて直ったときだけ `fixed` にする。再レビューの報告から消えただけでは `fixed` にしない。
- **記録**: Spec の指摘は、`/interrogate` と同じ指摘の一覧の Document の同じ回の節に「Spec」として分けて記録する。上流の読んだ版、Spec の範囲、有効な報告を得たか、採った指摘ごとの分類・題・引用した仕様の行とその出典・コードの場所・状態、未確認の一覧（0件でも）、捨てた件数と理由を書く。状態（`open`・`fixed`・`deferred`）と人の依頼の往復は `/interrogate` の指摘と共有する。PR より前からある問題の分類は Spec の指摘には使わない。頼まれていない振る舞いは `open` で記録して親への報告に載せ、「X してはならない」という明文の禁止に反する振る舞いは誤って実装した要求として扱う。指摘が0件でも、仕様全体を満たしたとは記録しない。同じ回の `progress` にも、Spec の採った指摘と未確認の件数を書く。
- **モデルの記録**: 回ごとに、Spec の担当の `<task-result>` の `model` と、ロール `review-spec` の設定の値を記録する。一致を回の完了の条件にしない。不一致や取得できないときもそのまま記録し、一致したとも、実装の担当と別のモデルだったとも書かない。`/interrogate` の3体のモデルの照合の条件は変えない。

### 指摘への対応と差分の再レビュー

初回に確かめた `open` の指摘だけを、自動で最大1往復直す。
見送り、PR より前からある問題（`/interrogate` の指摘だけに使う分類）、未確認は対象にしない。
要求や判定基準を変えなければ直せない指摘は、理由を残して `open` のままにする。
対象が無いか直せる指摘が無ければ、往復しない理由を記録し、あとの依頼に自動の枠を持ち越さない。

往復では、新しく起動した `task-implementer` が合意済みの seam で修正し、`issue-implementer` が1つコミットする。
コミット後に型検査と関係するテストをやり直し、前回レビューした版から head までを再レビューする。
前回の版が head の祖先でないか、PR の merge-base や要求が変わった場合は、差分の再レビューを起動せずに `blocker` を残す。
既出の `/interrogate` の指摘はレビュー担当に渡さず、`issue-implementer` が再実行し、元の違反を観測できる確認が期待どおりになった指摘だけを `fixed` にする。
差分の再レビューでも、Spec の照合の範囲は PR の merge-base から head までのままとし、既出の Spec の指摘は Spec の担当に渡さず `issue-implementer` が確かめる。

対応したコミットの再レビューが完了したときだけ1往復と数え、そこに残った指摘は自動では直さない。
利用者が親を通して対応を頼むと、対象の指摘について同じ手順で1往復だけ行う。
自動と利用者の依頼を合わせて、3往復目の前に指摘を原因でまとめ、4往復目以降は前の方針の結果を `rationale` に追記する。

### レビューや往復の途中から再開する場合

作業ログから対象の指摘、対応したコミット、再レビューの回と往復の状態を照合し、続きを進める。
コミット後に中断しても同じ対応はやり直さず、再レビューの完了が確かめられれば往復の不足した記録だけを補う。

同じ head と要求で完了した回は繰り返さない。
完了した回は、`/interrogate` と Spec の照合の両方がそろった回である。
記録だけが欠けた場合は、同じ回の結果と検証（Spec の担当の結果と、読んだ上流の `code-review` の版を含む）を確かめられれば不足分だけを補い、確かめられなければやり直す。
同じ head で要求が変わったときは PR 全体を再レビューする。ただし、予定していた差分の再レビューが条件を満たさないときは先に止まり、PR 全体を見直すかは利用者に任せる。
レビューや記録の取り直しは新しい往復に数えない。

担当が使えずに止まった回は、通常の再開ではやり直さない。利用者が親を通して明示したときだけ、[上](#最後の-task-のあとのレビュー)の条件で、Spec の部分だけ、または3体からやり直す。

Spec の照合の導入より前に `/interrogate` だけで完了した回（指摘の一覧の節に Spec の記録が無いか、同じ回の `progress` に Spec の要約が無い回）は、今の head・要求・送付先に一致していても完了した回と見なさず、前回レビューした版にも使わない。
その場合は、今の head で `/interrogate` と Spec の照合の両方を新しい回として行い、理由を `progress` に残す。
導入より前の回しかなければ信頼できる差分の基点が無いので、新しい回は PR 全体の再レビューとする。差分の条件が外れたときとは違い、利用者の選択を待たない。
旧い回の節と記録は書き換えない。同じ head での取り直しは往復に数えず、使った自動の枠（完了または省略を記録した往復）も戻さない。自動の枠が未使用なら、取り直した回の指摘を自動の対応の対象にする。
再レビューを待つ往復や、まだ送っていない CI の修正の版で取り直したときは、その回をその往復や CI の修正の再レビューとして記録する。
提出済みの head で取り直したときは、完了したあとで提出前の照合をやり直し、送り直さずに同じ PR のその head の CI から続ける。

## PR の提出

自動の対応を終えたあと、今のコミット済み head と要求に対して最新のレビューが完了しているときだけ、追加の承認を待たずに push して PR を開く。
最新の回が未完了なら、以前の完了回で代用せず、新しい push や PR の提出、In Review への移行は行わない。
送付先のブランチが既にリモートにあれば、その SHA が今の head の祖先だと確かめられる場合だけ、通常の push（fast-forward）で送る。祖先でないか確かめられなければ、上書きせずに止まる。force push はしない。
`progress` の作業ログには、累計の往復数、自動の対応を1往復で終えたこと（往復しなければ0往復と理由）、残る指摘の件数を記録する。
上限で直さなかった指摘と、対応して直った指摘は区別する。

PR を開いたら `nod issue link-pr <id> <url>` で Issue に紐付ける。
リンクだけでは状態が変わらないため、続けて `nod issue update <id> --status in_review` で In Review にする。
In Review になってからも CI がグリーンになるまで作業を続ける。
CI の作業中や停止時も In Review のままで、提出だけでは Done にしない。

### 検証結果の版の確認

計画に検証の Task（シナリオを実行して結果と証拠を Issue に添付する Task）がある Issue では、push の前に、Issue に添付された最新の検証結果が今のコミット済み head で、未コミットの変更が無いときに実行したものかを確かめる。
PR を出す前と、CI の修正で head が進んだあとの再提出の前がこれに当たる。
違えば、検証の Task と Step を未完了に戻してやり直し、全シナリオの新しい結果と証拠を添付し直す。
やり直しで修正をコミットしたら、その版の型検査と変更に関係するテストと差分の再レビューを済ませてから、もう一度確かめる。
やり直せなければ `blocker` を残して止まり、push や PR の作成・更新、In Review への移行に進まない。
やり直しは、レビューの往復にも CI の修正の回数にも数えない。
検証の Task が計画に無い Issue では、この確認は何もしない。

### PR の本文

本文に載せるのは検査の記録だけである。
手元で通した型検査と変更に関係するテストを、CI が確かめた検査とは分けて書く。
CI の欄には最後に push した head と結果を書き、結果がまだ無ければ「結果待ち」とし、結果が出たら更新する。
失敗があった場合は、失敗した検査、原因と修正も版と対応づけて記録する。
指摘と未確認、往復数と自動対応を終えた理由、モデルの照合、試用であること、PR 全体を再レビューした理由、指摘の Verify は nod にだけ残す。
PR の本文に nod の Issue ID やローカルのパスは書かない。

### 提出の再開

push、PR 作成、リンク、状態更新の途中で止まった場合は、リポジトリと対象ブランチ（base と head）、送ったコミットの SHA、PR と Issue の状態を照合して、済んだ操作は繰り返さない。
照合できなければ、別の PR を開いたりリンクを付け替えたりせずに止まる。
既に In Review で提出済みの PR を確認できれば、`nod issue start` を呼ばず、その状態のまま続きを行う。
提出済みの版が確認できても、手元の新しいコミットを送るには、その版と要求に対するレビューの完了が必要である。
提出済みの head のまま CI の結果を待つ再開でも、CI の続きに進む前に要求を照合する。同じ head で要求が変わっていれば、CI から続けずに今の要求で PR 全体を再レビューし、理由を作業ログに残してから、同じ PR の CI に戻る。
提出した head のレビューが Spec の照合の導入より前に `/interrogate` だけで完了した回なら、要求が同じでも CI から続けずに、今の head で `/interrogate` と Spec の照合の両方を取り直し、完了してから同じ PR の CI に戻る（[レビューや往復の途中から再開する場合](#レビューや往復の途中から再開する場合)）。
CI の修正が途中なら、一般の提出手順に進まず、[CI 修正の続き](#ci-の確認と修正)から再開する。

## CI の確認と修正

In Review にしたあと、PR に付いた最後の push のチェックを待つ。
`pull_request` と `push` の実行は同名のジョブでも区別し、この PR に付いたものは Actions 以外のチェックも含めて判定する。
両方のイベントが必ず走るとは限らない。このリポジトリでは `push` の CI は main 向けで、PR ブランチのチェックに一律には求めない。
基点ブランチの必須チェック設定は読まない。

グリーンとするのは、対象の head だと照合できたチェックがジョブ単位ですべて成功した場合だけである。
古い版の成功、skip、neutral、cancelled、未完了、成果物の保存だけの失敗はグリーンに含めない。
同じ PR の以前の push で動いたチェックが今回の版に無ければ欠けとする。
push 直後にチェックが出ていなければ登録を待ち、待っても出ない、欠けや未完了が残る、または head との対応が不明なら、未確認として止まる。
チェックが無くても手元の検査で代用しない。

PR の変更が原因と説明できる失敗は最大3回まで直す。
修正をコミットするたびに、その版で型検査と変更に関係するテストを通し、前回レビューした版からの差分の再レビューと[検証結果の版の確認](#検証結果の版の確認)を終えてから、同じ PR に push する。
この再レビューは往復に数えず、ここで出た指摘は自動では直さない。
テストの削除、skip や期待値の変更、lint などの規則の緩和、CI の定義の変更が Issue や仕様に求められていなければ、push の前に止まる。

PR と無関係な失敗は、根拠を残して止まる。
検査が一つも走る前に止まった場合でも、原因が PR の変更にあると示せるなら、再実行せずに修正へ進む。
実行ログで検査が一つも走る前に失敗または中止したと確かめられ、CI の基盤での失敗と示せるか、調べても PR の変更が原因か判別できない場合だけ、同じ版で変更なしの再実行を1回行ってよい。
権限、秘密値、外部サービスが原因と分かっている場合は、再実行せずに止まる。
走った検査の失敗は、変更なしの再実行で合格にしない。
再開では修正回数と再実行の記録を引き継ぎ、済んだ操作を繰り返さない。
コミット済みなら新たに修正を始めず、その版の手元の確認と差分の再レビューを照合し、不足分を済ませてから送る。

失敗した検査、原因、修正、修正前後の版と CI の結果は `test` の作業ログと PR の本文に残す。
グリーンになったら結果を親に返す。止まるときは `blocker` に理由を残す。どちらの場合も Issue は In Review のままとする。

## PR を最終成果物にする権限と禁止操作

- 最終成果物は PR である。実装、レビュー、PR の作成、CI チェックの順に進む。
- 最終成果物の PR に必要な push と PR の作成は、追加の承認を求めずに行う。
- マージ・force push・ブランチの削除はしない。
- 無関係な未コミットの変更に触れず、stash しない。コミットには自分の変更だけを入れる。
- PR のタイトル・本文、コミット、GitHub に出るブランチ名に nod の Issue ID を書かない。
- nod プラグインのスキル（`nod:implement`・`nod:code-review`・`nod:to-spec`・`nod:to-plan`・`nod`）と、現行の3つのレビュー担当（`code-reviewer-standards`・`code-reviewer-spec`・`code-reviewer-refute`）を使わない・起動しない。

## 残る危険

禁止操作は、定義の本文の決まり（指示）で守らせるもので、仕組みでは止めていない。

- 指示を受けたことと、できないことは別である。マージ・force push・ブランチの削除や、外部への書き込みは、技術的には実行できる。
- 子の `task-implementer` のコミット・push・nod の操作・外部への書き込みも、担当の定義の本文と `issue-implementer` が渡す依頼の本文の指示で禁じるだけで、仕組みでは止めていない。担当は bash を持つので、技術的には `git push` や `nod` を実行できる。
- レビューの担当も、push・PR・外部への書き込み・子の起動を定義の指示で禁じる。担当ごとの worktree は書き込み先を分けるもので、権限を分けるものではない。
- Spec の担当 `spec-conformance-reviewer` の、ファイルの変更・git の状態の変更・push・PR・nod の操作・外部への書き込み・`/code-review` の呼び出し・agent の起動の禁止も、定義の本文の指示である。`tools` を読むためのツールに限り `spawns` を書かないが、担当は bash を持ち、OMP が拡張のツールを足すこともあるので、読み取りしかできないことは仕組みでは保証していない。
- OMP の agent 定義は deny を持てず、deny はプロセスの設定で効く（ソースで確認）。利用者の設定に deny が無いことは確かめた。
- task で起動した子に親のセッションの deny がそのまま効くことと、現行の `implementer` に仕組みによる禁止が一切無いことは、どちらも推測で、確かめていない。
- 禁止操作を仕組みで止めることは、後続の Issue（NOD-173）で扱う。

## 確かめ方

この置き場の定義とロールは、新しい `omp` のセッションの task で使える agent の一覧に `issue-implementer`・`task-implementer`・`spec-conformance-reviewer` として出る。リポジトリの作業ツリー（worktree など）の定義を確かめるときは、利用者の設定を変えずに、`--config` の一時オーバーレイで `extensions` をその作業ツリーの `omp/content` にする（オーバーレイの `extensions` は一覧を丸ごと置き換え、`modelRoles` はキーごとに上書きする）。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
```

```sh
omp -p --config <上のオーバーレイ> --session-dir <実行ごとの新しいディレクトリ> "<issue-implementer を task で起動する依頼>"
```

`issue-implementer` と `task-implementer` のセッションの記録（`<session-dir>` の下の子の jsonl）と nod の CLI（`nod issue show --json`、`nod doc show`）で、外から見える振る舞いを確かめる。たとえば `needs-spec` の付いた検査用の Issue を渡すと、`nod issue start` を呼ばずに、`blocker` の作業ログに理由を残して止まること。Task を1つコミットしたあとでセッションを止め、新しいセッションで同じ Issue を渡すと、続きの Task から再開すること。nod では、Task/Step の状態と `progress`・`test` の作業ログが残ることを確かめる。

セッションの記録では、次を確かめる。

- `task-implementer` の解決後のモデルが、ロール `implement-task` の値であること。
- `task-implementer` が上流の `tdd` を読み込んだこと。読み込んだ skill の実パスが `~/.agents/skills/tdd` か mattpocock の clone（`engineering/tdd`）であること。
- `issue-implementer` と `task-implementer` が、nod プラグインのスキルと現行の3つのレビュー担当を使っていないこと。
- `spec-conformance-reviewer` の実際のモデル（`<task-result>` の `model`）と、ロール `review-spec` の設定の値が、指摘の一覧の Spec の記録に残っていること。`spec-conformance-reviewer` が `/code-review` を呼ばず、ほかの agent を起動していないこと。
