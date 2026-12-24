// Imported first, before anything loads ronin's config: an eval never uses
// the installation it runs next to. No database, no GitHub and no mail, with
// placeholders for what the config refuses to start without.
delete process.env.DATABASE_URL;

for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID']) {
  process.env[name] = `evals-${name.toLowerCase()}`;
}
