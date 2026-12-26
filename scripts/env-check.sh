#!/usr/bin/env bash
# What .env needs for a server to start and take work (#1390), looked at
# before replacing what runs. Sourced after image.sh by the scripts that
# deploy one (deploy.sh, updates.sh), with `compose` already set. Only names
# are printed, never values.

# The variables the API would start with, as Compose resolves them (.env, a
# compose.override.yml, quotes and all): NAME=value, only those with a value.
server_env() {
  compose config ronin | awk '
    /^[^ ]/ { mine = 0; env = 0 }
    /^  [^ ]/ { mine = ($0 == "  ronin:"); env = 0 }
    /^    [^ ]/ { env = (mine && $1 == "environment:") }
    env && /^      [A-Za-z_]/ {
      sub(/^ +/, "")
      at = index($0, ": ")
      if (!at) next
      value = substr($0, at + 2)
      if (value ~ /^".*"$/ || value ~ /^\047.*\047$/) value = substr(value, 2, length(value) - 2)
      if (value != "" && value != "null") print substr($0, 1, at - 1) "=" value
    }'
}

env_has() { grep -q "^$1=" <<< "$SERVER_ENV"; }
env_is() { grep -qE "^($1)=($2)\$" <<< "$SERVER_ENV"; }

# With a GitHub App as the code connection, its webhooks bring their own secret.
has_github_app() {
  local found
  compose up -d --no-recreate --wait postgres >/dev/null || return 1
  found="$(compose exec -T postgres psql -U ronin -d ronin -Atc \
    "select credential_kind from connections where integration = 'github' and disabled_at is null and 'code' = any(roles) order by id limit 1" 2>/dev/null)" || return 1
  [ "$found" = app ]
}

# What nothing reads anymore. The last group is chosen in Ajustes since #840.
UNREAD_ENV='DASHBOARD_GITHUB_CLIENT_ID|DASHBOARD_GITHUB_CLIENT_SECRET|DASHBOARD_ALLOWED_USERS|ANTHROPIC_API_KEY_[A-Z0-9_]+'
MOVED_ENV='AGENT_TASK_TIMEOUT_MINUTES|EVENT_HANDLER_TIMEOUT_MINUTES|AGENT_MODEL|AGENT_EFFORT|TICK_CONCURRENCY|DASHBOARD_SESSION_DAYS|PORTAL_SESSION_DAYS|PORTAL_DAILY_LIMIT|PORTAL_PRIORITY_DAILY_LIMIT|PORTAL_REMIND_HOURS|PORTAL_EXPIRE_HOURS|EXPLORE_TIMEZONE|EXPLORE_NIGHT_WINDOW|EXPLORE_FUNCTIONS_PER_NIGHT|PREVIEW_PREPARE_DATA|PREVIEW_TTL_MINUTES'

unread_in_env() { sed -nE "s/^($1)=.*/\\1/p" "$ENV_FILE" | sort -u | paste -sd, - | sed 's/,/, /g'; }

# Says what's missing and what's left over. Fails, without touching anything,
# when something required is missing.
env_ready() {
  local missing="" name left
  SERVER_ENV="$(server_env)" && [ -n "$SERVER_ENV" ] || {
    echo "ronin: no se pudo leer la configuración con docker compose config. Lo que corre sigue igual." >&2
    return 1
  }
  need() { env_has "$1" || missing="$missing
  $1: $2"; }

  need RONIN_CONNECTIONS_KEY 'abre las credenciales guardadas; sin ella no se toma trabajo. Si se perdió, está en el .env de un respaldo; una nueva pide volver a conectar todo'
  if env_is DATABASE_URL 'postgres://ronin:@.*' || ! env_has DATABASE_URL; then
    missing="$missing
  RONIN_PG_PASSWORD: la contraseña de la base"
  fi
  if ! env_is 'RONIN_PEOPLE' one && { env_is RONIN_PEOPLE many || ! personal_preset; }; then
    need RUNNER_ID 'el usuario de GitHub de quien opera la instalación'
    if ! env_has RONIN_MAIL_DIR; then
      for name in GMAIL_USER GMAIL_APP_PASSWORD; do need "$name" 'la cuenta que manda los correos'; done
      need NOTIFY_TO 'quién recibe los bloqueos'
    fi
  fi
  if ! env_has WEBHOOK_SECRET && ! env_is RONIN_WEBHOOKS 'false|no|0' && { env_has RONIN_WEBHOOKS || ! personal_preset; } && ! has_github_app; then
    missing="$missing
  WEBHOOK_SECRET: comprueba la firma de los webhooks de GitHub"
  fi

  for name in DASHBOARD_URL DASHBOARD_SESSION_SECRET; do
    env_has "$name" || personal_preset || echo "ronin: aviso: falta $name en $ENV_FILE. Sin ella, el tablero queda apagado."
  done
  env_has BACKUP_AGE_RECIPIENTS || echo "ronin: aviso: falta BACKUP_AGE_RECIPIENTS en $ENV_FILE. Sin ella, scripts/backup.sh no respalda."
  left="$(unread_in_env "$UNREAD_ENV")"
  [ -z "$left" ] || echo "ronin: aviso: en $ENV_FILE sobra lo que ya no se usa: $left"
  left="$(unread_in_env "$MOVED_ENV")"
  [ -z "$left" ] || echo "ronin: aviso: en $ENV_FILE sobra lo que ahora se elige en Ajustes: $left"

  [ -n "$missing" ] || return 0
  echo "ronin: no se despliega, porque falta en $ENV_FILE:$missing" >&2
  echo "ronin: lo que corre sigue igual. Al completarlo, se vuelve a correr scripts/deploy.sh. Cada variable: https://oskr814.github.io/ronin/referencia/entorno/" >&2
  return 1
}

# RONIN_PRESET wins over RONIN_MODE, its old name (platform/config/install.ts).
personal_preset() {
  if env_has RONIN_PRESET; then env_is RONIN_PRESET personal; else env_is RONIN_MODE personal; fi
}
