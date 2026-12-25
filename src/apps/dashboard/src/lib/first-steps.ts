import { useSyncExternalStore } from 'react';

// Primeros pasos (#1438): what a new workspace needs before it takes work,
// and in what order. The steps come from how the workspace is, never from
// what the person has clicked, so they can be done in another order or
// left for later. They name the role, not who provides it: each integration
// brings its own balloons (pages/settings/components/Tour), and another one
// doesn't change the steps.

export type StepKey = 'workspace' | 'code' | 'issues' | 'agent';

export interface Setup {
  workspace: { slug: string; name: string } | null;
  repos: readonly string[];
  missing: readonly string[];
}

export interface Step {
  key: StepKey;
  title: string;
  help: string;
  done: boolean;
}

export function stepsOf({ workspace, repos, missing }: Setup): Step[] {
  const lacks = (...what: string[]) => !workspace || what.some((m) => missing.includes(m));

  return [
    { key: 'workspace', title: 'Crear el workspace', help: 'Reúne los repositorios de un equipo con sus integraciones.', done: Boolean(workspace) },
    { key: 'code', title: 'Conectar el código', help: 'Dónde están los repositorios, y el primero.', done: !lacks('code') && repos.length > 0 },
    { key: 'issues', title: 'Elegir los issues', help: 'De dónde sale el trabajo.', done: !lacks('issues') },
    { key: 'agent', title: 'Conectar un agente', help: 'Quien lee el código y hace los cambios.', done: !lacks('agent', 'levels') },
  ];
}

export const nextStep = (steps: readonly Step[]): Step | undefined => steps.find((s) => !s.done);

// Where a step is done: `openSettings('workspaces', …)`.
export const stepPlace = (step: StepKey, setup: Setup): string | null => (step === 'workspace' ? null : (setup.workspace?.slug ?? null));

// ---------- whether the tour is on
// Kept in the tab: connecting a GitHub App leaves the dashboard and comes back.
const TOUR = 'ronin:tour';
const listeners = new Set<() => void>();

export const tourOn = (): boolean => sessionStorage.getItem(TOUR) === 'on';

export function setTour(on: boolean): void {
  if (on) sessionStorage.setItem(TOUR, 'on');
  else sessionStorage.removeItem(TOUR);
  for (const listener of listeners) listener();
}

export const useTourOn = (): boolean =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);

    return () => listeners.delete(listener);
  }, tourOn);

// ---------- the last card of Hoy, once read
const seenKey = (slug: string) => `ronin:first-steps-seen:${slug}`;

export const readySeen = (slug: string): boolean => localStorage.getItem(seenKey(slug)) !== null;
export const markReadySeen = (slug: string): void => localStorage.setItem(seenKey(slug), '1');
