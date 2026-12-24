import type { FindingCard } from '@apps/dashboard/src/pages/item/findingCards.js';

// A finding's severity as its chip shows it: an idea is polish.
export const sevClass = (f: FindingCard) => (f.tipo === 'idea' ? 'pulido' : f.gravedad);
export const sevLabel = (f: FindingCard) => (f.tipo === 'idea' ? 'idea' : f.gravedad);
