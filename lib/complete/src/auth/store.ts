export interface KeyMetadata {
  id: string;
  /** specialist who owns this key, or null for service keys */
  specialistId: string | null;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  revoked: boolean;
}

/**
 * Optional per-call context. Currently only carries the upstream Hono
 * `requestId` so the HTTP-delegated KeyStore backend (AccountKeyStore +
 * AccountClient) can stamp `X-Request-Id` on the complete -> account hop
 * and emit a correlated `outbound_request` log line.
 */
export interface KeyStoreCallCtx {
  requestId?: string;
}

export interface KeyStore {
  createKey(opts?: { label?: string }, ctx?: KeyStoreCallCtx): Promise<{ key: string; metadata: KeyMetadata }>;
  getByHash(hash: string): Promise<KeyMetadata | null>;
  listKeys(ctx?: KeyStoreCallCtx): Promise<KeyMetadata[]>;
  revokeById(id: string, ctx?: KeyStoreCallCtx): Promise<KeyMetadata | null>;
  touchLastUsed(hash: string): Promise<void>;
}
