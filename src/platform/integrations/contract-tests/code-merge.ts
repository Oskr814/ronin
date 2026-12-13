import { expect, it } from 'vitest';
import { sameIdentity } from '../contract/common.js';
import { expectIntegrationError } from './common.js';
import type { CodeContext } from './code-change.js';

// Merging (#970, contract/code.ts): as a person or as the connection, and
// what the base's rules say. Part of the code battery (code.ts).

export function describeChangeMerge({ h, open }: CodeContext): void {
  const code = () => h().integration;

  it('mergea con la cuenta de la conexión', async () => {
    const { ref } = await open();
    await h().world.approve(ref, h().person);

    await code().merge(ref, null);

    expect((await code().getChange(ref)).state).toBe('merged');
    expect(sameIdentity(await h().world.mergedBy(ref), code().actor.identity)).toBe(true);
  });

  it('mergea a nombre de la persona que se le da', async () => {
    const { ref } = await open();
    await h().world.approve(ref, h().person);

    await code().merge(ref, h().person);

    expect(sameIdentity(await h().world.mergedBy(ref), h().person)).toBe(true);
  });

  it('si las reglas de la base no se cumplen, dice conflict y no mergea', async () => {
    const { ref } = await open();
    await h().world.requireApprovals(h().base, 1);

    await expectIntegrationError(code().merge(ref, null), 'conflict');

    expect((await code().getChange(ref)).state).toBe('open');
  });

  it('con overrideRules mergea aunque las reglas de la base no se cumplan', async () => {
    const { ref } = await open();
    await h().world.requireApprovals(h().base, 1);

    await code().merge(ref, null, { overrideRules: true });

    expect((await code().getChange(ref)).state).toBe('merged');
  });

  it('da la referencia de un cambio por su número', async () => {
    const { ref } = await open();
    const number = Number(/(\d+)$/.exec(ref.id)![1]);

    const built = code().changeRef(h().project, number);

    expect(built).toMatchObject({ connectionId: ref.connectionId, kind: ref.kind, id: ref.id });
    expect((await code().getChange(built)).ref.id).toBe(ref.id);
  });
}
