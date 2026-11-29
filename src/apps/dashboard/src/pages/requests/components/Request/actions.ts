import { createContext, useContext } from 'react';

// What a request's tabs do on the page around them: show another tab, open
// a run in Corridas, or an image in the lightbox.
export interface Actions {
  tab(tab: string): void;
  run(runId: string): void;
  zoom(file: string): void;
}
export const ActionsContext = createContext<Actions>({ tab() {}, run() {}, zoom() {} });
export const useActions = () => useContext(ActionsContext);
