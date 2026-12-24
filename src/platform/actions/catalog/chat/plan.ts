import { z } from 'zod';
import { hasMention } from '@platform/actions/mention.js';
import { covers, withoutCitations } from '@platform/actions/spec-refs.js';

// The parts of a plan already made (#1241): one changed, added or removed,
// each on a card that the person confirms. No button of the page:
// apps/api/dashboard/chat/actions/plan-change.ts. Their limits are the plan's own (tasks.set).

const noMention = (s: string) => !hasMention(s);
const MENTION = { message: 'no se puede escribir @ seguido de un nombre' };

const partNumber = z.number().int().min(1).max(30);

const title = withoutCitations(
  z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((s) => !s.includes('\n'), { message: 'el título va en una línea' })
    .refine(noMention, MENTION),
);

const body = withoutCitations(z.string().trim().min(1).max(6_000).refine(noMention, MENTION));

const dependsOn = z.array(partNumber).max(30);

const DETAIL = 'en Markdown, que se entiende sin el spec: qué hace, sus criterios de aceptación, los archivos o zonas que toca y sus pruebas';

export const PLAN_CHAT_ACTIONS = {
  'plan.edit-part': {
    summary:
      'Pide cambiar una parte del plan que todavía no empezó: su título, su detalle, de qué partes depende o qué requisitos cubre. Solo va lo que cambia. Lee antes el plan con read.plan: el detalle nuevo reemplaza al anterior entero. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z
      .object({
        part: partNumber.describe('El número de la parte'),
        title: title.optional(),
        body: body.optional().describe(`El detalle completo como queda, ${DETAIL}`),
        dependsOn: dependsOn.optional().describe('Las partes anteriores de las que depende, por su número; [] si de ninguna'),
        covers: covers.optional(),
      })
      .strict()
      .refine((i) => i.title !== undefined || i.body !== undefined || i.dependsOn !== undefined || i.covers !== undefined, {
        message: 'falta qué cambia: title, body, dependsOn o covers',
      }),
  },
  'plan.add-part': {
    summary:
      'Pide agregar una parte al plan, al final o en un lugar: las siguientes corren un número. Nunca antes de una que ya empezó. Lee antes el plan con read.plan. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z
      .object({
        at: partNumber.optional().describe('El número que toma la parte nueva; sin él, va al final'),
        title,
        body: body.describe(`Su detalle, ${DETAIL}`),
        dependsOn: dependsOn.default([]).describe('Las partes anteriores de las que depende, por su número'),
        covers: covers.optional(),
      })
      .strict(),
  },
  'plan.remove-part': {
    summary:
      'Pide quitar del plan una parte que todavía no empezó y de la que no depende otra: las siguientes corren un número. Se hace en el momento y queda una tarjeta con lo que se hizo.',
    input: z.object({ part: partNumber.describe('El número de la parte') }).strict(),
  },
  // Only there with a plan, unlike the other reads (chat/offered.ts).
  'read.plan': {
    summary:
      'Lee el plan de este trabajo: sus partes con su número, su título, su detalle, de cuáles depende cada una, qué requisitos del spec cubre y si se puede cambiar. Solo lee. Se hace en el momento.',
    input: z.object({}).strict(),
  },
} as const;

export const PLAN_CHAT_ACTION_OF = {
  'plan.edit-part': { action: 'plan-edit-part', card: true },
  'plan.add-part': { action: 'plan-add-part', card: true },
  'plan.remove-part': { action: 'plan-remove-part', card: true },
  'read.plan': { action: 'plan-read', card: false },
} as const satisfies Record<keyof typeof PLAN_CHAT_ACTIONS, { action: string; card: boolean }>;
