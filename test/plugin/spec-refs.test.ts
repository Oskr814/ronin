import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// What the skills say of the spec (#1355): a part and its code are
// understood without it, and the review checks the part's own criteria.
const skill = (name: string) => readFileSync(new URL(`../../plugin/skills/${name}/SKILL.md`, import.meta.url), 'utf8');

describe('the skills of a plan and its parts', () => {
  it('the plan writes what each requirement says, and leaves the requirements apart', () => {
    const plan = skill('plan-slices');

    expect(plan).toContain('Ni el título ni el detalle citan el spec');
    expect(plan).toContain('"covers":["R1","R2"]');
    expect(plan).not.toContain('Termina el título de cada slice con los requisitos');
  });

  it('the code and its pull request do not cite it', () => {
    const implement = skill('implement');

    expect(implement).toContain('El código se entiende sin el spec');
    expect(implement).not.toContain('una línea «Cubre:');
  });

  it("the review checks the part's criteria, and a citation in the code is a finding", () => {
    const review = skill('review-pr');

    expect(review).toContain('## Los criterios de la parte');
    expect(review).toContain('Una cita nueva a él');
    expect(review).not.toContain('Cubre:');
  });
});
