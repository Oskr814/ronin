import type { Access } from './types.js';

// Which repos a dashboard session sees (#106): since #834, only ronin's
// roles say it (access/team.ts's teamAccess). Administrators see every repo;
// anyone else, the ones of each workspace where their role isn't none. What
// GitHub lets the person do no longer counts: their account, connected in
// «Mis cuentas», is only to act on GitHub as them.

// Whether the session sees this repo.
export const sees = (access: Access, repo: string) => access.repos.some((r) => r.repo === repo);
