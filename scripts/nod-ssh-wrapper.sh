#!/bin/bash
# Studio から Air の nod を SSH で呼ぶラッパー。nod の DB と Web UI は Air にある。
# - Workspace はリポジトリ本体のパスで判定する（Studio と Air で同じパスに置く前提）。Air ではその本体へ cd する
# - 実行元の worktree とブランチは NOD_WORKTREE・NOD_BRANCH で渡す（Air の checkout と混ぜない）
# - Air の Orca を操作しないよう NOD_ORCA=0 にする
# - ファイルは転送しない。ファイル入力に手元のパスが指定されたら、Air の同じパスの別ファイルを読ませないよう実行せずに止める。
#   通すのは、Air の nod doc create が返す Documents ディレクトリの絶対パスと、標準入力を受ける入力の - だけ。
#   標準入力は SSH でそのまま Air の nod に渡るので、手元のファイルは標準入力で渡す
#   （添付なら nod issue attach add <Issue の ID> --file - --name=<ファイル名> < <手元のファイル>）
# - issue attach add の --file - は、標準入力が端末なら（リダイレクトの付け忘れ）入力を待たせないよう実行せずに止める
# - タイトルや本文などファイル入力でない値は、手元のファイル名と一致しても書き換えも拒否もしない
# 稼働中のラッパーとして使うときは ~/.local/bin/nod に置く（Air の nod は ~/.local/bin/nod）
set -euo pipefail
# Bash 3.2 が SJIS 等で UTF-8 のソースや値を扱うと、引用符や \ を多バイト文字の一部として解釈することがある。
# 引数の検査とエラーの生成はバイト単位で行い、SSH で実行する経路では呼び出し元のロケールを戻す。
saved_lc_all=${LC_ALL-}
had_lc_all=${LC_ALL+x}
SJIS=0
case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in *.[sS][jJ][iI][sS]) SJIS=1 ;; esac
LC_ALL=C
AIR=air
DOCS_DIR=$HOME/.local/share/nod/documents
# Workspace のキー（英大文字と数字の2〜6文字。nod は大文字にそろえて引く）。ロケールに左右されないよう文字を列挙する
KEY_RE='^[0-9ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz]{2,6}$'

# nod と同じく、-- より前に --json があればエラーを JSON で標準出力に出す
JSON=0
for a in "$@"; do
  if [[ $a == -- ]]; then break; fi
  if [[ $a == --json ]]; then JSON=1; fi
done

