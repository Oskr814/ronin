import { expect, it } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import { seedWorkspace } from '@domains/workspaces/testing.js';
import { workspaceRef, workspaceRefs } from '../manage.js';

// The workspace that Acceso and Usuarios get (#833): read here, in Ajustes,
// and passed to access. Invented repos.
const db = useTestDb();
const ENTRIES = [
  { productRepo: 'northwind/shoppingcart', productRepoPath: '/sc' },
  { productRepo: 'Contoso/contoso', productRepoPath: '/bm' },
];

it('reads a workspace by its slug, with its name and repos', async () => {
  await seedWorkspace(db(), ENTRIES);

  const refs = await workspaceRefs();
  const ref = await workspaceRef('default');

  expect(refs).toEqual([ref]);
  expect(ref).toEqual({ slug: 'default', name: 'ronin', repos: ['Contoso/contoso', 'northwind/shoppingcart'] });
});

it("refuses a workspace that isn't there", async () => {
  await expect(workspaceRef('contoso')).rejects.toMatchObject({ message: 'No hay un workspace contoso.', status: 404 });
});
