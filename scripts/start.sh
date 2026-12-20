#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
BINARY=${ES_DSL_BINARY:-$APP_DIR/es-dsl-profiler}
PID_FILE=${ES_DSL_PID_FILE:-$APP_DIR/es-dsl-profiler.pid}
LOG_FILE=${ES_DSL_LOG_FILE:-$APP_DIR/es-dsl-profiler.log}
HOST=${ES_DSL_HOST:-0.0.0.0}
PORT=${ES_DSL_PORT:-8765}
WEB_USER=${ES_DSL_USER:-profiler}

if [[ ! -x "$BINARY" ]]; then
  echo "找不到可执行文件或没有执行权限: $BINARY" >&2
  echo "请先执行 chmod +x $BINARY，或设置 ES_DSL_BINARY。" >&2
  exit 1
fi
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo "ES_DSL_PORT 必须是 1 到 65535 之间的端口。" >&2
  exit 1
fi

if [[ -f "$PID_FILE" ]]; then
  old_pid=$(cat "$PID_FILE" 2>/dev/null || true)
  if [[ "$old_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_pid" 2>/dev/null; then
    echo "ES DSL Profiler 已在运行，PID=$old_pid。"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

if [[ -z "${PROFILER_PASSWORD:-}" && "${ES_DSL_ALLOW_ANONYMOUS:-0}" != "1" ]]; then
  if [[ ! -t 0 ]]; then
    echo "未设置 PROFILER_PASSWORD。非交互启动请先设置密码，或设置 ES_DSL_ALLOW_ANONYMOUS=1。" >&2
    exit 1
  fi
  read -r -s -p "网页登录密码: " PROFILER_PASSWORD
  echo
  if [[ -z "$PROFILER_PASSWORD" ]]; then
    echo "密码不能为空。" >&2
    exit 1
  fi
  export PROFILER_PASSWORD
fi

args=("-host" "$HOST" "-port" "$PORT" "-user" "$WEB_USER")
if [[ "${ES_DSL_ALLOW_ANONYMOUS:-0}" == "1" ]]; then args+=("-allow-anonymous"); fi
if [[ -n "${ES_DSL_CA:-}" ]]; then args+=("-ca" "$ES_DSL_CA"); fi
if [[ -n "${ES_DSL_PUBLIC_URL:-}" ]]; then args+=("-public-url" "$ES_DSL_PUBLIC_URL"); fi
if [[ -n "${ES_DSL_TLS_CERT:-}" || -n "${ES_DSL_TLS_KEY:-}" ]]; then
  if [[ -z "${ES_DSL_TLS_CERT:-}" || -z "${ES_DSL_TLS_KEY:-}" ]]; then
    echo "ES_DSL_TLS_CERT 和 ES_DSL_TLS_KEY 必须同时设置。" >&2
    exit 1
  fi
  args+=("-tls-cert" "$ES_DSL_TLS_CERT" "-tls-key" "$ES_DSL_TLS_KEY")
fi

mkdir -p "$(dirname -- "$PID_FILE")" "$(dirname -- "$LOG_FILE")"
nohup "$BINARY" "${args[@]}" "$@" >>"$LOG_FILE" 2>&1 &
pid=$!
echo "$pid" >"$PID_FILE"
sleep 0.3
if ! kill -0 "$pid" 2>/dev/null; then
  echo "启动失败，查看日志: $LOG_FILE" >&2
  rm -f "$PID_FILE"
  exit 1
fi
echo "ES DSL Profiler 已启动"
echo "PID: $pid"
echo "地址: ${ES_DSL_SCHEME:-http}://$HOST:$PORT"
echo "日志: $LOG_FILE"
echo "停止: $SCRIPT_DIR/stop.sh"
