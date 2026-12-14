# nod

nodは、人とLLMが同じIssueを読み書きするためのタスク管理ツールで、人はデスクトップアプリの画面から、LLMはCLIから操作します。

![人は画面から、LLMはCLIからnodのIssue・Project・Sprint・Documentを読み書きし、LLMが残した質問に人が答える様子](docs/images/nod-overview-human-and-llm.png)

## なぜ作ったか

LLMに作業を任せるほどタスクが増え、どの作業がどの作業を待っていて、どこまで進んだのかが見えなくなりました。
仕様書、計画、質疑応答、レビュー結果を置く場所がなく、あとから「なぜこうしたのか」をたどれませんでした。
どこまでやれば終わりという区切りもなく、LLMにタスクを振り続けていました。
nodはこの3つを解消するために作りました。

## できること

- 1つのIssueに、LLMとの質疑応答、仕様、計画、作業ログ、レビュー結果がまとまります。あとから「なぜこうしたのか」を知りたくなったら、Issueを開けばたどれます。
- 大きな目標をProjectにまとめ、段階（Milestone）に分けられます。Issue同士は「どれがどれを待つか」の依存関係でつなぎ、依存先の未完了は着手の条件に反映されます。
- LLMが作業の途中やレビューで見つけた課題は、いったんTriage（受付箱）に起票されます。人が受け入れるかを決め、受け入れたものをTodoに入れます。
- Sprintで期間を区切り、その間のゴールと取り組むIssueを決めます。ゴールを決めておくと「このSprintはここまで」という区切りが付きます。SprintのゴールとIssueの状態はCLIから読めるので、毎朝のデイリースクラムでその日の計画を立てる作業をLLMに任せられます。
- 人は画面から、LLMはCLIから同じ情報を読み書きします。LLMは判断に迷うと推測で進めずに、Issueに質問を残して止まります。人は画面で質問に答え、進み具合を確かめます。

## 仕組み

nodはTauri v2で作ったmacOSのデスクトップアプリと、`nod`コマンドのCLIでできています。
デスクトップアプリとCLIは同じSQLiteデータベースを参照し、仕様書や添付資料はローカルファイルとして管理します。
保存先を共有しているため、デスクトップアプリを終了していてもCLIから作業を継続できます。

LLMにはnodスキル（[`skills/nod/SKILL.md`](skills/nod/SKILL.md)）を読ませます。
このスキルは作業の前に`nod skills get nod`を実行して手引きを読み、その内容に従うよう指示しています。
手引きはnod自身が出力するので、nodを更新すると手引きも一緒に変わり、手順の説明とツールの実際の動きがずれにくくなります。

画面とCLIの構成と、外部サービスへの接続は[技術アーキテクチャ](docs/architecture.md)にまとめています。

## 使い始める

### 必要なもの

- Apple Silicon搭載のMac
- Bun、Git、Rust、Xcode Command Line Tools
- AIと協働する場合は、エージェントの実行環境（OmpやClaude Code）とモデル提供サービスの認証
- GitHub連携を使う場合は、認証済みのGitHub CLI（`gh`）

### デスクトップアプリの導入

```sh
git clone https://github.com/machamp0714/nod.git
cd nod
bun run desktop:deploy
```

導入処理は依存を`bun install --frozen-lockfile`で入れてからアプリをビルドし、`~/Applications/nod.app`に配置して起動します。
依存の導入も導入処理の中で行うので、cloneの直後にそのまま実行できます。
CLI用の`~/.local/bin/nod`も、アプリ内の実行ファイルを呼び出すラッパーとして配置します。
導入には未コミットの変更がない作業ツリーが必要です。
既存アプリやCLIの置き換えを含む手順は、[デスクトップアプリの導入説明](packages/desktop/README.md#導入初回も更新も-desktopdeploy)を参照してください。

`~/.local/bin`がPATHにない場合は、`echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile`のようにシェルの設定へ追加し、新しいターミナルを開きます。
LLMがスキルから`nod skills get nod`を実行するときも、このPATHを使います。

### Workspaceの登録

新しいターミナルで、管理したいリポジトリをWorkspaceとして登録します。

```sh
cd /path/to/your-project
nod init
nod issue create "検索結果を更新日時順に表示する"
nod issue list
```

Workspaceは管理対象のリポジトリに対応します。
Issueの要求と完了条件は、デスクトップアプリまたはCLIから記入します。

### スキルの入れ方

LLMがnodを使えるように、nodスキルをエージェントのスキルの置き場に入れます。
nodのリポジトリの直下で、次を実行します。

```sh
mkdir -p ~/.agents/skills ~/.claude/skills
ln -sfn "$PWD/skills/nod" ~/.agents/skills/nod
ln -sfn "$PWD/skills/nod" ~/.claude/skills/nod
```

Ompは`~/.agents/skills`を、Claude Codeは`~/.claude/skills`を読みます。

開発工程のスキル（`backlog`・`implement`・`code-review`）は、nodプラグインに入っています。
Claude CodeではGitHubの`machamp0714/nod`をmarketplaceとして追加し、プラグインを入れます。

```text
/plugin marketplace add machamp0714/nod
/plugin install nod@nod
```

Ompのagentとroleの配置は、[エージェントの配置とpstack](docs/agents.md)を参照してください。

## 注意

- 個人用に作っているツールで、互換性は保証しません。
- 動作するのはmacOS（Apple Silicon）だけです。
- 配布物はなく、ソースから手元のMacでビルドして使います。アプリはad-hoc署名で、公証・自動更新・配布はしていません。
- 外からの貢献は受け付けていません。
- ライセンスはMITです（[LICENSE](LICENSE)）。

## ドキュメント

- [nodの考え方](docs/concept.md)：解決したい課題と設計の意図、スクラムにおける人とAIの分担、主な機能
- [エージェントの配置とpstack](docs/agents.md)：Ompによるエージェント管理、AIエージェントへの手引きの組み込み、pstackをOMPで使う手順。agentごとの配置の文書（`docs/*-agents.md`）への入口です
- [技術アーキテクチャ](docs/architecture.md)：デスクトップアプリとCLIの構成、外部サービスへの接続
- [開発とCIの運用](docs/development.md)：CIのチェック、mainの保護とPRの運用、手元での実行
- [別のマシンのCLIをSSHラッパーから呼ぶ](docs/remote-cli.md)：`NOD_WORKTREE`・`NOD_BRANCH`の渡し方と、ラッパーの制限
- [nodプラグインの変更点](plugins/nod/CHANGELOG.md)：プラグインの版ごとの変更点
- [デスクトップアプリ](packages/desktop/README.md)：ビルドと導入、更新、切り戻し、通知の設定
- [LICENSE](LICENSE)：MIT License