# 値の \ と $2 の文字の前に \ を付け、制御文字（0x01〜0x1f と 0x7f）は文字コードを printf の書式 $3 で書いたものにして ESC に入れる。
# $4 が 1 なら非 ASCII バイトも書式 $3 で書く。同じ書式で書いたバイトがあれば ESC_CODED を 1 にする。
# 置換（${s//…}）は bash の版で \ の扱いが違うので、1バイトずつ見る
escape_chars() {
  local s=$1 ascii=${4:-0} c code i=0
  ESC=""
  ESC_CODED=0
  while ((i < ${#s})); do
    c=${s:i:1}
    printf -v code %d "'$c"
    if [[ $c == \\ || $c == "$2" ]]; then
      ESC+="\\$c"
    elif ((code > 0 && code < 32 || code == 127 || ascii && (code & 128))); then
      printf -v c "$3" "$((code & 255))"
      ESC+=$c
      ESC_CODED=1
    else
      ESC+=$c
    fi
    i=$((i + 1))
  done
}

# JSON の文字列の中身を ESC に入れる。制御文字も落とさずに \uXXXX で書く
json_escape() {
  escape_chars "$1" '"' '\\u%04x'
}

# fail <コード> <文言>
fail() {
  if ((JSON)); then
    json_escape "$2"
    printf '{\n  "error": {\n    "code": "%s",\n    "message": "%s"\n  }\n}\n' "$1" "$ESC"
  else
    printf 'エラー（%s）: %s\n' "$1" "$2" >&2
  fi
  exit 1
}

# Air の nod doc create が作った Document の絶対パスか。.. で Documents ディレクトリの外へ出るものは含めない
is_air_document() {
  local rest=${1#"$DOCS_DIR"/}
  if [[ $1 != "$DOCS_DIR"/* || -z $rest || /$rest/ == */../* ]]; then return 1; fi
  return 0
}

# -w と workspace remove の値。キーと絶対パスは Studio と Air で同じものを指す。空は nod が指定なしとして扱う
is_workspace_ref() {
  if [[ -z $1 || $1 == /* || $1 =~ $KEY_RE ]]; then return 0; fi
  return 1
}

# 値を bash の1語にして SQ に入れる。制御文字を含まなければ単引用符で囲む（' は '\'' にする）。置換の前後は変数で渡して二重引用符の中で展開する。
# 置換に引用符を直に書くと bash 3.2 と 4 以降で引用の扱いが違い、引用しない置換は 5.2 で \ と & が特別な意味を持つため。
# 制御文字は $'…' で囲んで \xHH で書く。SJIS の bash に貼る場合は ASCII のソースで同じバイト列を作れるよう非 ASCII も変換する
sq_word() {
  local q="'" e="'\\''"
  escape_chars "$1" "'" '\\x%02x' "$SJIS"
  if ((ESC_CODED)); then
    SQ="\$'$ESC'"
  else
    SQ="'${1//$q/$e}'"
  fi
}

# JSON は UTF-8 で返す。SJIS ロケールでも UTF-8 のパスはそのまま表示する。
# 実際の SJIS 入力は表示だけを変換し、読めないバイト列は落とさずシェル引用で示す。
# 末尾の改行がコマンド置換で消えないよう、変換には終端の . を付けてから外す
display_path() {
  DISPLAY_PATH=$1
  if ((JSON && SJIS)) && ! printf '%s' "$1" | iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1; then
    # CP932 は SJIS の文字を読めて、ASCII の \ や ~ を別の文字に変えない
    if DISPLAY_PATH=$(printf '%s.' "$1" | iconv -f CP932 -t UTF-8 2>/dev/null); then
      DISPLAY_PATH=${DISPLAY_PATH%.}
    else
      sq_word "$1"
      DISPLAY_PATH=$SQ
    fi
  fi
}

# 拒否するファイル入力ごとの代わりの方法。$3 はリダイレクトに使うパスの一語
alternative() {
  case "$LEAF|$1" in
    "issue doc add|<path>")
      ALT="nod doc create <名前>.md --body - --issue <Issue の ID> < $3 で内容を標準入力から渡して Air に作り、そのままリンクしてください" ;;
    "project doc add|<path>")
      ALT="nod doc create <名前>.md --body - --project <Project> < $3 で内容を標準入力から渡して Air に作り、そのままリンクしてください" ;;
    "issue doc remove|<path>" | "project doc remove|<path>")
      ALT="nod doc list で Document の id を確かめ、nod doc unlink <id> --issue <Issue の ID>（Project なら --project <Project>）で外してください" ;;
    "issue plan|--from")
      ALT="nod doc create plans/<名前>.md --body - < $3 で内容を標準入力から渡して Air に作り、表示された絶対パスを --from に指定してください（Task のタイトルだけなら --step を使えます）" ;;
    "issue attach add|--file")
      sq_word "${2##*/}"
      local name=$SQ
      sq_word "$2"
      ALT="nod issue attach add <Issue の ID> --file - --name=$name < $SQ"
      # SJIS ではリダイレクトの展開でもバイトが変わり得る。貼り付け先のシェル全体のロケールは変えない
      if ((SJIS)); then ALT="(LC_ALL=C; $ALT)"; fi
      ALT+=" で内容を標準入力から渡して添付してください（リンクなら --url で添付できます）" ;;
    "issue publish|--body-file" | "template add|--from")
      ALT="nod doc create <名前>.md --body - < $3 で内容を標準入力から渡して Air に作り、表示された絶対パスを $1 に指定してください（先頭に # 見出しが付きます）" ;;
    "workspace rules set|--from")
      ALT="--text \"\$(cat $3)\" で本文を渡してください" ;;
    *"|--input")
      ALT="--input - < $3 で内容を標準入力から渡してください" ;;
    "ui|--web-dir")
      ALT="--web-dir を省いて Air の既定の web を使うか、Air で直接 nod ui を実行してください" ;;
    *)
      ALT="そのファイルがあるマシンの nod で直接実行してください" ;;
  esac
}

