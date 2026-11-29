import { connect } from 'node:net';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';

// Previews go on a Tailscale node of their own, reached through its socket
// (TAILSCALE_PREVIEWS_SOCKET): not on the dashboard's host, so a preview —
// a PR's code — never gets the dashboard's cookies, nor sets any for it.
// Without one, the machine's node, as before, with a warning once.
let warnedSharedNode = false;
export function previewTailscaleArgs(args: string[]): string[] {
  const socket = config.previewsTailscaleSocket;
  if (socket) return [`--socket=${socket}`, ...args];
  if (!warnedSharedNode) {
    warnedSharedNode = true;
    log.info(
      'preview: sin TAILSCALE_PREVIEWS_SOCKET, las previews se publican en el mismo nodo de Tailscale que el tablero; es la opción menos segura (ver la guía de Docker)',
    );
  }
  return args;
}

const tailscale = (args: string[]) => host().exec('tailscale', previewTailscaleArgs(args));

// The previews node's MagicDNS name (e.g. <host>-previews.<tailnet>.ts.net),
// the host every preview URL is served on.
export async function tailnetHost(): Promise<string> {
  let stdout: string;
  try {
    ({ stdout } = await tailscale(['status', '--json']));
  } catch (error) {
    throw new Error(
      `no pude leer el estado de tailscale ${config.previewsTailscaleSocket ? 'del nodo de las previews' : 'en el runner'}: ${(error as Error).message.split('\n')[0]}`,
    );
  }
  const name = String(JSON.parse(stdout).Self?.DNSName ?? '').replace(/\.$/, '');
  if (!name)
    throw new Error(
      `tailscale no devolvió el nombre ${config.previewsTailscaleSocket ? 'del nodo de las previews' : 'de este host'}: ¿está conectado a la tailnet?`,
    );
  return name;
}

// HTTPS on a port of the preview range (PREVIEW_PORT_RANGE), proxied to the
// one the app listens on in loopback. The previews node is what a tailnet
// policy opens to someone outside, so they reach previews and nothing else.
// Tailnet only — never `funnel`.
//
// In personal mode (#596) there's no tailnet: ronin's own process publishes
// the port (local-publisher.ts) once the preview's state names it, and this
// waits until it does. Taking it down is the state going: the publisher
// closes the port by itself.
export async function servePort(publicPort: number, localPort: number): Promise<void> {
  if (personal()) {
    await waitForLocalPublish(publicPort);
    return;
  }
  await tailscale(['serve', '--bg', `--https=${publicPort}`, `http://127.0.0.1:${localPort}`]);
}

export async function unservePort(port: number): Promise<void> {
  if (personal()) return;
  await tailscale(['serve', `--https=${port}`, 'off']).catch((error) => log.error(`preview: 'tailscale serve --https=${port} off' falló`, error));
}

// Previews on this machine (#596, #617), not on the tailnet.
export const personal = () => install().previews === 'local';

// Where a preview's URLs point: the previews node's name over HTTPS, or, in
// personal mode, the dev's own machine over http. There, on a host of its
// own: browsers take any *.localhost to the machine and as a secure context
// (most apps in development work as on https), and the dashboard's session
// cookie, which has no Domain, never goes to it, whichever of its hosts the
// dev entered it by (ronin.localhost, localhost or 127.0.0.1). Cookies don't
// tell ports apart: on `localhost` the PR's code would get it.
export const LOCAL_PREVIEW_HOST = 'preview.localhost';

export async function previewHost(): Promise<{ publicHost: string; publicScheme: 'http' | 'https' }> {
  if (personal()) return { publicHost: LOCAL_PREVIEW_HOST, publicScheme: 'http' };
  return { publicHost: await tailnetHost(), publicScheme: 'https' };
}

export const LOCAL_PUBLISH_TIMEOUT_MS = 15_000;

// Until something listens on `port` here: the publisher, a pass or two
// after the state was written.
export async function waitForLocalPublish(port: number, timeoutMs = LOCAL_PUBLISH_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await listening(port))) {
    if (Date.now() >= deadline)
      throw new Error(`ronin no pudo abrir el puerto ${port} en este equipo: puede que otro programa lo esté usando (el rango es PREVIEW_PORT_RANGE)`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}
