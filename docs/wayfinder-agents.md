# 決定のマップを作るエージェントの配置

複数のセッションにわたる仕事で、到達点までに決めることを nod に並べるときは、OMP の agent `wayfinder` を使う。
マップの作成や再開を明示して頼んだときだけ起動し、単発の起票や実装には使わない。

| 定義名 | 役目 | 参照するロール |
|---|---|---|
| `wayfinder` | 面談を進め、決定のマップを nod に記録する主担当 | `@plan` |
| `spec-consultant` | 面談の各ラウンドで独立の回答を返す共用の照会役 | `@spec-consult` |

## 定義の置き場

定義はリポジトリの [`omp/content/agents/`](../omp/content/agents/) に置く。
通常の `omp` で読み込むには、利用者の設定 `~/.omp/agent/config.yml` の `extensions` にこのリポジトリの `omp/content` を登録する。
[README の pstack の節](../README.md#pstack-を-omp-で使う移行中)の登録と同じで、登録済みなら追加は要らない。

```yaml
extensions:
  - <nod のリポジトリの絶対パス>/omp/content
```

同じ名前の定義が利用者の置き場 `~/.omp/agent/agents/` にあると、そちらが先に使われる。
リポジトリの定義を使うには、利用者の置き場に同じ名前の定義を置かない。

`wayfinder` はメインセッションから `task` で起動する。
上流の `wayfinder` は `~/.agents/mattpocock-skills/skills/engineering/wayfinder/SKILL.md` をパスで読み、`grilling` は OMP が自動で読み込む。
上流の `domain-modeling`、`prototype`、`research` は、それぞれ使う場面で同じ clone のパスから読む。
nod プラグインのスキルは読まず、nod の操作は `nod skills get nod` の手引きと定義の手順に従う。

## wayfinder

### 渡すもの

| 頼むこと | 依頼の本文に書くもの | 例 |
|---|---|---|
| マップの作成 | 到達点と Project の名前または ID | `Project 通知運用に、配信失敗時の対応方針を決めるマップを作る` |
| 作図の続き | 対話の記録の Document ID。回答があれば、ラウンドと問い番号、利用者の回答を添える | `Document 456 から作図を再開する。Round 2 の Q3 は「はい」、Q4 は選択肢2` |

メインセッションは `wayfinder` から返された論点、選択肢、推奨と理由を利用者に届ける。
利用者が答えたら、返された宛先（Document ID、ラウンド、問い番号）と実際の回答を新しい `task` の依頼に書く。
利用者に ID を打たせたり、利用者の代わりに合意したりしない。

### 作図の流れ

1. 到達点を先に定め、全体にどんな判断が必要かを聞く。問いを具体化できるものは型付きの子として並べ、まだ具体化できない範囲は親の「未整理の領域」に置く。
2. 各ラウンドの問いと返した推奨を対話の記録の Document に残し、回答待ちにして止まる。親 Issue がまだ無くても Document ID で続けられる。一部だけ答えたときは未回答の問いだけを返す。宛先が合わなければ何も書かずに聞き返す。
3. 作図案への合意を受けたら、指定 Project に `wayfinder:map` の親と型付きの子を Todo で作る。実 ID が揃ってから先行する子を起点に依存を張り、対話の記録の Document を親にリンクする。
4. 起票と依存を確認したら、マップと対話の記録を報告して止まる。この回に research を含む子の着手や解決はしない。途中で止まったら、同じ Document の記録を nod に残った親子、リンク、依存と照らし、不足分だけを作る。

## 共用の照会役とロール

`spec-consultant` は [`spec-planner` と共用する照会役](spec-planner-agents.md#spec-consultant)である。
メインセッションから `wayfinder` を子として起動し、その子が照会役を起動するには、`task.maxRecursionDepth` を `2` 以上（または `-1` で無制限）にする。
設定例は次のとおり。

```yaml
modelRoles:
  plan: anthropic/claude-opus-5-5:high
  spec-consult: openai-codex/gpt-6.2-astra:high
task:
  maxRecursionDepth: 2
```

`modelRoles.spec-consult` には `@plan` と別の作り手のモデルを設定する。
この値を変えると `spec-planner` の照会先も変わる。
依頼ごとの `--reviewer-model` や `--reviewer-effort` は受け付けない。

`wayfinder` は各ラウンドの推奨を先に記録し、今回の推奨と記録の場所を伏せて、新しい `spec-consultant` に問いを渡す。
照会役と一致した問いも利用者に聞く。
照会できなければ理由を記録し、「照会の裏付けなし」として面談を続ける。

照会役に今回の推奨を読ませない隔離は、渡し方、組み込みツールの指定、指示で守るもので、保証ではない。
読むツールは指示で禁じたパスも技術的には読める。
OMP が定義とは別に追加する MCP のツールを照会役が使わないことも指示による。
設定や照会役の申告だけではなく、実際のモデルとツールの呼び出しはセッションの記録で確かめる。

## 確かめ方

本設定は変えず、検査用 Project と一時オーバーレイを使う。
オーバーレイの `extensions` は一覧を置き換え、`modelRoles` はキーごとに上書きする。
`extensions` に検査対象の作業ツリーの `omp/content` を指定する。

```yaml
extensions:
  - <作業ツリーの絶対パス>/omp/content
task:
  maxRecursionDepth: 2
```

候補となる子が2件以上あり、うち1件は research で、依存の向きを確認できる到達点を選ぶ。
次のように起動し、問いが返るたびに、利用者の回答と宛先を渡して新しく起動する。
起動ごとに別の `--session-dir` に記録を残す。

```sh
omp -p --config "$overlay" --session-dir "$session_dir" "$request"
```

- セッションの記録で、`wayfinder` が問いと宛先を返して止まり、次の起動が nod の記録から続くことを確認する。上流の `wayfinder` などを clone のパスで読み、nod プラグインのスキルを読んでいないことも確認する。
- `nod doc show <Document ID>` で回答待ち、返した問い、回答、照会の記録、作図後のリンク先を確認する。`nod issue list --project <Project> --json` と親子の `nod issue show <ID> --json` で指定 Project、親子関係、ラベル、Todo、依存の向き、親の本文からの Document 参照を確認する。research の子に着手がないことを Activity とセッションの記録で確認する。
- ラウンドごとの照会役のセッションの記録から、実際のモデルが主担当と別の作り手であること、最初の入力に今回の推奨や対話の記録の場所がないこと、禁止したツールを使っていないことを確認する。一致した問いも利用者に返したことを主担当の記録で確認する。
- 照会できない場合を確かめるには、別の一時オーバーレイの `modelRoles.spec-consult` を `@plan` と同じ作り手のモデルにして面談を始める。Document に照会できなかった理由が残り、利用者に「照会の裏付けなし」として問いが返ることを確認する。
