# Issue を実装するエージェントの配置

この文書は、nod の Issue を実装する OMP の agent `issue-implementer` とその担当の配置、起動、設定、検証方法を説明する。動作の正本は [`omp/content/agents/`](../omp/content/agents/) の各定義である。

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

- 作業ブランチを先に用意する。ブランチ名の候補は `nod issue branch-name <id>` で得られる。
- `needs-spec` の付いた Issue は、先に [`spec-planner`](spec-planner-agents.md) で仕様をつくる。
- 止まったあとに続けるときは、Issue の ID と利用者の回答を添える。子の agent は利用者と直接は話せない。
- メインのセッション → `issue-implementer` → 担当と入れ子になるので、OMP の `task.maxRecursionDepth` を `2` 以上か `-1`（無制限）にしておく（[`agents.md` の pstack の節](agents.md#pstack-を-omp-で使う移行中)）。
- `/interrogate` には、pstack の生成物、レビュー席に対応する `modelRoles`、`extensions` の登録が要る（同じ `agents.md` の pstack の節）。

PR を人がレビューしたあと、利用者は必要に応じて [Issue の実装を振り返るエージェント `issue-retro`](issue-retro-agents.md) をメインセッションから起動できる。これは `issue-implementer` の実装の流れには含まれない。

## 担当とロール

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `issue-implementer` | Issue の実装から PR の提出、CI の確認までを進める主担当 | `@task` |
| `task-implementer` | 任せられた Task やレビュー・CI の修正を実装する担当 | `@implement-task` |
| `interrogate-reviewer` | `/interrogate` のレビュー担当 | `interrogate reviewers` の行に並べたキー。行が無ければ専用ロール3つ |
| `spec-conformance-reviewer` | 仕様の充足を照合する担当 | `@review-spec` |
| `best-practice-reviewer` | エージェント定義とスキルをベストプラクティスに照らす担当 | `@review-spec` |

### issue-implementer

動作の正本は [`issue-implementer.md`](../omp/content/agents/issue-implementer.md) である。`issue-retro` が読む記録の約束もここにある。

### task-implementer

定義は [`task-implementer.md`](../omp/content/agents/task-implementer.md) にある。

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

定義の `model` の `@interrogate-unrouted` は、拡張が起動のたびに名前に応じたロールへ差し替える（[仕組み](#仕組み)）。ロールが未設定か、設定した `provider/model:effort` を OMP がそのとおりに解決できなければ、拡張が起動を止める。拡張が読み込まれていないときは差し替えも止めることも起きず、担当は定義の指示で、レビューを始めずに `extensions` の登録を親に求めて止まる。

### spec-conformance-reviewer

定義は [`spec-conformance-reviewer.md`](../omp/content/agents/spec-conformance-reviewer.md) にあり、`best-practice-reviewer` と `review-spec` ロールを共有する。

### best-practice-reviewer

定義は [`best-practice-reviewer.md`](../omp/content/agents/best-practice-reviewer.md) にあり、`spec-conformance-reviewer` と `review-spec` ロールを共有する。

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
- **定義の字数の上限のテスト**: `test/pstack-omp/table.test.ts` で定義ごとに上限を設ける。`issue-implementer` の上限は3,000字で、引き上げにはオーナーの承認が要る。
- **nod の CLI の検査**:
  - `nod issue log` は、作業ログの種類（`progress`・`plan`・`rationale`・`command`・`test`・`blocker`）以外と、4000 字を超える本文と、既知の形の秘密値（GitHub のトークンなど）を含む本文を拒む。
  - `nod issue start` は、仕様判定の未完了（Workspace で有効で、`suspended` でも `recordOnly` でもないとき）、未回答の確認依頼、未完了のブロック元、Triage、完了か取り消し済みの Issue を拒む。`needs-spec` のラベルと、今のブランチがデフォルトのブランチであることは拒まない。この2つで止まるのは定義の指示による。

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

## 残る危険

禁止操作は、定義の本文の決まり（指示）で守らせるもので、仕組みでは止めていない。

- 指示を受けたことと、できないことは別である。マージ・force push・ブランチの削除や、外部への書き込みは、技術的には実行できる。
- 子の `task-implementer` のコミット・push・nod の操作・外部への書き込みも、担当の定義の指示で禁じるだけである。担当は bash を持つので、技術的には `git push` や `nod` を実行できる。
- レビュー担当（`interrogate-reviewer`）も、push・PR・外部への書き込みを定義の指示で禁じる。worktree を分けても権限は分かれない。
- 子の担当が agent を起動しないことも、定義の指示で禁じるだけである。`task` を持たなくても bash から `omp` などを実行して起動できるので、セッションの記録の `task` の起動だけを見ても気づけない。
- `spec-conformance-reviewer` と `best-practice-reviewer` は、ファイルの変更、git の状態の変更、push、PR、nod の操作、外部への書き込みを定義の本文で禁じる。準拠確認の担当には bash を渡さないが、Spec の担当には閲覧用に渡している。OMP は拡張のツールを足すこともあるので、定義だけでは読み取りしかできないことを保証しない。
- OMP の agent 定義は deny を持てず、deny はプロセスの設定で効く（ソースで確認）。利用者の設定に deny が無いことは確かめた。
- task で起動した子に親のセッションの deny がそのまま効くことは推測で、確かめていない。
- 禁止操作を仕組みで止めることは NOD-173 で扱う。
