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
仕様と計画を作るagent（`spec-planner`）と照会役のagent（`spec-consultant`）、照会用のrole（`@spec-consult`）の配置は[仕様と計画を作るエージェントの配置](docs/spec-planner-agents.md)を参照してください。
決定のマップを作るagent（`wayfinder`）の配置は[決定のマップを作るエージェントの配置](docs/wayfinder-agents.md)を参照してください。
Issueを実装するagent（`issue-implementer`）とTaskごとに実装する担当のagent（`task-implementer`）、担当用のrole（`@implement-task`）、仕上げで仕様の充足を照合する担当のagent（`spec-conformance-reviewer`。`@review-spec`を参照）の配置は[Issueを実装するエージェントの配置](docs/issue-implementer-agents.md)を参照してください。
Issueの実装を振り返るagent（`issue-retro`。`@plan`を参照）と記録を読むagent（`issue-retro-reader`。`@task`を参照）の配置は[Issueの実装を振り返るエージェントの配置](docs/issue-retro-agents.md)を参照してください。

スプリントの振り返りでは、機能の完成度だけでなく、エージェントがどこで判断に迷ったか、手戻りがなぜ起きたかを確認します。
その分析をもとに、Omp上のagentの指示、nodのスキルや開発手順、roleへのモデル割り当てを見直します。
改定した設定を次のスプリントで試し、人とエージェントの協働の仕方を継続的に改善していきます。

### pstack を OMP で使う（移行中）

