import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api } from '../services/api';
import {
  ADMIN_LEGACY_UNTRUSTED_KEYS,
  type AdminRole,
  classifyAdminMeError,
  clearAdminStorage,
  parseAdminMeResponse,
  shouldClearAdminOnStorageEvent,
} from '../utils/authState';

export type { AdminRole };

interface AuthContextType {
  token: string | null;
  role: AdminRole;
  adminName: string;
  email: string;
  loading: boolean;
  authError: string | null;
  login: (token: string, role: AdminRole, name: string, email?: string) => void;
  logout: () => void;
  retryAuth: () => void;
  isAuthenticated: boolean;
  isSuperAdmin: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

function isTokenExpired(token: string | null): boolean {
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function readInitialAdminToken(): string | null {
  // Always discard legacy untrusted role/name keys if present.
  for (const key of ADMIN_LEGACY_UNTRUSTED_KEYS) {
    localStorage.removeItem(key);
  }
  const stored = localStorage.getItem('admin_token');
  if (!stored || isTokenExpired(stored)) {
    if (stored) clearAdminStorage(localStorage);
    return null;
  }
  return stored;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(() => readInitialAdminToken());
  // Role and identity live strictly in memory, hydrated from GET /api/admin/me (never localStorage).
  const [role, setRole] = useState<AdminRole>(null);
  const [adminName, setAdminName] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState<boolean>(() => Boolean(readInitialAdminToken()));
  const [authError, setAuthError] = useState<string | null>(null);
  const [verifyNonce, setVerifyNonce] = useState(0);

  const clearState = useCallback(() => {
    clearAdminStorage(localStorage);
    setToken(null);
    setRole(null);
    setAdminName('');
    setEmail('');
    setAuthError(null);
    setLoading(false);
  }, []);

  // Verify existing token against live GET /api/admin/me on mount and retry.
  useEffect(() => {
    if (!token) {
      setRole(null);
      setAdminName('');
      setEmail('');
      setAuthError(null);
      setLoading(false);
      return;
    }
    // If login() just populated role from POST /auth/login response on this session,
    // skip re-fetching unless user explicitly retried.
    if (role && verifyNonce === 0) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setAuthError(null);

    api
      .getMe(token)
      .then((data) => {
        if (cancelled) return;
        const identity = parseAdminMeResponse(data);
        if (!identity) {
          clearState();
          return;
        }
        setRole(identity.role);
        setAdminName(identity.name);
        setEmail(identity.email);
        setAuthError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const outcome = classifyAdminMeError(err);
        if (outcome.kind === 'unauthorized') {
          clearState();
        } else if (outcome.kind === 'retry') {
          // Keep token intact on transient network/5xx error and let user retry.
          setAuthError(outcome.message);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, verifyNonce, clearState]);

  // Cross-tab logout sync: clearing admin_token in another tab clears this tab immediately.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (shouldClearAdminOnStorageEvent(e.key, e.newValue)) {
        clearState();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [clearState]);

  const login = (newToken: string, newRole: AdminRole, name: string, userEmail = '') => {
    for (const key of ADMIN_LEGACY_UNTRUSTED_KEYS) {
      localStorage.removeItem(key);
    }
    localStorage.setItem('admin_token', newToken);
    setToken(newToken);
    setRole(newRole);
    setAdminName(name);
    setEmail(userEmail);
    setAuthError(null);
    setLoading(false);
    setVerifyNonce(0);
  };

  const logout = () => {
    clearState();
  };

  const retryAuth = () => {
    setVerifyNonce((n) => n + 1);
  };

  return (
    <AuthContext.Provider
      value={{
        token,
        role,
        adminName: adminName || 'Admin',
        email,
        loading,
        authError,
        login,
        logout,
        retryAuth,
        isAuthenticated: Boolean(token && role),
        isSuperAdmin: role === 'Super Admin',
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
