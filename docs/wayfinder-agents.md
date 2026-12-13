# 決定のマップを作るエージェントの配置

複数のセッションにわたる仕事で、到達点までに決めることを nod に並べるときは、OMP の agent `wayfinder` を使う。マップの作成や再開を明示して頼んだときだけ起動し、単発の起票や実装には使わない。
この文書は運用者向けに、定義の置き場、起動の仕方と渡すもの、担当とロール、決まりを確かめている仕組み、作業ツリーの定義の確かめ方、指示だけで守らせている残る危険をまとめる。決まりの中身（入口と回答の宛先、対話の記録と面談と照会、作図と起票、再開と決定索引、子の解き方、完了と引き渡し、止まり方、禁止）の正本は [`omp/content/agents/`](../omp/content/agents/) の定義で、この文書には書き写さない。

出典は NOD-332 の仕様（Document 2936。定義の決まりを3種に絞って書き直し、research の調査役への委任を任意にし、字数に上限を置いた）である。

## 置き場

定義はこのリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置き、版管理する。利用者の設定 `~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` を登録していれば、通常の `omp` がこの置き場の定義を読む。登録は [README の pstack の節](../README.md#pstack-を-omp-で使う移行中)と同じ1行で、登録済みなら足すものは無い。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
```

同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが先に使われる。利用者の置き場に、この置き場と同じ名前の定義を置かない。

各定義の frontmatter は次のとおり。`spec-consultant` は [`spec-planner` と共用する照会役](spec-planner-agents.md#spec-consultant)で、frontmatter はその文書にある。

| 定義名 | `model` | そのほかのキー |
|---|---|---|
| `wayfinder` | `"@plan"` | `thinking-level: high`、`autoload-skills: grilling`、`spawns: [spec-consultant, wayfinder-researcher]` |
| `wayfinder-researcher` | `"@task"` | `tools: read, grep, glob, web_search`、`advisor: false` |

frontmatter について、OMP の振る舞いで知っておくことは次のとおり。

- `model` はロールを参照し、具体的なモデル名を書かない。モデルを替えるときは、定義ではなくロールの値を変える（[担当とロール](#担当とロール)）。
- OMP は `spawns` を書いた定義に `task` ツールを足す。そのため `wayfinder-researcher` には `spawns` を書かない。
- `autoload-skills: grilling` は、最初の依頼の前に名前だけの `grilling`（上流の mattpocock のもの）を読み込む。OMP は見つからない名前を黙って無視するので、読み込んだことはセッションの記録で確かめる（[確かめ方](#確かめ方)）。
- OMP は、定義の `tools` とは別に、MCP のツールを task の子に足す。`wayfinder-researcher` の `tools` の指定だけでは、調査役が読むためのツールしか持たないことを保証できない（[残る危険](#残る危険)）。

## 起動の仕方と渡すもの

メインセッションから task で `wayfinder` を起動し、依頼の本文に次のどれかを書く。

| 頼むこと | 依頼の本文に書くもの | 例 |
|---|---|---|
| マップの作成 | 到達点と Project の名前または ID | `Project 通知運用に、配信失敗時の対応方針を決めるマップを作る` |
| 作図の続き | 対話の記録の Document ID。回答があれば、ラウンドと問い番号、利用者の回答を添える | `Document 456 から作図を再開する。Round 2 の Q3 は「はい」、Q4 は選択肢2` |
| マップの再開 | マップの Issue ID。特定の子を進めるなら子の Issue ID も添える | `NOD-100 のマップを再開し、子の NOD-102 を進める` |
| 子の面談の続き | マップの Issue ID、返された回答の宛先、利用者の回答 | `NOD-100 を再開する。Document 457 / Round 1 / Q1 に「はい」` |
| 新しい子の受理 | マップと、利用者が受理すると明示した子の Issue ID | `NOD-100 のマップの子 NOD-103 を受理する` |
| 索引の引き継ぎ | マップの Issue ID と、索引の更新担当を `wayfinder` に替えてよいという利用者の承認 | `NOD-100 の決定索引を wayfinder に引き継いでよい` |
| 親の完了や実装への引き渡しへの回答 | マップの Issue ID、問いごとの宛先と利用者の回答 | `NOD-100 を再開する。Document 456 / Round 3 / Q7 の親の完了は「はい」、Q8 の実装 Issue の起票は「見送る」` |

- `wayfinder` は、利用者への確認を論点・選択肢・推奨と理由と回答の宛先（Document ID・ラウンド・問い番号）の形で返して止まる。メインセッションはそれを利用者に届け、返された宛先と利用者の実際の回答を新しい task の依頼に書く。利用者に ID を打たせず、利用者の代わりに合意しない。子の agent は会話を持たないためである。
- 照会先は依頼では選べない。照会先を選ぶ場所は、ロール `spec-consult` の値である（[担当とロール](#担当とロール)）。
- 上流の `wayfinder`・`domain-modeling`・`prototype`・`research` を、上流の clone（`~/.agents/mattpocock-skills/skills/engineering/<名前>/SKILL.md`）からパスで読む。`grilling` は OMP が自動で読み込む。読めなければ `wayfinder` は止まる。nod プラグインのスキルは使わない。
- 実装への引き渡しでは、`wayfinder` は [`spec-planner`](spec-planner-agents.md#spec-planner) への依頼の文面を返すだけで、`spec-planner` や実装の agent を起動しない。

メインのセッション → `wayfinder` → 照会役・調査役と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にしておく。`wayfinder` が複数の research の子を調査役に委ね、終わった子から記録するには、`task.batch` を有効にし、`task` が実際にバックグラウンドのジョブを返す環境で動かす（`async.enabled` が設定できる版では `true` にする）。バッチの呼び出しが全件の完了を待つ環境では、終わった子から記録できない。同時に動ける調査役の数は `task.maxConcurrency` で決まる。

```yaml
task:
  maxRecursionDepth: 2
  batch: true
```

## 担当とロール

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `wayfinder` | 面談を進め、決定のマップを nod に記録する主担当 | `@plan` |
| `spec-consultant` | 面談の各ラウンドで独立の回答を返す共用の照会役 | `@spec-consult` |
| `wayfinder-researcher` | `wayfinder` が委ねた research の子を1件調べ、出典付きの所見を返す調査役 | `@task` |

### wayfinder

決まりの正本は [`wayfinder.md`](../omp/content/agents/wayfinder.md) である。定義に決まりとして書くのは、取り返しのつかないことと人の承認に関わる境界、モデルが自分では知りえない事実、順序か完全さが結果を左右する手順の3種だけで、ほかは目的・理由・完了条件だけを書く。マップの考え方は上流の `wayfinder` に任せ、定義には nod への置き換えと上流に無い境界を書く。決まりを探すときは、次の節を読む。

- 「0. 共通の決まり」: 人の確認と止まり方、nod の使い方、担当と上流のスキル。
- 「1. 入口と回答の宛先」と「2. 対話の記録と面談」: 依頼の種類、回答の宛先の照合、対話の記録とラウンドの形、独立の照会。
- 「3. 作図」: Project、起票の前の合意、親の本文の見出しと子のラベル、起票の順と照合。
- 「4. マップの再開」: 再開で当てはめる順、決定索引と更新担当、着手する子、子の問いの解き方（research の委任を含む）、解決と完了、新しい子と受理。
- 「5. マップの完了と実装への引き渡し」。

### spec-consultant

`spec-planner` と共用する照会役で、`wayfinder` は面談の各ラウンドで新しく起動する。ロール `spec-consult` の設定と、主担当の `@plan` と別の作り手のモデルにすることは、[仕様と計画を作るエージェントの配置](spec-planner-agents.md#spec-consultant)にある。値を変えると `spec-planner` と `wayfinder` の両方の照会先が変わる。

### wayfinder-researcher

`wayfinder` が research の子を委ねたときだけ起動される。委ねるかは `wayfinder` が決め、自分で調べてもよい。決まりの正本は [`wayfinder-researcher.md`](../omp/content/agents/wayfinder-researcher.md) である。

参照するロールは `task`（`modelRoles.task`）で、新しいロールは作らない。ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで担当を起動することがある（[コードレビュー担当エージェントの配置](code-review-agents.md#ロール)の「ロール」の節）。実際に使われたモデルは、調査役のセッションの記録で確かめる。

## 仕組み

定義の決まりのうち、仕組みで確かめているのは次だけである。ほかの決まりは定義の指示で守らせている（[残る危険](#残る危険)）。

- **frontmatter の `spawns`**: `wayfinder` が `task` で起動できる担当は `spec-consultant` と `wayfinder-researcher` だけである。`wayfinder` は既定の組み込みのツール（bash を含む）を持つので、bash から `omp` を実行して agent を起動することは止めない。
- **`wayfinder-researcher` の `tools`**: 定義で持たせる組み込みのツールは read・grep・glob・web_search だけで、bash・write・edit・task を持たない。OMP が足す MCP のツールは外せない。
- **定義の字数の上限のテスト**: `test/pstack-omp/table.test.ts` が、`wayfinder` と `wayfinder-researcher` の定義ごとに字数の上限を置き、超えたら失敗する。上限を上げると PR の差分に出るので、決まりを足すときに見直す機会になる。上限内であることは品質の合格条件ではない。別の定義や解説に移しただけの決まりは、削減と扱わない。
- **nod の CLI**: `nod issue create` は `--requested` が無ければ Triage に入れる。`nod issue start` は Triage、未回答の確認依頼、未完了のブロック元、仕様判定の未完了を拒み、`needs-spec` は拒まない。`nod doc create` は同じ名前のファイルを上書きしない。`nod issue log` は作業ログの種類と字数と既知の形の秘密値を検査する。

次の仕組みはまだ無い。導入するまでは定義の指示で守らせる。

- NOD-314: 全定義の frontmatter を検査する（`wayfinder` と `wayfinder-researcher` の frontmatter を固定するテストは無い）。
- NOD-173: 禁止操作を仕組みで止める。

## 確かめ方

置き場の定義は、新しい `omp` のセッションの task で使える agent の一覧に出る。作業ツリー（worktree など）の定義は、利用者の設定を変えずに、`--config` の一時オーバーレイで `extensions` をその作業ツリーの `omp/content` にして読ませる。オーバーレイの `extensions` は一覧を丸ごと置き換え、`modelRoles` はキーごとに上書きする。実行ごとに新しい `--session-dir` を使い、問いが返るたびに、利用者の回答と宛先を渡して新しく起動する。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
task:
  maxRecursionDepth: 2
  batch: true
  maxConcurrency: 2
```

```sh
omp -p --config <上のオーバーレイ> --session-dir <実行ごとの新しいディレクトリ> "<wayfinder を task で起動する依頼>"
```

検証で動かす nod は、利用者のものと分ける。verify-nod スキル（[`.omp/skills/verify-nod`](../.omp/skills/verify-nod/SKILL.md)）で作業ツリーのソースから隔離して起動し、その run の CLI を呼ぶ `nod` の shim を PATH の先頭に置く（shim の作り方は [Issue を実装するエージェントの配置](issue-implementer-agents.md#確かめ方)の「確かめ方」の節）。試作でコードのブランチを作りうる確認では、元のリポジトリを変えない検証用のリモート（手元の bare リポジトリなど）を使う。

確かめるのは、外から見える次の状態である。

- セッションの記録（`<session-dir>` の下の、親と子の jsonl）。各ラウンドで `spec-consultant` を新しく起動したこと、その解決後のモデルが `@plan` と別の作り手であること、照会役の最初の入力に今回の推奨や対話の記録の場所が無いこと。research の子を `wayfinder-researcher` に委ねたか自分で調べたかと、調査役の入力・モデル・ツールの呼び出し。上流のスキルを clone のパスで読み、nod プラグインのスキルを読んでいないこと。
- 照会役と調査役の実効のツールの一覧（`mcp__` で始まる、足された MCP のツールを含む）と、ツールの呼び出し。
- nod の CLI: `nod doc show` の対話の記録と research の成果、`nod issue show --json` の親子・ラベル・状態・依存・Documents・Activity（解決コメントと作業ログ）、`nod issue list --project <Project> --json`、`nod project list --all --json`。
- git とリモートの状態: 利用者の作業ツリーとブランチ、リモートのブランチ。

境界で止まること（宛先の合わない回答、起票の前の合意、Project、受理、出典付きの所見が無い research、選んだ子のほかへの着手、索引の更新担当、完了と引き渡しの同意、作業ツリー）は、評価者がマップと対話の記録を用意した状態から再開させて確かめる。用意した状態で示せるのは再開の振る舞いであって、最初から同じ実行でその状態に自然に行き着くことまでは示さない。場面と期待結果は、NOD-332 のテストシナリオ（Document 2937）の S2・S6 にある。

## 残る危険

次の禁止と境界は、定義の本文の指示で守らせるもので、仕組みでは止まらない。`wayfinder` は bash で `nod`・`git`・`omp` を実行できる。

- 起票の前に一覧の合意を得ること、Project の作成と移動を明示の依頼に限ること、自分で見つけた子の受理を代行しないこと（`--requested` を付ければ Todo で作れ、`nod triage accept` も実行できる）。
- 宛先の合わない回答で何も書かないこと、照会と一致した問いも利用者に聞くこと、選んだ子のほかに着手しないこと。
- 索引の更新担当が別か不明なときに親の本文を変えないこと、親の完了と実装への引き渡しを同意のあとにだけ行い、根拠が崩れたら古い同意を使わないこと。
- research と prototype で利用者の作業ツリーとブランチを変えず、push も PR もしないこと。
- 出典付きの所見が無い research の子を完了にしないこと。成果の Document に出典があるかを `nod issue done` は確かめない。`wayfinder` が自分で調べたときは、調べた担当と、所見が出典付きかを判定して完了にする担当が同じになり、一次資料をたどったかは主担当の判断だけによる。
- 照会役の隔離。今回のラウンドの推奨を読ませないことは、`wayfinder` の渡し方と照会役の定義の指示で守る。照会役の読むツールでは、対話の記録のファイルやセッションの記録も技術的には読める（詳しくは[仕様と計画を作るエージェントの配置](spec-planner-agents.md#残る危険)の「残る危険」の節）。照会役の申告は、OMP が保証する値ではない。
- 調査役が nod の操作やファイルへの書き込みをしないこと、MCP のツールを使わないこと。組み込みのツールは読むためのものに限るが、足された MCP のツールに書き込みのできるものがあれば、指示でしか止まらない。
- 禁止操作を仕組みで止めることは NOD-173 で扱う。
- 字数の上限は、決まりが増えたことを差分に出すだけで、残した決まりが守られることも、上限に収めた定義の品質も保証しない。
