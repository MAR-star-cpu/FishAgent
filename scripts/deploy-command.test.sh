#!/usr/bin/env bash
set -Eeuo pipefail
source scripts/deploy-command.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
deploy_prepare_command '成功命令' 5 1 bash -c 'exit 0'
if deploy_prepare_command '持续失败' 5 2 bash -c 'exit 23'; then exit 1; else [[ $? == 23 ]]; fi
if deploy_prepare_command '超时退出' 1 1 bash -c 'sleep 30'; then exit 1; else [[ $? == 124 ]]; fi
deploy_prepare_command '失败后恢复' 5 2 bash -c 'if [[ -f "$1" ]]; then exit 0; else touch "$1"; exit 1; fi' _ "$tmp/attempt"
if deploy_prepare_command '非法参数' bad 1 true; then exit 1; else [[ $? == 2 ]]; fi
printf '部署准备命令行为验证通过\n'
