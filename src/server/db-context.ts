import { AsyncLocalStorage } from "node:async_hooks";

export type DatabasePrincipal = {
  userId?: string;
  role?: string;
  scopeNodeId?: string | null;
  loginUsername?: string;
  receiptToken?: string;
  system?: boolean;
};

const storage = new AsyncLocalStorage<DatabasePrincipal>();

export function withDatabaseContext<T>(run: () => Promise<T>): Promise<T> {
  return storage.run({}, run);
}

export function setDatabasePrincipal(principal: DatabasePrincipal) {
  const current = storage.getStore();
  if (current) Object.assign(current, principal);
}

export function getDatabasePrincipal() {
  return storage.getStore();
}
