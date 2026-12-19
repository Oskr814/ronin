// Alt+Shift+R hides the chat, seal and all, and shows it again. By the key's
// place (code), not its letter: on a Mac, Alt changes the letter.
export const isHideShortcut = (e: KeyboardEvent) => e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyR';
