export const GUIDE = `# nod の使い方（LLM 向け）

nod は、このリポジトリの Issue を管理する CLI である。
Issue を読み書きするときは nod を使う。
人は nod の Web UI や CLI で、確認依頼への回答、Triage を行う。

## 書き手

CLI の書き手は、\`NOD_ACTOR\` → \`OMPCODE=1\`（omp）→ \`CLAUDECODE=1\`（claude-code）→ \`CODEX_THREAD_ID\`（codex）→ me の順で決まる。
明示した \`NOD_ACTOR\` が最優先で、未設定でも書き込みは止めない。Web からの操作は me と記録する。
書き手は操作の記録に使い、操作の許可や人の承認の証明には使わない。どの書き手も同じ条件で操作できる。

## 作業の流れ

1. \`nod issue next --json\` で着手する Issue を1件取る。null なら着手できる Issue はない。
   指定された Issue があるときは、先に \`nod issue show <id> --json\` で本文・ラベル・仕様要否判定を読み、下の「仕様要否判定と実装」を確認してから \`nod issue start <id>\` を使う。
   着手条件を満たしていれば、どの書き手でも作業状況が working の Issue を \`nod issue start <id>\` で再開できる。
   開始の結果には開始前の作業状況が含まれ、作業場所を上書きしたときは前のブランチと worktree も返る。
   開始するたびに、書き手と前後の作業場所を Activity に記録する。
2. \`nod issue show <id>\` で説明、計画、Documents、Sub-issue、Activity を読む。
3. writing-plans などで実装計画書を書いたときは \`nod issue plan <id> --from <計画書のパス>\` で取り込む。
   計画書の「### Task N」と「- [ ] **Step N**」が Issue の計画になり、計画書は Document として添付される。
   計画書を書き直したら、同じコマンドで取り込み直す。
   計画書がなく手順が3つ以上あるときは \`nod issue plan <id> --step "調査" --step "実装" --step "テスト"\` で計画を示す。
   進めるたびに \`nod issue step <id> <N> doing|done|skipped\`（Step は \`<N.M>\`）で更新する。
4. 設計書を書いたときは \`nod issue doc add <id> <パス> --kind spec\` で添付する。
   設計メモなどを新しく書くときは \`nod doc create <相対パス.md> --title "<タイトル>" [--kind spec|plan|doc] [--body "<本文>" | --body -] --issue <id>\` で作る。
   作成先は Documents ディレクトリ（\`NOD_DOCS_DIR\`）の下に限られ、既存ファイルは上書きしない。本文の正本は作られた Markdown ファイルである。
   Document と Issue のリンクは \`nod doc link|unlink <Document id> --issue <id>\` で付け外しし、\`nod doc show <Document id>\` でリンク先の Issue を確かめる。
   Markdown 以外の資料やリンクは添付にする。\`nod issue attach add <id> --url <URL> [--title <表示名>]\` でリンク（http/https のみ）を、\`nod issue attach add <id> --file <パス> [--title <表示名>]\` でファイルを添付する。
   ファイルは添付ディレクトリ（\`NOD_ATTACHMENTS_DIR\`）にコピーされ、10MB まで（録画の mp4/webm は 100MB まで）、拡張子は png/jpg/jpeg/gif/webp/mp4/webm/pdf/txt/log/md/csv/json/yaml/yml/zip に限られる。画像と録画は Web の Issue 詳細で表示・再生できる。symlink は添付できない。
   添付できるのは登録済み Workspace か OS の一時ディレクトリの下のファイルだけで、途中に symlink や . で始まるディレクトリ（.ssh・.git など）を経由するものは添付できない。URL に user:password@ は含められない。
   手元のパスを指定できないとき（ファイルが nod と別のマシンにあり、SSH のラッパー経由で使うときなど）は、\`nod issue attach add <id> --file - --name <ファイル名> [--title <表示名>] < <ファイル>\` で標準入力から添付する。
   \`--name\` は必須で、拡張子・文字の制限と上限はファイルの添付と同じく \`--name\` の拡張子で決まる。/ を含む名前は使えない。標準入力が端末のときはエラーになる。
   名前が - で始まるときは \`--name=<ファイル名>\` の形で渡す（\`--name -w.png\` のように分けると、別のオプションとして読まれる）。
   標準入力では元ファイルの場所の制限がかからないので、認証情報（~/.ssh・~/.aws・.env など）や秘密値を含むファイルを渡さない。
   本文を nod で読む Markdown や複数の Issue で共有する Markdown は Document、その Issue だけの読まない資料（ログ・画像・PDF など）は添付と使い分ける。
   \`nod issue attach list <id>\` で一覧し、\`nod issue attach remove <id> <添付 id>\` で削除する。アーカイブ中の Issue には追加も削除もできない。
5. 節目ごとに \`nod issue log <id> "<内容>" [--kind <種類>]\` で作業ログを1件残す。人は Issue 詳細で種類ごとに絞り込んで読む。
   残すのは、作業の要約・判断の根拠・実行した結果である。内部の思考（推論の途中経過）は残さない。
   種類は次のどれかで、省略すると \`progress\` になる。
   - \`progress\`（経過）：何をしたか、どこまで進んだか
   - \`plan\`（方針）：これからどう進めるか、方針を変えたこと
   - \`rationale\`（判断根拠）：選んだ案と、選んだ理由・退けた案
   - \`command\`（実行コマンド・結果）：実行したコマンドと、結果の要点
   - \`test\`（テスト結果）：実行したテストと、成否・件数
   - \`blocker\`（ブロッカー）：進められない原因と、必要なもの
   1件は 4000 文字までである。長い出力は貼らずに要点だけを残し、全文が必要なら \`nod doc create\` で Document にする。
   秘密値（トークン、パスワード、.env の値、秘密鍵、資格情報）は書かない。コマンドの出力に含まれるときは伏せてから残す。
   既知の形の秘密値を含むと SECRET_DETECTED で拒否され、何も記録されない。
6. 判断に迷ったら推測で進めず、\`nod issue ask <id> "<質問>"\` で人に確認し、その Issue の作業を止める。
   回答は \`nod issue show <id>\` の Activity に出る。
   人が付けた未決事項（\`nod issue show\` で書き手が me の質問）にも LLM は \`nod answer <id> <回答> --question <番号>\` で回答できる。自分で決めて埋めず、人に回答を依頼する。
7. 続けられないときは \`nod issue fail <id> "<理由>"\` で報告する。
8. 作業中に PR（draft を含む）を作ったら、その時点で \`nod issue link-pr <id> <PR の URL>\` で Issue に紐付ける（ステータスは変わらない）。
   PR の紐付けと状態取得は Issue のステータスを変えない。
   PR を含む依頼では、必要な実装・検証・独立レビューを済ませ、レビュー依頼時に \`nod issue update <id> --status in_review\` で In Review に移す。提出しただけでは Done にしない。
   merge と Issue の完了条件（検証・反映など）を確認した人または権限のあるエージェントが \`nod issue done <id> --summary "<やったことと検証結果>" [--pr <URL>]\` で完了報告する。in_progress と in_review から使える。
   PR が不要なら、必要な検証と完了条件を満たした時点で LLM も直接 done にできる。完了後に別途 PR 作成を頼まれた場合は、そのレビュー依頼時に明示的に In Review へ戻す。
   指摘対応は \`nod issue start <id>\` で In Review から In Progress へ再開する。最初の着手日時を保ち、未回答の確認依頼、依存関係、仕様判定、遷移ルールを確認する。
   GitHub の PR の承認・マージは GitHub 側で別に行う。nod は \`gh pr review\` も \`gh pr merge\` も実行しない。PR の作成・承認・merge・本番反映の権限は依頼と既存運用に従い、この手順では追加しない。

## PR と状態の運用

- 実装中・draft は原則 In Progress。レビュー依頼後は明示的に In Review にする。PR なし・draft でも明示設定は可能で、PR の存在や merge をシステムの必須条件にはしない。
- merge せず close して継続するなら In Progress、中止するなら理由を付けて Canceled、後回しなら Todo または Backlog に明示的に移す。
- reopen 後にレビューを再開するなら In Review、修正するなら In Progress に明示的に移す。
- PR の作成・紐付け・取得・取得失敗・merge・close・reopen は状態を自動変更しない。Done・Canceled からの自動再開もない。リンクの付け替えは1件の置換である。
- In Review は未完了で、エージェントの稼働状態と完了日時をクリアする。Done に戻すための人間承認を新たな必須条件にはしない。

## 仕様要否判定と実装

Workspace の自動判定は既定 OFF で、\`nod workspace spec-assessment\` で設定する。有効時の新規未完了 Issue のうち、起票時に仕様の要否を指定しなかったものは本文だけで判定され、必要な場合に needs-spec が付く。
\`nod issue show <id> --json\` の \`specAssessment\` で状態を確認する。null または省略なら対象外である。
初回判定が \`pending\` または \`failed\` なら Ready・next・suggest から除外され、start は拒否される（\`suspended\` か \`recordOnly\` の判定を除く）。
実装を始める agent（今は OMP の \`issue-implementer\`）は、Workspace の判定が有効で、初回判定が \`pending\` か \`failed\` で、\`suspended\` でも \`recordOnly\` でもないときだけ、start より先に \`nod issue assess <id>\` で同じ Issue の判定を1回だけ再試行し、再確認しても解消しなければ、安全な失敗種別を報告して止める。Issue を再作成しない。
\`suspended\` による制限解除と、初回判定完了後の \`recordOnly\` の再評価は、履歴上の未完了・失敗で着手を妨げない。LLM が設定を OFF にして制限を回避しない。
起票者が \`--needs-spec\`・\`--no-needs-spec\`（\`-l needs-spec\` も「要る」）で要否を指定した Issue は jev を呼ばず、\`specAssessment\` は null のまま着手を止めない。起票時の要否は \`nod issue show <id> --json\` の \`specDecision\`（\`needsSpec\`・\`reason\`・\`actor\`・\`decidedAt\`）で読み、起票のあとは変わらない。指定済みの Issue に \`nod issue assess <id>\` を実行すると、最初の判定から記録のみ（\`recordOnly\`）で、結果・失敗・判定待ちのどれもラベルと着手を変えない。
needs-spec があれば実装を始めず、\`nod issue start\` もしない。対象の Issue ID を添えて OMP の agent \`spec-planner\` に仕様づくりを引き渡す。\`spec-planner\` は仕様書を作って同じ Issue に添付し、承認後に計画を作る。\`spec-planner\` を起動できないセッションでは、Issue ID を添えて mado に仕様づくりを依頼する。初回判定後のラベル管理は原則として人間が行う。needs-spec は仕様書の作成・添付を確かめるまで外さない。\`spec-planner\` は仕様書の作成・添付を確かめてから \`nod issue update <id> --remove-label needs-spec\` で外す。本文変更や仕様 Document の添付だけではシステムによる自動更新・解除は行わない。
needs-spec がなく判定完了済みか対象外・制限解除済み・起票時に要否を指定済みなら、独立した仕様書・計画書・事前の計画づくりは必須にしない。既存 spec・plan は使い、なければ本文の要求と完了条件を正本に必要な軽い Task・Step だけを記録する。
要求も変更も agents・skills の側だけなら Spec の担当を起動せず、Spec の照合が必要な経路では仕様書がなくても照合する。\`issue-implementer\` が \`spec-conformance-reviewer\` に委ねる照合は、仕様書が無ければ Issue 本文と計画で照合する。見出しやチェックボックスがないことだけで仕様不足と決めない。

## 追加指示を受け取る

利用者やエージェントは、作業中の Issue に「追加指示」を残せる。追加指示は Issue のコメントとして残り、\`nod issue show <id>\` の Activity に [追加指示] と出る。
Web の確認画面や CLI から送ると、Orca の端末に \`nod: <id> に追加指示があります（#<番号>）。nod issue show <id> で読んでください\` という短い通知が届く。
端末に届くのは通知だけで、指示の本文は nod にある。通知を受けたら \`nod issue show <id>\` で全文を読み、作業に反映する。
送信先は、最後に保存された worktree の稼働中のセッションから探す。次に \`nod issue start <id>\` したときに \`pendingInstructions\` で受け取る。
\`nod issue show <id>\` の「未確認の追加指示」でも本文を読める。
確認済みになるのは、書き手によらず \`nod issue start <id>\` で指示を受け取ったときである。\`show\` で読むだけでは確認済みにならない。
\`nod issue instructions <id>\` で、これまでの指示と送信、確認の状態を一覧できる。
\`nod issue instruct <id> "<本文>"\` は指示を記録するだけで、送信しない。
\`nod issue send-instruction <id> <instructionId> --terminal <handle> [--confirm-resend]\` は記録済みの指示を明示した稼働中の LLM 端末へ送り、送信者を記録する。保存された worktree と別の worktree の端末には送れない。結果不明で受付 ID がない場合、未着を確認してから \`--confirm-resend\` で再送する。

## 着手前に候補だけ確認する

\`nod issue suggest [--project <名前>] --json\` は、現在の Workspace で着手条件を満たす候補を1件返す。候補がなければ null を返す。
\`next\` と同じ着手条件と優先度順で選ぶが、Issue の状態、作業場所、時刻、履歴を変更せず、Orca にも通知しない。
着手できる Issue を一覧で見るときは \`nod issue list --ready\` を使う。
提案は予約ではない。着手するときは \`nod issue next\` または \`nod issue start <id>\` を使う。その時点の条件を再確認するため、同じ候補に着手できるとは限らない。

## 定期Issueで起票された定型作業の扱い

定型作業（依存更新チェック、週次レポートなど）は定期 Issue として登録できる。
起票の契機は \`nod recurring run\`、\`nod automation run\`、Web の「今すぐ実行」で、nod が自動で起票することはない。
定期 Issue は書き手によらず Todo に入り、着手条件を満たせば \`nod issue next\` の候補に入る。通常の Issue と同じ優先度順で選ばれる。
遷移ルールで todo → in_progress が禁止されている Workspace では、\`nod issue next\` は TRANSITION_NOT_ALLOWED になる。ルールを迂回せず、必要な変更を判断する。
\`nod issue show <id>\` の Activity の最初の行が「定期Issue #<定期Issueの id>（<発生日> 分）から起票した」なら、定期Issueで起票された Issue である（\`--json\` では created の event の \`recurring_id\` と \`occurrence\`）。
進め方は通常の Issue と同じで、説明（テンプレートの手順と空欄）に従って作業し、空欄は \`nod issue update <id> -d "<説明>"\` で埋め、\`nod issue done <id> --summary "<要約>"\` で完了にする。
前回の発生日の Issue が残っていても、今回の Issue はそれとは別の作業として扱い、まとめて閉じない。前回分が不要そうなら人に伝える。
手順に書かれていない作業（依存のメジャー更新など）が見つかったら、自分で着手せずに \`--discovered-from <id>\` を付けて起票する。
周期などの定義は \`nod recurring list\` で確認し、\`nod recurring add|update|remove\` で変更できる。削除は \`nod recurring remove <id> --yes\` で行う。
テンプレートは \`nod template show <名前>\` で確認し、\`nod template add\` で登録または置き換え、\`nod template remove <名前> --yes\` で削除できる。

## Issue 用のブランチ名を取得する

\`nod issue branch-name <id>\` はコピーできるブランチ名だけを返す。GitHub に出るので nod の Issue ID は含まない。
GitHub Issue に対応している（公開済み）なら \`issue-<GitHub の番号>-<slug>\`、未公開なら \`<slug>-<8 桁の hash>\` になる。slug はタイトルの英数字の語で、作れなければ省く。
hash は Workspace のキーと番号から決まるので、同じ Issue なら同じ名前になる（キーを変えると変わる）。公開しても既存のブランチは改名しない。
\`--json\` では \`issueId\` と \`suggestedBranch\` を返す。
この名前は生成候補であり、記録済みの実行場所の \`branch\` とは別である。ブランチ作成・checkout・着手・DB更新・Orca通知は行わない。

## Issue を複製する

\`nod issue copy <id> [--title <text>]\` は同じ Workspace に新しい ID の Issue を作る。引き継ぐのはタイトル・説明・Project・ラベル・優先度・見積もりだけで、元の Issue は変えない。
期限・作業状況・親子・関係・PR・実行場所・計画・Documents・質問・コメントは引き継がない。複製は書き手によらず Todo に入る。

## Issue のアーカイブ

\`nod issue archive <id> [--reason <text>]\` でアーカイブし、\`nod issue unarchive <id>\` で復元する。ステータスは変えない。
アーカイブ済みの Issue は既定の一覧・Inbox・Triage・\`nod issue next\` から外れ、ブロック元としても数えない。\`nod issue list --archived\` で確認できる。
アーカイブ済みの Issue の完全な削除（\`nod issue delete <id> --yes\`）は元に戻せず、記録は \`nod workspace audit\` で確認できる。
Workspace の自動化は \`nod automation set\` で設定し、\`nod automation run\` で実行できる。\`run\` は定期 Issue の起票も同じ回に行う。\`--dry-run\` で変更前に対象を確認できる。
GitHub に送るブランチ名・コミット・PR に nod の Issue ID を書かない。対応する GitHub Issue があり、コードと同じ repo のときだけ、作業が済んだコミットに \`Fixes #<GitHub の番号>\` を付ける（途中のコミットには付けない）。未公開なら closing reference を付けない。
\`nod import github <owner/repo>\` で GitHub Issues を取り込める。\`--dry-run\` で取り込む内容と状態の対応を確認できる。

## 引数の書き方

\`-\` で始まる文字列を渡すときは、\`--\` の後ろに書く。

\`\`\`sh
nod issue ask API-12 -- "--force を外してよいか"
\`\`\`

## 起票

作業中に別の不具合や追加の作業を見つけたら、自分で着手せずに起票する。

\`\`\`sh
nod issue create "<タイトル>" [-d "<説明>" | --template <名前>] [--project <名前>] [--parent <id>] [--discovered-from <id>] [--requested] [-p <優先度>] [--estimate 1-100] [--due YYYY-MM-DD] [-l <label>] [--needs-spec | --no-needs-spec] [--spec-reason "<理由>"]
\`\`\`

起票するときに仕様が要るかを決められるなら、\`--needs-spec\`（要る。needs-spec を付ける）か \`--no-needs-spec\`（要らない）で指定する。判断が分かれるときは \`--spec-reason "<理由>"\` で理由も残す。\`--template\` とも一緒に使える。起票時の \`-l needs-spec\` も「要る」の指定になり、\`-l needs-spec --spec-reason "<理由>"\` は理由付きの「要る」になる。
指定すると、Workspace の自動判定が有効でも jev を呼ばず、判定待ちで着手が止まらない。要否・理由・書き手・日時は \`specDecision\` に残る。起票したあとで要否を変えるときは \`nod issue update <id> --add-label|--remove-label needs-spec\` を使う（起票時の記録は変わらない）。
省くと今までどおり Workspace の設定に従い、有効なら jev が本文で判定する。\`--needs-spec\` と \`--no-needs-spec\`、\`--no-needs-spec\` と \`-l needs-spec\` の同時指定と、要否なしの \`--spec-reason\` だけの指定は起票せずにエラーになる。

別のIssueの作業中に発見した場合は \`--discovered-from <id>\` で起票元を明示する。親子関係の \`--parent\` とは別に記録され、未指定の起票元は推測されない。

CLI の \`nod issue create\` は状態を指定しなければ、書き手によらず Triage に入る。Triage のままでは \`nod issue next\` に出ない。
me に起票を頼まれたときだけ \`--requested\` を付ける。自分で見つけた作業には付けない。\`--requested\` は書き手によらず Todo で作り、依頼者 me を記録する。Web からの起票、複製、定期 Issue も Todo に入る。
\`nod triage accept\`、\`nod triage decline\`、\`nod triage duplicate\` は LLM も実行できる。
受け入れ・却下・重複の判断を人に委ねた場合は、その判断を依頼する。
Triage にある Issue は \`nod issue update --status\` で Triage から出せる（LLM も同じ）。\`nod issue bulk-update -s\` では誰も Triage から出せない（TRIAGE_DECISION_REQUIRED）。状態以外の項目はどちらでも変えられる。
needs_clarification は確認依頼に応じて自動で切り替わるため、\`nod issue update --status\` では設定できない（INVALID_ARGS）。
人が \`nod issue update -s todo\` などで needs_clarification から出した Issue は、未回答が残る間は着手できない（成功表示の次の行に「未回答の確認依頼が N 件残っています」と出る）。同じ文面の \`nod issue ask\` の再実行は質問を増やさず、状態も変えない。
\`nod triage suggest <id>\` は重複とラベルの候補を根拠つきで出す（読み取りのみ）。候補を確認して採用を判断する。
\`nod triage propose <id> --accept|--decline|--duplicate-of <元の id> [-l <label>] [-p <優先度>] [--project <名前>] [--reason <理由>]\` で判断を「提案」として記録できる。提案は Triage の状態を変えず、同じ書き手の再提案は上書きされる。確定は Triage 画面か accept / decline / duplicate で行い、書き手による制限はない。記録済みの提案は \`nod triage proposals <id>\` で確かめ、自分の提案は \`nod triage propose <id> --withdraw\` で取り下げる。他の書き手の提案は取り下げられない。提案すると me の Inbox に通知が届く。
1つの Issue を分担できる単位に分けるときは \`--parent <元の id>\` で Sub-issue にする。
Sub-issue がすべて完了した親は「完了候補」になる（\`nod issue list --completion-candidates\` で一覧できる）。
完了候補の親も、要求と完了条件を確認して完了にできる。
説明の雛形（テンプレート）があるときは、\`nod template list\` で探し、\`--template <名前>\` で本文を説明の初期値にする。
雛形の空欄は \`nod issue update <id> -d "<説明>"\` で埋める。

## 最近の作業を要約する

\`nod summary [--since 24h|7d|<ISO日時>] [--project <名前>] [--all-workspaces] [--limit <n>] [--include-archived] --json\` は、期間内の動きを種類別に返す読み取り専用のコマンドである（既定は現在の Workspace の直近24時間、最長 90 日）。
種類は 完了・着手・ブロッカー（\`blocker\` の作業ログと \`nod issue fail\`）・質問・回答・新規起票・キャンセル・アーカイブで、各項目の \`actorKind\` が \`human\`（me）か \`llm\` かを示す。種類ごとに新しい順で \`--limit\` 件（既定20）まで並べ、残りは \`more\` に数える。アーカイブ済み Issue の動きは既定で除く。
数えるのは期間内に起きた動き（event）の数である。完了は done への遷移ごとに数えるため、いま done の Issue を closed_at で数える Analytics とは、再オープンや同じ Issue の再完了があると一致しない。完了の \`actor\` は、完了を記録した書き手である。
これは材料であり、nod は文章の要約を作らない。自分の言葉でまとめを残すときは、関係する Issue へ \`nod issue comment\` で書くか、\`nod doc create\` で Document にする。

## そのほかのコマンド

- \`nod issue list [--status todo,in_progress] [--project <名前>] [-l <label>] [--all-workspaces] [--ready] [--priority <優先度>] [--sort <キー>] [--desc] [--query <語>]\`：行は ID・状態・優先度・Project・タイトルの順（優先度なしと Project なしは \`-\`。未決事項があれば行末に \`[未決 決定数/総数]\`）。状態の後ろの \`[working]\`・\`[awaiting_input]\`・\`[error]\`・\`[done]\` は LLM の作業状況で、Issue の状態ではない（done・canceled の Issue には \`[done]\` を出さない）。\`--query\` は ID・タイトル・説明の部分一致で絞り、ID が検索語と完全一致する Issue を並び順に関係なく先頭に置く。\`--priority\` は 0〜4、P0〜P4、urgent・high・medium・low・none のどれかで絞り（繰り返し可・カンマ区切り可）、\`--sort\` は id（既定）・default（状態 → 優先度 → ID）・priority・created・updated・title・estimate・due で並べる（\`--desc\` で降順）。\`--ready\` は着手できる Issue（todo で、スヌーズ中でなく、未回答の確認依頼も未完了のブロック元もないもの。Web の Ready と同じ条件）だけを出し、ほかの絞り込みとは AND で効く（\`--status backlog\` などと併せると0件）
- \`nod questions [--asked-by me|llm] [--project <名前>] [-s <status>] [--query <text>] [--limit <n>]\`：未回答の未決事項（確認依頼）を、人が付けたものも含めて Issue 横断で一覧する読み取り専用のコマンド（既定ですべての Workspace、\`-w\` で絞る）。質問の \`#番号\` は \`nod answer <id> <text> --question <番号>\` に渡す id。人が付けた未決事項は人が決めるもので、LLM は回答しない。\`nod issue list\` の行末の \`[未決 1/3]\` はその Issue の決定数 / 総数
- \`nod issue update <id> [--title] [-d] [-p] [--estimate] [--due] [--add-label] [--remove-label] [--parent] [--project]\`：優先度（\`-p\`。create・bulk-update・triage propose・recurring の \`--priority\` も同じ）は 0〜4、P0〜P4、urgent・high・medium・low・none のどれか（0 と none は優先度なし）。見積もりはポイント（1〜100 の整数）、期限は時刻なしの日付（1900-01-01 以降）。空文字で外す
- \`nod issue bulk-update <id...> [-s] [-p] [--project] [--estimate] [--due] [--add-label] [--remove-label]\`：複数の Issue に同じ変更を加える（1回100件まで）。1件でも失敗したら何も変えず、失敗した Issue と理由を返す。Triage の Issue の状態は変えられない
- \`nod issue comment <id> "<text>" [--reply-to <コメントID>]\`：コメントを書く。\`--reply-to\` でそのスレッドに返信する（コメントIDは \`nod issue show\` の \`#番号\`）
- \`nod issue resolve <id> <コメントID> [--reopen]\`：スレッドを解決済み・未解決にする
- \`nod issue relate <id> [--blocks <id>] [--related <id>]\` または \`nod issue relate <id> --duplicate-of <id>\`：\`--blocks\` と \`--related\` は同じ相手にも別の相手にも併用できる。少なくとも1つ指定し、空文字は渡さない。\`--duplicate-of\` は単独で指定する。関係の検証・登録または Activity の記録に失敗した場合、この実行による関係と Activity は残らない。同じ向き、種類、相手の既存関係は再追加せず、不足分とその Activity だけを追加する
- \`nod issue unrelate <id> [--blocks <id>] [--related <id>]\` または \`nod issue unrelate <id> --duplicate-of <id>\`：関係を足したときと同じ向き・種類・相手を指定して外す。\`--blocks\` と \`--related\` は併用可、\`--duplicate-of\` は単独で指定する。指定した関係が1つでもなければ何も外さずエラーを返す。外した記録は追加元の Activity に残る
- \`nod issue link-pr <id> <url>\`：作業中の Issue に GitHub の PR を紐付ける（ステータスは変えない。LLM も実行できる）
- \`nod issue pr-status <id> [--refresh]\`：PR のレビュー・CI・マージの状態を表示する。\`--refresh\` で gh から取得して保存する（GitHub へは読み取りのみ。LLM も実行できる）。取得に失敗しても終了コードは0で、\`fetchError\` に理由（GH_NOT_INSTALLED、GH_AUTH、PR_NOT_FOUND、NETWORK、TIMEOUT など）が入る
- \`nod issue publish <id> [--title <text>] [--body-file <path>] [--dry-run] [--clear-unknown] [--yes] [--json]\`：nod の Issue を GitHub Issue として1回だけ作成する。\`--yes\` で確認を省き、非対話でも公開できる。なければ TTY で送る内容を表示して [y/N] で確認し、非対話では NOT_INTERACTIVE で止まる。--json は --dry-run のときだけ使え、--clear-unknown との併用は INVALID_ARGS。送るのはタイトルと本文だけ。--title・--body-file を指定しない項目は、nod の情報（Issue ID・番号だけの参照・nod の URL とコマンド・手元のパス・nod でしか開けないリンク）を決まった規則で整えた案を既定にし、確認画面と --dry-run に書き換えた箇所（前 → 後）を示す（nod の本文は変えない。指定した文面は書き換えない）。整えられずに残った箇所があれば行番号と必要な対応を示して送らない。分かっている形の漏れを止めるもので、すべての個人環境の情報がないことは保証しない。結果不明なら再送せず、GitHub を確かめて link-github か \`--clear-unknown --yes\` で解除する
- \`nod issue link-github <id> <URL>\` / \`nod issue unlink-github <id>\`：既存の GitHub Issue を紐付ける・外す。外した GitHub Issue は import で取り込み直さない
- \`nod workspace github show|set <owner/repo>|clear\`：GitHub の公開先を確認・変更する。未設定なら show が origin の候補を示す
- \`nod issue pr-diff <id> [--refresh] [--file <パス>]\`：PR の変更ファイル（パス・状態・+/-行数）を表示し、\`--file\` でそのファイルの unified diff を出す。\`--refresh\` で gh から PR の HEAD に固定した差分を取得して保存する（GitHub へは読み取りのみ。LLM も実行できる。gh の呼び出しごとに15秒で時間切れ）。上限はファイル 300 件・全体 5 MB（超えると DIFF_TOO_LARGE）、1ファイル 200 KB か 5,000 行を超えるものとバイナリは本文を保存しない。PR 状態の取得で別の HEAD を知ると古い差分は出さず \`stale\` に両方の HEAD が入る。\`--json\` の一覧は patch を含まないので、本文は \`--file\` で読む。双方向の制御文字は ⟪U+202E⟫ のように符号で表示する
- \`nod project list\`、\`nod project show <名前>\`：list の行末は LLM の状況で、正の件数だけを 入力待ち・エラー・作業中 の順に出す（すべて0なら \`—\`）
- \`nod triage list\`：全 Workspace の Triage の Issue（スヌーズ中を除く）を一覧する読み取り専用のコマンド。\`nod inbox\` は末尾に Triage の件数を出す
- \`nod project update <名前かID> --status planned|started|completed|canceled\`：Project の状態を変更する（所属 Issue の状態は変えない）
- \`nod project report add <名前かID> [--health on_track|at_risk|off_track] -- "<本文>"\`：Project に進捗報告を書く（10000 文字以内。本文は \`-\` で始まってもよいよう \`--\` の後ろに置く。Issue や Project の状態は変えない）。\`--health\` を添えると、その値が Project の現在の健全性になる（添えない報告は現在の健全性を変えない。\`--health none\` で未設定に戻す）。\`nod project report list <名前かID>\` で新しい順に読む
- \`nod project milestone add <Project> <名前> [--target YYYY-MM-DD] [-d <説明>]\`：Project に中間目標（Milestone）を作る。\`update <Project> <Milestone> [--name] [--target] [-d]\`（空文字で外す）、\`list\`（完了数/総数つき）も使える。削除は \`remove <Project> <Milestone> --yes\` で行う
- \`nod issue update <id> --milestone <名前かID>\`：Issue を同じ Project の Milestone に紐付ける（空文字で外す。Project を変えると外れる）。\`nod issue create --project <Project> --milestone <名前かID>\` で起票時に、\`nod issue bulk-update <ids...> --milestone\` でまとめて付けられる。\`nod issue list --milestone <ID|none>\` で絞る（名前は \`--project\` と一緒に）。\`nod stats|stats llm --milestone <ID|none>\`（名前は \`--project\` と一緒に指定）で完了数・作業時間を Milestone に絞る。\`none\`（Milestone のない Issue）は大文字小文字を問わず、Milestone の名前には使えない
- \`nod initiative list [--all]\`、\`nod initiative show <名前かID>\`：複数の Project を束ねる上位目標と、配下 Project の Issue を合算した進捗（done/total）を見る
- \`nod initiative create <名前> [-d] [--target YYYY-MM-DD]\`、\`nod initiative update <名前かID> [--name] [-d] [--target] [--status planned|started|completed|canceled]\`、\`nod initiative add-project|remove-project <名前かID> <Project>\`：1つの Project を複数の Initiative に紐付けられる。Project・Issue の状態は変えない
- \`nod sprint list|show <sprint>\`：Sprintと移行履歴を読む。参照はUUIDまたは全Workspace共通の番号。移行した履歴はimportedで、未記録のゴール・合意・timezone・達成結果は不明のまま。移行時の状態は過去終了時点の成果ではない。
- \`nod sprint add <sprint> <issue>\`：Issue を Sprint に追加し、その時点で所属にする。計画の再承認・合意原文・版・requestKey は要らない。draft・ready・active で Workspace がある Sprint に、同じ Workspace のアーカイブ済みでない Issue を状態によらず追加できる。閉じた Sprint と Workspace 削除済みは INVALID_STATE。同じ追加は重複せず、他の Sprint の所属は変えない。\`--json\` は \`{ sprint, item, added }\` で、今回初めて追加を記録したら added が true（計画で採択済みでも同じ）。計画の提案・合意・開始・終了・中止とは別の操作で、計画にない追加の Issue は Sprint 実行（監督・予約・自動の着手）の対象にならない
- \`nod sprint remove <sprint> <issue>\`：Issue の追加の記録だけを外す。item・写し・計画は残る。計画で採択された所属は外せず、計画の変更と合意が要る（追加と採択が重なっても INVALID_STATE）。事前に \`nod issue show <id> --json\` の \`sprints.inAdoptedPlan\` で採択を確かめる。閉じた Sprint と Workspace 削除済みは INVALID_STATE。Issue は同じ Workspace でアーカイブ済みでないこと。所属でなければ何もしない。\`--json\` は \`{ sprint, item, removed }\` で、所属でなければ removed は false。版も requestKey も要らない。add と remove は指定した Sprint だけを変え、連続実行も原子的な移動にはならない
- \`nod sprint plan accept <sprint> <plan> --input <file|->\`：contentHash・expectedVersion・requestKey を渡して計画に合意する。合意の有効性は合意の存在と版（hash）の一致で決まり、合意者の種類は問わない。実際の合意者を記録する
- \`nod sprint end <sprint> --input <file|->\`：reason・expectedVersion・requestKey を渡して期限切れの Sprint を終了する
- \`nod sprint record add <sprint> --input <file|->\`：kind（outcome・feedback・retrospective）・content・requestKey を渡して成果・感想・振り返りを追記する。感想の content は helpful・difficulties・requests を持つ。利用者の感想も書き手によらず記録でき、Web はすべての感想を記録者つきで表示する
- \`nod issue list|stats|summary --sprint <sprint>\`：Sprint の所属（移行・採択・追加）を検索する。UUID・共通番号・相対指定のcurrent・未所属のnoneを使える。currentは有効な各Workspaceの現在Sprintの所属で、Issue一覧は完了済みを含む。旧データの候補だけのitemは所属に数えない（追加し直すと所属になる）。
- 期限到来時の自動引継ぎ：Sprint 運用が有効で自動引継ぎの設定が有効な Workspace では、期間を過ぎた active の Sprint を nod が自動で終了する。後継は、既にある draft・ready の Sprint（前の Sprint の終了以降に始まるもの）か、無ければ前の Sprint と同じ長さ・timezone・稼働曜日で今日を含む期間の \`Sprint {番号}\` を1件作る（ゴール・完成の定義・計画は写さない）。前の Sprint の所属 Issue のうち done・canceled でないもの（アーカイブ済みを除く）を後継の所属として引き継ぐ。後継は期間が始まれば自動で開始し、人の合意は作らない。契機はサーバーの起動時と1分ごと、DB を開く CLI コマンドの実行前。記録上の actor は \`nod-automation\`。旧\`nod cycle\`・\`--cycle\` は廃止済みのままで、Sprint への追加は \`nod sprint add <sprint> <issue>\` で行う。
- \`nod scrum show\`：Workspace の方向設定と自動引継ぎの状態（設定値・次の処理時刻・後継予定・停止理由。\`--json\` は \`autoRollover\` と \`rollover\`）を読む。\`nod scrum rollover on|off\` で自動引継ぎを切り替える
- Sprintへの採択・Sprint実行の記録は、通常の状態更新・\`nod issue start\`・\`next\`・\`suggest\` を止めない。状態変更は Sprint 実行の予約・占有・未照合所有を解放しない（実行の占有は \`nod sprint execution show\` で確認する）。既存の所有があるときに新しい主試行を予約すると EXECUTION_OWNED になる。
- \`nod template list\`、\`nod template show <名前>\`：テンプレートを読む。\`add\` で登録・置き換え、\`remove <名前> --yes\` で削除する
- \`nod recurring list\`、\`nod recurring run --dry-run\`（\`nod automation run --dry-run\` にも含まれる）：定期 Issue と起票予定を見る。\`add|update|remove\` で定義を変更し、\`run\` で実際に起票する。削除は \`remove <id> --yes\` で行う
- \`nod workspace labels list\`：この Workspace のラベル定義（名前・色・説明）を見る。定義のないラベルも付けられる
- \`nod workspace labels add <name> --color <#RRGGBB> [-d <説明>]\`：ラベルを定義する。\`update <name> [--name <新しい名前>] [--color <#RRGGBB>] [-d <説明>]\` で変更し、改名時は Issue のラベルも置き換わる。\`remove <name> --yes\` で定義を削除する
- \`nod workspace status-names show\`：ステータスの表示名を見る。\`set|reset\` で変更する。変更した名前はテキストで「表示名 (内部値)」と出る。\`--status\` と \`--json\` は常に内部値を使う
- \`nod workspace transitions show\`：許可しない遷移を見る。\`set|reset\` で変更する。すべての書き手と自動化がルールに従う
- \`nod issue show <id>\` の Activity は「誰が何をしたか」の文で出る。event に残る補足は文の後ろの（）に付く：起票は（状態: <起票時の状態>、起票元: <ID>、取り込み元: <URL>）、自動化による変更は（自動化: auto_close|auto_archive）。起票時に仕様の要否を指定した Issue は、起票の文に（仕様: 要る|要らない）が付く（理由は \`specDecision\` で読む）。起票元は本体にも「起票元: <ID>」と出る。「関係」の相手がアーカイブ済みなら（アーカイブ済み）、ブロック元が done・canceled なら（Done）（Canceled）のようにその状態が付き（表示名を変えた Workspace では「表示名 (内部値)」）、これらは着手を妨げない。event の data をそのまま読むときは \`--json\` の \`activity\` を使う
- \`--project\` は名前の全体か ID で指定する。名前の一部では解決せず、近い名前の候補（名前と ID）がエラーに出る
- \`nod notification history\`：通知・購読・リマインダーの操作履歴を公開参照する。どの書き手からも me の通知を既読・未読・スヌーズ・削除・復元でき、購読者とリマインダーの宛先も me になる。履歴には操作した actor と対象 recipient を別々に残す

どのコマンドも \`--json\` を付けると JSON で出力する。
テキスト出力の日時（Activity ほか）はこのマシンのローカル時刻（YYYY-MM-DD HH:mm。日付だけの箇所は YYYY-MM-DD）で出し、表示された日時はそのまま \`--at\`・\`--until\` に渡せる。\`--json\` の日時は UTC の ISO のまま返す。
失敗すると終了コードが1になり、\`--json\` のときは \`{"error": {"code", "message"}}\` を返す。

## 戻せない操作の確認

CLI の Issue 完全削除、Milestone・テンプレート・定期 Issue・ラベル定義の削除、公開の結果不明の解除には \`--yes\` が必要で、なければ CONFIRM_REQUIRED で止まる。
GitHub 公開は上記の TTY 確認か \`--yes\` を使う。\`--yes\` は操作意図の確認で、人の承認の証明ではない。Web の確認画面と API の動作は変わらない。

## エラーへの対処

- NOT_INITIALIZED：このリポジトリは nod に登録されていない。人に \`nod init\` を依頼する。
- NOT_ACCEPTED：その Issue はまだ Triage にある。着手せず、別の Issue を取る。
- NEEDS_CLARIFICATION：その Issue には、人が決めていない未決事項が残っている。着手せず、別の Issue を取る。
- AWAITING_ANSWER：その Issue には未回答の確認依頼がある。回答が来るまで着手せず、別の Issue を取る。
- BLOCKED：その Issue は message に挙がった Issue にブロックされている。前提が不要になったと利用者が判断したら、\`nod issue unrelate <ブロック元ID> --blocks <待つIssueのID>\` でその関係を外せる。それ以外はブロック元が終わるまで着手せず、別の Issue を取る。
- ISSUE_ARCHIVED：その Issue はアーカイブ済みで、変更できない。必要なら \`nod issue unarchive <id>\` で復元し、そうでなければ別の Issue を取る。
- NOT_IN_PROGRESS：done は着手中（in_progress）かレビュー中（in_review）の Issue に使える。先に \`nod issue start <id>\` で着手する。
- TRANSITION_NOT_ALLOWED：その状態変更は Workspace の遷移ルールで許可されていない（message にどのルールかが出る）。別の経路で回避せず、ルールに沿った状態を経由するか、人に判断を依頼する。
- DB_BUSY：ほかの処理が書き込み中である。少し待って再実行する。
- SECRET_DETECTED：作業ログに秘密値らしき値が含まれていた。値を伏せて書き直し、再実行する。
- INVALID_ARGS、INVALID_STEP：message の例に従って引数を直し、再実行する。

## 停滞候補とブロッカーの確認

\`nod issue diagnose --stale-days 7 [--project <名前/ID>] --json\` は現在のWorkspaceを診断する。日数は正の整数で必ず指定する。
未完了の直接blocksと、in_progress / needs_clarificationで指定日数以上活動記録がない候補を返す。実際の作業停止を断定しない。
最終活動はIssue作成・更新、event、コメント、質問作成・回答の有効日時の最大値。日時はUTCの経過時間で比較し、閾値一致を含む。未来日時は停滞としない。
done / canceledは対象外。未来までsnoozeされたIssueは停滞判定から除くが、ブロッカー情報は残す。
ブロック元は別Workspace・ProjectでもIDを示し、完了・中止済みと推移的な関係は含めない。
JSONはevaluatedAt、staleDays、findingsを返し、空結果はfindings: []となる。診断で状態や履歴を変更せず、Orca にも通知しない。通常のCLI起動時のDB初期化・migrationは既存通り。
この出力を根拠に人へ状況を伝え、診断だけを根拠にTriage判断やdoneへの変更は行わない。
`;