reject_file() {
  display_path "$2"
  local word="'$2'"
  if [[ $DISPLAY_PATH != "$2" ]]; then
    sq_word "$2"
    word=$SQ
  fi
  alternative "$1" "$2" "$word"
  fail LOCAL_PATH_REJECTED "nod $LEAF の $1 に指定された '$DISPLAY_PATH' は手元のファイルとして使えません。このラッパーはファイルを Air へ転送しないため、Air では同じパスの別のファイルを読むか、見つからずに失敗します。代わりに: ${ALT}。Air の Documents（${DOCS_DIR}）にあるファイルは、その絶対パスで指定できます"
}

reject_workspace() {
  display_path "$2"
  fail LOCAL_PATH_REJECTED "${LEAF:+nod $LEAF の }$1 に指定された '$DISPLAY_PATH' は相対パスです。Air では別のディレクトリを基準に解決され、別の Workspace を指すおそれがあるため実行しませんでした。Workspace のキー（例: -w NOD。nod workspace list で確かめられます）か、Air 上の絶対パスを指定してください"
}

# ラッパーは SSH に端末を割り当てないので、Air の nod の標準入力は端末にならず、Air の nod では止まらない
reject_terminal() {
  fail INVALID_ARGS "標準入力が端末です。nod $LEAF の $1 - は添付する内容を標準入力から読むので、< <手元のファイル> のリダイレクトを付けて実行してください（例: nod issue attach add <Issue の ID> --file - --name <ファイル名> < <手元のファイル>）"
}

# 種類は f（ファイル）・i（ファイルか標準入力の -）・a（i と同じで、- なら標準入力が端末でないこと）・w（Workspace のキーかパス）。
# それ以外の値は見ない
check_value() {
  case $1 in
    f) if ! is_air_document "$3"; then reject_file "$2" "$3"; fi ;;
    i) if [[ $3 != - ]] && ! is_air_document "$3"; then reject_file "$2" "$3"; fi ;;
    a)
      if [[ $3 == - ]]; then
        if [[ -t 0 ]]; then reject_terminal "$2"; fi
      elif ! is_air_document "$3"; then
        reject_file "$2" "$3"
      fi
      ;;
    w) if ! is_workspace_ref "$3"; then reject_workspace "$2" "$3"; fi ;;
  esac
  return 0
}

