import { activeRepo } from '@platform/agents/repo-context.js';
import { AGENT_ENV_KEYS } from '@platform/agents/sealed-env.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';

// The env the app's own commands run with, docker's CLI included — which
// fills a compose file's ${…} from it: built from scratch, not ronin's minus
// a list, so neither a dev server nor a compose file of a PR's head can name
// one of ronin's settings and get it. NODE_ENV stays out too: it's ronin's
// own (the image sets it to production), and under it `pnpm install` skips
// the devDependencies a dev server needs.
const APP_ENV_KEYS = [...AGENT_ENV_KEYS, 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CONFIG', 'DOCKER_BUILDKIT', 'BUILDKIT_PROGRESS'];

// CI=true, as nobody is there to answer: when a worktree's node_modules was
// installed another way (without its devDependencies, before NODE_ENV went),
// `pnpm install` asks before reinstalling it from scratch, and with no
// terminal it exits 0 having installed nothing — the dev server then isn't
// found. Under CI it reinstalls without asking. APP_PROCESS_ENV marks them as
// the app's, so the runner's drain doesn't wait on a dev server.
export function appEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of APP_ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, { CI: 'true', [APP_PROCESS_ENV]: '1' }, extra);
  return env;
}

// A compose project per app, not per run: the images it builds (the API's
// Dockerfile, for one) are tagged with the project name, so a stable name
// keeps them cached between runs. One instance of each app at a time, unless
// the caller names its own (a /preview runs one per PR, next to exploration).
export function appProjectName(appName: string, instance?: string): string {
  const slug = [activeRepo().productRepo, appName, instance]
    .filter(Boolean)
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  return `ronin-app-${slug}`;
}

// The resolved config with the manifest's variables of each service
// (`compose.env`, rendered) over its own. `$` is escaped: docker would
// read it as a reference to its environment.
export function withServiceEnv(config: any, env: Record<string, Record<string, string>>): any {
  const services = { ...config.services };
  for (const [name, values] of Object.entries(env)) {
    if (!services[name]) throw new Error(`compose.env: el compose de la aplicación no tiene el servicio "${name}"; tiene: ${Object.keys(services).join(', ')}`);

    const own = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.replaceAll('$', '$$$$')]));
    services[name] = { ...services[name], environment: { ...services[name].environment, ...own } };
  }

  return { ...config, services };
}

// Takes `docker compose config --format json` (every path already absolute,
// every variable resolved) and makes it safe to run next to anything else on
// this host: a published port becomes a free one, and a fixed container_name
// goes away so the project name scopes it. shoppingcart's dev compose pins
// both ("web" on 5000, "postgres-ecommerce" on 5434), so a human's own stack
// would otherwise collide with ronin's. Returns the host port each
// service's container port ended up on.
export async function rewriteComposeConfig(
  resolved: any,
  freePort: () => Promise<number>,
  // The ones a stack already up has, for a file written again for it.
  kept: Record<string, Record<string, number>> = {},
): Promise<{ config: any; ports: Record<string, Record<string, number>> }> {
  const ports: Record<string, Record<string, number>> = {};
  const services: Record<string, any> = {};
  for (const [name, service] of Object.entries<any>(resolved.services ?? {})) {
    const { container_name: _, ...rest } = service;
    if (Array.isArray(service.ports)) {
      rest.ports = [];
      for (const port of service.ports) {
        const published = kept[name]?.[String(port.target)] ?? (await freePort());
        rest.ports.push({ ...port, published: String(published), host_ip: '127.0.0.1' });
        (ports[name] ??= {})[String(port.target)] = published;
      }
    }
    services[name] = rest;
  }
  // `name` is replaced by the -p flag; dropping it keeps the file valid
  // whatever project it ends up running under.
  const { name: _name, ...rest } = resolved;
  return { config: { ...rest, services }, ports };
}
