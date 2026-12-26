import { createContext, useContext } from 'react';
import type { Setup, Step, StepKey } from '@apps/dashboard/src/lib/first-steps.js';

// The tour over the pages of Ajustes (#1438): which step this page is on,
// for the balloons its parts bring.
export interface Tour {
  on: boolean;
  steps: Step[];
  // The step this page is on; null when they're all done, or there's no tour here.
  step: StepKey | null;
  // Every step is done.
  ready: boolean;
  setup: Setup | null;
  // A balloon for this step is on the page (shown or not); returns how to take it back.
  place(): () => void;
  // To the workspace's page, or the list, where the next step is chosen.
  next(): void;
  // Leaves the tour, back in Hoy.
  close(): void;
}

export const NO_TOUR: Tour = {
  on: false,
  steps: [],
  step: null,
  ready: false,
  setup: null,
  place: () => () => {},
  next: () => {},
  close: () => {},
};

export const TourContext = createContext<Tour>(NO_TOUR);
export const useTour = (): Tour => useContext(TourContext);
