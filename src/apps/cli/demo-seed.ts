// The demo's seed (#1018), from demo/seed.json, in three steps the demo's
// start runs in order (scripts/demo.sh):
//   node dist/apps/cli/demo-seed.js world   the simulator's GitHub (SIM_URL), before ronin
//   node dist/apps/cli/demo-seed.js ronin   ronin's database, after migrate and before the server
//   node dist/apps/cli/demo-seed.js flows   what someone does in the dashboard, with ronin up
// The dashboard is DEMO_DASHBOARD_URL, or DASHBOARD_URL when it's reached at
// the address it's published on.
// Each one prints its steps, and exits with 1 and the reason when one fails.
import { loadSeed, seedWorld } from './demo-seed/world.js';

const step = process.argv[2];
const log = (line: string) => console.log(line);

async function main(): Promise<void> {
  const seed = loadSeed();

  if (step === 'world') {
    const simUrl = (process.env.SIM_URL || process.env.RONIN_GITHUB_API_URL || '').trim();
    if (!simUrl) throw new Error('Falta SIM_URL: la dirección del simulador de GitHub.');

    await seedWorld(simUrl.replace(/\/+$/, ''), seed, process.env.RONIN_DEMO_TOKEN ?? '', log);
    log('El simulador de GitHub está sembrado.');
    return;
  }

  if (step === 'ronin') {
    const { closeDb, getDb } = await import('@platform/db/db.js');
    const { seedRonin } = await import('./demo-seed/ronin.js');
    try {
      await seedRonin(getDb(), seed, { log });
    } finally {
      await closeDb();
    }
    log('La base de ronin está sembrada.');
    return;
  }

  if (step === 'flows') {
    const dashboardUrl = (process.env.DEMO_DASHBOARD_URL || process.env.DASHBOARD_URL || '').trim();
    if (!dashboardUrl) throw new Error('Falta DASHBOARD_URL: la dirección del tablero.');

    const { runFlows } = await import('./demo-seed/flows.js');
    await runFlows({ dashboardUrl, seed, log });
    return;
  }

  throw new Error(`Uso: demo-seed world|ronin|flows (no se conoce «${step ?? ''}»).`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
