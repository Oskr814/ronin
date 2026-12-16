// The simulated GitHub as a service (#1018), for the demo's compose:
//   node dist/apps/cli/github-sim.js
// SIM_HOST (0.0.0.0), SIM_PORT (3971), SIM_GIT_ROOT (required: where the bare
// repos go), SIM_WEB_URL (the address a browser opens, for the links) and
// SIM_USERS (login:token:permission, separated by commas).
import { startGithubSimulator } from '@platform/integrations/github/simulator/server.js';
import { PERMISSIONS } from '@platform/integrations/github/simulator/admin.js';

const gitRoot = process.env.SIM_GIT_ROOT?.trim();
if (!gitRoot) {
  console.error('Falta SIM_GIT_ROOT: el directorio donde el simulador guarda los repositorios.');
  process.exit(1);
}

const port = Number(process.env.SIM_PORT || 3971);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`SIM_PORT no es un puerto válido: ${process.env.SIM_PORT}`);
  process.exit(1);
}

const users = (process.env.SIM_USERS ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => {
    const [login = '', token, permission] = entry.split(':');
    const level = permission ? PERMISSIONS.find((p) => p === permission) : undefined;

    if (!login || (permission && !level)) {
      console.error(`SIM_USERS: «${entry}» no es login:token:permission, con un permiso entre ${PERMISSIONS.join(', ')}.`);
      process.exit(1);
    }

    return { login, ...(token ? { token } : {}), ...(level ? { permission: level } : {}) };
  });

const webUrl = process.env.SIM_WEB_URL?.trim();
const host = process.env.SIM_HOST || '0.0.0.0';
const running = await startGithubSimulator({ host, port, gitRoot, admin: true, ...(webUrl ? { webUrl } : {}) });

for (const user of users)
  running.sim.addUser(user.login, { ...(user.token ? { token: user.token } : {}), ...(user.permission ? { permission: user.permission } : {}) });

console.log(`simulador de GitHub escuchando en ${running.url}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void running.stop().then(() => process.exit(0));
  });
}
