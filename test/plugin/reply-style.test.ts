import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPLY_STYLE_RULE } from '@platform/agents/prompts.js';

// #678: one norm for everything ronin publishes. Every run with actions gets
// it in its prompt (agent-task.ts); every skill that writes on GitHub
// points to it instead of keeping its own version.
const SKILLS = join(import.meta.dirname, '../../plugin/skills');
const PUBLISHES = /pr\.comment|pr\.reply|issue\.comment|issue\.create/;

describe('the norm of what ronin publishes', () => {
  it('is cited by every skill that writes on GitHub', () => {
    const skills = readdirSync(SKILLS).map((name) => ({ name, text: readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8') }));

    const missing = skills.filter((s) => PUBLISHES.test(s.text) && !s.text.includes('«Norma de lo que publicas»')).map((s) => s.name);

    expect(missing).toEqual([]);
  });

  it('is the one the skills name, and says the result goes first', () => {
    expect(REPLY_STYLE_RULE.startsWith('Norma de lo que publicas')).toBe(true);
    expect(REPLY_STYLE_RULE).toContain('Primero el resultado');
  });
});
