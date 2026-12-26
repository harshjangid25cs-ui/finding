import { API_BASE_URL, CHAT_HUB_URL } from "../config/api";
import {
  clearSessionKeys,
  isTokenUsableHint,
  shouldClearSessionOnResponse,
  shouldReconnectRealtime,
  isAuthFailureError,
  type SessionClearReason,
} from "../utils/session";
import { computeReconnectDelayMs } from "../hooks/useSmartPoll";


export interface ApiResponse<T = any> {
  data?: T;
  error?: string;
}

type LoadingListener = (isLoading: boolean) => void;
const loadingListeners = new Set<LoadingListener>();
let activeRequestsCount = 0;

export const subscribeToLoading = (listener: LoadingListener) => {
  loadingListeners.add(listener);
  listener(activeRequestsCount > 0);
  return () => {
    loadingListeners.delete(listener);
  };
};

export const incrementLoading = () => {
  activeRequestsCount++;
  notifyLoading();
};

export const decrementLoading = () => {
  activeRequestsCount = Math.max(0, activeRequestsCount - 1);
  notifyLoading();
};

const notifyLoading = () => {
  const isLoading = activeRequestsCount > 0;
  loadingListeners.forEach((fn) => {
    try {
      fn(isLoading);
    } catch (_) {}
  });
};

let isRedirectingToLogin = false;

export const getAuthToken = (): string | null => {
  if (typeof localStorage === "undefined") return null;
  const token = localStorage.getItem("accessToken");
  if (!token || !isTokenUsableHint(token)) {
    if (token) {
      localStorage.removeItem("accessToken");
    }
    return null;
  }
  return token;
};

export const setAuthToken = (token: string) => {
  isRedirectingToLogin = false;
  localStorage.setItem("accessToken", token);
};

export const clearAuthToken = () => {
  clearSession("logout");
};

export const redirectToLoginOnce = (reason?: SessionClearReason) => {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/login")) return;
  if (isRedirectingToLogin) return;
  isRedirectingToLogin = true;
  const query =
    reason === "deactivated"
      ? "?reason=deactivated"
      : reason === "expired"
        ? "?reason=expired"
        : "";
  window.location.replace(`/login${query}`);
};

/**
 * Single authoritative session-clear function for the user app:
 * removes ALL auth/state localStorage keys, stops SignalR reconnects,
 * and notifies AppContext to reset in-memory state.
 */
export const clearSession = (reason: SessionClearReason = "logout") => {
  if (typeof localStorage !== "undefined") {
    clearSessionKeys(localStorage);
  }
  inFlightRequests.clear();
  try {
    void realtimeChat.disconnect();
  } catch {}
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("finding:session-cleared", { detail: { reason } }));
  }
};

// Track in-flight requests to prevent duplicates
const inFlightRequests = new Map<string, Promise<any>>();

export interface ApiFetchOptions extends RequestInit {
  silent?: boolean;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const isVerificationRequiredError = (err: any): boolean =>
  Boolean(err && (err.code === "VERIFICATION_REQUIRED" || err.message?.includes("VERIFICATION_REQUIRED")));

export const apiFetch = async <T = any>(
  endpoint: string,
  options: ApiFetchOptions = {}
): Promise<T> => {
  const method = (options.method || "GET").toUpperCase();
  const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
  const isSilent = Boolean(options.silent);

  // Deduplicate: if an identical mutation is already in flight, don't send again
  const requestKey = `${method}:${endpoint}:${options.body || ""}`;
  if (isMutation && inFlightRequests.has(requestKey)) {
    return inFlightRequests.get(requestKey) as Promise<T>;
  }

  if (!isSilent) {
    incrementLoading();
  }

  const doFetch = async (): Promise<T> => {
    try {
      const token = getAuthToken();

      const { silent: _s, ...fetchOptions } = options;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(fetchOptions.headers as Record<string, string>),
      };

      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        ...fetchOptions,
        headers,
      });

