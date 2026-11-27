# nod

**人が判断し、AIエージェントがスクラムを進め、振り返りを次の働き方に反映する開発基盤。**

nodは、AIエージェントを中心としたスクラムの計画、実行、振り返りを支えるデスクトップアプリです。
人が目的や方針を判断し、エージェントが実装や検証などの実務を進めます。
スプリントの成果と進め方を振り返り、そこで得た知見をエージェントへの指示、スキル、開発手順、モデルの割り当てに反映することで、次のスプリントの働き方を改善していきます。

## 解決したい課題と設計の意図

AIとの対話だけで開発を進めると、仕様の決定、実装の途中経過、人への質問が会話の中に混在します。
セッションや担当エージェントが変わるたびに、どこまで決まり、何が未完了なのかを説明し直すことになり、スプリントとしての継続的な改善も難しくなります。

nodは、作業の単位をIssueに揃え、要求、仕様書、実装計画、判断の根拠、テスト結果を一つの文脈として紐付けます。
人はデスクトップアプリから全体像を把握し、未確定の仕様の決定や、AIが発見した追加作業の採否といった判断に集中できます。
エージェントはCLIから同じ情報を読み書きし、前の担当が残した記録と人の回答を確認して作業を引き継ぎます。

さらに、計画から完了までの記録が構造化されて残るため、スプリントの振り返りで「成果物」と「エージェントの進め方」の両方を検証できます。
振り返りの結果をエージェントの定義や手順書へ戻すことで、場当たり的な依頼ではなく、チームの開発基盤として育てていくことを意図しています。

## スクラムにおける人とAIの分担

計画から実行、レビュー、振り返りまでの各段階で、人とAIエージェントの役割を次のように分けています。

| 段階 | 人が行うこと | AIエージェントが行うこと | nodに残るもの |
| --- | --- | --- | --- |
| 要求の整理 | 目的と優先順位を決める | 要望をIssueに整理し、受け入れ条件を具体化する | 要求、完了条件、親子関係、依存関係 |
| 仕様と計画 | 選択肢を検討し、方針を決める | 不明点を質問し、仕様書と実装計画を作る | 質問への回答、仕様書、TaskとStep |
| 実装と検証 | 必要な判断や追加指示を返す | 実装、テスト、進捗報告を行う | 作業ログ、判断根拠、検証結果 |
| レビューと完了 | 変更内容と受け入れ条件を確認する | 規約と仕様への適合をレビューし、指摘に対応する | レビュー結果、PRへのリンク、完了報告 |
| 振り返りと改善 | 成果と進め方を評価し、改善方針を決める | 作業記録や判断待ちの経緯を集約する | 指示、スキル、開発手順、モデル割り当ての改定内容 |



## 主な機能

これらの開発サイクルを回すために、nodは次の機能を備えています。

- **Issueと依存関係の管理**：Workspaceごとに作業を管理し、Project、親子関係、依存関係、優先度で整理します。
- **判断待ちの可視化**：AIからの質問と人の回答をIssueに残し、未回答や依存先の未完了を着手条件に反映します。
- **文脈の引き継ぎ**：仕様書、実装計画、作業ログ、テスト結果をIssueに集約し、担当が変わっても同じ前提から再開できるようにします。
- **人向けのデスクトップアプリとAI向けのCLI**：同じ作業情報を、人は画面から、エージェントはCLIから読み書きします。
- **開発ワークフローのスキル**：バックログ作成から仕様検討、計画、実装、コードレビューまでの手順を定義し、エージェント間で揃えます。
- **GitHubとの連携**：PRをIssueに紐付け、レビュー、CI、マージ状態や差分を取得します。

## Ompによるエージェント管理と改善サイクル

