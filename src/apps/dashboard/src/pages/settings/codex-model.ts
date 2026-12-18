// The installation's Codex accounts (#1019): its login, its plan and its windows.
export interface CodexWindow {
  utilization: number;
  minutes: number | null;
  resetsAt: string | null;
}
export interface CodexLogin {
  account: string;
  step: 'waiting' | 'done' | 'failed' | 'expired' | 'cancelled';
  url?: string;
  code?: string;
  expiresAt?: string;
  error?: string;
  startedAt: string;
}
export interface CodexAccount {
  connection: string;
  account: string;
  workspaces: string[];
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  quota: { state: 'available' | 'exhausted' | 'unknown'; resetAt?: string; resetEstimated?: boolean; measuredAt?: string; windows: CodexWindow[] } | null;
  lostAt: string | null;
  login: CodexLogin | null;
}
export interface CodexAccounts {
  accounts: CodexAccount[];
}