[pstack](https://github.com/cursor/plugins/tree/main/pstack) のスキルを、同期・生成のときに OMP 向けの手順に変換して、OMP で使えます。Claude Code・Codex 向けのプラグインには入りません。pstack（生成したスキルと `poteto-agent`）は、利用者が OMP の標準の設定（`extensions`・`skills.customDirectories`・`skills.manualSkills`）に一度だけ手で登録した置き場から、通常の `omp` が直接読み込みます。セッションは生成物に書かれた OMP の手順をそのまま使います。

```sh
bun scripts/pstack-omp/cli.ts sync    # scripts/pstack-omp/pin.json のコミットを取得し、OMP 向けのコピーを固定の生成先に生成する
bun scripts/pstack-omp/cli.ts status  # 生成物の pin と変換の入力、OMP の版、3つの読み込みの設定が揃っているか（欠けていれば登録する値）、いまのプロジェクトで通常の omp が使う tdd、いまのプロジェクトの名前のぶつかりを表示する
```

`sync` は、固定の記録の上流を `~/.local/share/nod/pstack-omp/upstream` に取得し、Cursor 固有の手順を OMP 向けの手順に変換したコピーを固定の生成先 `~/.local/share/nod/pstack-omp/generated` に生成します（nod のデータ置き場を `NOD_DATA_DIR` で変えると、その下の `pstack-omp/generated` になります）。生成先には、pstack の全スキルと cursor-team-kit の `control-cli`・`control-ui`・`deslop`（`comment-sicko` の本文を変換した `no-comments` の付属文書を含みます）と `manifest.json` が入り、nod のリポジトリには入りません。`sync` は OMP の版を確かめず、`omp` を起動しません。手元の OMP の版が固定の記録と違っても、`omp` が無くても止まらずに生成します（生成物の中身は OMP の版で変わりません）。固定の記録の `ompVersion` は、`status` の読み込みの判定と変換の規則を確かめた OMP の版の記録で、この値で何も止めません。新しい OMP で確かめたら、この記録を上げます。`sync` は OMP の設定を書き換えません。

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

`omp/content` には `poteto-agent`（pstack が子を起動するときの委譲先の定義）があります。`skills.manualSkills` に入れたスキルはスキルの一覧から外れ、`skill://poteto-mode`・`/skill:poteto-mode` のように名前で呼べば使えます。`status` は、欠けているものと、パスと名前を書き込んだ、そのまま貼れる値を表示します。新しく始める `omp` のセッションから効きます（実行中のセッションには入りません）。以前に読み替え表 `pstack-omp` を登録していた場合は、`skills.manualSkills` から `pstack-omp` の名前を手で外してください（残っても、読み込むものが無いだけです）。以前に `skills.manualSkills` に `tdd` を登録していた場合は、`pstack-tdd` に置き換えてください（`tdd` が残ると利用者の `tdd` がスキルの一覧から外れます。`status` がそのことを表示します）。

登録は一度だけです。以後は `sync` し直せば、同じ生成先が更新されます。固定の記録を変えてスキルの名前が増減したときは、`status` が欠けた名前を表示します（上の一覧も、`status` が表示する名前とコミットに合わせて更新します）。登録を手で外せば、次に始める `omp` のセッションから pstack は読み込まれません（生成先と上流の clone は残ります。要らなければ `~/.local/share/nod/pstack-omp` を手で消してください）。

`/skill:interrogate` を使う場合は、同じ設定ファイルの `modelRoles` に次の3つの専用ロールを追加します。
振り分けの拡張は上の `extensions` の登録で読み込むので、拡張の追加登録は要りません。

```yaml
modelRoles:
  interrogate-fable: anthropic/claude-fable-5-2:high
  interrogate-opus: anthropic/claude-opus-5-5:high
  interrogate-astra: openai-codex/gpt-6.2-astra:xhigh
```

上は推奨の値で、未設定のロールに使われる代わりの値ではありません。
各ロールには、使うモデルと具体的な effort を1つの `provider/model:effort` で指定します。

OMP 19.4.1 では `task.maxRecursionDepth` の既定は `1` です。親から子までは起動できますが、子から孫は起動できません。
メインのセッションから `/skill:interrogate` を使うなら `1` で足ります。
`spec-planner`、`issue-implementer`、`issue-retro`、`poteto-agent` など、子がさらに子を起動する使い方には `2` 以上か `-1`（無制限）を設定してください。

以前 `apply` を使っていた場合、道具は以前の登録と写しを扱わないので、手で外してください: `extensions`・`skills.customDirectories` のうち `~/.local/share/nod/pstack-omp/omp` を指す項目と、`apply` が `skills.manualSkills` に足した名前（`pstack-omp` のほかは上の登録でも同じ名前を使うので、続けて登録するなら残せます）を外し、写し `~/.local/share/nod/pstack-omp/omp` を消します。

pstack 専用の制限（専用ランチャー、制御の拡張、サンドボックス、ツールや bash の deny）は置きません。何を制限するかは別に決めます。通常の OMP・GitHub の既存のルール（`config.yml` の既存の値、ブランチ保護など）は変えません。

`status` は読むだけで、OMP の設定とデータ置き場に何も書きません。生成物の pin と元にした変換の入力が今のものと一致するかと OMP の版を表示し、OMP が読む設定ファイルに3つの読み込みの設定が揃っているかを表示します（パスは `~` を展開し、別名を解いて比べます。`skills.manualSkills` は OMP と同じくパターンとしても当てます）。欠けていれば、欠けているものと一度だけ登録する値を表示します。

生成物の pin は、上流の3項目（`repository`・`commit`・`pstackVersion`）で固定の記録と比べます。違えば、違う項目ごとに項目の名前と、生成物・固定の記録の両方の値を表示し（例: 「元にした pin が固定の記録と違います（pstackVersion: 生成物 0.15.46、固定の記録 0.15.45）」）、`sync` のやり直しを案内します。`ompVersion` だけの違いは生成物の中身に関わらないので、一致として表示し、違いもやり直しの案内も表示しません。

生成物の古さは、変換の入力でも判定します。生成物の manifest に記録した変換の規則・拒否リスト・差し替えの宣言（`rules.yml`・`denylist.yml`・`forks.yml`）と、差し替えの各項目の本文の指紋を、ファイルごとに今の変換の入力と比べます。違えば、違うファイルの名前を表示し（例: 「生成物の元にした入力と違います（rules.yml）」）、`sync` のやり直しを案内します。全てを比べて同じときだけ一致と表示し、やり直しを案内しません。manifest に指紋の記録が無い・記録の形が正しくない・今の入力を読めないファイルと、今の `forks.yml` が宣言する差し替えのうち manifest に記録が無いものは、比べられない理由を表示し、一致とも違うとも言いません（記録が正しいほかのファイルは比べます）。分かるのは記録した入力との差だけで、変換のプログラム自体の変更や、生成物を手で書き換えたことは分かりません。

OMP の版の行は、手元の OMP の版と、固定の記録の `ompVersion`（読み込みの判定と変換の規則を確かめた版）を表示します。同じなら何も添えません。違えば「確かめた版と違います。読み込みの判定は確かめた版 <版> の規則によるものです」と添えます。`status` の読み込みの判定（3つの読み込みの設定、どの `tdd` が使われるか、プロジェクトの置き場の名前のぶつかり）は、手元の OMP に問い合わせず、確かめた版の OMP の規則をまねたものだからです。`omp` が無い・起動できない・`omp --version` が失敗する・出力の形を読めないなど、手元の版を確かめられないときは、確かめられない理由だけを表示し、版が違うとは言いません。OMP の版が違っても確かめられなくても、`status` は止まらずに読み込みの判定を表示します。

`status` は同じ global の設定ファイルで `/interrogate` の専用ロールの値と形の問題を表示します（モデルが解決できるか、そのモデルが指定した effort に対応するかは調べません）。
`task.maxRecursionDepth` も global の設定ファイルの値から、どこまで子を起動できるかを案内します。`--config` などのオーバーレイは調べません。

続けて、固定の記録の OMP 19.4.1 が実行したディレクトリで読むスキルの置き場・読み込み条件・優先順に沿って、裸の名前 `tdd` をどのスキルが取るかと、`pstack-tdd` の名前で生成先のスキルを呼べるかを表示します。`skills.manualSkills` が裸の名前 `tdd` に合えば、その `tdd` がスキルの一覧から外れることを添えます。改名していない生成物で生成先の pstack の `tdd` が裸の名前を取れば、利用者やプロジェクトの `tdd` が `<名前空間>/tdd` になることも添えます。

調べる置き場は `skills.customDirectories` と、provider の `native`（プロジェクトの `.omp/skills`、`<agentDir>/skills`）・`omp-plugins`（`extensions` のパッケージの `skills/`）・`claude`（プロジェクトの `.claude/skills`）・`agents`（プロジェクトの `.agent/skills`・`.agents/skills`、`~/.agent/skills`・`~/.agents/skills`）・`codex`（`.codex/skills`）・`opencode`（`.opencode/skills`）・`omp-managed` の置き場です。OMP 19.4.1 は、Claude Code・Codex・OpenCode の利用者向けのスキル置き場や、プロジェクトの `.github/skills` を自動では読み込みません。プロジェクトの `.omp/skills`・`.claude/skills`・`.agent/skills`・`.agents/skills` は、実行したディレクトリから git の作業ツリーの根まで（git の外ならホームの手前まで、ホームの外ならファイルシステムの根まで。`.omp/skills` は一時ディレクトリの手前まで）遡った祖先を調べます。`.codex/skills` と `.opencode/skills` は実行したディレクトリだけを調べます。

`enabled: false` のスキルと、`description` が必須の置き場で `description` の無いスキルは数えず、`disabledProviders`・`skills.enabled`・`skills.enable*`・`skills.ignoredSkills`・`skills.includeSkills`・`disabledExtensions` の `skill:<名前>` を OMP と同じく当てます。`disabledProviders` の path で範囲を決めた項目は、実行したディレクトリで解きます。範囲の中の `..` で始まる名前のディレクトリ（`..work` など）も範囲内です。そのうえで、実行したディレクトリのプロジェクトの置き場にある、`poteto-agent` や生成したスキルと同じ名前のものを表示します。エージェント定義は OMP と同じくファイルシステムの根まで遡って最も近い `.omp/agents` を調べます。git の根より上やホームにあっても対象です。

設定は OMP が global の設定として読むファイルの値で決め（読めなければ OMP の既定の設定で選んだと添えます）、プロジェクトの設定の層は見ません。入れたプラグイン（`~/.omp/plugins/node_modules`）・OMP のプラグインの登録（`installed_plugins.json`）・Agent Plugins の形のパッケージ（根に `plugin.json`）・skillshare の `skills.lock.json` から読むスキルは中を調べず、選んだ `tdd` より先に読まれうるときは、そこに `tdd` があればそちらが使われることを添えます。生成物や設定が無くても・読めなくても、`status` は止まらずにそのことを表示します。名前つきの profile（`OMP_PROFILE`・`PI_PROFILE`）や `~/.omp` でない設定の根（`PI_CONFIG_DIR`）を選んでいると、OMP がどの置き場の設定を読むかを決められないので、`status` は止まります（`sync` は行えます）。

利用者の本設定を変えずに試すときは、一時的な置き場を指してください（例: `PI_CODING_AGENT_DIR=/tmp/omp-agent NOD_DATA_DIR=/tmp/nod-data bun scripts/pstack-omp/cli.ts sync` と、同じ環境変数を付けた `status` の後、`status` が表示した値を `/tmp/omp-agent/config.yml` に書き、同じ `PI_CODING_AGENT_DIR` を付けて `omp` を起動します）。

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

CLIの基本的な操作手引きは、nodスキル（[`skills/nod`](skills/nod/SKILL.md)）にまとまっています。
仕様と計画はagentの`spec-planner`が、決定のマップはagentの`wayfinder`が作ります。
どちらもリポジトリのOmpのagents（[`omp/content/agents`](omp/content/agents)）にあり、配置は[仕様と計画を作るエージェントの配置](docs/spec-planner-agents.md)と[決定のマップを作るエージェントの配置](docs/wayfinder-agents.md)を参照してください。
プラグイン（[`plugins/nod/skills`](plugins/nod/skills)）に残る開発工程の手順は、`backlog`・`implement`・`code-review`の3つのスキルです。
nodスキルとプラグインのスキルをOmpの各agentの指示やスキルに組み込むことで、すべてのエージェントが共通の手順でnodを操作できるようになります。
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

プラグイン0.10.7では、0.10.6のまま変更された同梱スキルを新しい版として配布します。
対象は、Issueの依存関係の解除手順を足した`backlog`と`wayfinder`の手順書と、コメントだけを変更した`code-review`の同梱スクリプトです。
0.10.6のままでは、プラグインを更新しても変更前のスキルが残っていました。
この版では、版の番号のほかにスキルの内容を変更していません。

版はmarketplaceとClaude Code用、Codex用のmanifestで揃えます。
各ハーネスへのスキルの写しの更新は、マージとnodのデプロイ後にGitHub main参照のmarketplaceから行います。
`desktop:deploy`にスキルのコピー更新処理はありません。

プラグイン0.11.0では、役目を終えた`pm`・`to-plan`・`to-spec`・`wayfinder`の4つのスキルを削除しました。
仕様と計画はOmpのagentの`spec-planner`で、決定のマップはOmpのagentの`wayfinder`で作ります。
`pm`には後継がありません。
Sprintの進行管理をどう扱うかは、NOD-118で決めます。
プラグインに残るスキルは`backlog`・`implement`・`code-review`です。

更新するには、マージとnodのデプロイ後に、GitHub main参照のmarketplaceから各ハーネスでプラグインを更新してください。
版を上げたので、更新すると各ハーネスのスキルの写しから4つのスキルが消えます。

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
手元のファイルを添付するときは、`nod issue attach add <IssueのID> --file - --name <ファイル名> < <手元のファイル>`のように標準入力で渡してください。
ラッパーは標準入力をそのままAirのnodへ渡し、添付の種類と上限は`--name`の拡張子で決まります。
標準入力が端末のままの`--file -`はリダイレクトの付け忘れとみなし、SSHを呼ばずに止めます。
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