# spec（「名前:種類」を空白で区切ったもの）から名前の種類を OPT_TYPE に入れる
opt_type() {
  local entry
  for entry in $1; do
    if [[ ${entry%:*} == "$2" ]]; then
      OPT_TYPE=${entry##*:}
      return 0
    fi
  done
  return 1
}

is_option_like() {
  if [[ ${#1} -gt 1 && $1 == -* ]]; then return 0; fi
  return 1
}

# nod の CLI（commander 12）の parseOptions と同じ規則で、1 階層ぶんの引数を分けて値を確かめる。
# 種類は r（値あり）・o（値は省略可）・b（値なし）と、値を確かめる f・i・a・w。
# 結果は P_OPS（位置引数）と P_UNK（この階層が知らないオプションとその後ろ。下の階層で読み直す）に入れる
parse_level() {
  local spec=$1 arg name dest=ops
  shift
  P_OPS=()
  P_UNK=()
  while (($#)); do
    arg=$1
    shift
    if [[ $arg == -- ]]; then
      if [[ $dest == unk ]]; then P_UNK+=(--); fi
      if (($#)); then
        if [[ $dest == unk ]]; then P_UNK+=("$@"); else P_OPS+=("$@"); fi
      fi
      return 0
    fi
    if is_option_like "$arg" && opt_type "$spec" "$arg"; then
      case $OPT_TYPE in
        b) ;;
        o) if (($#)) && ! is_option_like "$1"; then shift; fi ;;
        *)
          # 値がなければ nod が引数の誤りで止めるので、ここでは見ない
          if ((!$#)); then return 0; fi
          check_value "$OPT_TYPE" "$arg" "$1"
          shift
          ;;
      esac
      continue
    fi
    # -wNOD のように短いオプションに値や別のフラグが続くもの
    if [[ ${#arg} -gt 2 && $arg == -* && $arg != --* ]] && opt_type "$spec" "${arg:0:2}"; then
      case $OPT_TYPE in
        b) set -- "-${arg:2}" "$@" ;;
        o) ;;
        *) check_value "$OPT_TYPE" "${arg:0:2}" "${arg:2}" ;;
      esac
      continue
    fi
    # --from=plan.md のような等号の形
    if [[ $arg == --?*=* ]]; then
      name=${arg%%=*}
      if opt_type "$spec" "$name" && [[ $OPT_TYPE != b ]]; then
        check_value "$OPT_TYPE" "$name" "${arg#*=}"
        continue
      fi
    fi
    if is_option_like "$arg"; then dest=unk; fi
    if [[ $dest == unk ]]; then P_UNK+=("$arg"); else P_OPS+=("$arg"); fi
  done
}

# コマンドの階層ごとのオプションと位置引数（packages/cli/src/commands の定義と合わせる）。
# ファイル入力を持つコマンドとその親だけを載せ、ほかのコマンドの引数は見ない。
# NODE_POS は位置引数ごとの「種類:名前」。groups には --help 以外のオプションがない
describe_node() {
  NODE_LEAF=1
  NODE_OPTS="--cycle:o"
  NODE_POS=""
  case $1 in
    issue | "issue doc" | "issue attach" | project | "project doc" | scrum | sprint | "sprint session" | \
      "sprint execution" | "sprint plan" | "sprint record" | workspace | "workspace rules" | template)
      NODE_LEAF=0
      NODE_OPTS=""
      ;;
    "issue doc add" | "project doc add")
      NODE_OPTS="--title:r --kind:r --cycle:o"
      NODE_POS="r:<id> f:<path>"
      ;;
    "issue doc remove" | "project doc remove") NODE_POS="r:<id> f:<path>" ;;
    "issue plan") NODE_OPTS="--from:f --step:r --cycle:o" ;;
    "issue attach add") NODE_OPTS="--url:r --file:a --name:r --title:r --cycle:o" ;;
    "issue publish") NODE_OPTS="--title:r --body-file:f --dry-run:b --clear-unknown:b --yes:b --cycle:o" ;;
    "scrum configure" | "sprint create" | "sprint update" | "sprint plan propose" | "sprint plan accept" | \
      "sprint activate" | "sprint cancel" | "sprint end" | "sprint record add")
      NODE_OPTS="--input:i --cycle:o"
      ;;
    "sprint session begin" | "sprint session resume" | "sprint session observe" | "sprint execution receive" | \
      "sprint execution receive-observation" | "sprint execution confirm-start" | "sprint execution start" | \
      "sprint execution request" | "sprint execution reconcile" | "sprint execution recover")
      NODE_OPTS="--input:i --from:r --environment:r --cycle:o"
      ;;
    "workspace remove")
      NODE_OPTS="--yes:b --cycle:o"
      NODE_POS="w:<keyOrPath>"
      ;;
    "workspace rules set") NODE_OPTS="--text:r --from:f --cycle:o" ;;
    "template add") NODE_OPTS="--from:f --cycle:o" ;;
    ui) NODE_OPTS="--port:r --web-dir:f --no-open:b --cycle:o" ;;
    *) return 1 ;;
  esac
  return 0
}

