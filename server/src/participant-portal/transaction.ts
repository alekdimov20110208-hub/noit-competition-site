// SPDX-License-Identifier: GPL-3.0-only
import {
  inTransaction,
  type TransactionPool,
  type TransactionDatabase,
} from "../db/transaction.ts";

export interface PortalGuard {
  check(tx: TransactionDatabase): Promise<void>;
  finish(tx: TransactionDatabase): Promise<void>;
}

// Scope the check to the portal's own repositories. Shared rate charges still
// commit separately, including on rejected commands. Never lease a second
// connection while a portal transaction is in progress.
const guards = new WeakMap<TransactionPool, PortalGuard>();
export function guardedPortalPool(
  database: TransactionPool,
  guard: PortalGuard,
) {
  const pool = Object.freeze({ connect: () => database.connect() });
  guards.set(pool, guard);
  return pool;
}
export function hasGuard(pool: TransactionPool) {
  return guards.has(pool);
}
export function portalTransaction<T>(
  pool: TransactionPool,
  work: (tx: TransactionDatabase) => Promise<T>,
) {
  const guard = guards.get(pool);
  if (!guard) return inTransaction(pool, work);
  return inTransaction(pool, async (tx) => {
    await guard.check(tx);
    const value = await work(tx);
    await guard.finish(tx);
    return value;
  });
}
