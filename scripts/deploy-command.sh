#!/usr/bin/env bash

# 仅包装停旧服务之前的可重试准备操作；不得用于迁移或业务写入。
deploy_prepare_command() {
  local label="$1" seconds="$2" attempts="$3" attempt status started
  shift 3
  [[ "$seconds" =~ ^[1-9][0-9]*$ && "$attempts" =~ ^[1-9][0-9]*$ ]] || return 2
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    started=$SECONDS
    printf 'deploy-production: 开始 %s（第 %s/%s 次，上限 %s 秒）\n' "$label" "$attempt" "$attempts" "$seconds"
    if timeout --signal=TERM --kill-after=15 "$seconds" "$@"; then
      printf 'deploy-production: 完成 %s，耗时 %s 秒\n' "$label" "$((SECONDS - started))"
      return 0
    else
      status=$?
    fi
    printf 'deploy-production: %s 失败，退出码 %s，耗时 %s 秒\n' "$label" "$status" "$((SECONDS - started))" >&2
    if (( attempt < attempts )); then sleep 2; fi
  done
  return "$status"
}
