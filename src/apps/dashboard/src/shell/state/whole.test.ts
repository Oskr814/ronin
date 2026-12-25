// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { S } from './store.js';
import { closeWhole, openWhole, wholeFromQuery, wholeUrl } from './whole.js';
import { followPath } from './routes.js';

// The address of a file shown whole in Archivos (#1146).

const KEY = 'acme/tienda#50';
const sha = 'a'.repeat(40);
const back = () => new Promise<void>((done) => addEventListener('popstate', () => done(), { once: true }));
const shown = () => new URLSearchParams(location.search).get('file');

beforeEach(() => {
  S.whole = {};
  S.doc = { [KEY]: 'files' };
  S.sel = KEY;
  history.pushState(null, '', '/acme/tienda/issues/50?tab=files');
});

describe('a file shown whole, in the address', () => {
  it('says the file, the commit and the line, and is read back', () => {
    const url = wholeUrl(KEY, { path: 'src/con espacio.ts', sha, line: 12 });

    const read = wholeFromQuery(new URL(url, 'http://x').searchParams);

    expect(url).toContain('/acme/tienda/issues/50?tab=files&file=');
    expect(read).toEqual({ path: 'src/con espacio.ts', sha, line: 12 });
    expect(S.whole).toEqual({});
  });

  it('takes nothing without a whole commit, nor a line that is not one', () => {
    const query = (q: string) => wholeFromQuery(new URLSearchParams(q));

    expect(query(`file=a.ts`)).toBeNull();
    expect(query('file=a.ts&at=main')).toBeNull();
    expect(query(`file=a.ts&at=${sha}&line=-3`)).toEqual({ path: 'a.ts', sha });
  });

  it("goes back to the changes in one step, whatever was opened from it, with the browser's Back", async () => {
    addEventListener('popstate', followPath, { once: true });
    const steps = history.length;

    openWhole(KEY, { path: 'a.ts', sha });
    openWhole(KEY, { path: 'b.ts', sha });
    openWhole(KEY, { path: 'b.ts', sha, line: 3 });
    const during = [shown(), history.length - steps];
    const gone = back();
    history.back();
    await gone;

    expect(during).toEqual(['b.ts', 1]);
    expect(shown()).toBeNull();
    expect(S.whole).toEqual({});
  });

  it('undoes its step when it is closed, and only leaves the address when it was opened by a link', async () => {
    openWhole(KEY, { path: 'a.ts', sha });
    const gone = back();
    closeWhole(KEY, { back: true });
    await gone;
    const closed = shown();

    history.replaceState(null, '', wholeUrl(KEY, { path: 'a.ts', sha }));
    S.whole[KEY] = { path: 'a.ts', sha };
    closeWhole(KEY, { back: true });

    expect(closed).toBeNull();
    expect(shown()).toBeNull();
    expect(location.pathname).toBe('/acme/tienda/issues/50');
  });

  it('is only of Archivos: another tab leaves it out', () => {
    S.whole[KEY] = { path: 'a.ts', sha };

    const url = wholeUrl(KEY, S.whole[KEY]!);
    S.doc[KEY] = 'issue';
    openWhole('acme/tienda#51', { path: 'c.ts', sha });

    expect(url).toContain('file=a.ts');
    expect(shown()).toBeNull();
  });
});
