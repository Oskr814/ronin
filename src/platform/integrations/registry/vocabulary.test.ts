import { describe, expect, it } from 'vitest';
import { GITHUB_VOCABULARY, NEUTRAL_VOCABULARY, vocabularyOf } from './vocabulary.js';

describe('the vocabulary of the integrations (#611)', () => {
  it('names a change and an issue as their integration does', () => {
    expect(GITHUB_VOCABULARY.change).toMatchObject({ one: 'pull request', many: 'pull requests', prefix: '#' });

    expect(vocabularyOf('gitlab', 'jira')).toEqual({
      change: { one: 'merge request', many: 'merge requests', article: 'el', prefix: '!' },
      issue: { one: 'incidencia', many: 'incidencias', article: 'la', prefix: '', numbered: '#' },
    });
  });

  it("gives a numbered issue the code host's prefix where the tracker has keys of its own (#970)", () => {
    // Act
    const linear = vocabularyOf('github', 'linear');
    const github = vocabularyOf('github', 'github');

    // Assert
    expect(linear.issue).toMatchObject({ prefix: '', numbered: '#' });
    expect(github.issue).not.toHaveProperty('numbered');
  });

  it("says «cambio» where it doesn't know the code's integration", () => {
    const words = vocabularyOf(null, 'linear');

    expect(words.change).toEqual(NEUTRAL_VOCABULARY.change);
    expect(words.issue).toMatchObject({ one: 'issue', prefix: '' });
  });
});