      if (!response.ok) {
        let errorMsg = `Error ${response.status}: ${response.statusText}`;
        let errorCode: string | undefined;
        try {
          const errData = await response.json();
          if (errData.error) errorMsg = errData.error;
          if (typeof errData.code === "string") errorCode = errData.code;
        } catch (_) {}
        const clearReason = shouldClearSessionOnResponse(
          response.status,
          errorCode,
          errorMsg,
          endpoint
        );
        if (clearReason) {
          clearSession(clearReason);
          redirectToLoginOnce(clearReason);
        }
        let retryAfterSeconds: number | undefined;
        const retryHeader = response.headers.get("Retry-After");
        if (retryHeader) {
          const parsedRetry = Number(retryHeader);
          if (Number.isFinite(parsedRetry) && parsedRetry > 0) {
            retryAfterSeconds = Math.ceil(parsedRetry);
          }
        }
        throw new ApiError(errorMsg, response.status, errorCode, retryAfterSeconds);
      }

      return await response.json();
    } finally {
      if (!isSilent) {
        decrementLoading();
      }
      if (isMutation) {
        inFlightRequests.delete(requestKey);
      }
    }
  };

  const promise = doFetch();
  if (isMutation) {
    inFlightRequests.set(requestKey, promise);
  }
  return promise;
};



export const authService = {
  register: async (payload: any) => {
    const res = await apiFetch("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.accessToken) {
      setAuthToken(res.accessToken);
      localStorage.setItem("user", JSON.stringify(res.user));
    }
    return res;
  },

  login: async (
    email: string,
    password: string,
    turnstileToken?: string,
    antiBot?: { contact_pref_x1?: string }
  ) => {
    const res = await apiFetch("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email,
        password,
        ...(turnstileToken ? { turnstileToken } : {}),
        ...(antiBot?.contact_pref_x1 ? { contact_pref_x1: antiBot.contact_pref_x1 } : {}),
      }),
    });
    if (res.accessToken) {
      setAuthToken(res.accessToken);
      localStorage.setItem("user", JSON.stringify(res.user));
    }
    return res;
  },

  googleAuth: async (idToken: string) => {
    const res = await apiFetch("/auth/google", {
      method: "POST",
      body: JSON.stringify({ idToken }),
    });
    if (res?.mode === "login" && res.accessToken) {
      setAuthToken(res.accessToken);
      localStorage.setItem("user", JSON.stringify(res.user));
    }
    return res;
  },

  forgotPassword: async (
    email: string,
    turnstileToken?: string,
    antiBot?: { contact_pref_x1?: string }
  ) => {
    return apiFetch("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({
        email,
        ...(turnstileToken ? { turnstileToken } : {}),
        ...(antiBot?.contact_pref_x1 ? { contact_pref_x1: antiBot.contact_pref_x1 } : {}),
      }),
    });
  },

  verifyResetOtp: async (email: string, otp: string) => {
    return apiFetch("/auth/verify-reset-otp", {
      method: "POST",
      body: JSON.stringify({ email, otp }),
    });
  },

  resetPassword: async (email: string, passwordResetToken: string, newPassword: string) => {
    return apiFetch("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ email, passwordResetToken, newPassword }),
    });
  },

  logout: () => {
    clearSession("logout");
  },

  logoutAll: async () => {
    try {
      await apiFetch("/auth/logout-all", { method: "POST" });
    } finally {
      clearSession("logout");
    }
  },

  getCurrentUser: () => {
    const userStr = localStorage.getItem("user");
    return userStr ? JSON.parse(userStr) : null;
  },
};

export const verificationService = {
  getStatus: async (signal?: AbortSignal): Promise<{ status: string; isVerifiedBadge: boolean }> => {
    return apiFetch("/verification/status", { silent: true, signal });
  },
};

