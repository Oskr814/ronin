#!/usr/bin/env bash
# What an image of ronin has to do before anyone gets it (#1381), on the
# architecture of this machine: its tools run, the agents' programs download,
# check and run, its Chromium opens a page, and it brings its licenses.
#   scripts/check-image.sh <imagen>
set -euo pipefail
image="${1:?uso: scripts/check-image.sh <imagen>}"

docker run --rm -i --entrypoint bash "$image" -s <<'EOF'
set -euxo pipefail
uname -m
node --version
pnpm --version
# Not in the image: downloaded, checked and run.
test ! -e /agents/claude && test ! -e /agents/codex
node dist/apps/cli/agent-program.js claude
node dist/apps/cli/agent-program.js codex
claude --version
codex --version
gh --version
git --version
docker --version
docker compose version
docker buildx version
tailscale version
# What scripts/install.sh takes out, whole: every script one of them loads.
for file in compose.yml compose.local.yml compose.runner.yml LICENSE; do test -r "install/$file"; done
for script in install/scripts/*.sh; do bash -n "$script"; done
for script in $(grep -hoE 'scripts/[a-z-]+\.sh' install/scripts/*.sh compose*.yml 2>/dev/null | sort -u); do
  case "$script" in scripts/install.sh | scripts/setup-server-service.sh) ;; *) test -x "install/$script" ;; esac
done
# ronin's license, and those of what the pages bring compiled.
grep -q 'GNU GENERAL PUBLIC LICENSE' LICENSE
for page in dashboard portal live; do grep -q 'react-dom' "dist/public/$page/licenses.md"; done
EOF

# The full Chromium, as src/domains/runtime/browser.ts opens it.
docker run --rm -i --entrypoint node "$image" --input-type=commonjs - <<'EOF'
const { chromium } = require('/app/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.RONIN_CHROMIUM });
  const page = await browser.newPage();
  await page.setContent('<h1>ronin</h1>');
  const shot = await page.screenshot();
  console.log(`Chromium ${browser.version()}: ${await page.textContent('h1')}, ${shot.length} bytes`);
  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
EOF
