import type { WorkState } from '@platform/db/schema.js';

// A runner keeps a work while it's being worked: in progress or in review,
// without a block that stops it.
export const WORKING: WorkState[] = ['in_progress', 'in_review'];
