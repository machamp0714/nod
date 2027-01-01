# 仕様と計画を作るエージェントの配置

この文書は、仕様と計画を作る OMP の agent を使う人向けに、配置・起動・設定と確かめ方を案内する。手順の正本は [`omp/content/agents/`](../omp/content/agents/) の定義にある。

## 置き場

定義はこのリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置き、版管理する。利用者の設定 `~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` を登録していれば、通常の `omp` がこの置き場の定義を読む。登録は [`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)と同じ1行で、登録済みなら足すものは無い。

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

メインセッションから `task` で `spec-planner` を起動する。依頼には Issue ID を添える。利用者への確認を受け取ったら、利用者の回答と Issue ID を添えて新しく起動する。

| 頼むこと | 依頼の例 |
|---|---|
| 仕様づくり | `NOD-123 の仕様づくりをする` |
| 仕様の承認 | `NOD-123 の仕様 Document 456 を承認する` |
| 計画だけ | `NOD-123 の計画だけを作る（仕様は Document 456）` |

- メインのセッション → `spec-planner` → `spec-consultant` と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にしておく（[`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)）。
- 上流の `to-spec` と `to-tickets` を含む clone を `~/.agents/mattpocock-skills` に置き、`skill://test-scenarios` でシナリオ作成用のスキルを読めるようにしておく。

実装を頼むときは、[Issue を実装するエージェントの配置](issue-implementer-agents.md)を参照する。

## PR 分割の設定

Sub-issue への分割は、対象の Workspace の作業規約に指定があるときだけ `spec-planner` が提案する。

有効にするには、対象の Workspace で `nod workspace rules show` で現在の規約を確認する。既存の規約を残した Markdown ファイルに、分割を提案する条件を書き足し、`nod workspace rules set --from <規約のファイル>` で登録する。`set` は規約の本文全体を置き換える。

## 担当とロール

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `spec-planner` | 面談・仕様書の添付・計画の取り込みをする主担当 | `@plan` |
| `spec-consultant` | 面談の各ラウンドで独立の回答を返す照会役 | `@spec-consult` |

### spec-planner

手順は [`spec-planner.md`](../omp/content/agents/spec-planner.md) を参照する。

### spec-consultant

`spec-planner` と `wayfinder` が、面談の各ラウンドで `task` で新しく起動する共用の照会役である。決まりの正本は [`spec-consultant.md`](../omp/content/agents/spec-consultant.md) である。

ロール `spec-consult` は、`~/.omp/agent/config.yml` の `modelRoles` に1行足す。既定の値は `openai-codex/gpt-6.3-astra:high` とする。

```yaml
modelRoles:
  plan: anthropic/claude-opus-5-6:high
  spec-consult: openai-codex/gpt-6.3-astra:high
```

- `spec-consult` は、主担当の `@plan` と別の作り手（Anthropic、OpenAI など）のモデルにする。照会先を選び直すときは、定義ではなくこの値を変える。
- 照会役は `spec-planner` と `wayfinder` で共用するので、値を変えると両方の照会先が変わる。
- ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで照会役を起動することがある（[Issue を実装するエージェントの配置](issue-implementer-agents.md#ロールの解決)の「ロールの解決」の節）。照会役は回答の1行目で自分のモデルを申告し、主担当はそれで作り手を判定する。申告はモデルがシステムプロンプトから読んで書くもので、OMP が保証する値ではない。実際に使われたモデルは、照会役のセッションの記録で確かめる。

## 仕組み

定義の決まりのうち、仕組みで確かめているのは次だけである。ほかの決まりは定義の指示で守らせている（[残る危険](#残る危険)）。

- **frontmatter の `spawns`**: `spec-planner` が `task` で起動できる担当は `spec-consultant` だけである。`spec-planner` は既定の組み込みのツール（bash を含む）を持つので、bash から `omp` を実行して agent を起動することは止めない。
- **`spec-consultant` の `tools`**: 定義で持たせる組み込みのツールは read・grep・glob だけで、bash・write・edit・task を持たない。OMP が足す MCP のツールは外せない。
- **定義の字数の上限のテスト**: `test/pstack-omp/table.test.ts` が、定義ごとの上限を検査する。`spec-planner` の上限は4,000字で、引き上げにはオーナーの承認が要る。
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

再開時の振る舞いを確かめるときは、対象の決定ログと Issue の状態を用意し、再開後の応答や書き込みを観測する。用意した状態からの検証では、そこに至るまでの振る舞いは確かめられない。

## 残る危険

次の禁止と境界は、定義の本文の指示で守らせるもので、仕組みでは止まらない。

- nod の CLI は、起票や計画の取り込みの際に利用者の承認や合意の有無を確かめない。
- 照会役の隔離。照会役の読むツールでは、許可した範囲の外にある決定ログやセッションの記録も技術的には読める。
- 照会役に足される MCP のツール。OMP の文書（task の agent の発見の節）と、`@oh-my-pi/pi-coding-agent` 19.1.0 と 19.2.1 のソースで、次を確かめた。agent 定義の frontmatter に MCP を外す項目は無い。MCP を外す内部の指定（`restrictToolNames`）は OMP の内部の用途だけが立て、task や定義からは指定できない。外せるのは利用者単位の `mcp.json` の `disabledServers`（ほかのセッションにも効く）か、プロセス全体の `--no-tools` だけである。NOD-151 の検証でも、照会役の使えるツールに `mcp__` で始まるものがあった。そのため、組み込みのツールを read・grep・glob に限り、MCP のツールは指示で使わせず、使っていないことをセッションの記録で確かめる（利用者の決定、2026-11-26）。足された MCP のツールに書き込みのできるものがあれば、照会役の nod の操作やファイルの書き込みも指示でしか止まらない。
- 照会役の申告は、OMP が保証する値ではない。
- 禁止操作を仕組みで止めることは NOD-173 で扱う。
- 字数の上限は、決まりが増えたことを差分に出すだけで、残した決まりが守られることも、上限に収めた定義の品質も保証しない。
