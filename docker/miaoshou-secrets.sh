#!/usr/bin/env bash
# 仅在 Linux 服务端执行。密钥不经过命令行、环境变量或部署包。
set +x
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

mode=${1:-}
[[ $mode == --init || $mode == --fill ]] || fail '请指定 --init 或 --fill'
[[ ! -L secrets ]] || fail '密钥目录不能是符号链接'
mkdir -p -m 700 secrets
[[ -O secrets && -d secrets ]] || fail '请使用部署账号操作'
chmod 700 secrets
exec 9<secrets
flock -n 9 || fail '密钥文件正在使用，请稍后重试'

key=secrets/miaoshou_app_key
secret=secrets/miaoshou_app_secret
for file in "$key" "$secret"; do
    [[ ! -L $file ]] || fail '不接受密钥符号链接'
    if [[ ! -e $file ]]; then
        touch -- "$file"
    fi
    [[ -f $file && -O $file && $(stat -c %h "$file") == 1 ]] || fail '文件类型或所有权不符合要求'
    # Compose 本地文件绑定保留宿主机 ACL；仅给 Worker 的 UID 额外读权限。
    setfacl --set=u::rw-,u:65532:r--,g::---,m::r--,o::--- "$file"
done
[[ $mode == --fill ]] || exit 0
[[ -t 0 && -t 1 ]] || fail '需要交互终端，请使用 ssh -t'
[[ ! -s $key && ! -s $secret ]] || fail '已有内容，本命令仅供首次填写，不会覆盖。'

IFS= read -r -s -p 'AppKey (隐藏输入): ' app_key
printf '\n'
IFS= read -r -s -p 'AppSecret (隐藏输入): ' app_secret
printf '\n'
[[ -n $app_key && -n $app_secret && $app_key != *[[:space:]]* && $app_secret != *[[:space:]]* ]] ||
    fail '两项均须填写且不能含空白，未写入。'
# 原位填写，避免替换文件导致运行中的单文件挂载仍指向旧 inode。
printf '%s' "$app_secret" > "$secret"
printf '%s' "$app_key" > "$key"
unset app_key app_secret
printf '%s\n' '两项已写入，尚未验证妙手接口。'
