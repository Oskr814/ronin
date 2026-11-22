// `pnpm ronin:open` (#503): in personal mode, a new link of one use to enter
// the dashboard, the same one ronin prints when it starts (apps/api/http/
// local-login.ts). It replaces the one before. In the image:
//   docker compose exec ronin node dist/apps/cli/open.js
import { resolve } from 'node:path';
import { config } from '@platform/config/config.js';
import { issueLoginLink } from '../api/http/local-login.js';
import { install } from '@platform/config/reach.js';

if (install().people !== 'one') {
  console.error('ronin open es del modo personal (RONIN_MODE=personal): con servidor, se entra al tablero con GitHub.');
  process.exit(2);
}

const link = await issueLoginLink(config.dashboard, { dataDir: resolve(process.env.RONIN_DATA_DIR || '.') });
console.log(`Para entrar al tablero, abre (vale 10 minutos y una sola vez):\n${link}`);
