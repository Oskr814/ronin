// `pnpm perf`: the dashboard's baseline in the browser (#504), against a
// running ronin. What the API's timings (`pnpm timings`) can't say: how
// long it takes, from the click, to see something useful, with the
// server, GitHub and the page's own work together.
//
//   pnpm perf --url http://ronin.localhost:3940 --login '<link>' --issue owner/repo#N --pr owner/repo#N [--runs 5] [--cpu 4]
//   pnpm perf --bundle      what the dashboard weighs, from its build (pnpm build): to open it, and later
//
// `--login`: a link to enter (personal mode: `pnpm ronin:open`, valid
// once); every run after the first reuses its session. `--issue`: one of
// ronin's, in the sidebar, to open from there. `--pr`: one to open by its
// link and then in Archivos, the larger the better. `--cpu 4`: the page on
// a CPU four times slower, closer to a common laptop than a dev box. Each
// run is a new browser, without its cache. Read only: it clicks nothing
// that writes.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium, type BrowserContext, type Page } from 'playwright';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

interface Phase {
  // From the click (or the navigation) to the result on the page.
  ms: number;
  // The page's tasks longer than 50 ms meanwhile: their sum, and the longest.
  longTasksMs: number;
  longestTaskMs: number;
}

interface Run {
  open: Phase & { ttfbMs: number; fcpMs: number };
  reload: Phase;
  item: Phase;
  link: Phase;
  files: Phase & { files: number; rows: number };
  scroll: Phase & { rows: number };
}

if (args.includes('--bundle')) bundle();
else await browser();

async function browser(): Promise<void> {
  const url = arg('url');
  const login = arg('login');
  const issue = arg('issue');
  const pr = arg('pr');
  const runs = Number(arg('runs') ?? 5);
  const cpu = Number(arg('cpu') ?? 1);
  if (!url || !login || !issue || !pr) {
    console.error("Uso: pnpm perf --url <tablero> --login '<enlace>' --issue owner/repo#N --pr owner/repo#N [--runs 5]");
    process.exit(2);
  }

  const b = await chromium.launch();
  let cookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];
  const results: Run[] = [];
  for (let i = 0; i < runs + 1; i++) {
    const context = await b.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(observeLongTasks);
    if (cookies.length) await context.addCookies(cookies);
    const page = await context.newPage();
    if (cpu > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: cpu });
    // The first only enters: the link is spent on it, and its cache warms GitHub's reads in the server.
    const run = await measure(page, i === 0 ? login : url, issue, pr);
    if (i === 0) cookies = await context.cookies();
    else results.push(run);
    await context.close();
  }
  await b.close();

  report(results, cpu);
}

async function measure(page: Page, entry: string, issue: string, pr: string): Promise<Run> {
  const issueTitle = await titleOf(issue);
  const sidebar = page.locator('nav, aside').getByText(issueTitle, { exact: false }).first();

  // The board: until the issue shows in the sidebar.
  const opened = await phase(page, async () => {
    await page.goto(entry);
    await sidebar.waitFor();
  });
  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return { ttfbMs: n.responseStart, fcpMs: fcp?.startTime ?? 0 };
  });

  // Again, with the browser's cache and the server's.
  const reload = await phase(page, async () => {
    await page.reload();
    await sidebar.waitFor();
  });

  // An issue from the sidebar: until its conversation shows.
  const item = await phase(page, async () => {
    await sidebar.click();
    await loaded(page);
  });

  // The PR by its link, as from GitHub or a notice: the whole page again.
  const [repo, number] = pr.split('#');
  const link = await phase(page, async () => {
    await page.goto(new URL(`/${repo}/pull/${number}`, page.url()).toString());
    await loaded(page);
  });

  // Its Archivos: until the first file's lines show.
  const tab = page.getByRole('tab', { name: /Archivos/ });
  await tab.waitFor();
  const files = await phase(page, async () => {
    await tab.click();
    await page.locator('section.fcard tr[data-k]').first().waitFor({ timeout: 120_000 });
  });
  const dom = await page.evaluate(() => ({
    files: document.querySelectorAll('section.fcard').length,
    rows: document.querySelectorAll('section.fcard tr[data-k]').length,
  }));

  // All of it, a screen at a time, as someone reading it: what drawing each file as it comes costs.
  const scroll = await phase(page, async () => {
    for (let i = 0; i < 2000; i++) {
      const done = await page.evaluate(() => {
        const list = document.getElementById('fdiffs')!;
        list.scrollBy(0, list.clientHeight);
        return list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
      });
      await page.waitForTimeout(50);
      if (done) break;
    }
  });
  const rows = await page.evaluate(() => document.querySelectorAll('section.fcard tr[data-k]').length);

  return { open: { ...opened, ...nav }, reload, item, link, files: { ...files, ...dom }, scroll: { ...scroll, rows } };

  async function titleOf(ref: string): Promise<string> {
    // From GitHub, as the dashboard shows it; the page isn't open yet.
    const [repo, number] = ref.split('#');
    const { execFileSync } = await import('node:child_process');
    return execFileSync('gh', ['api', `repos/${repo}/issues/${number}`, '-q', '.title'], { encoding: 'utf8' }).trim();
  }
}

