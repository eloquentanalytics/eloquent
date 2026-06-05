export interface KeyMetadata {
  id: string;
  /** specialist who owns this key, or null for service keys */
  specialistId: string | null;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  revoked: boolean;
}

export interface KeyStore {
  createKey(opts?: { label?: string }): Promise<{ key: string; metadata: KeyMetadata }>;
  getByHash(hash: string): Promise<KeyMetadata | null>;
  listKeys(): Promise<KeyMetadata[]>;
  revokeById(id: string): Promise<KeyMetadata | null>;
  touchLastUsed(hash: string): Promise<void>;
}
