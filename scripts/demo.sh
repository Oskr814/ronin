#!/usr/bin/env bash
# The demo (#1018): ronin with a simulated GitHub, a scripted Claude and
# invented data (compose.demo.yml), to try the dashboard without touching
# anything real.
#
#   scripts/demo.sh up      from scratch: takes down the one before, builds
#                           ronin:demo, seeds the simulator and the database,
#                           starts ronin and runs the first flows
#   scripts/demo.sh check   with the demo up, that it works end to end
#   scripts/demo.sh logs    follows ronin's log (or the services given)
#   scripts/demo.sh down    takes it down; nothing of it is kept
#
# Only the compose project ronin-demo: never another one. The dashboard on
# http://localhost:3970, the simulator on http://127.0.0.1:3971; another pair
# with RONIN_DEMO_PORT and RONIN_DEMO_SIM_PORT.
# The guide: https://oskr814.github.io/ronin/contribuir/demo/
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=ronin-demo
DASHBOARD_PORT="${RONIN_DEMO_PORT:-3970}"
SIM_PORT="${RONIN_DEMO_SIM_PORT:-3971}"
DASHBOARD="http://localhost:$DASHBOARD_PORT"
SIM="http://127.0.0.1:$SIM_PORT"
export RONIN_DEMO_PORT="$DASHBOARD_PORT" RONIN_DEMO_SIM_PORT="$SIM_PORT"
REPO=northwind/shoppingcart
# The file the scripted claude changes for the delegated issue (demo/agent-script.json).
DELEGATED_FILE=src/pedidos/lista.ts
TOKEN="${RONIN_DEMO_TOKEN:-ghp_sim_demo_ronin}"
export RONIN_DEMO_TOKEN="$TOKEN"

compose() { docker compose -p "$PROJECT" -f compose.demo.yml "$@"; }
say() { echo "demo: $*"; }
fail() {
  echo "demo: $*" >&2
  exit 1
}

# A port of the demo that something else already took.
port_taken() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; }

wait_for_dashboard() {
  for _ in $(seq 1 90); do
    curl -fsS -o /dev/null "$DASHBOARD/" 2>/dev/null && return 0
    sleep 2
  done
  fail "el tablero no contestó en $DASHBOARD en 3 minutos. El log: scripts/demo.sh logs"
}

up() {
  say "bajar la demo anterior, si había una"
  compose down -v --remove-orphans

  for port in "$DASHBOARD_PORT" "$SIM_PORT"; do
    port_taken "$port" && fail "el puerto $port está ocupado por otro programa: la demo lo necesita libre"
  done

  say "construir la imagen ronin:demo"
  compose build ronin

  say "levantar la base y el simulador de GitHub"
  compose up -d --wait postgres github-sim

  say "sembrar el simulador"
  compose run --rm ronin node dist/apps/cli/demo-seed.js world
  say "migrar la base"
  compose run --rm ronin migrate
  say "sembrar la base"
  compose run --rm ronin node dist/apps/cli/demo-seed.js ronin

  say "levantar ronin"
  compose up -d ronin
  wait_for_dashboard

  say "hacer los primeros pasos en el tablero (hasta 5 minutos)"
  compose exec -T -e DEMO_DASHBOARD_URL=http://127.0.0.1:3940 ronin node dist/apps/cli/demo-seed.js flows

  cat <<EOF

La demo está arriba: $DASHBOARD
  demo-admin    persona@gmail.com / demo-admin-1234     (administrador)
  demo-lectura  lectura@gmail.com / demo-lectura-1234   (solo lectura)
El GitHub simulado: $SIM
Para bajarla: pnpm demo down
EOF
}

# A JSON field of what curl got, with node (pnpm demo already needs it).
json() { node -e "let s='';process.stdin.on('data',(c)=>(s+=c)).on('end',()=>{const v=JSON.parse(s);console.log(String(($1)(v)))})"; }

check() {
  local status cookie pulls count mails

  status="$(curl -s -o /dev/null -w '%{http_code}' "$DASHBOARD/" || true)"
  [ "$status" = 200 ] || fail "el tablero no contesta en $DASHBOARD (respondió ${status:-nada})"
  say "el tablero contesta"

  cookie="$(curl -s -o /dev/null -D - -H 'content-type: application/json' \
    -d '{"email":"persona@gmail.com","password":"demo-admin-1234"}' "$DASHBOARD/api/auth/login" | grep -i '^set-cookie: __Host-ronin_session=' || true)"
  [ -n "$cookie" ] || fail "demo-admin no pudo entrar al tablero"
  say "demo-admin entra"

  pulls="$(curl -fsS -H "authorization: Bearer $TOKEN" "$SIM/repos/$REPO/pulls?state=all&per_page=100" | json '(v) => v.map((p) => p.number).join(" ")')" ||
    fail "no se pudieron leer los pull requests del simulador"
  count=0
  for number in $pulls; do
    curl -fsS -H "authorization: Bearer $TOKEN" "$SIM/repos/$REPO/pulls/$number/files" |
      json "(v) => v.some((f) => f.filename === '$DELEGATED_FILE')" | grep -q true && count=$((count + 1))
  done
  [ "$count" = 1 ] || fail "el simulador tiene $count pull requests que cambian $DELEGATED_FILE: tendría que haber uno, el del issue delegado"
  say "el pull request del issue delegado está en el simulador"

  mails="$(compose exec -T ronin sh -c 'ls /data/mail/*.json 2>/dev/null | wc -l' || echo 0)"
  [ "${mails:-0}" -ge 1 ] || fail "no hay ningún correo en /data/mail"
  say "correos en el buzón: $mails"

  echo "La demo anda"
}

case "${1:-}" in
  up) up ;;
  check) check ;;
  logs)
    shift
    compose logs -f "${@:-ronin}"
    ;;
  down) compose down -v --remove-orphans ;;
  *) fail "uso: scripts/demo.sh up|check|logs|down" ;;
esac