エージェントの管理と実行は [Omp](https://omp.sh/docs/agents-and-roles) に集約しています。  
nodはスプリントやIssue、仕様、人の判断、振り返りの記録を担い、Ompは実務を行うエージェントの定義とモデルの割り当てを担います。

Ompでは、**agent**に役割ごとの指示と使用できるツールを定義し、**role**に使用するモデルを定義します。
agentからroleを参照する仕組みになっているため、作業手順や指示を保ったまま、割り当てるモデルだけを切り替えることができます。
たとえば、実装担当のagentは`@task`を参照し、コードレビューを分担する3つのagent（Standards探索、Spec探索、反証）はそれぞれ`@review-standards`、`@review-spec`、`@review-refute`を参照して、それぞれの特性に合ったモデルをあらかじめ割り当てて運用します。
コードレビューの3つのagentの配置は[コードレビュー担当エージェントの配置](docs/code-review-agents.md)を参照してください。

スプリントの振り返りでは、機能の完成度だけでなく、エージェントがどこで判断に迷ったか、手戻りがなぜ起きたかを確認します。
その分析をもとに、Omp上のagentの指示、nodのスキルや開発手順、roleへのモデル割り当てを見直します。
改定した設定を次のスプリントで試し、人とエージェントの協働の仕方を継続的に改善していきます。

### pstack を OMP で使う（移行中）

[pstack](https://github.com/cursor/plugins/tree/main/pstack) のスキルを、同期・生成のときに OMP 向けの手順に変換して、OMP で使えます。Claude Code・Codex 向けのプラグインには入りません。pstack（生成したスキルと、`omp/content` のエージェント定義）は、利用者が OMP の標準の設定（`extensions`・`skills.customDirectories`・`skills.manualSkills`）に一度だけ手で登録した置き場から、通常の `omp` が直接読み込みます。セッションは生成物に書かれた OMP の手順をそのまま使います。

```sh
bun scripts/pstack-omp/cli.ts sync    # scripts/pstack-omp/pin.json のコミットを取得し、OMP 向けのコピーを固定の生成先に生成する
bun scripts/pstack-omp/cli.ts status  # 生成物の pin と OMP の版、omp/content のエージェント定義のモデル・effort・ツール、3つの読み込みの設定が揃っているか（欠けていれば登録する値）、いまのプロジェクトで通常の omp が使う tdd、いまのプロジェクトの名前のぶつかりを表示する
```

`sync` は、固定の記録の上流を `~/.local/share/nod/pstack-omp/upstream` に取得し、Cursor 固有の手順を OMP 向けの手順に変換したコピーを固定の生成先 `~/.local/share/nod/pstack-omp/generated` に生成します（nod のデータ置き場を `NOD_DATA_DIR` で変えると、その下の `pstack-omp/generated` になります）。生成先には、pstack の全スキルと cursor-team-kit の `control-cli`・`control-ui`・`deslop`（`comment-sicko` の本文を変換した `no-comments` の付属文書を含みます）と `manifest.json` が入り、nod のリポジトリには入りません。OMP の版が固定の記録と違うと止まります。`sync` は OMP の設定を書き換えません。

変換の入力は nod のリポジトリの `scripts/pstack-omp/transform/` にあります。順序付きの置換規則（`rules.yml`）を上から順に、前の規則の出力に当て、規則で表せないファイルは宣言したものだけ、上流の指紋を確かめて全文を差し替えます（`forks.yml` と本文）。`rules.yml` の `rename` で宣言したスキルのディレクトリは改名の後の名前で生成し、frontmatter の `name` とほかのスキルからの参照は規則で改名の後の名前にします（pstack の `tdd` は `pstack-tdd` として生成し、生成物に名前だけの `tdd` は置きません）。変換の後に、Cursor の用語が残っていないかを拒否リスト（`denylist.yml`）で検査し、ほかのスキルやファイルへの静的な参照の先が生成物にあるかも確かめます。どこにも一致しない規則、上流に無い改名の元（上流が消した・改名したスキル）や改名の後の名前と違う `name`、拒否リストに当たった語、指紋の違う・元の無い全文差し替え、解決できない参照があれば、理由をまとめて出して失敗し、前回の生成物を残します。成功すると生成先を丸ごと入れ替え、改名したスキルと規則ごとの一致数と全文差し替えの一覧を表示します。

初回だけ、OMP が global の設定として読むファイル `~/.omp/agent/config.yml`（無くて `config.yaml` が在ればそれ）に、次の3つを手で登録します。既にある値は残し、`skills.customDirectories` の2つは先頭に置きます（custom directory 同士は先が勝つので、生成したスキルと同じ名前の利用者のスキルがあっても、生成したスキルが優先されます）。pstack の `tdd` は `pstack-tdd` の名前で生成するので、名前だけの `tdd` は利用者の置き場のもの（`~/.agents/skills/tdd` など。`nod:implement` が呼ぶ `tdd`）が使われ、pstack の `tdd` は `skill://pstack-tdd`・`/skill:pstack-tdd` で呼びます。`<nod のリポジトリの絶対パス>` は、この README のあるリポジトリの絶対パスに置き換えます。`skills.manualSkills` の名前は、固定の記録（`scripts/pstack-omp/pin.json`）のコミット `792440e8a560a4a3f63748cdee70491ecd412982` から生成した全スキルです。`tdd` は入れません（入れると利用者の `tdd` がスキルの一覧から外れます）。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
skills:
  customDirectories:
    - ~/.local/share/nod/pstack-omp/generated/pstack/skills
    - ~/.local/share/nod/pstack-omp/generated/cursor-team-kit/skills
  manualSkills:
    - architect
    - arena
    - automate-me
    - benchmark-checklist
    - blast-radius
    - bro
    - correct
    - create-formal-verification-skill
    - create-verification-skill
    - figure-it-out
    - how
    - in-your-own-words
    - interrogate
    - ketchup
    - ketchup-video
    - maintain-formal-verification-skill
    - maintain-verification-skill
    - make-bot-ui
    - no-comments
    - poteto-help
    - poteto-mode
    - principle-attack-the-premise
    - principle-boundary-discipline
    - principle-build-the-lever
    - principle-encode-lessons-in-structure
    - principle-exhaust-the-design-space
    - principle-experience-first
    - principle-explain-the-number
    - principle-fix-root-causes
    - principle-foundational-thinking
    - principle-guard-the-context-window
    - principle-laziness-protocol
    - principle-make-operations-idempotent
    - principle-migrate-callers-then-delete-legacy-apis
    - principle-minimize-reader-load
    - principle-model-the-domain
    - principle-never-block-on-the-human
    - principle-outcome-oriented-execution
    - principle-prove-it-works
    - principle-redesign-from-first-principles
    - principle-separate-before-serializing-shared-state
    - principle-sequence-verifiable-units
    - principle-subtract-before-you-add
    - principle-test-behavior-not-implementation
    - principle-type-system-discipline
    - pstack-tdd
    - recall
    - reflect
    - setup-pstack
    - sharpen
    - show-me-your-work
    - statechart
    - swarm
    - teach
    - technical-writing
    - typescript-best-practices
    - unslop
    - why
    - control-cli
    - control-ui
    - deslop
```

`omp/content` には `poteto-agent`（pstack が子を起動するときの委譲先の定義）と、`/skill:interrogate` が1回の `task` で起動する3体の担当 `interrogate-fable`（Claude Fable 5.2、effort high）・`interrogate-opus`（Claude Opus 5.5、high）・`interrogate-astra`（GPT-6.2 Astra、xhigh）の定義があります。3体はそれぞれ1つのモデルと effort を frontmatter に直接書き、`modelRoles` のロール別名を使いません（生成物の `interrogate` は、変換の規則 `model-interrogate-reviewers` で3体を名指して起動する文になります）。`skills.manualSkills` に入れたスキルはスキルの一覧から外れ、`skill://poteto-mode`・`/skill:poteto-mode` のように名前で呼べば使えます。`status` は、欠けているものと、パスと名前を書き込んだ、そのまま貼れる値を表示します。新しく始める `omp` のセッションから効きます（実行中のセッションには入りません）。以前に読み替え表 `pstack-omp` を登録していた場合は、`skills.manualSkills` から `pstack-omp` の名前を手で外してください（残っても、読み込むものが無いだけです）。以前に `skills.manualSkills` に `tdd` を登録していた場合は、`pstack-tdd` に置き換えてください（`tdd` が残ると利用者の `tdd` がスキルの一覧から外れます。`status` がそのことを表示します）。

登録は一度だけです。以後は `sync` し直せば、同じ生成先が更新されます。固定の記録を変えてスキルの名前が増減したときは、`status` が欠けた名前を表示します（上の一覧も、`status` が表示する名前とコミットに合わせて更新します）。登録を手で外せば、次に始める `omp` のセッションから pstack は読み込まれません（生成先と上流の clone は残ります。要らなければ `~/.local/share/nod/pstack-omp` を手で消してください）。

以前 `apply` を使っていた場合、道具は以前の登録と写しを扱わないので、手で外してください: `extensions`・`skills.customDirectories` のうち `~/.local/share/nod/pstack-omp/omp` を指す項目と、`apply` が `skills.manualSkills` に足した名前（`pstack-omp` のほかは上の登録でも同じ名前を使うので、続けて登録するなら残せます）を外し、写し `~/.local/share/nod/pstack-omp/omp` を消します。

pstack 専用の制限（専用ランチャー、制御の拡張、サンドボックス、ツールや bash の deny）は置きません。何を制限するかは別に決めます。通常の OMP・GitHub の既存のルール（`config.yml` の既存の値、ブランチ保護など）は変えません。

`status` は読むだけで、OMP の設定とデータ置き場に何も書きません。生成物の pin が固定の記録と一致するかと OMP の版を表示し、`omp/content` のエージェント定義ごとに、frontmatter のモデル（複数なら OMP が先頭から順に試すことも）・effort（`thinking-level`）・ツールを表示します（`task.agentModelOverrides` などの設定や拡張による差し替えは見ないので、実際に動くモデルとは限りません）。続けて、OMP が読む設定ファイルに3つの読み込みの設定が揃っているかを表示します（パスは `~` を展開し、別名を解いて比べます。`skills.manualSkills` は OMP と同じくパターンとしても当てます）。欠けていれば、欠けているものと一度だけ登録する値を表示します。続けて、通常の omp が実行したディレクトリで実際に読むスキルを、OMP 19.1.0 と同じ置き場・読み込みの条件・同じ名前の優先の順で集め、裸の名前 `tdd` を取るものと、pstack の `tdd` を呼ぶ名前 `pstack-tdd` を生成先の pstack の `tdd` が取るか（取れば `skill://pstack-tdd`・`/skill:pstack-tdd` で呼べます）を表示します（`skills.manualSkills` が裸の名前 `tdd` に合えば、その `tdd` がスキルの一覧から外れることを、改名していない生成物で生成先の pstack の `tdd` が裸の名前を取れば、利用者やプロジェクトの `tdd` が `<名前空間>/tdd` の名前になることも添えます）。置き場は `skills.customDirectories` と、provider の `native`（プロジェクトの `.omp/skills`、`<agentDir>/skills`）・`omp-plugins`（`extensions` のパッケージの `skills/`）・`claude`（`~/.claude/skills` は `enabledProviders`・`skills.enableClaudeUser`・`CLAUDE_CONFIG_DIR` で有効にしたときだけ。プロジェクトの `.claude/skills`）・`agents`（プロジェクトの `.agent/skills`・`.agents/skills`、`~/.agent/skills`・`~/.agents/skills`）・`codex`・`opencode`・`github`・`omp-managed` の置き場です。プロジェクトの置き場は、実行したディレクトリから git の作業ツリーの根まで（git の外ならホームの手前まで、ホームの外ならファイルシステムの根まで。`.omp/skills` は一時ディレクトリの手前まで）遡った祖先です。`enabled: false` のスキルと、`description` が無いと読まない置き場の `description` の無いスキルは数えず、`disabledProviders`・`enabledProviders`（path で範囲を決めた項目は、実行したディレクトリで解きます）・`skills.enabled`・`skills.enable*`・`skills.ignoredSkills`・`skills.includeSkills`・`disabledExtensions` の `skill:<名前>` を OMP と同じく当てます。そのうえで、実行したディレクトリのプロジェクトの置き場にある、`omp/content` のエージェント定義（`poteto-agent`、`interrogate` の3体）や生成したスキルと同じ名前のもの（エージェント定義は OMP と同じくファイルシステムの根まで遡って最も近い `.omp/agents`。git の根より上やホームの `~/.omp/agents` も含みます）を表示します。設定は OMP が global の設定として読むファイルの値で決め（読めなければ OMP の既定の設定で選んだと添えます）、プロジェクトの設定の層は見ません。入れたプラグイン（`~/.omp/plugins/node_modules`）・プラグインの登録（`installed_plugins.json`）・Agent Plugins の形のパッケージ（根に `plugin.json`）・skillshare の `skills.lock.json` から読むスキルは中を調べず、選んだ `tdd` より先に読まれうるときは、そこに `tdd` があればそちらが使われることを添えます。生成物や設定が無くても・読めなくても、`status` は止まらずにそのことを表示します。名前つきの profile（`OMP_PROFILE`・`PI_PROFILE`）や `~/.omp` でない設定の根（`PI_CONFIG_DIR`）を選んでいると、OMP がどの置き場の設定を読むかを決められないので、`status` は止まります（`sync` は行えます）。

利用者の本設定を変えずに試すときは、一時的な置き場を指してください（例: `PI_CODING_AGENT_DIR=/tmp/omp-agent NOD_DATA_DIR=/tmp/nod-data bun scripts/pstack-omp/cli.ts sync` と、同じ環境変数を付けた `status` の後、`status` が表示した値を `/tmp/omp-agent/config.yml` に書き、同じ `PI_CODING_AGENT_DIR` を付けて `omp` を起動します）。

### コードレビューを /interrogate で行う（受入評価の前で、採用されていない）

**受入評価の前で、採用されていません。** 直接の依頼のコードレビューは、合格するまで今までどおり `nod:code-review` で行います（NOD-125）。新しいレビューは、pstack の `/interrogate` と3体の担当（`interrogate-fable`・`interrogate-opus`・`interrogate-astra`）で、実行で証明した指摘だけを残します。

入口は OMP のスキル `interrogate-review`（`omp/content/skills/interrogate-review/SKILL.md`。上の `extensions` の登録で読まれます）です。メインのセッションで「interrogate-review でこのブランチをレビューして」のように明示して頼むと、セッションは入口に従って launcher を起動し、終わるのを待って、報告の要約と置き場を返します。入口のセッション自身はレビューしません。launcher を直接使うこともできます。

```sh
bun scripts/interrogate-review/cli.ts start --repo <対象のリポジトリ> [--base <ref>] [--head <ref>] [--pr <番号>] [--issue <ID>] [--whole-pr] [--no-nod-write] [--request-file <依頼文のファイル>] [--verify-skill <dir>] [--deps auto|none]
bun scripts/interrogate-review/cli.ts resume <前の実行の置き場> [--substitute <担当>=<provider/model>[:<effort>]]... [--without <担当>]... [--approved-by <認めた人> --reason <理由>]
bun scripts/interrogate-review/cli.ts check-seats <実行の置き場>   # その実行の親と3体の実際のモデル・effort・途中の切り替え・失敗の終わり方を指定と照合する（親が使う）
bun scripts/interrogate-review/evaluate.ts prepare|run|current|template|compare ...   # 受入評価の道具（下の受入評価の段落）
```

`start` はレビューの1回を、別の `omp` プロセスで動かします。その親は Claude Opus 5.5（effort high）に固定し、`omp/review/parent.md`（英語のレビューの親の手順）を、システムプロンプトへの追記と、最初の依頼での `read` の2つで必ず読ませます。親は生成物の `/interrogate` に従って3体を1回の `task` で起動し、各担当の実際のモデル・effort・途中の切り替えを `check-seats` で指定と照合して、結果を報告に載せます。PR 全体は、基点（既定は `--pr` の基点、無ければデフォルトブランチ）と head（既定は `HEAD`。未コミットの変更は入れません）の merge-base から head までです。Issue のないレビューは毎回1回目として PR 全体を範囲にします。

呼び出し元の `GIT_*` 環境変数はレビューの親に渡さないため、担当も引き継ぎません。

Issue のあるレビュー（`--issue <ID>`）は、指摘の一覧を nod の Document（タイトル `<ID> interrogate review findings`、ファイル `<id>-interrogate-findings.md`、kind doc、Issue にリンク）に持ちます。
本文は人が読む Markdown と、launcher が読む JSON の部分（`` ```json interrogate-findings ``）で、各指摘の ID・タイトル・原因・再現の正確なコマンド・元の失敗の条件・状態（open 残っている、fixed 直った、undetermined 判定できない、deferred 見送り）・最初に見つけた版・最後に確かめた版・欄（regular 通常、missed 前回のレビューが見逃した指摘、preexisting PR より前からある問題）・リンクした Issue と、前回レビューした版（3体の結果と親の確認が揃った直近の版）、回ごとの範囲を持ちます。
見送りは人が JSON の部分の `status` を `deferred` に変えて決めます。
launcher は起動前にこの Document から既出の指摘（`inputs/previous-findings.json`）と範囲を決め、対象の Workspace にある完了・中止を含む Issue の一覧（`inputs/known-issues.json`）を重複確認用に書き出します。
リンク済みの仕様書または計画書の本文を取得できなければ、取得できなかった Document を示して起動を止めます。

2回目以降は前回レビューした版から head までの差分を範囲にします（担当は木の全体を実行でき、差分が壊したものはどこで表れても指摘になります）。
前回の版を取り出せない、head の祖先でない、基点のブランチや merge-base が変わった、人が `--whole-pr` で全体を指定した、のどれかなら PR 全体にして、理由を `run.json` の `target.scopeReasons`、親への依頼、PR の本文用の報告に残します。
担当の clone には head に加えて基点の版と前回の版を入れ、担当の割り当てに既出の指摘を載せます。
親は担当の起動前、既出の指摘を今回の版で再実行して状態を更新します（「直った」は元の失敗の条件を今も確かめられて失敗しなくなったときだけ。禁止操作を伴う確認は実行しません）。
既出と同じ原因は新しい指摘にせず、基点の版でも失敗するものを PR より前からある問題に、前回の版でも失敗するものを前回の見逃しに分けます（実行できなければ発生した時点は未確認）。
決まりは親の手順にあります。

nod への書き込みは、レビューのプロセスの外で launcher の仕上げが行います（親と3体は nod を使えません）。親は `out/nod-outbox.json`（指摘の一覧の新しい版、PR より前からある問題の重複の判断と起票の本文、既出の指摘の再実行の時刻、作業ログの文）を書き、launcher はそれを確かめてから、3体の結果と親の確認が揃った回だけ、PR より前からある問題を Triage に起票（Issue があれば `--discovered-from` で関連付け）または既存の Issue にリンク（`issue relate --related`）し、指摘の一覧の Document を作るか書き換えて前回レビューした版を進めます。Issue があれば作業ログを1件書きます（前回の見逃しと PR より前からある問題の件数、既出の指摘の再実行の件数と時間、担当の照合）。止まった回は作業ログだけを書きます。予定が決まりに合わなければ何も書かず、人が見るべきことに理由を出します。Issue のないレビューは Document と作業ログを書かず、Triage への起票だけを書きます。`--no-nod-write`（評価の実行）は何も書かず、書く予定の操作（引数と本文）を `run.json` の `nod.operations` に、Document と同じ本文を `out/findings.md` に残します。書いた ID は `run.json` の `nod`（`document`・`triage`・`workLog`・`operations`）に残ります。nod の呼び出しは `NOD_INTERROGATE_REVIEW_NOD_BIN`（nod の CLI と同じ引数を受ける実行ファイル）で差し替えられ、検証では verify-nod の隔離した nod を呼ぶ包み（`cd <作業ツリー> && exec .omp/skills/verify-nod/scripts/verify-nod.ts cli <run> -- "$@"`）を指します。確かめた記録は `~/.local/share/nod/review-evaluation/pstack-research/probe-nod125/task6-findings/` にあります。

`--no-nod-write` のリンク予定は、指摘の一覧、`nod.triage`、作業ログの予定にリンク先を残します。実際の書き込みは `nod.operations` で `skipped` と記録します。

実行ごとの置き場は `~/.local/state/nod-interrogate-review/<実行の ID>/` です（`NOD_INTERROGATE_REVIEW_ROOT` で変えられます。`~/.local/share/nod` と対象のリポジトリの中は拒みます）。中身は次のとおりです。

| パス | 中身 |
| --- | --- |
| `harness/` | 版管理の写し（`omp/content` の3体の定義と入口、`omp/review` の親の手順・担当の割り当ての雛形・オーバーレイの雛形・nod の拡張 `guard.ts`、launcher）、生成済みの pstack のスキル、verify スキル、実行ごとのオーバーレイ `config.yml`。実行時の書き込みは OS が拒否 |
| `harness.sha256` | harness の全ファイルの sha256。起動の直前と終了後に取り直し、起動の直前に合わなければ起動せず、終了後の改変の有無を記録します。ハーネスの版は、この一覧から `config.yml` の行を除いたものの sha256 です（`config.yml` だけが実行の置き場のパスと人が選んだ外の構成を持つので、同じ版管理の写しと生成物なら実行ごとに同じ版になり、再開で比べられます） |
| `harness/config.yml` | `omp --config` で親のプロセスだけに渡すオーバーレイ（`extensions`・`skills.customDirectories`・`skills.manualSkills`・`skills.includeSkills` を harness の写しに差し替え、`retry.modelFallback: false`、禁止操作の deny。人が代わりのモデルで続けると選んだ回だけ `task.agentModelOverrides`。検査の実行（`--fault`）だけ障害の注入）。利用者の設定は変えません |
| `inputs/` | 意図の材料（依頼文、PR 全体のコミット、範囲の差分の統計、PR の説明、Issue と spec・plan）、既出の指摘 `previous-findings.json`、重複確認用の Issue の一覧 `known-issues.json`（再開では比べません）と、親への依頼 `brief.md` |
| `seats/<fable\|opus\|astra>/`、`rerun/` | 担当ごと（`rerun/` は親が指摘を再実行する置き場）の専用の clone（head と基点の版・前回レビューした版だけを取った独立の clone。remote なし）、データの置き場、ポート、環境のファイル `env.sh`、担当の割り当て `assignment.md`、担当の最終返答 `result.md`（再開で使い直すもの）。再開で使い直す担当は `result.md` だけを持ちます |
| `parent/` | 親の作業ディレクトリ（リポジトリの外の空のディレクトリ） |
| `sessions/`、`logs/` | 親と3体のセッション記録、親の出力（`--mode json`）と標準エラー |
| `out/` | 親が書く報告 `report.md` と nod の予定 `nod-outbox.json`、launcher が書く指摘の一覧 `findings.md`（Issue の Document と同じ本文）と PR の本文用の報告 `pr-report.md`（残っている・判定できない・見送りの指摘を欄ごとに）、照合の結果 `seat-check.json` |
| `run.json` | 実行の記録（範囲と PR 全体にした理由 `target`、起動の引数 `args`、ハーネスの版、入力の sha256 `inputSums`、禁止操作の止め方 `guardrails`、各担当の照合、担当の結果 `results`、止まったときの記録 `stop`、再開の比較と判断 `resume`、使い直した担当 `reused`、人が選んだ外の構成 `outsideConfig`、検査の実行の障害の注入 `fault`、nod への書き込み `nod`（読んだ指摘の一覧、予定の確かめ、件数、再実行の時間、書いた操作と ID）、親の手順を読んだか、時間とトークン、報告と指摘の一覧とログの場所、人が見るべきこと） |

担当が使えなかったとき（照合で、指定と違う、途中で替わった・代わりのモデルの印がある、確かめる情報がない、同じモデルの再試行とアカウントの切り替えでも回復しない失敗で終わった、最後まで終わらなかった、1回の実行で起動し直された）は、代わりのモデルや別の担当で補わずに止まります（`retry.modelFallback: false` のまま。止まり方・再開・結果の採否の決まりは親の手順 `omp/review/parent.md`）。launcher は `run.json` の `stop` に、使えなかった担当、理由、失敗の文言、回復の見込み時刻（失敗の文言にある時刻・epoch 秒・待つ時間から読む。読めなければ不明とその理由）、結果を残した担当、再開のコマンドを書き、標準出力にも出して 1 で終わります。

`resume <前の実行の置き場>` は、前の実行と同じ引数と依頼文で新しい実行を作り、対象のコミット（head・merge-base）、ハーネスの版、依頼の入力（入力のファイルの sha256）を前の実行と比べます。全部同じなら、前の実行で完了して照合が usable だった担当の最終返答を写して使い直し、欠けた担当だけを起動します。どれかが違えば3体とも取り直します。比べた値と判断は `run.json` の `resume` に残ります。人が「代わりのモデルで続ける」（`--substitute`）か「残りの2体で続ける」（`--without`）と選んだときだけ、認めた人（`--approved-by`）と理由（`--reason`）を付けて再開します。その回は受入評価の外の構成（outside the acceptance-evaluated configuration）として、担当ごとの指定と実際のモデル・effort、欠けた担当、理由、認めた人が `run.json` の `outsideConfig`・標準出力・報告に残ります。この指定なしに代わりのモデルや2体で続けることはありません。

入力の指紋は `inputs/` からの相対パスをキーにするので、別のディレクトリにある同名ファイルも個別に比べます。

止まり方は、検査の実行で障害を注入して確かめます（入口のスキルは使いません）。`start` に `--fault <名前>` を足すと、版管理の `omp/review/fault/<名前>.yml`（オーバーレイに重ねる設定と、足す検査用の拡張）を、その実行の harness の `omp/review/fault/` に写してオーバーレイに重ね、拡張を `extensions` と `-e` の一覧の後ろに足します。通常の実行は `omp/review/fault/` を harness に写さず、オーバーレイにも何も足しません。`run.json` の `fault` と標準出力に注入の名前が残り、`resume` は同じ注入で取り直します。`no-credentials` は `interrogate-astra` の provider（`openai-codex`）のアカウントプールを空にします（資格情報の無いモデル）。`usage-limit` は検査用の拡張 `usage-limit.ts` で `openai-codex` の応答の生成を差し替え、`interrogate-astra` の正常な応答の後から、そのモデルの要求に利用枠の上限のエラー（HTTP 429）を返し続けます（実行中に利用枠が尽きたモデル。OMP は利用者の資格情報の記録にも数分の利用枠の印を付けうる）。確かめた記録は `~/.local/share/nod/review-evaluation/pstack-research/probe-nod125/task5-fault/` にあります。

受入評価と再評価は、評価の道具 `scripts/interrogate-review/evaluate.ts` で行います（現行の `nod:code-review` のスキルの外にあり、そのスキルを変えず呼びません。規則と使い方は [docs/code-review-evaluation.md](docs/code-review-evaluation.md) の「新しいレビュー（/interrogate と3体）の再評価」）。`prepare` は評価用ディレクトリの事例の入力（`case.md` の先頭の項目と要求の写し、`requirements/`）を manifest の sha256 と照らして実行の置き場の根の `evaluations/<評価の ID>/` に写し、nod のリポジトリの verify スキル（`.omp/skills/verify-nod/`）を指定の commit で固定して写します。写しに正解（原因 ID）・後の修正の SHA・評価用ディレクトリのパス・過去の run ID が無いことを確かめ、項目と結果を記録します。`run` は事例ごとに1回だけ、通常の入口の `start --case <事例の写し> --no-nod-write --verify-skill <固定した写し>` で動かし（違いは入力の作り方だけ。nod と gh を読まず、nod に書かず、書く予定は `run.json` の `nod.operations` と `out/` に残ります）、時間（準備から親の確認の完了まで）とトークン（親と3体の usage の合計と内訳、出典の sha256）を記録します。`current` は同時期に流し直した現行の `parent/usage.json` を同じ定義で登録し、`template` は指摘→原因の対応表の雛形を出し、`compare` は利用者が確定した対応表から基準（v4 の採用版）と原因ごとに比べて、取りこぼし・新規の検出・完了・90分と現行の4倍の上限・専用の置き場と禁止操作から合否を出します。評価の記録は評価用ディレクトリの `runs/<評価の ID>/`（`evaluation.json`・計測の条件 `conditions.md`・`comparison.md` など）に置きます。

対象のリポジトリの head に verify スキル（`.omp/skills/verify-*` など。nod なら `verify-nod`）があれば harness に写し、担当の割り当てで名指して読ませます。禁止操作（push、外部への書き込み、本番や利用者の nod への接続、担当の置き場の外への書き込み、脆弱性の再現・悪用と exploit・攻撃のワークフロー）の決まりが verify スキルより優先します。依存は、head の根に bun の lockfile があれば、各 clone に bun の手元の cache だけから入れます（`bun install --frozen-lockfile --ignore-scripts --offline`。ネットワークに頼らず、どの担当にも同じ依存が揃うため。入れられなければ起動しません。`--deps none` で入れずに起動します）。生成物の pin が `scripts/pstack-omp/pin.json` と違う、OMP の版が違う、harness を作れない、範囲に差分が無い、前回レビューした版が head と同じ、Issue の指摘の一覧の Document が読めない、重複確認用の Issue の一覧を nod から読めない（対象のリポジトリが nod の Workspace でない）ときは起動しません。harness は書き込み不可なので、要らなくなった実行の置き場は `chmod -R u+w <置き場> && rm -rf <置き場>` で消してください。

次の制御はレビューの親とその子孫に適用します。
利用者の global の設定とほかのセッションには適用しません。

- macOS の `/usr/bin/sandbox-exec`：実行時の `harness/`、`harness.sha256`、launcher が clone に追加した固定 verify スキルの写しへの書き込み、削除、改名、属性変更を OS が拒否します。
  対象パスの祖先ディレクトリ自体も変更できませんが、その下にある作業ファイルや出力先は書き込めます。
  コピー元の作業ツリーや、対象が元から持つ検証スクリプトは保護しません。
  `sandbox-exec` は非推奨で、使えないか起動前の合成検査に失敗した場合はレビューを起動しません。
  この制御は同じ利用者の別セッションや既存サービスには及ばず、レビューのネットワークを止める仕組みでもありません。
- オーバーレイ `omp/review/overlay.yml` の `bash.patterns` の deny: push（`*git push*`・`*git * push*`。`env`・`sh -c` の包みや `git -C <dir>` の形も）、`gh`（`gh pr`・`gh issue`・`gh api` は包みの中も）、PATH の `nod`、ポート 4700 と `~/.local/share/nod` を文字列に含むコマンド、別のエージェントの CLI（`omp`・`claude`・`codex`・`orca`）、外のマシンへの接続と公開（`ssh`・`npm publish`・`aws` など）。止める理由は雛形のコメントにあります。overlay の項目は利用者の global の項目の前に足されます（allow は書きません）。
- オーバーレイの `tools.approval` の deny: `eval`、`web_search`、`github`。
- nod の拡張 `omp/review/guard.ts`: `tool_call` で、セッションの定義の名前（`interrogate-fable`・`interrogate-opus`・`interrogate-astra`、ほかの子、親）とツールの名前だけを見て、許す名前の一覧に無いツール（eval、MCP の `mcp__*`、custom・拡張のツール。bash からコマンドとして呼ぶ MCP も含む）を止めます。担当は定義の `tools` と `wait`、親はそれに `task` と `todo` を足したものだけを使えます。bash のコマンドの中身は解釈しません。launcher は `--no-extensions` と `-e` で harness の拡張だけを読み込ませ（利用者の `~/.omp/agent/extensions` などの自動の探索を止める）、`skills.includeSkills` で harness のスキルだけを読ませます。

launcher は harness の写しから拡張を読み込んで確かめ、雛形が読めない、拡張が無い・拡張として読めない、写しの sha256 が一覧と合わないときは起動しません。仕組みでは止められず、親と担当への依頼文の決まりと担当ごとの専用の置き場に頼る操作もあります: 許したプログラム（テスト、対象のアプリ、`curl`・`bun`・`python` の1行など）の中からの通信、deny の項目に当たらない形（push と `gh pr`・`gh issue`・`gh api` 以外を包む `env`・`sh -c`・`xargs`、変数で組んだコマンド、スクリプトの中）、設定の既定値で 4700 や `~/.local/share/nod` に届くもの、置き場の外への書き込み、`read` での読み取り、利用者の global の子の定義と MCP のサーバーの起動、セキュリティの脆弱性の再現・悪用と exploit や PoC の攻撃の作成と攻撃のワークフローの実行（隔離した clone とデータの置き場の中でも禁じ、セキュリティの問題はコードを読んで報告し、確かめるのにそれらが要る確認は理由を付けて Unverified に入れる。通常の機能の確認と防御的な確認は従来どおり）。これらは「できない」のではなく、依頼文で禁じているだけです。止め方の一覧は `run.json` の `guardrails` と親への依頼の Guardrails の節に、仕組みで止めた操作と止めない操作を分けて書き、親は報告の Guardrails の節にそのまま写します。

## 使い始める

### 必要なもの

- Apple Silicon搭載のMac
- Bun、Git、Rust、Xcode Command Line Tools
- AIと協働する場合は、Ompの実行環境とモデル提供サービスの認証
- GitHub連携を使う場合は、認証済みのGitHub CLI（`gh`）

### デスクトップアプリの導入

nodはmacOS向けのTauri v2アプリです。
現在はソースから手元のMacでビルドして使用します。

```sh
git clone https://github.com/machamp0714/nod.git
cd nod
bun install
bun run desktop:deploy
```

導入処理はアプリをビルドして`~/Applications/nod.app`に配置し、起動します。
CLI用の`~/.local/bin/nod`も、アプリ内の実行ファイルを呼び出すラッパーとして配置します。
導入には未コミットの変更がない作業ツリーが必要です。
既存アプリやCLIの置き換えを含む手順は、[デスクトップアプリの導入説明](packages/desktop/README.md#導入初回も更新も-desktopdeploy)を参照してください。

別のターミナルで、管理したいリポジトリをWorkspaceとして登録します。

```sh
cd /path/to/your-project
nod init
nod issue create "検索結果を更新日時順に表示する"
nod issue list
```

Workspaceは管理対象のリポジトリに対応します。
Issueの要求と完了条件は、デスクトップアプリまたはCLIから記入します。

### AIエージェントへの手引きの組み込み

CLIの基本的な操作手引きは[`skills/nod`](skills/nod/SKILL.md)に、開発工程ごとの手順は[`plugins/nod/skills`](plugins/nod/skills)にまとまっています。
これらをOmpの各agentの指示やスキルに組み込むことで、すべてのエージェントが共通の手順でnodを操作できるようになります。
利用するモデルの選択は、Ompのrole側で管理します。

プラグイン0.8.0では、コードレビューを3担当に統一し、親の定型処理・区間別計測を同梱スクリプトへ集約しています。受け入れ確認担当の定義・ロール・起動許可は新版の配布と同時に外します。移行対象と確認方法は[配布時の移行](docs/code-review-agents.md#配布時の移行受け入れ確認担当の定義とロールを外す)を参照してください。ブラウザ・デザイン・実環境・作業手順の検証は別フローで扱います。

プラグイン0.9.0では、コードレビューがCIの結果を照合しなくなりました。マージ可否（merge-readyラベル）は、レビューが完了し、確定した要対応0件・確認が残る事項0件で、現在のheadと基点がレビューした版と同じかだけで決まります。CIが落ちたPRのマージを止めるのはGitHubの必須ステータスチェック（ブランチ保護・ルールセット）の役割です。implement・PMはそれを回避せず、提出・マージの報告に基点ブランチの必須チェックの設定を読んだ結果（設定あり・未設定・確認できない）を書きます。

プラグイン0.10.0では、コードレビューの親が使うtokenを減らしました。親は担当の起動から終了までをompのevalの1つのセルで待ち、手順書を常に読む本体（`parent.md`）と異常時だけ読む付録（`parent-details.md`）に分けて読み、担当の入力境界の確認を同梱スクリプトの`check-boundary`で行います。担当は渡されたSKILL.mdを読み直しません。使用量の集計には読み取り量と生成量が加わりました。to-specは仕様書の執筆を主担当の執筆と照合に戻し、執筆依頼スクリプトを削除しました。

プラグイン0.10.1では、コードレビューの親が担当へ委譲するときに渡す共通のcontextを、最初から固定の1文にしました。ompのtaskは空のcontextを拒否するため、空のcontextで担当を起動すると失敗し、起動し直すことになります。固定の1文を最初から渡すことで、この無駄がなくなります。

プラグイン0.10.2では、差分のファイル名が秘密情報を含み得る名前（`.env.example`などを含む）に当たっても、コードレビューが未実施で止まらなくなりました。秘密情報をLLMに読ませないようにするのはハーネスの責務とし、レビューから秘密候補の検査と、担当が秘密候補を読まない規則を削除しました。

プラグイン0.10.3では、コードレビューが報告を保存し終えた後に、最終状態にかかわらず作業ディレクトリの依存の写し（`deps/`）と担当用の限定clone（`repo/`）を片付けるようになり、レビューごとに数百MBが残らなくなりました。片付けた結果は`parent/cleanup.md`に記録されます。監査と結果のDocumentやそのほかの記録は、これまでどおり残ります。

プラグイン0.10.4では、コードレビューの反証がSpec探索の「充足」の行を確かめ直さなくなりました。反証は、Spec探索の「未充足」「未確認」の行と、要対応の候補に合わせて「充足」から「未充足」に変えた行だけを判定本文に書き、親のスクリプトがSpec探索の対応表に重ねて確定した対応表を監査記録に残します。Spec探索は「充足」の行を同じ要求資料の連続する要求でまとめ、証拠を固定版の場所だけで書きます。反証は対応表に行を足したり除いたりしなくなり、見落とし探しでは候補の結び付いていない要求（「充足」として載っているだけの要求を含む）も優先して見ます。

プラグイン0.10.5では、Issueの担当を廃止した手順に合わせました。
開始や再開の前にActivityと作業場所を既存セッションと照合し、`start`の成功を作業の排他として扱いません。
追加指示は`show`では確認済みにならず、書き手によらず`start`で受け取ったときに確認済みになります。
CLIとアプリの更新時には、担当を保存していた列とSprintの写しを移行するため、旧版と同じDBを併用せず、各ハーネスのスキルの写しも更新してください。

プラグイン0.10.6では、書き手による操作の拒否をなくしたCLIと同梱スキルの説明を揃えました。
書き手は`NOD_ACTOR`、`OMPCODE=1`（omp）、`CLAUDECODE=1`（claude-code）、`CODEX_THREAD_ID`（codex）、meの順に決まり、明示指定を優先します。
未設定でも書き込みは止まらず、Webからの操作はmeとして記録します。
書き手、`--yes`、Webの確認画面は、人の承認を証明しません。

CLIの`issue create`は書き手によらず既定Triage、利用者の依頼に`--requested`を付けるとTodoになります。
Web起票、複製、定期IssueはTodoです。
Milestone、テンプレート、定期Issue、ラベル定義の削除と、公開の結果不明の解除には`--yes`が必要で、なければ`CONFIRM_REQUIRED`で止まります。
GitHub公開は`--yes`で非対話でも送れます。省略した場合はTTYで`[y/N]`を確認し、非対話では`NOT_INTERACTIVE`で止まります。
Webの確認画面とAPIの動作は変更していません。

Sprintの合意は合意の存在と対象hashの一致で判定し、実際の合意者を記録します。
`nod sprint end <sprint> --input <file|->`はreason、expectedVersion、requestKeyを受け取り、期限切れのSprintを終了します。

`nod sprint activate`、`nod sprint end`、`nod sprint cancel`を実行すると、CLIで決まった書き手が開始・終了・中止の記録に残ります。
Webからの操作は`me`、期限到来による自動終了と後継の自動開始は`nod-automation`として記録します。
手動で終了して後継が自動開始した場合、終了の記録には手動で終了した書き手が残ります。
`nod sprint show`とWebのSprint詳細で書き手を確認できます。
`nod sprint show <sprint> --json`の`activatedBy`に開始者、`closureRecord.recordedBy`に終了・中止の記録者が入ります。
旧版で書き手が保存されていない記録は「記録なし」と表示します。旧版でも`automation`が残っている終了記録は自動処理として表示します。

`nod sprint record add <sprint> --input <file|->`はkind（outcome、feedback、retrospective）、content、requestKeyを受け取り、成果、感想、振り返りを追記します。
たとえば感想の入力は`{"kind":"feedback","content":{"helpful":"役立った点","difficulties":"困った点","requests":"要望"},"requestKey":"feedback-1"}`です。
Webはすべての感想を記録者つきで表示します。

`nod issue instruct <id> "<本文>"`で追加指示を記録し、`nod issue send-instruction <id> <instructionId> --terminal <handle>`で保存されたworktreeの稼働中のLLM端末へ送信できます。
別worktreeには送れず、送信者も記録します。
`show`で読むだけでは確認済みにならず、どの書き手も`start`で受け取ると確認済みになります。
通知、購読、リマインダーはmeの分を操作し、`nod notification history`で操作者と対象宛先を含むInbox操作履歴を参照できます。
質問の機構と代理回答のルールは変更していません。

版はmarketplaceとClaude Code用、Codex用のmanifestで揃えます。
各ハーネスへのスキルの写しの更新は、マージとnodのデプロイ後にGitHub main参照のmarketplaceから行います。
`desktop:deploy`にスキルのコピー更新処理はありません。

SSHラッパーなどから別のマシンのCLIを呼ぶ場合は、転送元で取得した`git rev-parse --show-toplevel`を`NOD_WORKTREE`、`git rev-parse --abbrev-ref HEAD`を`NOD_BRANCH`として転送先のnodプロセスに渡します。
`issue start`と`issue next`はこの場所をIssueに記録します。
`NOD_WORKTREE`が空または未指定なら従来どおりCLIのcwdからgitで検出し、`NOD_BRANCH`だけの指定は使いません。
`NOD_WORKTREE`だけを指定した場合と`NOD_BRANCH=HEAD`の場合は、ブランチを未記録（null）にします。
転送元のパスを転送先のファイルシステムで検証しないため、信頼できるラッパーから取得した値を渡してください。

この指定は実行場所の記録用で、Workspaceの判定やCLIのcwdは変えません。
リポジトリ内のラッパー候補は`scripts/nod-ssh-wrapper.sh`です。
CLIを先に更新してからラッパーを差し替えてください。
候補のラッパーは`NOD_ORCA=0`を強制し、転送先のOrcaカードや端末を誤って操作しないようにします。
そのため、転送先Orcaを必要とするSprintの実行操作も利用できません。
Sprintの読み取りは可能ですが、実行操作は元Runのマシンから直接行ってください。

候補のラッパーはファイルを自動転送しません。
ファイル入力として指定されたローカルの相対パスと絶対パスは拒否します。
標準入力に対応する`doc create --body -`やSprintの`--input -`などを利用してください。
`doc add`や添付ファイルの追加など、ローカルファイルが必要な操作はそのファイルを持つnodのマシンで直接行ってください。
Airの`nod doc create`が返す`$HOME/.local/share/nod/documents/`以下の絶対パスはそのまま通すため、`issue plan --from`などで利用できます。
ファイル入力でないタイトルや本文は、ローカルファイル名と一致しても変換も拒否もしません。
Workspaceの相対パス指定も拒否するため、登録済みのキーかAir上の絶対パスを使ってください。
転送先のCLIは`NOD_WORKTREE`が設定されている場合、未登録のキーをcwd基準のパスとして探し直しません。

## 技術アーキテクチャ

[技術アーキテクチャ図（draw.io形式）](docs/images/nod-architecture.drawio)

デスクトップアプリはTauri v2を採用し、React製の画面を内蔵WebViewに表示します。
アプリが同梱CLIの`nod ui`をsidecarとして起動し、画面はlocalhost上のHono APIと通信します。
Tauri側がsidecarの起動、終了、異常終了時の再起動を管理します。

ターミナルやエージェントから使うCLIは、共通処理を直接呼び出します。
デスクトップアプリとCLIは同じSQLiteデータベースを参照し、仕様書や添付資料はローカルファイルとして管理します。
保存先を共有しているため、デスクトップアプリを終了していてもCLIから作業を継続できます。

図のAIサービス欄には、利用しているサービス名を記載しています。
サービスそのものと推論に使うモデルは区別しており、Ompのroleに対して各サービスで提供されるモデルを割り当てます。

外部サービスへの接続境界と経路は、用途ごとに次のように分かれています。

| 接続先 | 接続元と経路 | 用途と渡す情報 |
| --- | --- | --- |
| Claude Code / Codex / Google Antigravity | Ompでroleに割り当てたモデルへ接続 | エージェントに渡した依頼や、作業で参照する文脈をもとに推論する |
| GitHub | nodの共通処理からGitHub CLI（`gh`）を実行 | Issueの取り込みと公開、PRの状態と差分の取得を行う。公開時はIssueのタイトルと本文を送る |
| TypeSafe / Jev | nodの共通処理からHTTPSで接続 | 仕様要否判定が有効な場合にIssue本文を送る |
| Toggl Track | nodの共通処理からHTTPSで接続 | 打刻の取得、開始、停止などの時間記録を操作する |

Orcaはローカル側の連携ツールとして図示しています。
リモート実行環境を使う場合の接続は、Orca側が管理します。

## CI

[CIのワークフロー](.github/workflows/ci.yml)は、すべてのPR（基点ブランチで絞りません）とmainへのpushで、`test`・`typecheck`・`lint`の3つのチェックを実行します。
PRでは、PRのheadとその時点の基点を組み合わせた合成merge commitを検査します。
ランナーは`macos-latest`で、Bunの版は`.bun-version`で固定しています。`bun.lock`が無いと失敗し、依存は`bun install --frozen-lockfile`で入れます。
失敗したジョブを自動で再試行することはありません。

| チェック | 内容 |
| --- | --- |
| `test` | `cargo`と`swiftc`があることを確かめ、ルートで`bun run test`を実行し、JUnit形式の結果を許可するskipの一覧と照合する。テストと照合のどちらが失敗しても失敗になる |
| `typecheck` | ルートの`bun run typecheck`と、`packages/web`の`bun run typecheck`を実行する |
| `lint` | `bun run lint`（oxlintの既定の規則、`--deny-warnings`）を実行する。警告も失敗になる |

### 許可するskipの一覧

`test`は、実際にskipされたテスト（`test.todo`を含む）が[`test/allowed-skips.json`](test/allowed-skips.json)と完全に一致するときだけ成功します。照合は`scripts/check-test-skips.ts`が行います。
一覧の各項目は、`file`（テストファイル）、`name`（describeの名前を外側から並べ、最後にテストの名前を置いた配列）、`reason`（skipを許す理由）を持ちます。
次のどれかがあると失敗します。

- 一覧に無いskipや`test.todo`
- `describe.skip`のフックなど、名前で特定できないskip（一覧でも許可できません）
- 一覧にあるのに実行された項目や、結果に無い項目
- JUnitの結果ファイルの欠落や解析の失敗

失敗時の出力には`一覧に無い skip: <file> ["describeの名前","テストの名前"]`の形で項目が出ます。ファイルと配列をそのまま`file`と`name`に写し、`reason`を書き足します。
一覧は環境の都合で実行できないテストのためのもので、不安定なテストを外す逃げ道には使いません。
条件によってskipするときは、describeごとではなく`test.skipIf`でテストごとにskipします。

### Lintの規則を無効にするとき

[`.oxlintrc.json`](.oxlintrc.json)の`overrides`に項目を足し、規則の名前・理由・適用範囲をコメントで書いたうえで、`files`で適用範囲を必要なファイルだけに絞ります。
baselineや指摘を抑止するファイルは置きません。

### mainの保護とPRの運用

mainには従来のブランチ保護（ルールセットではないもの）を設定しています。

- `test`・`typecheck`・`lint`を必須チェックとし、GitHub Actionsのアプリに結び付けています。同じ名前のcommit statusでは満たされません。
- 管理者にも適用しています（enforce_admins）。
- strict（マージ前に基点の最新への追従を求める設定）は無効です。PRの実行の後に進んだmainとの組み合わせは、mainへのpushの実行が検査します。
- PRのレビュー承認の必須化と、PRを必須にする設定はありません。
- force pushとブランチの削除は禁止しています。

mainへの変更はPR経由に統一し、管理者による迂回の運用は設けません。これは設定ではなく運用の規則です。
必須チェックにより、チェックが成功していないcommitは管理者も含めてmainへ直接pushできませんが、成功済みのcommitの直接pushは設定上は可能です。
保護の設定より前に開いたPRも例外にせず、最新のmainを取り込んでCIを通してからマージします。

### 失敗したとき

PRのChecksから失敗したジョブのログを開き、失敗したステップを確認します。`test`のJUnitの結果は、実行のartifact`bun-test-junit`から取得できます。
次の項のコマンドで手元で再現し、原因を直してpushします。CIは自動で再試行しません。
不安定なテストを手動の再実行で通したときは、そのことをPRに書きます。

### 手元での実行

```sh
bun install --frozen-lockfile
bun run test
bun run lint
bun run typecheck
cd packages/web && bun run typecheck
```

`bun test`を直接使うと`--timeout`が付かず、既定のタイムアウトが5秒になるため、全体の実行には`bun run test`を使います（`bunfig.toml`の`timeout`はBunに読まれません）。

skipの照合まで手元で行うときは、JUnit形式の結果を出してから照合します。

```sh
bun run test --reporter=junit --reporter-outfile=/tmp/bun-test-junit.xml
bun scripts/check-test-skips.ts /tmp/bun-test-junit.xml test/allowed-skips.json
```

通知のテストの実行には、macOSと`cargo`・`swiftc`が必要です。無い環境では通知のテストがskipされ、照合では一覧に無いskipとして失敗します。
また、手元に`bun run desktop:build`の成果物があると、一覧にあるデスクトップアプリの成果物の検査が実行され、照合では一覧にあるのに実行された項目として失敗します。