export const confessionService = {
  getFeed: async (page = 1, pageSize = 30) => {
    return apiFetch(`/confession/feed?page=${page}&limit=${Math.min(50, Math.max(1, pageSize))}`);
  },

  getFeedWithMeta: async (
    limit = 30,
    cursor?: string | null,
    silent = false,
    signal?: AbortSignal
  ): Promise<{ items: any[]; nextCursor: string | null; hasMore: boolean }> => {
    const params = new URLSearchParams();
    params.set("limit", String(Math.min(50, Math.max(1, limit))));
    if (cursor) params.set("cursor", cursor);
    const token = getAuthToken();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (!silent) incrementLoading();
    try {
      const response = await fetch(`${API_BASE_URL}/confession/feed?${params.toString()}`, {
        headers,
        signal,
      });
      if (!response.ok) {
        let errorMsg = `Error ${response.status}: ${response.statusText}`;
        let errorCode: string | undefined;
        try {
          const errData = await response.json();
          if (errData.error) errorMsg = errData.error;
          if (typeof errData.code === "string") errorCode = errData.code;
        } catch (_) {}
        const clearReason = shouldClearSessionOnResponse(
          response.status,
          errorCode,
          errorMsg,
          "/confession/feed"
        );
        if (clearReason) {
          clearSession(clearReason);
          redirectToLoginOnce(clearReason);
        }
        throw new ApiError(errorMsg, response.status, errorCode);
      }
      const data = await response.json();
      const items = Array.isArray(data)
        ? data
        : Array.isArray(data?.items)
        ? data.items
        : [];
      const nextCursor = response.headers.get("X-Next-Cursor");
      const hasMore = response.headers.get("X-Has-More") === "true" && Boolean(nextCursor);
      return { items, nextCursor: hasMore ? nextCursor : null, hasMore };
    } finally {
      if (!silent) decrementLoading();
    }
  },

  getTargetedConfessions: async () => {
    return apiFetch("/confession/targeted");
  },

  createConfession: async (
    content: string,
    type: 1 | 2,
    targetRealName?: string,
    college?: string,
    branch?: string,
    semester?: string,
    authorMysteryName?: string,
    authorRealName?: string
  ) => {
    const user = authService.getCurrentUser();
    return apiFetch("/confession", {
      method: "POST",
      body: JSON.stringify({
        content,
        isAnonymous: true,
        targetPerson: targetRealName || null,
        type: type === 2 ? "tagged" : "public",
        college: college || user?.college || "Arya (MAIN), kukas",
        branch: branch || user?.branch || "CS",
        semester: semester || user?.semester || "1",
        authorMysteryName: authorMysteryName || user?.secretName || user?.name || "",
        authorRealName: authorRealName || user?.name || "",
      }),
    });
  },


  likeConfession: async (id: string) => {
    return apiFetch(`/confession/${id}/like`, { method: "POST" });
  },

  getMyConfessions: async () => {
    return apiFetch("/confession/my");
  },

  getUserConfessions: async (userId: string) => {
    return apiFetch(`/confession/user/${userId}`);
  },
};


export const interactionService = {
  getMyRequests: async (signal?: AbortSignal) => {
    return apiFetch("/interaction/my", { signal, silent: true });
  },

  respondToConfession: async (confessionId: string, response: 2 | 3 | 4) => {
    // 2=Liked, 3=InteractRequested, 4=Ignored
    return apiFetch("/interaction/respond", {
      method: "POST",
      body: JSON.stringify({ confessionId, response }),
    });
  },

  confessorAction: async (interactionRequestId: string, action: 2 | 3) => {
    // 2=Accepted, 3=Declined
    return apiFetch("/interaction/confessor-action", {
      method: "POST",
      body: JSON.stringify({ interactionRequestId, action }),
    });
  },
};

import * as signalR from "@microsoft/signalr";

