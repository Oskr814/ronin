import type { ReactNode } from 'react';
import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { Dot, runTitle } from '@apps/dashboard/src/lib/runs.js';
import { ago } from '@ui/time.js';
import { firstName, ICON, REPRODUCTIONS, STATUS, type Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { useActions } from './actions.js';
import { DevDecide } from './DevDecide.js';
import { Expiry } from './Expiry.js';
import { TeamClose } from './TeamClose.js';

// What it waits on now, and who has to do it.
export function Now({ d }: { d: Detail }) {
  const shell = useShell();
  const actions = useActions();
  const w = useWords()(d.repo);
  // «el pull request #12».
  const pr = (number: number) => `${w.change.the} ${w.change.ref(number)}`;
  const who = firstName(d.person);
  const running = d.runs.find((run) => run.state === 'running');
  const lastEvent = d.activity.entries.flatMap((e) => (e.type === 'event' ? [e.event] : [])).at(-1);
  // Every card ends with when it expires and Cerrar pedido, where they apply (#404).
  const card = (cls: string, k: ReactNode, t: string, body: ReactNode = null, acts: ReactNode = null) => (
    <div className={`pd-now ${cls}`}>
      <div className="k">{k}</div>
      <div className="t">{t}</div>
      {body}
      <Expiry d={d} />
      {acts && <div className="acts">{acts}</div>}
      <TeamClose d={d} />
    </div>
  );
  const open = (number: number, label: string) => (
    <button className="btn-s" onClick={() => shell.openItem(`${d.repo}#${number}`)}>
      {label}
    </button>
  );
  const desc = (text: string) => <div className="d">{text}</div>;
  // Its issue, opened in the tablero with its actions: in GitHub or in
  // another tracker (#501, B7d); there, if the tablero doesn't have it.
  const work = d.work;
  const issue = d.issue
    ? { name: `#${d.issue.number}`, open: open(d.issue.number, `Abrir #${d.issue.number}`) }
    : work
      ? {
          name: work.key,
          open: d.workItem ? (
            <button className="btn-s" onClick={() => shell.openItem(d.workItem!)}>
              Abrir {work.key}
            </button>
          ) : (
            <a className="btn-s" href={work.url} target="_blank" rel="noopener">
              Abrir {work.key}
            </a>
          ),
        }
      : null;
  if (running) {
    return card(
      'running',
      <>
        <Dot cls="live" /> Ahora · en curso
      </>,
      `${runTitle(running)}${running.issueNumber ? ` en #${running.issueNumber}` : running.prNumber ? ` en ${pr(running.prNumber)}` : ''}`,
      <div className="feed">{running.lastStep ? `▸ ${running.lastStep}` : 'Arrancando…'}</div>,
      <button className="btn-s" onClick={() => actions.run(running.runId)}>
        Ver la corrida
      </button>,
    );
  }
  if (d.waitsOn === 'ronin' && lastEvent?.kind === 'failed') {
    return card(
      'failed',
      'Ahora · falló lo último que se hizo',
      'El tick lanza otro worker en su próxima vuelta',
      <div className="err">{lastEvent.error}</div>,
    );
  }
  const k = <>{ICON.wait} Ahora</>;
  // Who chose to deploy it (#353), when ronin could approve its PR as them.
  const approvedAs = d.activity.entries.some((e) => e.type === 'event' && e.event.kind === 'pr-approved' && e.event.ok && e.event.number === d.pr);
  const deployed = d.devDecision?.kind === 'deploy' && approvedAs ? d.devDecision.by : null;
  switch (d.status) {
    case 'thinking':
      return card('running', k, 'En cola para leerlo', desc('Espera un lugar para el agente.'));
    case 'minor':
      return card(
        'running',
        k,
        lastEvent?.kind === 'waiting' ? 'El prototipo espera turno: ya hay tantas aplicaciones arriba como se admiten' : 'En cola para armar el prototipo',
      );
    case 'reproducing':
      return card(
        'running',
        k,
        lastEvent?.kind === 'waiting' ? 'La reproducción espera turno: ya hay tantas aplicaciones arriba como se admiten' : 'En cola para reproducir el error',
        desc(
          `Levanta una copia de la aplicación con datos de prueba, sigue los pasos, escribe un test que falle y prueba el arreglo. Intento ${(d.bug?.reproductions.length ?? 0) + 1} de ${REPRODUCTIONS}.`,
        ),
      );
    case 'awaiting-dev':
      return <DevDecide d={d} />;
    case 'fixing':
      if (d.pr && deployed)
        return card(
          'waiting',
          k,
          `${capital(pr(d.pr))} se mergea con el CI en verde`,
          desc(`${deployed} eligió aprobarlo y desplegarlo, y se aprobó a su nombre. Al mergear, ${who} recibe “listo”.`),
          open(d.pr, `Abrir ${pr(d.pr)}`),
        );
      if (d.pr)
        return card(
          'waiting',
          k,
          `Espera que un dev apruebe ${pr(d.pr)}`,
          desc(
            `Es el arreglo del error, partiendo del test y el diff de la reproducción. Tiene el auto-merge activado: se mergea solo cuando lo aprueben y el CI esté verde. Al mergear, ${who} recibe “listo”.`,
          ),
          open(d.pr, `Abrir ${pr(d.pr)}`),
        );
      if (issue)
        return card(
          'running',
          k,
          `El arreglo se hace en ${issue.name}`,
          desc(`Lo reprodujo con un test que falla y el arreglo de prueba lo pasó a verde. ${who} no tiene que aprobar nada.`),
          issue.open,
        );
      return card('running', k, 'En cola para abrir el issue del arreglo');
    case 'asking':
      return card(
        'waiting',
        k,
        `Espera a ${who}: tiene una pregunta por responder`,
        desc(`Le escribió ${ago(d.messages.at(-1)?.at)} y le avisó por correo. Lleva ${d.questions} de 3 preguntas.`),
      );
    case 'answered':
      return card('', k, `Ya se le respondió a ${who}`, desc('Puede seguir escribiendo si necesita algo más.'));
    case 'interviewing':
      return card(
        'waiting',
        k,
        `Espera a ${who}: las preguntas de la entrevista`,
        desc(
          `Es para el equipo. Se le dejaron preguntas ${ago(d.messages.at(-1)?.at)} para que el issue llegue con las decisiones tomadas, y se le avisó por correo. Ronda ${d.interview?.rounds ?? 1} de 2. Si no responde, el pedido puede pasarse al equipo sin las respuestas.`,
        ),
      );
    case 'confirming':
      return card('waiting', k, `Espera a ${who}: confirmar lo que se entendió`, desc('Al confirmarlo pasa al equipo, con sus respuestas y el resumen.'));
    case 'proposed': {
      const left = 3 - d.prototypes.length - d.proposals;
      // A proposal in words only (#409): since ronin's last message.
      const shown = d.worded ? d.messages.filter((m) => m.from === 'ronin').at(-1)?.at : d.prototypes.at(-1)?.at;
      return card(
        'waiting',
        k,
        d.worded
          ? `Espera a ${who}: aprobar la propuesta, pedir un ajuste o pasarla al equipo`
          : `Espera a ${who}: aprobar el prototipo, pedir un ajuste o pasarlo al equipo`,
        desc(
          `${d.worded ? 'Se la propuso sin prototipo' : 'Se lo mostró'} ${ago(shown)} y le avisó por correo. ${left > 0 ? `Le ${left === 1 ? 'queda 1 ajuste' : `quedan ${left} ajustes`}.` : 'No le quedan ajustes.'}`,
        ),
      );
    }
    case 'approved':
      if (d.pr && deployed)
        return card(
          'waiting',
          k,
          `${capital(pr(d.pr))} se mergea con el CI en verde`,
          desc(`${deployed} eligió aprobarlo y desplegarlo, y se aprobó a su nombre. Al mergear, ${who} recibe “listo, sale en la próxima actualización”.`),
          open(d.pr, `Abrir ${pr(d.pr)}`),
        );
      if (d.pr)
        return card(
          'waiting',
          k,
          `Espera que un dev apruebe ${pr(d.pr)}`,
          desc(
            `Tiene el auto-merge activado: se mergea solo cuando lo aprueben y el CI esté verde. Al mergear, ${who} recibe “listo, sale en la próxima actualización”.`,
          ),
          open(d.pr, `Abrir ${pr(d.pr)}`),
        );
      if (issue)
        return card('running', k, `El cambio se hace en ${issue.name}`, desc(`Se toma como cualquier issue delegado y abre ${w.change.the}.`), issue.open);
      return card('running', k, 'En cola para abrir el issue del cambio');
    case 'big':
      if (issue && d.pr)
        return card(
          'waiting',
          k,
          `Espera al equipo: ${pr(d.pr)} del issue ${issue.name}`,
          desc(`${who} recibe un correo cuando el issue se cierre. Mientras, no se hace nada más con este pedido.`),
          <>
            {open(d.pr, `Abrir ${pr(d.pr)}`)}
            {issue.open}
          </>,
        );
      // Done without a spec (#1467).
      if (issue && d.direct)
        return card('running', k, `Se está haciendo en ${issue.name}`, desc(`Sin un spec: lo eligió ${d.direct.by}, ${ago(d.direct.at)}.`), issue.open);
      // Nobody opened its PR yet: a dev decides whether ronin takes it.
      if (issue) return <DevDecide d={d} opens={issue.open} item={d.issue ? `${d.repo}#${d.issue.number}` : d.workItem} />;
      return card('running', k, 'En cola para abrir el issue del equipo');
    default: {
      const [, label] = STATUS[d.status] ?? ['', d.status];
      return card('closed', 'Cerrado', label);
    }
  }
}
