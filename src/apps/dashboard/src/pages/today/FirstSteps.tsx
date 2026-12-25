import { useState } from 'react';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { markReadySeen, nextStep, readySeen, setTour, stepPlace, stepsOf } from '@apps/dashboard/src/lib/first-steps.js';
import { useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';

type First = NonNullable<NonNullable<Snapshot['integrations']>['first']>;

// The card of Hoy while a workspace is being set up (#1438): one thing to
// do, and once it's ready, how to give it its first issue.

export function useFirstSteps(first: First | null | undefined) {
  const [seen, setSeen] = useState(false);
  const slug = first?.workspace?.slug;
  const ready = Boolean(first && !nextStep(stepsOf(first)));
  const show = Boolean(first) && !(ready && (seen || (slug && readySeen(slug))));

  return {
    show,
    hide: () => {
      if (slug) markReadySeen(slug);
      setSeen(true);
    },
  };
}

export function FirstStepsCard({ first, onHide }: { first: First; onHide: () => void }) {
  const shell = useShell();
  const admin = useSnapshot().access.admin;
  const steps = stepsOf(first);
  const next = nextStep(steps);
  const done = steps.filter((s) => s.done).length;
  const name = first.workspace?.name;
  const go = () => {
    if (!next) return;
    setTour(true);
    shell.openSettings('workspaces', stepPlace(next.key, first));
  };

  if (!admin)
    return (
      <div className="card fp-one" data-firststeps>
        <h2>Todavía no se toma trabajo</h2>
        <p className="note">Falta conectar un workspace. Un administrador lo hace en Ajustes → Workspaces.</p>
      </div>
    );

  if (!next)
    return (
      <div className="card fp-one" data-firststeps>
        <h2>{name} ya toma trabajo</h2>
        <p className="note">Abre un issue desde la barra lateral, o crea uno, y elige Delegar.</p>
        <div className="fp-acts">
          <button className="btn-s primary" onClick={() => shell.newIssue(first.repos[0]!)}>
            Nuevo issue
          </button>
          <button className="btn-s" onClick={onHide}>
            Entendido
          </button>
        </div>
      </div>
    );

  return (
    <div className="card fp-one" data-firststeps>
      <h2>{done ? `Sigue: ${next.title}` : 'Conecta tu primer workspace'}</h2>
      <p className="note">
        {done
          ? `${first.others ? `En ${name}. ` : ''}${next.help} ${done} de ${steps.length} pasos listos.`
          : 'Tu código, tus issues y un agente que haga los cambios. Se puede dejar y seguir después.'}
      </p>
      <div className="fp-acts">
        <button className="btn-s primary" onClick={go}>
          {done ? 'Continuar' : 'Empezar'}
        </button>
      </div>
    </div>
  );
}
