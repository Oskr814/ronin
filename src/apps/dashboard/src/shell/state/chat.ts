import { changed, S, type ChatLayout } from './store.js';

// The chat with ronin in the right column (#1078): beside the page, over the
// whole center, or hidden with a button on the edge to show it. Its view
// and its width are remembered per browser, like the rail. Where it has no
// room of its own (a window of 1180 px or less, a page that takes the
// column), it starts hidden and, shown, goes over the page.

const CHAT_KEY = 'ronin-chat';
export const CHAT_MIN_W = 300;
export const CHAT_MAX_W = 640;
const VIEWS: ChatLayout[] = ['side', 'full', 'hidden'];

try {
  const saved = JSON.parse(localStorage.getItem(CHAT_KEY) ?? '{}') as { view?: ChatLayout; width?: number };
  if (saved.view && VIEWS.includes(saved.view)) S.chat.view = saved.view;
  if (typeof saved.width === 'number') S.chat.width = chatWidth(saved.width);
} catch {
  /* sin storage */
}

function save() {
  try {
    localStorage.setItem(CHAT_KEY, JSON.stringify({ view: S.chat.view, width: S.chat.width }));
  } catch {
    /* sin storage */
  }
}

export function chatWidth(px: number): number {
  return Math.min(CHAT_MAX_W, Math.max(CHAT_MIN_W, Math.round(px)));
}

const narrow = () => typeof matchMedia === 'function' && Boolean(matchMedia('(max-width: 1180px)')?.matches);

// Where it has no room of its own: it goes over the page.
export const chatOverlays = (wide: boolean) => narrow() || wide;

export function chatShown(wide: boolean): boolean {
  if (S.chat.view === 'full') return true;

  return chatOverlays(wide) ? S.chat.over : S.chat.view === 'side';
}

// The shell's class for it.
export function chatClass(wide: boolean): string {
  if (S.chat.view === 'full') return ' chat-full';
  if (chatOverlays(wide)) return S.chat.over ? ' chat-over' : ' chat-hidden';

  return S.chat.view === 'hidden' ? ' chat-hidden' : '';
}

export function showChat(wide: boolean) {
  if (chatOverlays(wide)) S.chat.over = true;
  else S.chat.view = 'side';
  save();
  changed();
  // To write at once.
  focusText();
}

export function hideChat(wide: boolean) {
  if (S.chat.view === 'full' || !chatOverlays(wide)) S.chat.view = 'hidden';
  S.chat.over = false;
  save();
  changed();
}

// The page in sight, for what the chat opens in it: over it, the chat goes; beside it, it stays.
export function uncoverPage() {
  if (S.chat.view === 'full') S.chat.view = 'side';
  S.chat.over = false;
  save();
  changed();
}

// Whether the page shown takes the right column's room, as the shell last
// drew it: for what opens the chat from inside a page (#1080).
let wideShown = false;

export function setWideShown(wide: boolean) {
  wideShown = wide;
}

// Shown, or the box focused if it already was.
export function revealChat() {
  if (!chatShown(wideShown)) showChat(wideShown);
  else focusText();
}

export function toggleChat(wide: boolean) {
  if (chatShown(wide)) hideChat(wide);
  else showChat(wide);
}

export function toggleChatFull() {
  S.chat.view = S.chat.view === 'full' ? 'side' : 'full';
  S.chat.over = false;
  save();
  changed();
}

export function setChatWidth(px: number) {
  S.chat.width = chatWidth(px);
  save();
  changed();
}

// Conversación nueva: the workspace's, empty again.
export function newChat() {
  S.chat.conversation = null;
  changed();
}

// One of the person's own in the workspace, chosen in Conversaciones.
export function openChat(conversation: string) {
  S.chat.conversation = conversation;
  changed();
}

// The workspace's conversation the first message started.
export function chatStarted(conversation: string) {
  if (S.chat.conversation === conversation) return;

  S.chat.conversation = conversation;
  changed();
}

// Once it's drawn. On the page it was asked from: a test's may be gone by then.
export function focusText(): void {
  const page = document;
  window.setTimeout(() => page.getElementById('chat-text')?.focus(), 0);
}
