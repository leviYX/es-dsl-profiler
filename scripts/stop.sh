#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
BINARY=${ES_DSL_BINARY:-$APP_DIR/es-dsl-profiler}
PID_FILE=${ES_DSL_PID_FILE:-$APP_DIR/es-dsl-profiler.pid}

if [[ ! -f "$PID_FILE" ]]; then
  echo "ES DSL Profiler 没有 PID 文件，服务可能未运行。"
  exit 0
fi
pid=$(cat "$PID_FILE" 2>/dev/null || true)
if ! [[ "$pid" =~ ^[0-9]+$ ]]; then
  echo "PID 文件无效，已删除。" >&2
  rm -f "$PID_FILE"
  exit 1
fi
if ! kill -0 "$pid" 2>/dev/null; then
  echo "进程 $pid 已不存在，清理 PID 文件。"
  rm -f "$PID_FILE"
  exit 0
fi

expected=$(basename -- "$BINARY")
if command -v ps >/dev/null 2>&1; then
  command_line=$(ps -p "$pid" -o command= 2>/dev/null || true)
  if [[ "$command_line" != *"$expected"* ]]; then
    echo "拒绝停止 PID=$pid，因为它不是 $expected。请检查 $PID_FILE。" >&2
    exit 1
  fi
fi

kill -TERM "$pid"
for _ in {1..30}; do
  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f "$PID_FILE"
    echo "ES DSL Profiler 已停止。"
    exit 0
  fi
  sleep 0.2
done
echo "进程未在 6 秒内退出，发送 SIGKILL。" >&2
kill -KILL "$pid" 2>/dev/null || true
rm -f "$PID_FILE"
echo "ES DSL Profiler 已强制停止。"
