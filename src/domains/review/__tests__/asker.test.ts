import { describe, expect, it } from 'vitest';
import { onlyAsker } from '../asker.js';

describe('onlyAsker', () => {
  it('is who asked, by the account they asked with', () => {
    const fromDashboard = onlyAsker([
      { kind: 'command', authorLogin: 'ana' },
      { kind: 'command', authorLogin: 'ana' },
    ]);
    const fromGithub = onlyAsker([{ kind: 'issue', authorLogin: 'ana-dev' }]);

    expect(fromDashboard).toEqual({ login: 'ana' });
    expect(fromGithub).toEqual({ github: 'ana-dev' });
  });

  it('is nobody when several asked, or nobody did', () => {
    const several = onlyAsker([
      { kind: 'command', authorLogin: 'ana' },
      { kind: 'command', authorLogin: 'luis' },
    ]);

    expect(several).toBeUndefined();
    expect(onlyAsker([])).toBeUndefined();
  });
});
