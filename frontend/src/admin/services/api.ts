import {
  UserProfile,
  Confession,
  DashboardStats,
  ConnectionRequest,
  ChatThread,
  StaffAdmin,
  SystemSettings,
  AuditLog,
  SponsorCampaign,
} from '../types/models';
import { ADMIN_API_BASE_URL } from '../../config/api';

function getDefaultHeaders(storage?: Pick<Storage, 'getItem'>) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  const token = store?.getItem('admin_token') || store?.getItem('accessToken');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch {}
  return `${fallback} (HTTP ${res.status})`;
}

export interface AdminApiDeps {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'removeItem'>;
}

/**
 * Factory for the admin API client.
 * Never falls back to mock data in development or production — every failure
 * rejects with an explicit error message.
 */
export function createAdminApi(deps: AdminApiDeps = {}) {
  const BASE_URL = (deps.baseUrl ?? ADMIN_API_BASE_URL).replace(/\/+$/, '');
  const doFetch = deps.fetchImpl ?? fetch;

  const getStore = () =>
    deps.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);

  const adminFetch = async (url: string, init: RequestInit = {}) => {
    const res = await doFetch(url, init);
    if (res.status === 401 || res.status === 403) {
      const store = getStore();
      store?.removeItem('admin_token');
      store?.removeItem('admin_role');
      store?.removeItem('admin_name');
      if (typeof window !== 'undefined' && window.location.pathname !== '/admin/login') {
        window.location.href = '/admin/login';
      }
    }
    return res;
  };

  const requestJson = async <T>(url: string, init: RequestInit, label: string): Promise<T> => {
    const res = await adminFetch(url, init);
    if (!res.ok) {
      const err: any = new Error(await parseErrorMessage(res, label));
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  };

  return {
    login: async (
      username: string,
      password: string,
      turnstileToken?: string,
      antiBot?: { contact_pref_x1?: string }
    ) => {
      const res = await doFetch(`${BASE_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: username,
          username,
          password,
          ...(turnstileToken ? { turnstileToken } : {}),
          ...(antiBot?.contact_pref_x1 ? { contact_pref_x1: antiBot.contact_pref_x1 } : {}),
        }),
      });

      let data: any = null;
      try {
        data = await res.json();
      } catch {}

      if (!res.ok) {
        throw new Error(data?.error || `Invalid credentials (HTTP ${res.status})`);
      }

      if (!data?.token && !data?.accessToken) {
        throw new Error('Authentication response missing token');
      }

      return data;
    },

    getMe: async (tokenOverride?: string): Promise<{
      id: string;
      name: string;
      role: 'Super Admin' | 'Admin';
      email: string;
    }> => {
      const headers = tokenOverride
        ? { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOverride}` }
        : getDefaultHeaders(getStore());
      const res = await doFetch(`${BASE_URL}/me`, { headers });
      if (!res.ok) {
        const err: any = new Error(await parseErrorMessage(res, 'Failed to verify admin session'));
        err.status = res.status;
        throw err;
      }
      return (await res.json()) as {
        id: string;
        name: string;
        role: 'Super Admin' | 'Admin';
        email: string;
      };
    },

    getStats: async (): Promise<DashboardStats> => {
      return requestJson(
        `${BASE_URL}/stats/overview`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load dashboard stats'
      );
    },

    getActivityLog: async (): Promise<any[]> => {
      return requestJson(
        `${BASE_URL}/activity-log`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load activity log'
      );
    },

    getUsers: async (status?: string, search?: string): Promise<{ users: UserProfile[]; total: number }> => {
      const data = await requestJson<any>(
        `${BASE_URL}/users?status=${encodeURIComponent(status || '')}&search=${encodeURIComponent(search || '')}`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load users'
      );
      if (data && Array.isArray(data.users)) return data;
      if (Array.isArray(data)) return { users: data, total: data.length };
      throw new Error('Unexpected users response format');
    },

    createUser: async (userData: Partial<UserProfile>): Promise<UserProfile> => {
      return requestJson(
        `${BASE_URL}/users`,
        { method: 'POST', headers: getDefaultHeaders(getStore()), body: JSON.stringify(userData) },
        'Failed to create user'
      );
    },

    updateUserStatus: async (id: string, status: UserProfile['status']): Promise<UserProfile> => {
      return requestJson(
        `${BASE_URL}/users/${encodeURIComponent(id)}/status`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify({ status }) },
        'Failed to update user status'
      );
    },

    updateUser: async (id: string, data: Partial<UserProfile>): Promise<UserProfile> => {
      return requestJson(
        `${BASE_URL}/users/${encodeURIComponent(id)}`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify(data) },
        'Failed to update user'
      );
    },

    deleteUser: async (id: string): Promise<void> => {
      const res = await adminFetch(`${BASE_URL}/users/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getDefaultHeaders(getStore()),
      });
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res, 'Failed to delete user'));
      }
    },

    getConfessions: async (status?: string): Promise<{ confessions: Confession[]; total: number }> => {
      const data = await requestJson<any>(
        `${BASE_URL}/confessions?status=${encodeURIComponent(status || '')}`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load confessions'
      );
      if (data && Array.isArray(data.confessions)) return data;
      throw new Error('Unexpected confessions response format');
    },

    createOfficialConfession: async (
      content: string,
      type: 'public' | 'tagged',
      targetPerson?: string
    ): Promise<Confession> => {
      return requestJson(
        `${BASE_URL}/confessions/admin-post`,
        {
          method: 'POST',
          headers: getDefaultHeaders(getStore()),
          body: JSON.stringify({ content, type, targetPerson }),
        },
        'Failed to create official confession'
      );
    },

    moderateConfession: async (id: string, status: Confession['status']): Promise<Confession> => {
      return requestJson(
        `${BASE_URL}/confessions/${encodeURIComponent(id)}/moderate`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify({ status }) },
        'Failed to moderate confession'
      );
    },

    deleteConfession: async (id: string): Promise<void> => {
      const res = await adminFetch(`${BASE_URL}/confessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getDefaultHeaders(getStore()),
      });
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res, 'Failed to delete confession'));
      }
    },

    purgeHiddenConfessions: async (): Promise<{ purgedCount: number }> => {
      return requestJson(
        `${BASE_URL}/confessions/purge`,
        { method: 'POST', headers: getDefaultHeaders(getStore()) },
        'Failed to purge hidden confessions'
      );
    },

    getReports: async (): Promise<{ requests: ConnectionRequest[]; total: number }> => {
      const data = await requestJson<any>(
        `${BASE_URL}/reports`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load reports'
      );
      if (data && Array.isArray(data.requests)) return data;
      throw new Error('Unexpected reports response format');
    },

    getInteractionRequests: async (): Promise<{ requests: any[]; total: number }> => {
      return requestJson(
        `${BASE_URL}/interaction-requests`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load interaction requests'
      );
    },

    approveInteractionRequest: async (id: string): Promise<boolean> => {
      const res = await adminFetch(`${BASE_URL}/interaction-requests/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        headers: getDefaultHeaders(getStore()),
      });
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to approve interaction request'));
      return true;
    },

    declineInteractionRequest: async (id: string): Promise<boolean> => {
      const res = await adminFetch(`${BASE_URL}/interaction-requests/${encodeURIComponent(id)}/decline`, {
        method: 'POST',
        headers: getDefaultHeaders(getStore()),
      });
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to decline interaction request'));
      return true;
    },

    deleteInteractionRequest: async (id: string): Promise<boolean> => {
      const res = await adminFetch(`${BASE_URL}/interaction-requests/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getDefaultHeaders(getStore()),
      });
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to delete interaction request'));
      return true;
    },

    getPendingVerifications: async (status?: string): Promise<any[]> => {
      const url = status
        ? `${BASE_URL}/verifications/pending?status=${encodeURIComponent(status)}`
        : `${BASE_URL}/verifications/pending`;
      return requestJson(url, { headers: getDefaultHeaders(getStore()) }, 'Failed to load verifications');
    },

    getVerificationPhotoUrl: async (
      verificationId: string
    ): Promise<{ url: string; expiresInSeconds: number; contentType: string } | null> => {
      const res = await adminFetch(`${BASE_URL}/verifications/${encodeURIComponent(verificationId)}/photo-url`, {
        headers: getDefaultHeaders(getStore()),
        cache: 'no-store',
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to load ID photo preview'));
      return await res.json();
    },

    getUserPhotoUrl: async (
      userId: string
    ): Promise<{ url: string; expiresInSeconds: number; contentType: string } | null> => {
      const res = await adminFetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/photo-url`, {
        headers: getDefaultHeaders(getStore()),
        cache: 'no-store',
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to load ID photo preview'));
      return await res.json();
    },

    reviewVerification: async (
      verificationId: string,
      status: 'Approved' | 'Rejected',
      adminNotes?: string
    ): Promise<boolean> => {
      const res = await adminFetch(`${BASE_URL}/verifications/review`, {
        method: 'POST',
        headers: getDefaultHeaders(getStore()),
        body: JSON.stringify({ verificationId, status, adminNotes }),
      });
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to review verification'));
      return true;
    },

    promoteUser: async (userId: string, isAdmin: boolean): Promise<boolean> => {
      const res = await adminFetch(`${BASE_URL}/users/${encodeURIComponent(userId)}/promote`, {
        method: 'POST',
        headers: getDefaultHeaders(getStore()),
        body: JSON.stringify({ isAdmin }),
      });
      if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to update user role'));
      return true;
    },

    resolveReport: async (id: string, status: 'accepted' | 'declined'): Promise<ConnectionRequest> => {
      return requestJson(
        `${BASE_URL}/reports/${encodeURIComponent(id)}/resolve`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify({ status }) },
        'Failed to resolve report'
      );
    },

    getChats: async (): Promise<{ threads: ChatThread[]; total: number }> => {
      const data = await requestJson<any>(
        `${BASE_URL}/chats`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load chat threads'
      );
      if (data && Array.isArray(data.threads)) return data;
      throw new Error('Unexpected chats response format');
    },

    sendAdminChatMessage: async (threadId: string, messageText: string): Promise<ChatThread> => {
      return requestJson(
        `${BASE_URL}/chats/${encodeURIComponent(threadId)}/messages`,
        {
          method: 'POST',
          headers: getDefaultHeaders(getStore()),
          body: JSON.stringify({ text: messageText }),
        },
        'Failed to send admin message'
      );
    },

    deleteChatMessage: async (threadId: string, messageId: string): Promise<ChatThread> => {
      return requestJson(
        `${BASE_URL}/chats/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`,
        { method: 'DELETE', headers: getDefaultHeaders(getStore()) },
        'Failed to delete chat message'
      );
    },

    toggleChatStatus: async (
      threadId: string,
      status: 'active' | 'frozen' | 'archived'
    ): Promise<ChatThread> => {
      return requestJson(
        `${BASE_URL}/chats/${encodeURIComponent(threadId)}/status`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify({ status }) },
        'Failed to update chat status'
      );
    },

    getSystemSettings: async (): Promise<SystemSettings> => {
      return requestJson(
        `${BASE_URL}/settings`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load system settings'
      );
    },

    updateSystemSettings: async (settings: Partial<SystemSettings>): Promise<SystemSettings> => {
      return requestJson(
        `${BASE_URL}/settings`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify(settings) },
        'Failed to update system settings'
      );
    },

    getStaffAdmins: async (): Promise<StaffAdmin[]> => {
      return requestJson(
        `${BASE_URL}/staff`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load staff admins'
      );
    },

    addStaffAdmin: async (admin: Partial<StaffAdmin>): Promise<StaffAdmin> => {
      return requestJson(
        `${BASE_URL}/staff`,
        { method: 'POST', headers: getDefaultHeaders(getStore()), body: JSON.stringify(admin) },
        'Failed to add staff admin'
      );
    },

    toggleStaffAdminStatus: async (id: string, status: 'active' | 'inactive'): Promise<StaffAdmin> => {
      return requestJson(
        `${BASE_URL}/staff/${encodeURIComponent(id)}/status`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify({ status }) },
        'Failed to update staff status'
      );
    },

    getAuditLogs: async (): Promise<AuditLog[]> => {
      return requestJson(
        `${BASE_URL}/audit-logs`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load audit logs'
      );
    },

    getSponsors: async (): Promise<SponsorCampaign[]> => {
      const data = await requestJson<{ campaigns: SponsorCampaign[] }>(
        `${BASE_URL}/sponsors`,
        { headers: getDefaultHeaders(getStore()) },
        'Failed to load sponsorships'
      );
      return Array.isArray(data.campaigns) ? data.campaigns : [];
    },

    createSponsor: async (payload: Partial<SponsorCampaign>): Promise<SponsorCampaign> => {
      const data = await requestJson<{ campaign: SponsorCampaign }>(
        `${BASE_URL}/sponsors`,
        { method: 'POST', headers: getDefaultHeaders(getStore()), body: JSON.stringify(payload) },
        'Failed to create sponsor campaign'
      );
      return data.campaign;
    },

    updateSponsor: async (id: string, payload: Partial<SponsorCampaign>): Promise<SponsorCampaign> => {
      const data = await requestJson<{ campaign: SponsorCampaign }>(
        `${BASE_URL}/sponsors/${encodeURIComponent(id)}`,
        { method: 'PATCH', headers: getDefaultHeaders(getStore()), body: JSON.stringify(payload) },
        'Failed to update sponsor campaign'
      );
      return data.campaign;
    },

    deleteSponsor: async (id: string): Promise<void> => {
      await requestJson(
        `${BASE_URL}/sponsors/${encodeURIComponent(id)}`,
        { method: 'DELETE', headers: getDefaultHeaders(getStore()) },
        'Failed to delete sponsor campaign'
      );
    },

    resetSponsorClaims: async (id: string): Promise<SponsorCampaign> => {
      const data = await requestJson<{ campaign: SponsorCampaign }>(
        `${BASE_URL}/sponsors/${encodeURIComponent(id)}/reset-claims`,
        { method: 'POST', headers: getDefaultHeaders(getStore()) },
        'Failed to reset sponsor claims'
      );
      return data.campaign;
    },
  };
}

export const api = createAdminApi();
