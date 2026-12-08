// A Claude account's quota asked again (#906), in its own process: started
// from Ajustes → Claude (claude-accounts.ts, probeAccountQuota), in the
// runner, where the accounts' runs go. What it found goes on the account's
// usage (platform/integrations/claude/probe.ts); the page reads it there.
import { runWorker, workerRequest } from '@platform/workers/run.js';
import { probeClaudeAccount } from '@platform/integrations/claude/probe.js';

const request = workerRequest<{ account: string; claudeConfigDir: string }>();

runWorker(`cuota ${request.account}`, async () => {
  await probeClaudeAccount(request);
});