export const chatService = {
  getMyChatRooms: async (silent = false, signal?: AbortSignal) => {
    return apiFetch("/chatroom", { silent, signal });
  },

  getMessages: async (chatRoomId: string, page = 1, silent = false) => {
    return apiFetch(`/chatroom/${chatRoomId}/messages?page=${page}&limit=50`, { silent });
  },

  getMessagesWithMeta: async (
    chatRoomId: string,
    limit = 50,
    before?: string | null,
    silent = false,
    after?: string | null,
    signal?: AbortSignal
  ): Promise<{ items: any[]; nextCursor: string | null; hasMore: boolean }> => {
    const params = new URLSearchParams();
    params.set("limit", String(Math.min(100, Math.max(1, limit))));
    if (before) params.set("before", before);
    if (after) params.set("after", after);
    const token = getAuthToken();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    if (!silent) incrementLoading();
    try {
      const response = await fetch(
        `${API_BASE_URL}/chatroom/${chatRoomId}/messages?${params.toString()}`,
        { headers, signal }
      );
      if (!response.ok) {
        let errorMsg = `Error ${response.status}: ${response.statusText}`;
        let errorCode: string | undefined;
        try {
          const errData = await response.json();
          if (errData.error) errorMsg = errData.error;
          if (typeof errData.code === "string") errorCode = errData.code;
        } catch (_) {}
        const clearReason = shouldClearSessionOnResponse(
          response.status,
          errorCode,
          errorMsg,
          `/chatroom/${chatRoomId}/messages`
        );
        if (clearReason) {
          clearSession(clearReason);
          redirectToLoginOnce(clearReason);
        }
        throw new ApiError(errorMsg, response.status, errorCode);
      }
      const data = await response.json();
      const items = Array.isArray(data) ? data : [];
      const nextCursor = response.headers.get("X-Next-Cursor");
      const hasMore = response.headers.get("X-Has-More") === "true" && Boolean(nextCursor);
      return { items, nextCursor: hasMore ? nextCursor : null, hasMore };
    } finally {
      if (!silent) decrementLoading();
    }
  },

  sendMessage: async (chatRoomId: string, content: string, silent = true) => {
    return apiFetch(`/chatroom/${chatRoomId}/messages`, {
      method: "POST",
      body: JSON.stringify({ content }),
      silent,
    });
  },

  getRoom: async (chatRoomId: string, silent = true, signal?: AbortSignal) => {
    return apiFetch(`/chatroom/${chatRoomId}`, { silent, signal });
  },

  toggleReadyToMeet: async (chatRoomId: string, ready: boolean) => {
    return apiFetch(`/chatroom/${chatRoomId}/ready-to-meet`, {
      method: "PATCH",
      body: JSON.stringify({ ready }),
      silent: true,
    });
  },
};

export interface StudentSponsor {
  id: string;
  sponsorName: string;
  locationSubtitle: string;
  bannerMessage: string;
  popupTitle: string;
  popupSubtitle: string;
  offerDescription: string;
  iconEmojiOrUrl: string | null;
  bgColor: string;
  textColor: string;
  accentColor: string;
  couponCode: string | null;
  hasCoupon?: boolean;
  couponExhausted: boolean;
  claimedByMe: boolean;
  discountLabel: string;
  maxClaims: number | null;
  claimedCount: number;
  directionsUrl: string | null;
  showDirections: boolean;
  websiteUrl: string | null;
  showWebsite: boolean;
  showInStickyBar: boolean;
  showInFeed: boolean;
  feedInterval: number;
  showInReadyToMeet: boolean;
  priority: number;
}

export interface ActiveSponsorsResponse {
  stickyBar: StudentSponsor[];
  inFeed: StudentSponsor[];
  readyToMeet: StudentSponsor[];
  campaigns: StudentSponsor[];
}

export const sponsorService = {
  getActive: async (silent = true, signal?: AbortSignal): Promise<ActiveSponsorsResponse> => {
    return apiFetch("/sponsors/active", { silent, signal });
  },

  claim: async (campaignId: string, chatRoomId?: string | null) => {
    return apiFetch(`/sponsors/${encodeURIComponent(campaignId)}/claim`, {
      method: "POST",
      body: JSON.stringify(chatRoomId ? { chatRoomId } : {}),
      silent: true,
    });
  },
};

const HUB_URL = CHAT_HUB_URL;

class RealtimeChatClient {
  private connection: signalR.HubConnection | null = null;
  private activeRoomId: string | null = null;
  private stopRequested = false;

  public isConnected(): boolean {
    return Boolean(this.connection && this.connection.state === signalR.HubConnectionState.Connected);
  }

