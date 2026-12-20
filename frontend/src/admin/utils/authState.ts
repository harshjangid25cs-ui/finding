export type AdminRole = 'Super Admin' | 'Admin' | null;

export interface AdminIdentity {
  id: string;
  name: string;
  role: Exclude<AdminRole, null>;
  email: string;
}

export type AdminMeOutcome =
  | { kind: 'ok'; identity: AdminIdentity }
  | { kind: 'unauthorized' }
  | { kind: 'retry'; message: string };

/**
 * Classifies a `/api/admin/me` failure.
 * - 401/403 must clear the admin token and return to login.
 * - Network errors and 5xx must keep the token and show a retry state (no forced logout).
 */
export function classifyAdminMeError(err: unknown): AdminMeOutcome {
  const status = (err as any)?.status;
  if (status === 401 || status === 403) {
    return { kind: 'unauthorized' };
  }
  return {
    kind: 'retry',
    message: 'Unable to verify your admin session right now. Please check your connection and retry.',
  };
}

/**
 * Validates the server response from GET /api/admin/me.
 * Never defaults missing/unknown roles to Super Admin.
 */
export function parseAdminMeResponse(data: any): AdminIdentity | null {
  if (!data || typeof data !== 'object') return null;
  if (data.role !== 'Admin' && data.role !== 'Super Admin') return null;
  if (typeof data.id !== 'string' || !data.id) return null;
  return {
    id: data.id,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Admin',
    role: data.role,
    email: typeof data.email === 'string' ? data.email : '',
  };
}

export const ADMIN_LEGACY_UNTRUSTED_KEYS = ['admin_role', 'admin_name'] as const;

export function clearAdminStorage(storage: Pick<Storage, 'removeItem'>) {
  storage.removeItem('admin_token');
  for (const key of ADMIN_LEGACY_UNTRUSTED_KEYS) {
    storage.removeItem(key);
  }
}

export function shouldClearAdminOnStorageEvent(key: string | null, newValue: string | null): boolean {
  return key === null || (key === 'admin_token' && !newValue);
}
