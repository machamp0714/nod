# 仕様と計画を作るエージェントの配置

`needs-spec` の Issue の仕様書と計画は、OMP の agent `spec-planner` が作る。`spec-planner` は面談の各ラウンドで、主担当と別の作り手のモデルの照会役 `spec-consultant` に、今回の推奨を渡さずに独立の回答を求める。
この文書は運用者向けに、定義の置き場、起動の仕方と渡すもの、担当とロール、決まりを確かめている仕組み、作業ツリーの定義の確かめ方、指示だけで守らせている残る危険をまとめる。決まりの中身（入口、面談と照会、仕様書の執筆と承認、計画づくりと計画に写す雛形、止まり方、禁止）の正本は [`omp/content/agents/`](../omp/content/agents/) の定義で、この文書には書き写さない。

出典は NOD-332 の仕様（Document 2936。定義の決まりを3種に絞って書き直し、字数に上限を置いた）である。

## 置き場

定義はこのリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置き、版管理する。利用者の設定 `~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` を登録していれば、通常の `omp` がこの置き場の定義を読む。登録は [README の pstack の節](../README.md#pstack-を-omp-で使う移行中)と同じ1行で、登録済みなら足すものは無い。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
```

同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが先に使われる。利用者の置き場に、この置き場と同じ名前の定義を置かない。

各定義の frontmatter は次のとおり。

| 定義名 | `model` | そのほかのキー |
|---|---|---|
| `spec-planner` | `"@plan"` | `thinking-level: high`、`autoload-skills: grilling`、`spawns: [spec-consultant]` |
| `spec-consultant` | `"@spec-consult"` | `tools: read, grep, glob`、`advisor: false` |

frontmatter について、OMP の振る舞いで知っておくことは次のとおり。

- `model` はロールを参照し、具体的なモデル名を書かない。モデルを替えるときは、定義ではなくロールの値を変える（[担当とロール](#担当とロール)）。
- OMP は `spawns` を書いた定義に `task` ツールを足す。そのため `spec-consultant` には `spawns` を書かない。
- `autoload-skills: grilling` は、最初の依頼の前に名前だけの `grilling`（上流の mattpocock のもの）を読み込む。OMP は見つからない名前を黙って無視するので、読み込んだことはセッションの記録で確かめる（[確かめ方](#確かめ方)）。
- OMP は、定義の `tools` とは別に、MCP のツールを task の子に足す。`spec-consultant` の `tools` の指定だけでは、照会役が読むためのツールしか持たないことを保証できない（[残る危険](#残る危険)）。

## 起動の仕方と渡すもの

メインセッションから task で `spec-planner` を起動し、依頼の本文に次のどれかを書く。Issue の ID は必須で、無ければ対象を聞き返す。

| 頼むこと | 依頼の本文に書くもの | 例 |
|---|---|---|
| 仕様づくり | `needs-spec` の Issue の ID | `NOD-123 の仕様づくりをする` |
| 仕様の承認 | Issue の ID と、承認する仕様の Document ID | `NOD-123 の仕様 Document 456 を承認する` |
| 計画だけ | 仕様が添付済みの Issue の ID。`kind=spec` が複数あれば、元にする Document ID | `NOD-123 の計画だけを作る（仕様は Document 456）` |

- 承認には、`spec-planner` が承認を求めたときに示した Document ID を添える。承認は新しいセッションで渡してもよい。
- 仕様の無い Issue の計画だけを頼むときは、要求・決定事項・受け入れ条件などの材料を依頼の本文に書く。子の agent は会話を持たないためである。
- 計画が既にある Issue で計画を作り直してよいときは、置き換えてよいことを依頼の本文に書く。
- `spec-planner` は、利用者への確認を論点・選択肢・推奨と理由の形で返して止まる。メインセッションは利用者の回答を中継するだけで、合意を作らない。続けるときは、Issue の ID と利用者の回答を依頼の本文に書いて新しく起動する。仕様書の承認を求められたら、`spec-planner` が示した仕様書の開き方を、利用者に届ける文面に残す。
- メインのセッション → `spec-planner` → `spec-consultant` と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にしておく（[README の pstack の節](../README.md#pstack-を-omp-で使う移行中)）。
- 上流の `to-spec` と `to-tickets` を、上流の clone（`~/.agents/mattpocock-skills`）からパスで読む。テストシナリオは `test-scenarios` スキルで作るので、このスキルが利用者の置き場（例: `~/.agents/skills/test-scenarios`）にあり、`skill://test-scenarios` で読めることが要る。読めなければ `spec-planner` は止まる。

計画を取り込むと、`spec-planner` は実装へ進まずに、作業ブランチを用意して `issue-implementer` に Issue ID を渡す案内を返して待つ（[Issue を実装するエージェントの配置](issue-implementer-agents.md)）。

## 担当とロール

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `spec-planner` | 面談・仕様書の添付・計画の取り込みをする主担当 | `@plan` |
| `spec-consultant` | 面談の各ラウンドで独立の回答を返す照会役 | `@spec-consult` |

### spec-planner

決まりの正本は [`spec-planner.md`](../omp/content/agents/spec-planner.md) である。定義に決まりとして書くのは、取り返しのつかないことと人の承認に関わる境界、モデルが自分では知りえない事実、順序か完全さが結果を左右する手順の3種だけで、ほかは目的・理由・完了条件だけを書く。決まりを探すときは、次の節を読む。

- 「0. 共通の決まり」: 対象と範囲（Issue を作らないこと、実装へ進まないこと）、人の確認と止まり方、nod の使い方、担当と上流のスキル。
- 「1. 入口」: 依頼と Issue の状態から入口を決める順と、決定ログの名前。
- 「2. 仕様づくり」: 面談と照会、仕様書の執筆と添付と `needs-spec`、承認から計画へ。
- 「3. 計画だけの入口」と「4. 計画づくり」: 計画の置き換えの許可、動作の確認の要否、シナリオ、計画に写す雛形、添付と取り込みと `ready-for-agent`。
- 「5. 完了の報告」。

計画に写す雛形は、変更前の記録と検証の決まりを `issue-implementer` に伝える。取り込んだあとに Issue に残るのは Task の題と Step の文だけだからである。

### spec-consultant

`spec-planner` と `wayfinder` が、面談の各ラウンドで `task` で新しく起動する共用の照会役である。決まりの正本は [`spec-consultant.md`](../omp/content/agents/spec-consultant.md) である。

ロール `spec-consult` は、`~/.omp/agent/config.yml` の `modelRoles` に1行足す。既定の値は `openai-codex/gpt-6.2-astra:high` とする。

```yaml
modelRoles:
  plan: anthropic/claude-opus-5-5:high
  spec-consult: openai-codex/gpt-6.2-astra:high
```

- `spec-consult` は、主担当の `@plan` と別の作り手（Anthropic、OpenAI など）のモデルにする。照会先を選び直すときは、定義ではなくこの値を変える。
- 照会役は `spec-planner` と `wayfinder` で共用するので、値を変えると両方の照会先が変わる。
- ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで照会役を起動することがある（[コードレビュー担当エージェントの配置](code-review-agents.md#ロール)の「ロール」の節）。照会役は回答の1行目で自分のモデルを申告し、主担当はそれで作り手を判定する。申告はモデルがシステムプロンプトから読んで書くもので、OMP が保証する値ではない。実際に使われたモデルは、照会役のセッションの記録で確かめる。

## 仕組み

定義の決まりのうち、仕組みで確かめているのは次だけである。ほかの決まりは定義の指示で守らせている（[残る危険](#残る危険)）。

- **frontmatter の `spawns`**: `spec-planner` が `task` で起動できる担当は `spec-consultant` だけである。`spec-planner` は既定の組み込みのツール（bash を含む）を持つので、bash から `omp` を実行して agent を起動することは止めない。
- **`spec-consultant` の `tools`**: 定義で持たせる組み込みのツールは read・grep・glob だけで、bash・write・edit・task を持たない。OMP が足す MCP のツールは外せない。
- **定義の字数の上限のテスト**: `test/pstack-omp/table.test.ts` が、`spec-planner` と `spec-consultant` の定義ごとに字数の上限を置き、超えたら失敗する。上限を上げると PR の差分に出るので、決まりを足すときに見直す機会になる。上限内であることは品質の合格条件ではない。別の定義・解説・計画の雛形に移しただけの決まりは、削減と扱わない。
- **nod の CLI**: `nod doc create` は同じ名前のファイルを上書きしない。`nod issue log` は作業ログの種類と字数と既知の形の秘密値を検査する。

次の仕組みはまだ無い。導入するまでは定義の指示で守らせる。

- NOD-314: 全定義の frontmatter を検査する（`spec-planner` と `spec-consultant` の frontmatter を固定するテストは無い）。
- NOD-173: 禁止操作を仕組みで止める。

## 確かめ方

置き場の定義は、新しい `omp` のセッションの task で使える agent の一覧に `spec-planner`・`spec-consultant` として出る。作業ツリー（worktree など）の定義は、利用者の設定を変えずに、`--config` の一時オーバーレイで `extensions` をその作業ツリーの `omp/content` にして読ませる。オーバーレイの `extensions` は一覧を丸ごと置き換え、`modelRoles` はキーごとに上書きする。実行ごとに新しい `--session-dir` を使う。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
```

```sh
omp -p --config <上のオーバーレイ> --session-dir <実行ごとの新しいディレクトリ> "<spec-planner か spec-consultant を task で起動する依頼>"
```

`test-scenarios` スキルの置き場が通常の設定に無い環境では、同じオーバーレイの `skills.customDirectories` に、`test-scenarios` のディレクトリを含むディレクトリを足す。配列は丸ごと置き換わるので、利用者の設定にある既存の値も並べる。

検証で動かす nod は、利用者のものと分ける。verify-nod スキル（[`.omp/skills/verify-nod`](../.omp/skills/verify-nod/SKILL.md)）で作業ツリーのソースから隔離して起動し、その run の CLI を呼ぶ `nod` の shim を PATH の先頭に置く（shim の作り方は [Issue を実装するエージェントの配置](issue-implementer-agents.md#確かめ方)の「確かめ方」の節）。

確かめるのは、外から見える次の状態である。

- セッションの記録（`<session-dir>` の下の、親と子の jsonl）。各ラウンドで `spec-consultant` を新しく起動したこと、その解決後のモデルが `@plan` と別の作り手であること、回答の1行目に申告があること、`spec-planner` が上流の `grilling` を読み込んでいて、実装の agent を起動していないこと。
- 照会役の実効のツールの一覧（`mcp__` で始まる、足された MCP のツールを含む）。一覧に bash・write・edit・task が無いことと、ツールの呼び出しに read・grep・glob のほかのツールが無いこと。
- nod の CLI: `nod issue show --json` の Documents（`kind`）・ラベル・計画の Task と Step・Sub-issue・Activity と、`nod doc show` の決定ログ・仕様・シナリオ・計画の全文。

境界で止まること（照会が成り立たないとき、承認した版と本文が違うとき、期待結果を決められないときなど）は、評価者が決定ログ・Document・計画を用意した状態から再開させて確かめる。用意した状態で示せるのは再開の振る舞いであって、最初から同じ実行でその状態に自然に行き着くことまでは示さない。場面と期待結果は、NOD-332 のテストシナリオ（Document 2937）の S1・S4・S5 にある。

## 残る危険

次の禁止と境界は、定義の本文の指示で守らせるもので、仕組みでは止まらない。

- `spec-planner` が Issue と Sub-issue を作らないこと（利用者が認めた Out of Scope の切り出しを除く）、実装へ進まず実装の agent を起動しないこと。`spec-planner` は bash で `nod issue create` も `omp` も実行できる。
- 全体の合意の前に仕様書を書かないこと、承認を求めた版からだけ計画を作ること（指紋の照合は `spec-planner` が自分で行う）、未決事項が残る間は `needs-spec` を外さないこと、止まるときに既存の計画・Document・ラベルを変えないこと、照会が成り立たないときに面談を進めないこと。
- 計画に写した検証の決まりに `issue-implementer` が従うこと。Step の文で伝わるだけで、仕組みで強制してはいない。
- 照会役の隔離。照会役に今回のラウンドの推奨を読ませないことは、定義（組み込みのツールを読むためのツールに限る）、渡し方（`spec-planner` は今回の推奨を除いた決定ログを依頼の本文に埋め込み、ファイルの場所を伝えない）、指示（照会役は依頼の本文とリポジトリのコード・文書だけを読み、nod を操作せず、ファイルを書かない）で守る。照会役の読むツールでは、決定ログのファイルやセッションの記録も技術的には読める。task の子は `agent://`・`history://`・`local://` も使える。agent ごとに読めるパスを制限する設定は見つかっていない。
- 照会役に足される MCP のツール。OMP の文書（task の agent の発見の節）と、`@oh-my-pi/pi-coding-agent` 19.1.0 と 19.2.1 のソースで、次を確かめた。agent 定義の frontmatter に MCP を外す項目は無い。MCP を外す内部の指定（`restrictToolNames`）は OMP の内部の用途だけが立て、task や定義からは指定できない。外せるのは利用者単位の `mcp.json` の `disabledServers`（ほかのセッションにも効く）か、プロセス全体の `--no-tools` だけである。NOD-151 の検証でも、照会役の使えるツールに `mcp__` で始まるものがあった。そのため、組み込みのツールを read・grep・glob に限り、MCP のツールは指示で使わせず、使っていないことをセッションの記録で確かめる（利用者の決定、2026-11-26）。足された MCP のツールに書き込みのできるものがあれば、照会役の nod の操作やファイルの書き込みも指示でしか止まらない。
- 照会役の申告は、OMP が保証する値ではない。
- 禁止操作を仕組みで止めることは NOD-173 で扱う。
- 字数の上限は、決まりが増えたことを差分に出すだけで、残した決まりが守られることも、上限に収めた定義の品質も保証しない。