# commander と同じく、親の階層で位置引数になったものは下の階層で読み直さず、知らないオプションの後ろだけを読み直す
LEAF=""
parse_level "-w:w --workspace:w --json:b -V:b --version:b" "$@"
ops=()
unk=()
if ((${#P_OPS[@]})); then ops=("${P_OPS[@]}"); fi
if ((${#P_UNK[@]})); then unk=("${P_UNK[@]}"); fi
node=""
while ((${#ops[@]})); do
  node="${node:+$node }${ops[0]}"
  if ((${#ops[@]} > 1)); then ops=("${ops[@]:1}"); else ops=(); fi
  if ! describe_node "$node"; then break; fi
  LEAF=$node
  if ((${#unk[@]})); then parse_level "$NODE_OPTS" "${unk[@]}"; else parse_level "$NODE_OPTS"; fi
  if ((${#P_OPS[@]})); then ops+=("${P_OPS[@]}"); fi
  unk=()
  if ((${#P_UNK[@]})); then unk=("${P_UNK[@]}"); fi
  if ((NODE_LEAF)); then
    i=0
    for entry in $NODE_POS; do
      if ((i < ${#ops[@]})); then check_value "${entry%%:*}" "${entry#*:}" "${ops[i]}"; fi
      i=$((i + 1))
    done
    break
  fi
done

restore_locale() {
  if [[ $had_lc_all ]]; then LC_ALL=$saved_lc_all; else unset LC_ALL; fi
}

ssh_word() {
  if ((SJIS)); then sq_word "$1"; else printf -v SQ %q "$1"; fi
}

if ((! SJIS)); then restore_locale; fi

repo_root="" wt_root="" branch=""
if wt_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  common=$(git rev-parse --path-format=absolute --git-common-dir)
  repo_root=$(dirname "$common")
  # detached HEAD では HEAD になる。nod はそれをブランチなしとして記録する
  branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)
fi
# git リポジトリの外で起動したときは、従来どおり Air のホームで実行する
target_dir=${repo_root:-$HOME}

actor=${NOD_ACTOR:-}
if [[ -z $actor ]]; then
  if [[ ${OMPCODE:-} == 1 ]]; then actor=omp
  elif [[ ${CLAUDECODE:-} == 1 ]]; then actor=claude-code
  elif [[ -n ${CODEX_THREAD_ID:-} ]]; then actor=codex
  fi
fi

ssh_word "$wt_root"
envs="NOD_ORCA=0 NOD_WORKTREE=$SQ"
ssh_word "$branch"
envs+=" NOD_BRANCH=$SQ"
if [[ -n $actor ]]; then
  ssh_word "$actor"
  envs+=" NOD_ACTOR=$SQ"
fi
ssh_word "$target_dir"
cmd="cd $SQ"
if ((SJIS)); then
  # Air のシェルでも、引用したバイト列の展開だけを C で行い、nod 自身には Air 側のロケールを渡す。
  cmd='if [ "${LC_ALL+x}" ]; then nod_lc=("LC_ALL=$LC_ALL"); else nod_lc=(-u LC_ALL); fi; LC_ALL=C; '"$cmd"' && exec env "${nod_lc[@]}" '"$envs"' ~/.local/bin/nod'
else
  cmd+=" && $envs exec ~/.local/bin/nod"
fi
for a in "$@"; do
  ssh_word "$a"
  cmd+=" $SQ"
done
if ((SJIS)); then restore_locale; fi
exec ssh -o BatchMode=yes "$AIR" "$cmd"
