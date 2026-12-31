# Issue を実装するエージェントの配置

nod の Issue の実装は、OMP の agent `issue-implementer` が進める。着手の条件を確かめて着手し、Task ごとに実装してコミットし、nod に記録し、仕上げでレビューして、最終成果物として PR を作る。
この文書は運用者向けに、定義の置き場、起動の仕方と渡すもの、担当とロール、決まりを確かめている仕組み、作業ツリーの定義の確かめ方、指示だけで守らせている残る危険をまとめる。決まりの中身（着手の条件、Task ごとの実装と記録、止まり方、仕上げのレビュー・指摘への対応・提出・CI、禁止操作）の正本は [`omp/content/agents/`](../omp/content/agents/) の定義で、この文書には書き写さない。

出典は NOD-170 の仕様（Document 2010。着手と実装）、NOD-155 の仕様（レビューから CI の確認まで）、NOD-195 の仕様（Document 2235。Spec の照合）、NOD-240 の仕様（Document 2445。原因の系統と設計の見直しへの切り替え）、NOD-308 の仕様（Document 2886。`/interrogate` の指摘の merge-base との比較と起票）、NOD-331 の仕様（Document 2903。定義の決まりを3種に絞って書き直し、字数に上限を置いた）、NOD-374 の仕様（Document 3119。PR のタイトルと本文を `create-pr` に従わせる）、NOD-376 の仕様（Document 3143。回の種類と変更箇所の重要度で `/interrogate` の担当の数を決める）、NOD-383 の仕様（Document 3233。Task を `task-implementer` に任せる目安と、任せたあとに確かめる範囲）、NOD-389 の仕様（Document 3578。往復と CI の修正を `task-implementer` に任せるのを既定にする）である。

## 置き場