// An item's page, read: its document, without the skeleton of what's still coming.
async function loaded(page: Page): Promise<void> {
  await page.locator('#doc').first().waitFor();
  await page.waitForFunction(() => !document.querySelector('#doc .skel'));
}

// What a phase costs: its time, and the page's long tasks meanwhile.
async function phase(page: Page, fn: () => Promise<void>): Promise<Phase> {
  const before = await page.evaluate(() => (window as unknown as { __long?: number[] }).__long?.length ?? 0).catch(() => 0);
  const start = performance.now();
  await fn();
  const ms = performance.now() - start;
  // A long task still running shows a frame later.
  await page.waitForTimeout(200);
  const tasks = await page.evaluate((from) => ((window as unknown as { __long?: number[] }).__long ?? []).slice(from), before).catch(() => [] as number[]);

  return { ms, longTasksMs: tasks.reduce((a, b) => a + b, 0), longestTaskMs: Math.max(0, ...tasks) };
}

// In the page: every long task, as it ends. A navigation starts the list over.
function observeLongTasks(): void {
  const w = window as unknown as { __long: number[] };
  w.__long = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) w.__long.push(entry.duration);
  }).observe({ type: 'longtask', buffered: true });
}

function report(runs: Run[], cpu: number): void {
  const med = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const max = (xs: number[]) => Math.max(...xs);
  const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`);
  const row = (name: string, phases: Phase[]) =>
    console.log(
      `  ${name.padEnd(30)} ${ms(med(phases.map((p) => p.ms))).padStart(9)} ${ms(max(phases.map((p) => p.ms))).padStart(9)} ${ms(med(phases.map((p) => p.longTasksMs))).padStart(9)} ${ms(med(phases.map((p) => p.longestTaskMs))).padStart(9)}`,
    );

  console.log(`\nEl tablero en el navegador, ${runs.length} corridas sin caché del navegador${cpu > 1 ? `, CPU ${cpu}× más lenta` : ''} (medianas)\n`);
  console.log(`  ${''.padEnd(30)} ${'mediana'.padStart(9)} ${'máx'.padStart(9)} ${'tareas'.padStart(9)} ${'la mayor'.padStart(9)}`);
  row(
    'Abrir el tablero',
    runs.map((r) => r.open),
  );
  row(
    '  con caché',
    runs.map((r) => r.reload),
  );
  row(
    'Abrir un issue de la barra',
    runs.map((r) => r.item),
  );
  row(
    'Abrir un PR por su enlace',
    runs.map((r) => r.link),
  );
  row(
    'Archivos del PR',
    runs.map((r) => r.files),
  );
  row(
    'Recorrer Archivos hasta el final',
    runs.map((r) => r.scroll),
  );
  console.log(`\n  HTML del tablero: ${ms(med(runs.map((r) => r.open.ttfbMs)))} · primer contenido: ${ms(med(runs.map((r) => r.open.fcpMs)))}`);
  console.log(
    `  Archivos: ${runs[0]?.files.files ?? 0} archivos, ${runs[0]?.files.rows ?? 0} líneas en la página al abrir y ${runs[0]?.scroll.rows ?? 0} al final`,
  );
  console.log('  «tareas»: el tiempo en tareas de más de 50 ms del navegador, que lo traban.\n');
}

// What the dashboard weighs: each file of its build, and gzipped, as it
// travels. What opening it takes (the HTML's JS and CSS, dashboard-<hash>.js
// with everything it needs), apart from the pages it loads later (#504).
function bundle(): void {
  const dir = join(process.cwd(), 'dist/public/dashboard');
  if (!existsSync(dir)) {
    console.error('Falta el build: pnpm build');
    process.exit(2);
  }
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const opening = new Set([...html.matchAll(/(?:src|href)="\/([\w./-]+\.(?:js|css))"/g)].map((m) => m[1]));
  const files = ['', 'assets/']
    .flatMap((sub) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).map((f) => `${sub}${f}`) : []))
    .filter((f) => /\.(js|css)$/.test(f))
    .map((f) => {
      const raw = readFileSync(join(dir, f));
      return { f, size: statSync(join(dir, f)).size, gz: gzipSync(raw).length, opening: opening.has(f) };
    })
    .sort((a, b) => Number(b.opening) - Number(a.opening) || b.gz - a.gz);
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;

  console.log('\nEl build del tablero (dist/public/dashboard)\n');
  for (const { f, size, gz, opening } of files) console.log(`  ${opening ? '●' : ' '} ${f.padEnd(40)} ${kb(size).padStart(10)} ${kb(gz).padStart(10)} gzip`);
  const sum = (pick: (x: (typeof files)[number]) => boolean) =>
    files.filter(pick).reduce((a, x) => ({ size: a.size + x.size, gz: a.gz + x.gz }), { size: 0, gz: 0 });
  const open = sum((x) => x.opening && x.f.endsWith('.js'));
  const later = sum((x) => !x.opening && x.f.endsWith('.js'));
  const css = sum((x) => x.f.endsWith('.css'));
  console.log(`\n  ● Al abrir: JS ${kb(open.size)} (${kb(open.gz)} gzip) · CSS ${kb(css.size)} (${kb(css.gz)} gzip)`);
  console.log(`    Después, cada página cuando se abre: JS ${kb(later.size)} (${kb(later.gz)} gzip)\n`);
}
