#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/.devcontainer/docker-compose.yml"
app_groups=""
app_pids=""

process_is_live() {
  local pid="$1"
  local listed state
  listed="$(ps -p "$pid" -o pid= 2>/dev/null | tr -d '[:space:]')"
  [[ -n "$listed" ]] || return 1
  state="$(ps -p "$pid" -o state= 2>/dev/null | tr -d '[:space:]')"
  [[ -n "$state" && "$state" != Z* ]]
}

while read -r pid _ppid pgid command; do
  case "$command" in
    *"$ROOT/src/node_modules/.bin/vite"*|\
    *"$ROOT/src/node_modules/.bin/tsx watch server/index.ts"*|\
    *"$ROOT/src/node_modules/tsx/"*server/index.ts*)
      group_leader="$(ps -p "$pgid" -o command= 2>/dev/null || true)"
      if [[ "$group_leader" == *scripts/dev-up.sh* ]]; then
        case " $app_groups " in
          *" $pgid "*) ;;
          *) app_groups="${app_groups:+$app_groups }$pgid" ;;
        esac
      else
        app_pids="${app_pids:+$app_pids }$pid"
      fi
      ;;
  esac
done < <(ps -axo pid=,ppid=,pgid=,command=)

if [[ -n "$app_groups" ]]; then
  while read -r pid _ppid pgid _command; do
    case " $app_groups " in
      *" $pgid "*) app_pids="${app_pids:+$app_pids }$pid" ;;
    esac
  done < <(ps -axo pid=,ppid=,pgid=,command=)
fi

if [[ -n "$app_pids" ]]; then
  printf 'Stopping project API/Vite processes and dev-up wrappers:'
  printf ' %s' $app_pids
  printf '\n'

  for pid in $app_pids; do
    if process_is_live "$pid"; then
      if ! kill -TERM "$pid"; then
        if process_is_live "$pid"; then
          printf 'Could not stop PID %s.\n' "$pid" >&2
          exit 1
        fi
      fi
    fi
  done

  for pid in $app_pids; do
    if process_is_live "$pid" && ! kill -CONT "$pid"; then
      if process_is_live "$pid"; then
        printf 'Could not resume PID %s to complete shutdown.\n' "$pid" >&2
        exit 1
      fi
    fi
  done

  sleep 1
  for pid in $app_pids; do
    if process_is_live "$pid"; then
      state="$(ps -p "$pid" -o state= 2>/dev/null | tr -d '[:space:]')"
      printf 'Force-stopping unresponsive PID %s (state %s).\n' "$pid" "$state"
      if ! kill -KILL "$pid"; then
        if process_is_live "$pid"; then
          printf 'Could not force-stop PID %s.\n' "$pid" >&2
          exit 1
        fi
      fi
    fi
  done
else
  if [[ -z "$app_groups" ]]; then
    echo "No project API/Vite processes found."
  fi
fi

echo "Removing the dev database container (preserving its data volume)..."
docker compose -f "$COMPOSE_FILE" rm --stop --force db
