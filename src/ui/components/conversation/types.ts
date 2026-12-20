// A message of a conversation with ronin (#841), as the tablero and the
// portal show it: the spec's, a request's, a meeting's, a presentation's
// questions. Each conversation maps its own messages to this one.

export type MessageStatus =
  // A person's: waiting for ronin to take it, told to it in the middle of an answer (#931), or taken.
  | 'queued'
  | 'told'
  | 'taken'
  // ronin's: answering, answered, or it couldn't.
  | 'working'
  | 'done'
  | 'failed'
  // A line of the conversation's own: «Se detuvo el spec», «Sin cuota…».
  | 'notice';

export interface MessageFile {
  name: string;
  // Bytes.
  size?: number;
  // Where it opens; none for one still on its way.
  href?: string;
}

export interface Message {
  // Unique in its conversation: the React key, and data-n on the page.
  id: string;
  // As the page names them.
  author: string;
  // ronin's, on the left; a person's on the right.
  fromAgent: boolean;
  // Someone of the team writing to the person who asked (the portal, #353):
  // neither ronin's nor the reader's own, drawn apart.
  team?: boolean;
  at: string;
  text: string;
  status: MessageStatus;
  // What ronin does while it answers.
  steps?: string[];
  // What ronin said between its steps (#1219): folded with them, apart from its answer.
  said?: string;
  files?: MessageFile[];
  // After when, or under ronin's: what the message itself says of it («Prototipo 1 · v3»).
  note?: string;
}

// Its size as a person reads it.
export const fileSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
