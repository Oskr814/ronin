import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { localDay, logsDir } from '@platform/agents/run-files.js';
import { log } from '@platform/logger.js';

// Logins and revocations, also in logs/auth-<day>.log: the API's own output
// goes with its container at each deploy, and this is what tells, days
// later, why someone's session ended.
export function authLog(message: string): void {
  log.info(`tablero: ${message}`);
  const dir = logsDir();
  void mkdir(dir, { recursive: true })
    .then(() => appendFile(join(dir, `auth-${localDay(new Date())}.log`), `[${new Date().toISOString()}] ${message}\n`))
    .catch((error) => log.error('tablero: no se pudo escribir el log de sesiones', error));
}
