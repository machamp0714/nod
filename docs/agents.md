# エージェントの配置と pstack

nod と組み合わせて使う OMP の agent・role・スキルの置き方と、pstack を OMP で使う手順をまとめます。
agent ごとの詳しい配置は、次の文書にあります。

- [仕様と計画を作るエージェントの配置](spec-planner-agents.md)
- [決定のマップを作るエージェントの配置](wayfinder-agents.md)
- [Issueを実装するエージェントの配置](issue-implementer-agents.md)
- [Issueの実装を振り返るエージェントの配置](issue-retro-agents.md)

## Ompによるエージェント管理と改善サイクル

エージェントの管理と実行は [Omp](https://omp.sh/docs/agents-and-roles) に集約しています。  
nodはスプリントやIssue、仕様、人の判断、振り返りの記録を担い、Ompは実務を行うエージェントの定義とモデルの割り当てを担います。

Ompでは、**agent**に役割ごとの指示と使用できるツールを定義し、**role**に使用するモデルを定義します。
agentからroleを参照する仕組みになっているため、作業手順や指示を保ったまま、割り当てるモデルだけを切り替えることができます。
たとえば、Issueを実装するagentは`@task`を、Taskごとに実装する担当のagentは`@implement-task`を、仕様の充足を照合する担当のagentは`@review-spec`を参照して、それぞれの特性に合ったモデルをあらかじめ割り当てて運用します。
仕上げのレビューの`/interrogate`は、レビュー担当にそれぞれの専用ロールを割り当てます（[pstackをOMPで使う](#pstack-を-omp-で使う移行中)）。
コードの変更があるPRの初回のレビューは、変更が重要な箇所（お金、認証・認可、プロジェクトのコア、既存のデータの消失・破壊）に触れれば3体で行い、触れなければ`/interrogate`を省いて`spec-conformance-reviewer`の照合だけで行います。要求の変更によるPR全体の再レビューも同じ判定をやり直して3体か0体、往復やCIの修正のあとの差分の再レビューは InterrogateAstra の1体です。
プロジェクトのコアは、リポジトリの`CLAUDE.md`か`AGENTS.md`の「レビューで重要な箇所」の節で宣言でき、宣言があればそこに書いた範囲だけがコアになります。この節を変えるPRは、初回（と要求の変更によるPR全体の再レビュー）を3体で行います（[interrogate-reviewer](issue-implementer-agents.md#interrogate-reviewer)）。
ロールの値がどう解決されるかは、[ロールの解決](issue-implementer-agents.md#ロールの解決)を参照してください。
仕様と計画を作るagent（`spec-planner`）と照会役のagent（`spec-consultant`）、照会用のrole（`@spec-consult`）の配置は[仕様と計画を作るエージェントの配置](spec-planner-agents.md)を参照してください。
決定のマップを作るagent（`wayfinder`）の配置は[決定のマップを作るエージェントの配置](wayfinder-agents.md)を参照してください。
Issueを実装するagent（`issue-implementer`）とTaskごとに実装する担当（`task-implementer`、`@implement-task`）の配置は、[Issueを実装するエージェントの配置](issue-implementer-agents.md)を参照してください。
仕様の充足を照合する`spec-conformance-reviewer`と、エージェント定義やスキルのベストプラクティスへの準拠を確認する`best-practice-reviewer`は、`@review-spec`を共有します。
Issueの実装を振り返るagent（`issue-retro`。`@plan`を参照）と記録を読むagent（`issue-retro-reader`。`@task`を参照）の配置は[Issueの実装を振り返るエージェントの配置](issue-retro-agents.md)を参照してください。

スプリントの振り返りでは、機能の完成度だけでなく、エージェントがどこで判断に迷ったか、手戻りがなぜ起きたかを確認します。
その分析をもとに、Omp上のagentの指示、nodのスキルや開発手順、roleへのモデル割り当てを見直します。
改定した設定を次のスプリントで試し、人とエージェントの協働の仕方を継続的に改善していきます。

## AIエージェントへの手引きの組み込み

CLIの基本的な操作手引きは、nodスキル（[`skills/nod`](../skills/nod/SKILL.md)）にまとまっています。
バックログの起票の手順は、`backlog`スキル（[`skills/backlog`](../skills/backlog/SKILL.md)）にまとまっています。
どちらのスキルも、利用者のスキルの置き場からsymlinkで読ませます（READMEの[スキルの入れ方](../README.md#スキルの入れ方)）。
仕様と計画はagentの`spec-planner`が、決定のマップはagentの`wayfinder`が、実装はagentの`issue-implementer`が作ります。
エージェント定義やスキルの側の変更は、`best-practice-reviewer`が提出前に1回確認します。
コードの変更と混ざっていてもPRは分けず、コードの側だけを`/interrogate`と`spec-conformance-reviewer`でレビューします。
混ざったPR、または差分にコードがなくてもコードの変更が明示されているPRでは、本文や仕様、計画を削らずにSpecの担当へ渡し、コードの側の要求だけを照合します。
差分にコードが無い場合は、`/interrogate`や自動の往復は行いません。
これらのagentはリポジトリのOmpのagents（[`omp/content/agents`](../omp/content/agents)）にあり、配置は[仕様と計画を作るエージェントの配置](spec-planner-agents.md)、[決定のマップを作るエージェントの配置](wayfinder-agents.md)、[Issueを実装するエージェントの配置](issue-implementer-agents.md)を参照してください。
nodスキルと`backlog`スキルをOmpの各agentの指示やスキルに組み込むことで、すべてのエージェントが共通の手順でnodを操作できるようになります。
利用するモデルの選択は、Ompのrole側で管理します。

## pstack を OMP で使う（移行中）

[pstack](https://github.com/cursor/plugins/tree/main/pstack) のスキルを、同期・生成のときに OMP 向けの手順に変換して、OMP で使えます。Claude Code・Codex からは使えません。pstack（生成したスキルと `poteto-agent`）は、利用者が OMP の標準の設定（`extensions`・`skills.customDirectories`・`skills.manualSkills`）に一度だけ手で登録した置き場から、通常の `omp` が直接読み込みます。セッションは生成物に書かれた OMP の手順をそのまま使います。

```sh
bun scripts/pstack-omp/cli.ts sync    # scripts/pstack-omp/pin.json のコミットを取得し、OMP 向けのコピーを固定の生成先に生成する
bun scripts/pstack-omp/cli.ts status  # 生成物の pin と変換の入力、OMP の版、3つの読み込みの設定が揃っているか（欠けていれば登録する値）、いまのプロジェクトで通常の omp が使う tdd、いまのプロジェクトの名前のぶつかりを表示する
```

`sync` は、固定の記録の上流を `~/.local/share/nod/pstack-omp/upstream` に取得し、Cursor 固有の手順を OMP 向けの手順に変換したコピーを固定の生成先 `~/.local/share/nod/pstack-omp/generated` に生成します（nod のデータ置き場を `NOD_DATA_DIR` で変えると、その下の `pstack-omp/generated` になります）。生成先には、pstack の全スキルと cursor-team-kit の `control-cli`・`control-ui`・`deslop`（`comment-sicko` の本文を変換した `no-comments` の付属文書を含みます）と `manifest.json` が入り、nod のリポジトリには入りません。`sync` は OMP の版を確かめず、`omp` を起動しません。手元の OMP の版が固定の記録と違っても、`omp` が無くても止まらずに生成します（生成物の中身は OMP の版で変わりません）。固定の記録の `ompVersion` は、`status` の読み込みの判定と変換の規則を確かめた OMP の版の記録で、この値で何も止めません。新しい OMP で確かめたら、この記録を上げます。`sync` は OMP の設定を書き換えません。

変換の入力は nod のリポジトリの `scripts/pstack-omp/transform/` にあります。順序付きの置換規則（`rules.yml`）を上から順に、前の規則の出力に当て、規則で表せないファイルは宣言したものだけ、上流の指紋を確かめて全文を差し替えます（`forks.yml` と本文）。`rules.yml` の `rename` で宣言したスキルのディレクトリは改名の後の名前で生成し、frontmatter の `name` とほかのスキルからの参照は規則で改名の後の名前にします（pstack の `tdd` は `pstack-tdd` として生成し、生成物に名前だけの `tdd` は置きません）。変換の後に、Cursor の用語が残っていないかを拒否リスト（`denylist.yml`）で検査し、ほかのスキルやファイルへの静的な参照の先が生成物にあるかも確かめます。どこにも一致しない規則、上流に無い改名の元（上流が消した・改名したスキル）や改名の後の名前と違う `name`、拒否リストに当たった語、指紋の違う・元の無い全文差し替え、解決できない参照があれば、理由をまとめて出して失敗し、前回の生成物を残します。成功すると生成先を丸ごと入れ替え、改名したスキルと規則ごとの一致数と全文差し替えの一覧を表示します。

初回だけ、OMP が global の設定として読むファイル `~/.omp/agent/config.yml`（無くて `config.yaml` が在ればそれ）に、次の3つを手で登録します。既にある値は残し、`skills.customDirectories` の2つは先頭に置きます（custom directory 同士は先が勝つので、生成したスキルと同じ名前の利用者のスキルがあっても、生成したスキルが優先されます）。pstack の `tdd` は `pstack-tdd` の名前で生成するので、名前だけの `tdd` は利用者の置き場のもの（`~/.agents/skills/tdd` など。`task-implementer` が読む `tdd`）が使われ、pstack の `tdd` は `skill://pstack-tdd`・`/skill:pstack-tdd` で呼びます。`<nod のリポジトリの絶対パス>` は、このリポジトリの絶対パスに置き換えます。`skills.manualSkills` の名前は、固定の記録（`scripts/pstack-omp/pin.json`）のコミット `792440e8a560a4a3f63748cdee70491ecd412982` から生成した全スキルです。`tdd` は入れません（入れると利用者の `tdd` がスキルの一覧から外れます）。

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