  public async connect(
    chatRoomId: string,
    onMessage: (msg: any) => void,
    onTyping?: (data: { isTyping: boolean; senderName: string; senderId: string; chatRoomId: string }) => void,
    onHubError?: (err: { code?: string; message?: string; roomId?: string }) => void,
    callbacks?: {
      onConnected?: () => void;
      onDisconnected?: () => void;
      onReconnected?: () => void;
      onReadyToMeetUpdated?: (data: any) => void;
    }
  ) {
    try {
      const token = getAuthToken();
      if (!token) {
        callbacks?.onDisconnected?.();
        return null;
      }

      if (this.connection) {
        if (this.activeRoomId === chatRoomId && this.connection.state === signalR.HubConnectionState.Connected) {
          callbacks?.onConnected?.();
          return this.connection;
        }
        await this.disconnect();
      }

      this.stopRequested = false;
      this.connection = new signalR.HubConnectionBuilder()
        .withUrl(HUB_URL, {
          // Always read current token dynamically so reconnects never reuse a revoked token
          accessTokenFactory: () => getAuthToken() || "",
          transport: signalR.HttpTransportType.WebSockets | signalR.HttpTransportType.LongPolling,
          skipNegotiation: false,
          withCredentials: false
        })
        .withAutomaticReconnect({
          nextRetryDelayInMilliseconds: (ctx) => {
            if (this.stopRequested) return null;
            if (!shouldReconnectRealtime(Boolean(getAuthToken()), ctx.retryReason)) {
              if (isAuthFailureError(ctx.retryReason)) {
                clearSession("expired");
                redirectToLoginOnce("expired");
              }
              return null;
            }
            if (ctx.previousRetryCount >= 6) return null;
            // Jittered backoff capped at 30s to prevent thundering herd on server restart
            return computeReconnectDelayMs(ctx.previousRetryCount);
          },
        })
        .configureLogging(signalR.LogLevel.None)
        .build();

      this.connection.on("ReceiveMessage", (data: any) => {
        if (onMessage) onMessage(data);
      });

      this.connection.on("UserTyping", (data: any) => {
        if (onTyping) onTyping(data);
      });

      this.connection.on("HubError", (err: any) => {
        console.warn("Realtime chat error:", err?.code || "ERROR");
        if (onHubError) onHubError(err);
      });

      this.connection.on("ReadyToMeetUpdated", (data: any) => {
        callbacks?.onReadyToMeetUpdated?.(data);
      });

      this.connection.onreconnecting(() => {
        callbacks?.onDisconnected?.();
      });
      this.connection.onreconnected(async () => {
        if (this.activeRoomId && this.connection) {
          try {
            await this.connection.invoke("JoinRoom", this.activeRoomId);
          } catch {}
        }
        callbacks?.onConnected?.();
        callbacks?.onReconnected?.();
      });
      this.connection.onclose(() => {
        callbacks?.onDisconnected?.();
      });

      await this.connection.start();
      this.activeRoomId = chatRoomId;
      await this.connection.invoke("JoinRoom", chatRoomId);
      callbacks?.onConnected?.();
      return this.connection;
    } catch (err) {
      callbacks?.onDisconnected?.();
      if (isAuthFailureError(err)) {
        this.stopRequested = true;
        await this.disconnect();
        clearSession("expired");
        redirectToLoginOnce("expired");
        return null;
      }
      console.warn("SignalR Realtime notice:", err);
      return null;
    }
  }

  public async sendTyping(chatRoomId: string, senderId: string, senderName: string, isTyping: boolean) {
    if (this.connection && this.connection.state === signalR.HubConnectionState.Connected) {
      try {
        await this.connection.invoke("SendTyping", chatRoomId, senderId, senderName, isTyping);
      } catch (_) {}
    }
  }

  public async disconnect() {
    this.stopRequested = true;
    const conn = this.connection;
    const roomId = this.activeRoomId;
    this.connection = null;
    this.activeRoomId = null;
    if (conn) {
      try {
        if (roomId && conn.state === signalR.HubConnectionState.Connected) {
          await conn.invoke("LeaveRoom", roomId);
        }
        await conn.stop();
      } catch (_) {}
    }
  }
}

export const realtimeChat = new RealtimeChatClient();

