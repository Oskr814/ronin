import type { Connection, ExternalRef, IdempotencyKey, IdentityRef } from './common.js';

// The notify role (#501, §4): tell a person something, with quick actions.
// E-mail; later, Slack.

export interface NotifyCapabilities {
  // Buttons for quick actions. Without it, a message with actions throws
  // unsupported: the core puts the links in the text instead.
  actions: boolean;
}

export interface NotifyAction {
  label: string;
  url: string;
}

export interface Notification {
  subject: string;
  text: string;
  actions?: NotifyAction[];
}

export interface NotifyIntegration extends Connection<NotifyCapabilities> {
  // `to` is the person's account in this integration (an address, a Slack
  // user). Same key again: nothing is sent, and the same ref comes back.
  send(to: IdentityRef, message: Notification, key: IdempotencyKey): Promise<ExternalRef>;
}