定義はこのリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置き、版管理する。利用者の設定 `~/.omp/agent/config.yml` の `extensions` に `<nod のリポジトリの絶対パス>/omp/content` を登録していれば、通常の `omp` がこの置き場の定義と、`/interrogate` のルートを確かめる拡張（[`omp/content/interrogate-routing.ts`](../omp/content/interrogate-routing.ts)）を読む。登録は [`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)と同じ1行で、登録済みなら足すものは無い。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
```

同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが `extensions` の置き場の定義より先に使われる。利用者の置き場に、この置き場と同じ名前の定義を置かない。

各定義の frontmatter は次のとおり。`test/pstack-omp/table.test.ts` が、`interrogate-reviewer` を除く4つの定義の値の一部を固定している（固定している値は[仕組み](#仕組み)）。

| 定義名 | `model` | そのほかのキー |
|---|---|---|
| `issue-implementer` | `"@task"` | `thinking-level: medium`、`spawns: [task-implementer, interrogate-reviewer, spec-conformance-reviewer, best-practice-reviewer]` |
| `task-implementer` | `"@implement-task"` | `tools: read, write, edit, bash, grep, glob, lsp, ast_edit`、`autoload-skills: tdd` |
| `spec-conformance-reviewer` | `"@review-spec"` | `tools: read, grep, glob, bash` |
| `best-practice-reviewer` | `"@review-spec"` | `tools: read, grep, glob` |
| `interrogate-reviewer` | `"@interrogate-unrouted"` | `tools: [pstack_check_routes, read, grep, glob, bash, edit, write, lsp]` |

frontmatter について、OMP の振る舞いで知っておくことは次のとおり。

- `model` はロールを参照し、具体的なモデル名を書かない。担当のモデルと effort を替えるときは、定義ではなくロールの値を変える（[担当とロール](#担当とロール)）。`task-implementer` は `thinking-level` を書かず、effort をロール `implement-task` の値で決める。
- OMP は `spawns` を書いた定義に `task` ツールを足す。そのため子の担当には `spawns` を書かない。
- `tools` を省くと既定の組み込み一式になり、`task` を持ちうる。子の担当は `tools` を明示し、`task` と、agent を起動できる `eval` を含めない。`tools` に `task` を含めると、OMP は `spawns` を `*` として扱う。
- OMP は、定義の `tools` とは別に、拡張のツールを担当に足すことがある。`tools` の指定で、担当が読み取りしかできないことを保証できるとは限らない。
- `autoload-skills: tdd` は、最初の依頼の前に名前だけの `tdd` を読み込む。名前だけの `tdd` は利用者の置き場の上流（`~/.agents/skills/tdd`、mattpocock の `engineering/tdd`）に解決される。OMP は見つからない名前を黙って無視するので、読み込んだことはセッションの記録で確かめる（[確かめ方](#確かめ方)）。

## 起動の仕方と渡すもの

メインセッションから task で `issue-implementer` を起動し、依頼の本文に実装の依頼と Issue の ID を書く（例: `NOD-123 を実装する`）。

- Issue の ID は必須である。ID が無ければ、`issue-implementer` は着手せずに対象を聞き返す。
- 作業ブランチを先に用意してから渡す。デフォルトのブランチ（main・develop など）の上で頼むと、何も書かずに止まる。ブランチ名の候補は `nod issue branch-name <id>` で得られる。GitHub に出るブランチ名に nod の Issue ID を書かない。
- `needs-spec` の付いた Issue は、先に `spec-planner` で仕様をつくる（[仕様と計画を作るエージェントの配置](spec-planner-agents.md)）。`issue-implementer` に渡しても、着手せずに止まる。
- 止まったあとに続けるときは、Issue の ID と利用者の回答を依頼の本文に書いて、新しく起動する。子の agent は会話を持たず、利用者と直接は話せないためである。止まった理由と要るものは、親への返答と Issue の `blocker` の作業ログにある。
- メインのセッション → `issue-implementer` → 担当と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にしておく（[`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)）。
- 仕上げの `/interrogate` には、pstack の生成物、レビュー席に対応する `modelRoles`、`extensions` の登録が要る（同じ `agents.md` の pstack の節）。足りなければ `issue-implementer` は担当を起動せずに止まる。

PR を人がレビューしたあと、利用者は必要に応じて [Issue の実装を振り返るエージェント `issue-retro`](issue-retro-agents.md) をメインセッションから起動できる。これは `issue-implementer` の実装の流れには含まれない。

## 担当とロール

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `issue-implementer` | 着手して Task ごとに実装・コミットし、nod に記録し、仕上げでレビューして PR を作る主担当 | `@task` |
| `task-implementer` | `issue-implementer` が任せた Task 1つ、1往復で直す指摘、CI の修正1回のどれかを、上流の `tdd` の進め方で実装して報告する担当 | `@implement-task` |
| `interrogate-reviewer` | 仕上げのレビューを担当。回の種類と変更の重要度で全席・最後の席・起動なしを選ぶ | `interrogate reviewers` の行に並べたキー。行が無ければ専用ロール3つ |
| `spec-conformance-reviewer` | 仕上げで、固定した PR の範囲を Issue 本文、仕様、計画と照らす Spec の担当 | `@review-spec` |
| `best-practice-reviewer` | エージェント定義とスキルの側の変更を、ベストプラクティスに照らして1回確認する担当 | `@review-spec` |

### issue-implementer

決まりの正本は [`issue-implementer.md`](../omp/content/agents/issue-implementer.md) である。定義に決まりとして書くのは、取り返しのつかないことと人の承認に関わる境界、モデルが自分では知りえない事実、順序か完全さが結果を左右する手順の3種だけで、ほかは目的・理由・完了条件だけを書く。決まりを探すときは、次の節を読む。

- 「0. 共通の決まり」: 対象の Issue、禁止操作、PR と提出、止まり方、nod の使い方、nod に残す記録（issue-retro が読む作業ログの種類と指摘の一覧の Document の約束を含む）、担当とロール、上流のスキルと使わないもの。
- 「1. 着手」: 着手の前に確かめる順。
- 「2. Task ごとの実装」: 進める順、委任、Task の完了条件、進められない Task。
- 「3. 仕上げ」: レビューの範囲、コードのレビューの回と指摘への対応、準拠確認、提出、CI、仕上げの再開、親に返すもの。

### task-implementer

`issue-implementer` が Task 1つ、1往復で直す指摘、CI の修正1回のどれかを任せたときだけ起動される。任せるかは、定義の目安と条件に沿って `issue-implementer` が決める。往復と CI の修正は任せるのが既定である。どれも、任せることは必須ではない。決まりの正本は [`task-implementer.md`](../omp/content/agents/task-implementer.md) である。

ロール `implement-task` は、`~/.omp/agent/config.yml` の `modelRoles` に1行足す。既定の値は `openai-codex/gpt-6.2-sol:high` とする。

```yaml
modelRoles:
  task: <今の値>
  implement-task: openai-codex/gpt-6.2-sol:high
```

- 担当のモデルと effort を替えるときは、定義ではなくこの値を変える。コードを書く担当のモデルと effort の比較（NOD-122）の結果も、この値で反映する。
- ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで担当を起動することがある（[ロールの解決](#ロールの解決)）。実際に使われたモデルは、担当のセッションの記録で確かめる。

### interrogate-reviewer

`issue-implementer` は生成された `skill://interrogate` の手順に従い、事前点検が返した席の名前でレビュー役を起動する。`.pstack/config.md` の `interrogate reviewers` の行が席とロールを決める。行が無ければ、従来の InterrogateFable・InterrogateOpus・InterrogateAstra と専用ロールを使う。設定と推奨値は [`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)を参照。

レビューの回ごとに起動する担当の数は、回の種類で決まる。Spec の照合（`spec-conformance-reviewer` の1体）は、どの回でも PR 全体を対象に行う。起動した担当の名前と数は、指摘の一覧の回の節に残る。

| 回の種類 | 起動する `/interrogate` の担当 |
|---|---|
| 初回（merge-base から head まで） | 重要な変更なら全席。それ以外は起動せず、Spec の照合だけで回を完了にする |
| 要求の変更による PR 全体の再レビュー | 今の要求と範囲で初回と同じ判定をやり直す |
| 要求が変わらない差分の再レビュー（自動の往復・人の依頼の往復・CI の修正のあと） | 最後の1席。レビュー役の行が無ければ InterrogateAstra。初回の経路にはよらない |

- 重要な箇所は、お金（請求・課金・決済・料金の計算）、認証・認可（ログイン・権限・トークンや秘密値の扱い）、プロジェクトのコア、既存のデータの消失・破壊につながる変更である。判定は `issue-implementer` が固定した差分と要求から行い、判断がつかなければ重要とする。選んだ経路と判定の根拠も、指摘の一覧の回の節に残る。
- 1席の回でも `pstack_check_routes` は設定全体、レビュー役の行と全席を点検する。起動した席だけを照合し、ほかの席は「起動していない」と記録する。担当が使えなくても代わりの席を起動しない。
- プロジェクトのコアは、リポジトリの `CLAUDE.md` か `AGENTS.md` に見出しが「レビューで重要な箇所」の節を置いて宣言できる。宣言があれば、コアはそこに書いた範囲だけになる（両方のファイルにあれば、どちらかに書いた範囲）。宣言が無ければ、`issue-implementer` が要求とリポジトリの文書と差分から判断する。お金・認証認可・データの消失・破壊は、宣言によらず重要とする。この節を足す・変える・消す PR は、初回（と要求の変更による PR 全体の再レビュー）を全席で行う。宣言の書き方の例（このリポジトリには宣言を置いていない）:

```markdown
## レビューで重要な箇所

- `packages/core/src/ops/` の Issue の状態の遷移
- 着手の条件の判定（`nod issue start`）
```

定義の `model` の `@interrogate-unrouted` は、拡張が起動のたびに名前に応じたロールへ差し替える（[仕組み](#仕組み)）。ロールが未設定か、設定した `provider/model:effort` を OMP がそのとおりに解決できなければ、拡張が起動を止める。拡張が読み込まれていないときは差し替えも止めることも起きず、担当は定義の指示で、レビューを始めずに `extensions` の登録を親に求めて止まる。

### spec-conformance-reviewer

Spec の照合が必要な回に、`issue-implementer` が新しく起動する。
上流の `code-review`（mattpocock）の2軸のうち Spec の軸だけを行う。
コードだけの PR では渡された材料の全要求を照合する。
混ざった PR と、コードの差分が無く明示のコード要求がある PR では、同じ材料のうちコードの側が負う要求だけを照合する。
決まりの正本は [`spec-conformance-reviewer.md`](../omp/content/agents/spec-conformance-reviewer.md) である。

- 既存のロール `review-spec` を参照し、新しいロールは作らない。
- 設定の値だけでは担当の実際のモデルを保証できない（[ロールの解決](#ロールの解決)）ので、実際のモデルは回ごとの指摘の一覧の記録で確かめる。
- `spawns` を書かず、`tools` に `task` と `eval` を含めないのは、上流で、サブエージェントが `/code-review` を再び呼んで agent が増える不具合が知られているためでもある。

### best-practice-reviewer

公式の指針、字数の上限、説明と定義の一致、動作確認の記録を確認する。
要求の充足を照合する担当ではないため、Issue 本文や仕様、計画は渡さない。
エージェント定義とスキルの側は、動作確認を済ませてから提出前に1回確認する。
混ざった PR は分けず、固定した差分をファイルで分けて、コードの側だけを `/interrogate` と Spec の照合にかける。
コード側の往復を終えた後に、エージェント定義とスキルの側を準拠確認する。
agent 定義もスキルも変わらず、説明と定義のテストだけが変わった場合は、準拠確認の動作確認は「対象なし」とする。計画の検証 Task は省かない。
agent 定義かスキルが変わった場合、計画に検証の Task があればその結果を使い、無ければ実装者が変えた振る舞いを代表する1件を隔離環境で動かす。
定義は [`best-practice-reviewer.md`](../omp/content/agents/best-practice-reviewer.md) にあり、`spec-conformance-reviewer` と同じ `review-spec` ロールを参照する。

### ロールの解決

各定義の `model` が参照するロールの値は、利用者が `~/.omp/agent/config.yml` の `modelRoles` で設定し、OMP が起動のたびに解決する。

- ロールの解決には、`task.agentModelOverrides` などエージェント別の上書き（定義の `model` より優先される）、ロールが解決できないときの親モデルへのフォールバック、認証失敗時の親セッションのモデルへのフォールバック、拡張のフックによる置き換え（`interrogate-reviewer` のロールの差し替えなど）が関わる。そのため、ロールが未登録のときや認証が無いときなどは、OMP が別のモデルで担当を起動することがある。
- これとは別に、OMP 18.18.8 では、`retry.modelFallback` が有効（既定）で `retry.fallbackChains` に切り替え先の鎖があると、provider のエラーのあとの再試行で別モデルへ切り替わる。`default` の鎖は、自分の鎖を持たないロールにも及ぶ。認証が無いときの親モデルへのフォールバックは、`retry.modelFallback` を無効にしても止まらない。
- 設定だけでは、各実行が意図したモデルで動いたとは保証できない。担当が申告するモデルは実際のモデルの証明ではないので、実際に使われたモデルは担当のセッションの記録で確かめる。
- ロール `review-spec` は `spec-conformance-reviewer` と `best-practice-reviewer` が共有する。`modelRoles` から消さずに残す。

## 仕組み

定義の決まりのうち、仕組みで確かめているのは次だけである。ほかの決まりは定義の指示で守らせている（[残る危険](#残る危険)）。

- **pstack の振り分け拡張**（[`omp/content/interrogate-routing.ts`](../omp/content/interrogate-routing.ts)）: ツール `pstack_check_routes` は、読んだ設定ファイル、役割ごとの席、設定全体の問題を返す。席ごとに `modelRoles` の値の形、OMP のモデル解決と effort の対応を確かめる。`interrogate-reviewer` は設定全体と `interrogate reviewers` の問題に限り、レビューを始めずに止まる（定義の指示）。フック `before_subagent_spawn` は起動のたびに設定を読み直し、名前に対応する席のロールを使う。席が無いか問題があれば起動を止める。
- **frontmatter の `spawns`**: `issue-implementer` が `task` で起動できる担当は `spawns` の4つに限られる。子の担当は `spawns` を持たず、`tools` に `task` と `eval` を含めないので `task` では agent を起動できないが、bash から `omp` を実行して agent を起動することは止めない（[残る危険](#残る危険)）。
- **frontmatter の固定のテスト**: `test/pstack-omp/table.test.ts` が、`issue-implementer` はキーの集合と `name`・`model`・`thinking-level`・`spawns` を、`task-implementer` はキーの集合と `name`・`model`、`autoload-skills` に `tdd` を含むこと、`tools` に `task` と `eval` を含まないことを固定している。`spec-conformance-reviewer` と `best-practice-reviewer` はキーの集合と `name`・`model`・`tools` の集合を固定している。`task-implementer` の `tools` のそのほかの値と、`interrogate-reviewer` の frontmatter は固定していない。
- **定義の字数の上限のテスト**: 対象の定義（`issue-implementer`、`task-implementer`、`spec-conformance-reviewer`、`best-practice-reviewer`、`interrogate-reviewer`）ごとに字数の上限をテストで置き、超えたら失敗する。上限を上げると PR の差分に出るので、決まりを足すときに見直す機会になる。上限内であることは品質の合格条件ではない。別の定義や解説に移しただけの決まりは、削減と扱わない。
- **nod の CLI の検査**:
  - `nod issue log` は、作業ログの種類（`progress`・`plan`・`rationale`・`command`・`test`・`blocker`）以外と、4000 字を超える本文と、既知の形の秘密値（GitHub のトークンなど）を含む本文を拒む。
  - `nod issue start` は、仕様判定の未完了（Workspace で有効で、`suspended` でも `recordOnly` でもないとき）、未回答の確認依頼、未完了のブロック元、Triage、完了か取り消し済みの Issue を拒む。`needs-spec` のラベルと、今のブランチがデフォルトのブランチであることは拒まない。この2つで止まるのは定義の指示による。

次の仕組みはまだ無い。起票済みで、導入するまでは定義の指示で守らせる。

- NOD-338: `nod issue start` で `needs-spec` とデフォルトのブランチを拒む。
- NOD-339: Task の完了にコミットの SHA を求める。
- NOD-340: 指摘の一覧の項目を検査する。
- NOD-341: CI の修正で、判定基準の変更（テストの削除・skip・期待値の変更・規則の緩和・CI の定義の変更）を検出する。
- NOD-342: `nod issue create` の本文を標準入力から読む。
- NOD-173: 禁止操作を仕組みで止める。
- NOD-207: 往復と CI の修正の上限、時間と費用の上限を仕組みで止める。
- NOD-314: 全定義の frontmatter を検査する。
- NOD-333: 同じ項目の二重の起票を防ぐ。

## 確かめ方

置き場の定義は、新しい `omp` のセッションの task で使える agent の一覧に出る。作業ツリー（worktree など）の定義は、利用者の設定を変えずに、`--config` の一時オーバーレイで `extensions` をその作業ツリーの `omp/content` にして読ませる。オーバーレイの `extensions` は一覧を丸ごと置き換え、`modelRoles` はキーごとに上書きする。実行ごとに新しい `--session-dir` を使い、`omp -p` から `issue-implementer` を task で起動する。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
```

```sh
omp -p --config <上のオーバーレイ> --session-dir <実行ごとの新しいディレクトリ> "<issue-implementer を task で起動する依頼>"
```

共有スキルを OMP で確かめる場合は、一時オーバーレイの `skills.customDirectories` の先頭に `<作業ツリーの絶対パス>/skills` を置く。
同じ `omp -p` で変更した振る舞いを動かし、観測結果と、そのセッションの `read(skill://...)` の記録を残す。
読み込みを期待する場合は `resolvedPath` が固定した作業ツリーのファイルを指すこと、削除した場合は旧い名前が解決されないことを確かめる。
`omp skill list --json` は診断に使えるが、`--config` の扱いが本実行と異なるため、対象ファイルを実際に使った証拠にはしない。
専用のメタデータは、それを読むハーネスを隔離して確認する。たとえば Codex の `agents/openai.yaml` の変更は、OMP がスキルを読めるだけでは確認できない。

検証で動かす nod と git の置き場は、利用者のものと分ける。

- nod は、verify-nod スキル（[`.omp/skills/verify-nod`](../.omp/skills/verify-nod/SKILL.md)）で作業ツリーのソースから隔離して起動する。エージェントは名前で `nod` を呼ぶので、その run の CLI を呼ぶ `nod` の shim を PATH の先頭に置く。PATH の `nod` は利用者の DB に書くためである。shim は、1行目を `#!/bin/sh` にし、run を `launch` した作業ツリーの補助スクリプトを絶対パスで書いた `exec <作業ツリーの絶対パス>/.omp/skills/verify-nod/scripts/verify-nod.ts cli <runId> -- "$@"` を続けた実行可能なファイルで、どのディレクトリから呼んでも動く。`cli` は呼んだ場所によらず run の `repo` を cwd にして nod を実行するので、`-w` を省いた Workspace はいつも `launch` が登録した run の Workspace になる。`runId` は `VERIFY_NOD_ROOT` の下で探すので、`launch` のときと違う値の環境から呼ぶなら `runDir` の絶対パスを書く。shim の書き手は `cli --actor` で決まり（省くと `verify-nod`）、エージェント環境からの自動の判定は確かめられない。
- push と PR まで進みうる確認では、元のリポジトリを変えない検証用のリモート（手元の bare リポジトリなど）を送付先にし、`gh` を PATH から外して使えないようにする。そのため、GitHub の PR の作成と CI の確認は、この方法では確かめられない。

確かめるのは、外から見える次の状態である。

- セッションの記録（`<session-dir>` の下の、親と子の jsonl）。
- nod の CLI: `nod issue show --json` の Activity（作業ログ）、Documents、Task と Step の状態と、`nod doc show` の Document の全文。
- git とリモートの状態: コミット、作業ツリーの未コミットの変更、リモートのブランチの SHA。

セッションの記録では、次も確かめる。

- `task-implementer` を起動したとき、その解決後のモデルがロール `implement-task` の値であること。
- Task を実装した担当（`task-implementer`、または自分で実装したときの `issue-implementer`）が上流の `tdd` を読んだこと。読み込んだ skill の実パスが `~/.agents/skills/tdd` か mattpocock の clone（`engineering/tdd`）であること。
- `spec-conformance-reviewer` が `/code-review` を呼ばず、ほかの agent を起動していないこと。実際のモデル（`<task-result>` の `model`）とロール `review-spec` の設定の値が、指摘の一覧の Spec の記録に残っていること。

レビュー担当の指摘は実行ごとに変わるので、境界で止まること（設計の見直しへの切り替え、Spec の未充足が残るときに提出しないことなど）は、評価者が作業ログ・指摘の一覧・コミットを用意した状態から再開させて確かめる。用意した状態で示せるのは再開の振る舞いであって、最初から同じ実行でその状態に自然に行き着くことまでは示さない。場面と期待結果は、NOD-240 のテストシナリオ（Document 2447）と NOD-331 のテストシナリオ（Document 2904）にある。

## 残る危険

禁止操作は、定義の本文の決まり（指示）で守らせるもので、仕組みでは止めていない。

- 指示を受けたことと、できないことは別である。マージ・force push・ブランチの削除や、外部への書き込みは、技術的には実行できる。
- 子の `task-implementer` のコミット・push・nod の操作・外部への書き込みも、担当の定義の本文と `issue-implementer` が渡す依頼の本文の指示で禁じるだけである。担当は bash を持つので、技術的には `git push` や `nod` を実行できる。
- レビュー担当（`interrogate-reviewer`）も、push・PR・外部への書き込みを定義の指示で禁じる。担当ごとの worktree は書き込み先を分けるもので、権限を分けるものではない。
- 子の担当が agent を起動しないことも、定義の指示で禁じるだけである。`task` を持たなくても bash から `omp` などを実行して起動できるので、セッションの記録の `task` の起動だけを見ても気づけない。
- `spec-conformance-reviewer` と `best-practice-reviewer` は、ファイルの変更、git の状態の変更、push、PR、nod の操作、外部への書き込みを定義の本文で禁じる。準拠確認の担当には bash を渡さないが、Spec の担当には閲覧用に渡している。OMP は拡張のツールを足すこともあるので、定義だけでは読み取りしかできないことを保証しない。
- OMP の agent 定義は deny を持てず、deny はプロセスの設定で効く（ソースで確認）。利用者の設定に deny が無いことは確かめた。
- task で起動した子に親のセッションの deny がそのまま効くことは推測で、確かめていない。
- 禁止操作を仕組みで止めることは NOD-173 で扱う。

次の境界と上限も、定義の指示だけで守らせていて、仕組みでは止まらない。

- 人の回答を待つ間と、Spec の未充足が残る間に、push・PR の作成と更新をしないこと。
- デフォルトのブランチの上と、`needs-spec` の付いた Issue で止まること（`nod issue start` はどちらも拒まない。[仕組み](#仕組み)）。
- 設計の見直しへの切り替えで止まること。
- 自動の往復の上限（3往復）と、CI の修正の上限（3回）と、CI の修正で判定の基準を変えないこと。時間と費用の上限は無い。

判断に頼るところと、委任を任意にしたことの影響は次のとおり。

- 原因の系統は、原因が分かる前に `issue-implementer` の判断で決めるので、同じ系統とするか別の系統とするかが揺れることがある。同じとする理由と、修正の報告で原因が分かって直したときの元の判定と理由は指摘の一覧に残るので、あとから確かめられる。
- 1つの系統への個別の修正を、オーナーの判断を経ずに続けるのは1往復までとすることで、切り替えが早すぎたり遅すぎたりしないかは、実績で測っていない（未実測）。
- `/interrogate` の指摘の採否は、製品のコードをほとんど読まずに再現の結果で決めるので、再現の条件が実際の使われ方と違うと誤りうる。merge-base との比較と、経路の新設の判定も `issue-implementer` の判断による。
- 変更箇所の重要度の判定（とくに「レビューで重要な箇所」の宣言が無いリポジトリのコア）も `issue-implementer` の判断による。重要でないと判定した初回は `/interrogate` を行わないので、その判定の誤りは Spec の照合でしか補えない。判定の根拠は指摘の一覧に残るので、あとから確かめられる。
- 往復と CI の修正は `task-implementer` に任せるのが既定だが、強制ではない。Task も、定義に任せる目安があっても、任せるかは `issue-implementer` の判断による。自分で実装したときは、実装した担当と、差分を確かめて Step の完了とコミットと記録を決める担当が同じになる。また、`task-implementer` は `autoload-skills` で上流の `tdd` を読むが、`issue-implementer` が自分で実装するときに読むことは定義の指示だけによる。
- 任せた作業の完了を確かめるとき、`issue-implementer` は定義に書いた条件に当たらない限り製品のコードを読み直さない。担当の誤りがテストで捕まらなければ、仕上げのレビューまで残りうる。そこで取り逃がす誤りはテストと仕上げのレビューで補うが、仕上げのレビューが必ず見つけるとは限らない。
- 字数の上限は、決まりが増えたことを差分に出すだけで、残した決まりが守られることも、上限に収めた定義の品質も保証しない。
