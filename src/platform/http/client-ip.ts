import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { config } from '../config/config.js';
import { log } from '../logger.js';

// Who's on the other side of a request, for the limits per IP and the log.
// A header says it only when a proxy of ours wrote it: any client can send
// the same one.

// This machine and the private networks, where the proxy or the tunnel is
// (a container reaches ronin from its network's address). Not 100.64.0.0/10:
// those are the people of the tailnet.
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];
const LOOPBACK = ['127.0.0.0/8', '::1/128'];

const family = (ip: string) => (isIP(ip) === 6 ? 'ipv6' : 'ipv4');

// The proxies of RONIN_TRUSTED_PROXIES: addresses and CIDR ranges, separated
// by commas or spaces. Empty: the private networks. This machine, always.
export function trustedProxies(value: string): BlockList {
  const asked = value.split(/[\s,]+/).filter(Boolean);
  const list = new BlockList();
  for (const entry of [...LOOPBACK, ...(asked.length ? asked : PRIVATE)]) {
    const [net, prefix, ...rest] = entry.split('/');
    const bits = prefix === undefined ? (isIP(net) === 6 ? 128 : 32) : Number(prefix || NaN);
    try {
      if (!isIP(net) || rest.length) throw new Error('no es una dirección');
      list.addSubnet(net, bits, family(net));
    } catch {
      log.error(`RONIN_TRUSTED_PROXIES: «${entry}» no es una IP ni un rango, no se tiene en cuenta`);
    }
  }

  return list;
}

// An address as it's compared: without the port some proxies add, and an
// IPv4 one inside IPv6 (::ffff:10.0.0.1) as IPv4. Null when it isn't one.
function address(value: string): string | null {
  const bare = value
    .trim()
    .replace(/^\[(.*)\](:\d+)?$/, '$1')
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1')
    .replace(/^::ffff:(?=\d+\.)/i, '');

  return isIP(bare) ? bare : null;
}

let configured: BlockList | undefined;

// The socket's address, unless it's a proxy's. Then, X-Forwarded-For from
// its end: each proxy adds there who reached it, so the first address that
// isn't a proxy's is the client, and what the client itself sent is further
// left. Cloudflare's header counts only when that says nothing: a proxy that
// overwrites X-Forwarded-For with the tunnel's address.
export function clientIp(req: IncomingMessage, trusted: BlockList = (configured ??= trustedProxies(config.trustedProxies))): string {
  const isProxy = (ip: string) => trusted.check(ip, family(ip));
  const peer = address(req.socket?.remoteAddress ?? '');
  if (!peer) return 'desconocida';
  if (!isProxy(peer)) return peer;

  const forwarded = req.headers['x-forwarded-for'];
  const hops = (Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '')).split(',').filter((hop) => hop.trim());
  let last = peer;
  for (const hop of hops.reverse()) {
    const ip = address(hop);
    // Nothing further left can be trusted past something that isn't an address.
    if (!ip) return last;
    if (!isProxy(ip)) return ip;
    last = ip;
  }

  const cloudflare = req.headers['cf-connecting-ip'];

  return (typeof cloudflare === 'string' ? address(cloudflare) : null) ?? last;
}
