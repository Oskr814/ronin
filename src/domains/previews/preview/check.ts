import { log } from '@platform/logger.js';
import { crashedServices, maskVars, serviceLogs, type AppVars, type CrashedService } from '@domains/runtime/app.js';
import { checkInBrowser, type BrowserFindings } from '@domains/runtime/browser-check.js';
import { publicUrl } from '@domains/runtime/manifest.js';
import type { AppSession } from '@domains/runtime/types.js';
import { describeServices } from './data.js';

// Before a preview's URL is handed over: whether its services are still up
// and one user can log in, as whoever tries it will. Every step of the
// manifest may go well and the app still not work: the page calls an API
// where only a developer's machine has it. No agent, and seconds when
// nothing is wrong; what it finds goes to the manifest's repair (repair.ts).

export interface PreviewProblem {
  // What's wrong, for whoever reads it, one per line.
  lines: string[];
  // Whether the manifest may be the cause: no manifest gives the machine
  // more memory, nor fixes a call the PR's code answers with an error.
  repairable: boolean;
  // For the agent: the same, with the ports, and the logs of what went down.
  evidence: string;
}

export function crashLine(c: Pick<CrashedService, 'service' | 'exitCode' | 'oom'>): string {
  return c.oom ? `El servicio \`${c.service}\` se cayó por falta de memoria.` : `El servicio \`${c.service}\` se cayó (código ${c.exitCode}).`;
}

export function problemOf(found: BrowserFindings, crashed: CrashedService[], role: string): Omit<PreviewProblem, 'evidence'> | null {
  const lines = [
    ...found.unreachable.map((c) => `La página llama a \`${c}\`, una dirección a la que no llega quien abre la preview.`),
    ...(found.login ? [`El login de \`${role}\` no funcionó: ${found.login}.`] : []),
    ...found.failed.map((c) => `Falló \`${c}\`.`),
    ...found.serverErrors.map((c) => `La aplicación respondió con un error a \`${c}\`.`),
    ...crashed.map(crashLine),
  ];
  if (lines.length === 0) return null;

  // An address only this machine has is wrong whatever else happens; the
  // rest may only be the service that ran out of memory.
  const oom = crashed.some((c) => c.oom);
  const repairable = found.unreachable.length > 0 || (!oom && (found.login !== undefined || found.failed.length > 0));

  return { lines, repairable };
}

// Null when all is well, or when it couldn't be checked: a check that
// fails on its own never holds a preview.
export async function checkPreview(prNumber: number, session: AppSession, url: string, vars: AppVars): Promise<PreviewProblem | null> {
  try {
    const user = session.app.users[0];
    const found = await checkInBrowser(session, url, user);
    const crashed = await crashedServices(session.dir);
    const problem = problemOf(found, crashed, user.role);
    if (!problem) return null;

    const lines = problem.lines.map((line) => maskVars(line, vars));
    log.info(`preview pull request #${prNumber}: la comprobación encontró ${lines.length} problema(s): ${lines[0]}`);
    const published = Object.keys(session.ctx.publicPorts ?? {}).map((local) => `- ${publicUrl(Number(local), session.ctx)} → http://127.0.0.1:${local}`);
    const logs = await serviceLogs(
      session.dir,
      crashed.map((c) => c.service),
      vars,
    );
    const evidence = [
      ...lines,
      ...(found.pageErrors.length ? ['', 'Errores de JavaScript en la página:', ...found.pageErrors.map((e) => `- ${maskVars(e, vars)}`)] : []),
      '',
      'Los puertos de la aplicación en esta máquina:',
      describeServices(session.ctx),
      '',
      'Los que ve el navegador de quien prueba (ningún otro):',
      ...published,
      ...(logs ? ['', 'El final de los logs de los servicios caídos:', logs.slice(-4_000)] : []),
    ].join('\n');

    return { ...problem, lines, evidence };
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo comprobar si funciona, se entrega sin comprobar`, error);
    return null;
  }
}
