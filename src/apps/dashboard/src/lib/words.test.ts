import { describe, expect, it } from 'vitest';
import { capital, wordsOf } from './words.js';

describe("the dashboard's words for a change and an issue (#611)", () => {
  it("says them as the repo's integrations do", () => {
    const words = wordsOf({
      change: { one: 'merge request', many: 'merge requests', article: 'el', prefix: '!' },
      issue: { one: 'incidencia', many: 'incidencias', article: 'la', prefix: '' },
    });

    expect([words.change.the, words.change.of, words.change.ref(12)]).toEqual(['el merge request', 'del merge request', '!12']);
    expect([words.issue.a, words.issue.to, words.issue.ref('ENG-12')]).toEqual(['una incidencia', 'a la incidencia', 'ENG-12']);
  });

  it("says GitHub's for a repo it doesn't know yet", () => {
    const words = wordsOf(undefined);

    expect(capital(`${words.change.the} ${words.change.ref(849)}`)).toBe('El pull request #849');
  });
});
