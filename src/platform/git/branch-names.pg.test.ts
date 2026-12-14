import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { clearBranchNames, nameBranch, refreshBranchNames, remoteBranchName, roninBranchName } from './branch-names.js';

// The names ronin's branches have on the repository (#991), kept in the
// database and read again by each process.
describe.skipIf(!TEST_DATABASE_URL)('the names of the branches', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
  });
  afterEach(() => clearBranchNames());
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  it('keeps the name the agent gave a branch, and another process reads it', async () => {
    await nameBranch('northwind/shoppingcart', 'ronin/eng-12/slice-1', 'feat/eng-12-exportar-pedidos-a-csv');
    clearBranchNames();

    await refreshBranchNames('northwind/shoppingcart');

    expect(roninBranchName('northwind/shoppingcart', 'feat/eng-12-exportar-pedidos-a-csv')).toBe('ronin/eng-12/slice-1');
    expect(remoteBranchName('northwind/shoppingcart', 'ronin/eng-12/slice-1')).toBe('feat/eng-12-exportar-pedidos-a-csv');
    expect(roninBranchName('contoso/contoso', 'feat/eng-12-exportar-pedidos-a-csv')).toBe('feat/eng-12-exportar-pedidos-a-csv');
    expect(remoteBranchName('northwind/shoppingcart', 'ronin/eng-12/slice-2')).toBe('ronin/eng-12/slice-2');
  });

  it("leaves ronin's own names and other people's branches as they are", async () => {
    await refreshBranchNames('northwind/shoppingcart');

    expect(roninBranchName('northwind/shoppingcart', 'ronin/552/slice-1')).toBe('ronin/552/slice-1');
    expect(roninBranchName('northwind/shoppingcart', 'feature/de-alguien')).toBe('feature/de-alguien');
  });
});
