import { describe, expect, it } from 'vitest';
import { notifyChange, onChange, type Change } from './changes.js';

describe('changes', () => {
  it('tells every listener, until it stops listening', () => {
    const heard: Change[] = [];
    const stop = onChange((change) => heard.push(change));

    notifyChange({ type: 'workspaces' });
    stop();
    notifyChange({ type: 'github', repo: 'acme/app' });

    expect(heard).toEqual([{ type: 'workspaces' }]);
  });
});
