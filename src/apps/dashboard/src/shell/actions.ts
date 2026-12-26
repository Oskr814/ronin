import type { ShellActions } from './hooks.js';
import {
  goHome,
  movePr,
  openExploration,
  openExplorations,
  openExploreNow,
  openMeeting,
  openMeetings,
  openMetrics,
  openNewIssue,
  openProject,
  openRequest,
  openRequests,
  queryClient,
  openSettings,
  S,
  select,
  showLogin,
  toast,
  toggleKeysHelp,
  toHome,
  Unauthorized,
} from './state.js';
import { chatKey } from '@apps/dashboard/src/lib/chat/api.js';
import { openChat, revealChat, setWideShown } from './state/chat.js';

// A workspace's conversation is shown where no item is open (#1078): on Hoy,
// as if chosen in Conversaciones, with the chat shown.
function openConversation(id: string) {
  toHome();
  openChat(id);
  void queryClient.resetQueries({ queryKey: chatKey(null) });
  // Hoy leaves the column its room.
  setWideShown(false);
  revealChat();
}

// What the pages ask of the shell (hooks.ts): to go places and to say things.
export const shellActions: ShellActions = {
  toast,
  unauthorized: (message) => void showLogin(new Unauthorized(message)),
  openItem: (key) => void select(key),
  openRun(key, runId) {
    S.pendingRun = runId;
    void select(key);
  },
  openSettings: (section, login, filter, account, workspace) => openSettings(section, login ?? null, filter ?? null, account ?? null, workspace),
  openToday: () => goHome(),
  newIssue: (repo) => openNewIssue(repo),
  openPortalAccounts: () => openSettings('usuarios', null, 'portal'),
  openMetrics: (tab) => openMetrics(tab),
  openRequest: (n) => openRequest(n),
  openRequests: () => openRequests(),
  openConversation,
  openProject: (id) => openProject(id),
  openMeetings: () => openMeetings(),
  openMeeting: (n) => openMeeting(n),
  openExplorations: () => openExplorations(),
  openExploration: (repo, app) => openExploration(repo, app),
  exploreNow: (repo, app) => openExploreNow(repo, app),
  movePr,
  keysHelp: toggleKeysHelp,
};
