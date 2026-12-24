import React, { useState, useRef, ChangeEvent, useEffect } from "react";
import { formatTimeIst, formatFullIst } from "../utils/time";
import { useSmartPoll } from "../hooks/useSmartPoll";
import {
  ArrowLeft,
  MoreVertical,
  Lock,
  CheckCheck,
  Plus,
  Smile,
  Send,
  Image,
  Camera,
  FileText,
  X,
  Paperclip,
} from "lucide-react";
import { useNavigate, useLocation, useParams } from "react-router-dom";
import { useAppStore, useChats } from "../store/AppContext";
import {
  chatService,
  realtimeChat,
  apiFetch,
  sponsorService,
  type StudentSponsor,
} from "../services/apiClient";
import { SponsorOfferSheet } from "../components/SponsorOfferSheet";
import { ReadyToMeetSlider, getGenderChatTheme } from "../components/ReadyToMeetSlider";

function mapHubErrorMessage(code?: string): string {
  switch (code) {
    case "RATE_LIMIT_EXCEEDED":
      return "You're sending messages too fast. Please wait a moment and try again.";
    case "MESSAGE_TOO_LONG":
      return "Message is too long (maximum 4,000 characters).";
    case "ROOM_INACTIVE":
      return "This chat has been paused. You can still read past messages.";
    case "ROOM_ACCESS_DENIED":
      return "You don't have access to this chat.";
    case "VERIFICATION_REQUIRED":
      return "Verify your student ID to send messages.";
    default:
      return "Couldn't complete chat action. Please try again.";
  }
}

function mapRestSendError(err: any): string {
  if (err?.code === "VERIFICATION_REQUIRED") {
    return "Verify your student ID to send messages.";
  }
  switch (err?.status) {
    case 429:
      return "You're sending messages too fast. Please wait before sending again.";
    case 400:
      return "Message couldn't be sent. Check length (max 4,000 characters) and try again.";
    case 403:
      return "You can't send messages in this chat right now.";
    case 404:
      return "This chat could not be found.";
    default:
      return "Message couldn't be sent. Please check your connection and try again.";
  }
}

export function Chat() {
  const navigate = useNavigate();
  const location = useLocation();
  const { id: chatId } = useParams();
  const { state, dispatch } = useAppStore();
  const chats = useChats();

  const [partnerName, setPartnerName] = useState<string>(location.state?.name || location.state?.partnerName || "");
  const [partnerStatus, setPartnerStatus] = useState<string>(location.state?.status || "Online");
  const partnerLetter = partnerName ? partnerName.charAt(0).toUpperCase() : "A";

  const [messageText, setMessageText] = useState("");
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [isPartnerTyping, setIsPartnerTyping] = useState(false);
  const [chatError, setChatError] = useState<string>("");
  const [retryUntilMs, setRetryUntilMs] = useState<number>(0);
  const [cooldownSec, setCooldownSec] = useState<number>(0);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [hasOlderMessages, setHasOlderMessages] = useState<boolean>(false);
  const [loadingOlder, setLoadingOlder] = useState<boolean>(false);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [myReadyToMeet, setMyReadyToMeet] = useState<boolean>(false);
  const [partnerReadyToMeet, setPartnerReadyToMeet] = useState<boolean>(false);
  const [isMutualReady, setIsMutualReady] = useState<boolean>(false);
  const [readyToggling, setReadyToggling] = useState<boolean>(false);
  const [readyOfferSponsor, setReadyOfferSponsor] = useState<StudentSponsor | null>(null);
  const dismissedReadyPopupRoomsRef = useRef<Set<string>>(new Set());
  const prevMutualRef = useRef<boolean>(false);
  const shouldScrollBottomRef = useRef<boolean>(true);
  const chatTheme = getGenderChatTheme(state.user?.gender);
  const messagesRef = useRef<any[]>([]);
  const lastCursorRef = useRef<string | null>(null);

  const encodeClientAfterCursor = (msg?: { id: number | string; sentAt?: string }) => {
    if (!msg || !msg.sentAt || typeof msg.id !== "string" || msg.id.startsWith("msg-")) return null;
    try {
      const json = JSON.stringify({ t: new Date(msg.sentAt).toISOString(), id: msg.id });
      const b64 = btoa(unescape(encodeURIComponent(json)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      return b64;
    } catch {
      return null;
    }
  };

  const mergeIncomingMessages = (incoming: any[]) => {
    if (incoming.length === 0) return;
    setMessages((prev) => {
      const prevIds = new Set(prev.map((m) => String(m.id)));
      const unique = incoming.filter((m) => !prevIds.has(String(m.id)));
      if (unique.length === 0) return prev;
      shouldScrollBottomRef.current = true;
      return [...prev, ...unique];
    });
  };

  const runCatchUp = async (signal?: AbortSignal) => {
    if (!chatId) return;
    const mySecret = (state.user?.secretName || "").toLowerCase().trim();
    const myName = (state.user?.name || "").toLowerCase().trim();
    const myUserId = (state.user as any)?.id;
    const mapSender = (m: any) => {
      const sName = (m.senderName || "").toLowerCase().trim();
      return m.sender === "me" ||
        (myUserId && m.senderId === myUserId) ||
        (mySecret && sName === mySecret) ||
        (myName && sName === myName)
        ? "me"
        : "them";
    };

    const currentMsgs = messagesRef.current;
    const lastMsg = currentMsgs.length > 0 ? currentMsgs[currentMsgs.length - 1] : undefined;
    const afterCursor = lastCursorRef.current || encodeClientAfterCursor(lastMsg as any);

    const { items } = await chatService.getMessagesWithMeta(
      chatId,
      50,
      null,
      true,
      afterCursor,
      signal
    );
    try {
      const roomMeta = await chatService.getRoom(chatId, true, signal);
      if (roomMeta) {
        const myReady = Boolean(roomMeta.myReadyToMeet);
        const partnerReady = Boolean(roomMeta.partnerReadyToMeet);
        const mutual = Boolean(roomMeta.isMutualReady);
        setMyReadyToMeet(myReady);
        setPartnerReadyToMeet(partnerReady);
        setIsMutualReady(mutual);
        if (mutual && !prevMutualRef.current && !dismissedReadyPopupRoomsRef.current.has(chatId)) {
          const active = await sponsorService.getActive(true, signal).catch(() => null);
          const top = active?.readyToMeet?.[0] ?? null;
          if (top) setReadyOfferSponsor(top);
        }
        prevMutualRef.current = mutual;
      }
    } catch {}
    if (!Array.isArray(items) || items.length === 0) return;
    const mapped = items.map((m: any) => ({
      id: m.id || Date.now() + Math.random(),
      sender: mapSender(m),
      text: m.text || m.content || "",
      sentAt: m.sentAt || m.createdAt || new Date().toISOString(),
      time: formatTimeIst(m.sentAt || m.createdAt || m.time) || formatTimeIst(Date.now()),
    }));
    const lastLoaded = mapped[mapped.length - 1];
    const encoded = encodeClientAfterCursor(lastLoaded);
    if (encoded) lastCursorRef.current = encoded;
    mergeIncomingMessages(mapped);
  };

  useEffect(() => {
    if (retryUntilMs <= Date.now()) {
      setCooldownSec(0);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.ceil((retryUntilMs - Date.now()) / 1000));
      setCooldownSec(remaining);
      if (remaining === 0) {
        setRetryUntilMs(0);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [retryUntilMs]);

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimeoutRef = useRef<any>(null);
  const myTypingDebounceRef = useRef<any>(null);

  const [messages, setMessages] = useState<
    Array<{
      id: number | string;
      sender: string;
      text?: string;
      image?: string;
      fileName?: string;
      fileSize?: string;
      time: string;
    }>
  >(chats.find(c => c.id === chatId)?.messages ?? []);
  messagesRef.current = messages;

  // Fetch chatroom metadata (partner name) if missing
  useEffect(() => {
    if (!chatId) return;
    apiFetch(`/chatroom/${chatId}`)
      .then((room: any) => {
        if (room && (room.partnerName || room.name)) {
          setPartnerName(room.partnerName || room.name);
          if (room.status) setPartnerStatus(room.status);
        }
      })
      .catch(() => {});
  }, [chatId]);

  useEffect(() => {
    if (!chatId) return;

    let isMounted = true;

    const mySecret = (state.user?.secretName || "").toLowerCase().trim();
    const myName = (state.user?.name || "").toLowerCase().trim();
    const myUserId = (state.user as any)?.id;

    // Helper to accurately map message sender
    const mapMsgSender = (m: any) => {
      const sName = (m.senderName || "").toLowerCase().trim();
      const isMe =
        m.sender === "me" ||
        (myUserId && m.senderId === myUserId) ||
        (mySecret && sName === mySecret) ||
        (myName && sName === myName);
      return isMe ? "me" : "them";
    };

    // 1. Initial silent load (newest 50 messages in chronological order + room Ready-to-Meet state)
    chatService.getRoom(chatId, true)
      .then((roomMeta) => {
        if (!isMounted || !roomMeta) return;
        setMyReadyToMeet(Boolean(roomMeta.myReadyToMeet));
        setPartnerReadyToMeet(Boolean(roomMeta.partnerReadyToMeet));
        const mutual = Boolean(roomMeta.isMutualReady);
        setIsMutualReady(mutual);
        prevMutualRef.current = mutual;
      })
      .catch(() => {});

    chatService.getMessagesWithMeta(chatId, 50, null, true)
      .then(({ items, nextCursor, hasMore }) => {
        if (isMounted && Array.isArray(items)) {
          const loaded = items.map((m: any) => ({
            id: m.id || Date.now() + Math.random(),
            sender: mapMsgSender(m),
            text: m.text || m.content || "",
            sentAt: m.sentAt || m.createdAt || new Date().toISOString(),
            time: formatTimeIst(m.sentAt || m.createdAt || m.time) || formatTimeIst(Date.now()),
          }));
          shouldScrollBottomRef.current = true;
          setMessages(loaded);
          setOlderCursor(nextCursor);
          setHasOlderMessages(hasMore);
          const lastItem = loaded[loaded.length - 1];
          lastCursorRef.current = encodeClientAfterCursor(lastItem);
        }
      })
      .catch(err => console.warn("Load messages note:", err));

    // 2. Real-time SignalR WebSocket listener
    realtimeChat.connect(
      chatId,
      (newMsg: any) => {
        if (!isMounted) return;
        setIsPartnerTyping(false);

        // Ignore echo of our own sent messages
        const sName = (newMsg.senderName || "").toLowerCase().trim();
        const isMe =
          newMsg.sender === "me" ||
          (myUserId && newMsg.senderId === myUserId) ||
          (mySecret && sName === mySecret) ||
          (myName && sName === myName);

        if (isMe) return;

        const mappedMsg = {
          id: newMsg.id || Date.now() + Math.random(),
          sender: "them",
          text: newMsg.text || newMsg.content || "",
          sentAt: newMsg.sentAt || new Date().toISOString(),
          time: formatTimeIst(newMsg.sentAt || Date.now()),
        };

        setMessages((prev) => {
          if (prev.some((m) => m.id === mappedMsg.id || (m.text === mappedMsg.text && m.sender === "them"))) {
            return prev;
          }
          return [...prev, mappedMsg];
        });
        dispatch({ type: "SEND_MESSAGE", chatId: chatId!, message: mappedMsg as any });
      },
      (typingData: any) => {
        if (!isMounted) return;
        if (typingData.isTyping) {
          setIsPartnerTyping(true);
          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
          typingTimeoutRef.current = setTimeout(() => {
            if (isMounted) setIsPartnerTyping(false);
          }, 3000);
        } else {
          setIsPartnerTyping(false);
        }
      },
      (hubErr) => {
        if (!isMounted) return;
        setChatError(mapHubErrorMessage(hubErr?.code));
        if (hubErr?.code === "RATE_LIMIT_EXCEEDED") {
          setRetryUntilMs(Date.now() + 10_000);
        }
      },
      {
        onConnected: () => {
          if (!isMounted) return;
          setWsConnected(true);
        },
        onDisconnected: () => {
          if (!isMounted) return;
          setWsConnected(false);
        },
        onReconnected: () => {
          if (!isMounted) return;
          void runCatchUp();
        },
        onReadyToMeetUpdated: (data: any) => {
          if (!isMounted || !data || String(data.roomId) !== String(chatId)) return;
          const nextMy = typeof data.myReadyToMeet === "boolean" ? data.myReadyToMeet : undefined;
          const nextPartner =
            typeof data.partnerReadyToMeet === "boolean" ? data.partnerReadyToMeet : undefined;
          const nextMutual = Boolean(data.isMutualReady);

          if (nextMy !== undefined) setMyReadyToMeet(nextMy);
          if (nextPartner !== undefined) setPartnerReadyToMeet(nextPartner);
          setIsMutualReady(nextMutual);
          prevMutualRef.current = nextMutual;

          if (
            data.justMatched &&
            chatId &&
            !dismissedReadyPopupRoomsRef.current.has(chatId)
          ) {
            if (data.sponsor) {
              setReadyOfferSponsor(data.sponsor);
            } else {
              void sponsorService
                .getActive(true)
                .then((active) => {
                  if (isMounted && active?.readyToMeet?.[0]) {
                    setReadyOfferSponsor(active.readyToMeet[0]);
                  }
                })
                .catch(() => {});
            }
          }
        },
      }
    );

    return () => {
      isMounted = false;
      setWsConnected(false);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      if (myTypingDebounceRef.current) clearTimeout(myTypingDebounceRef.current);
      realtimeChat.disconnect();
    };
  }, [chatId, state.user]);

  // Catch-up via `after` cursor: 60s safety sync while WS connected, 30s fallback when disconnected
  // (pauses on hidden tabs, refreshes once when tab returns visible, aborts on unmount).
  useSmartPoll((signal) => runCatchUp(signal), wsConnected ? 60_000 : 30_000, {
    enabled: Boolean(chatId),
    runImmediately: false,
  });

  const handleLoadOlderMessages = () => {
    if (!chatId || !hasOlderMessages || !olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    const mySecret = (state.user?.secretName || "").toLowerCase().trim();
    const myName = (state.user?.name || "").toLowerCase().trim();
    const myUserId = (state.user as any)?.id;
    chatService
      .getMessagesWithMeta(chatId, 50, olderCursor, true)
      .then(({ items, nextCursor, hasMore }) => {
        const mapped = items.map((m: any) => {
          const sName = (m.senderName || "").toLowerCase().trim();
          const isMe =
            m.sender === "me" ||
            (myUserId && m.senderId === myUserId) ||
            (mySecret && sName === mySecret) ||
            (myName && sName === myName);
          return {
            id: m.id || Date.now() + Math.random(),
            sender: isMe ? "me" : "them",
            text: m.text || m.content || "",
            sentAt: m.sentAt || m.createdAt || new Date().toISOString(),
            time: formatTimeIst(m.sentAt || m.createdAt || m.time) || formatTimeIst(Date.now()),
          };
        });
        shouldScrollBottomRef.current = false;
        setMessages((prev) => {
          const prevIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = mapped.filter((m) => !prevIds.has(m.id));
          return [...uniqueOlder, ...prev];
        });
        setOlderCursor(nextCursor);
        setHasOlderMessages(hasMore);
      })
      .catch(() => {})
      .finally(() => setLoadingOlder(false));
  };

  useEffect(() => {
    if (shouldScrollBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isPartnerTyping]);

  const getTimeStr = () => formatTimeIst(Date.now());

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setMessageText(val);

    if (chatId) {
      const myName = state.user?.secretName || state.user?.name || "Me";
      realtimeChat.sendTyping(chatId, "me", myName, true);
      if (myTypingDebounceRef.current) clearTimeout(myTypingDebounceRef.current);
      myTypingDebounceRef.current = setTimeout(() => {
        realtimeChat.sendTyping(chatId, "me", myName, false);
      }, 1500);
    }
  };

  const handleSendMessage = (textToSend?: string) => {
    const rawText = textToSend ?? messageText;
    const trimmed = rawText.trim();
    if (!trimmed) return;
    if (cooldownSec > 0) return;

    setChatError("");

    if (chatId) {
      const myName = state.user?.secretName || state.user?.name || "Me";
      realtimeChat.sendTyping(chatId, "me", myName, false);
    }

    const tempId = Date.now();
    const newMsg = {
      id: tempId,
      sender: "me",
      text: trimmed,
      time: getTimeStr(),
    };

    setMessages((prev) => [...prev, newMsg]);
    dispatch({ type: "SEND_MESSAGE", chatId: chatId!, message: newMsg as any });

    if (!textToSend) setMessageText("");

    if (chatId) {
      chatService.sendMessage(chatId, trimmed, true)
        .then((res: any) => {
          if (res && res.id) {
            setMessages((prev) =>
              prev.map((m) => (m.id === tempId ? { ...m, id: res.id } : m))
            );
          }
        })
        .catch((err: any) => {
          setMessages((prev) => prev.filter((m) => m.id !== tempId));
          if (!textToSend) {
            setMessageText((curr) => (curr ? curr : trimmed));
          }
          setChatError(mapRestSendError(err));
          if (err?.status === 429) {
            const waitSec =
              typeof err.retryAfterSeconds === "number" && err.retryAfterSeconds > 0
                ? err.retryAfterSeconds
                : 60;
            setRetryUntilMs(Date.now() + waitSec * 1000);
          }
        });
    }
  };

  // Handle Photo selection from gallery
  const handlePhotoSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result as string;
        const newMsg = {
          id: Date.now(),
          sender: "me",
          image: result,
          text: file.name,
          time: getTimeStr(),
        };
        setMessages((prev) => [...prev, newMsg]);
        dispatch({ type: "SEND_MESSAGE", chatId: chatId!, message: newMsg as any });
      };
      reader.readAsDataURL(file);
    }
    setShowAttachMenu(false);
    if (e.target) e.target.value = "";
  };

  // Handle Generic File selection
  const handleFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.type.startsWith("image/")) {
        handlePhotoSelect(e);
        return;
      }
      const sizeInMB = (file.size / (1024 * 1024)).toFixed(2) + " MB";
      const newMsg = {
        id: Date.now(),
        sender: "me",
        fileName: file.name,
        fileSize: sizeInMB,
        time: getTimeStr(),
      };
      setMessages((prev) => [...prev, newMsg]);
      dispatch({ type: "SEND_MESSAGE", chatId: chatId!, message: newMsg as any });
    }
    setShowAttachMenu(false);
    if (e.target) e.target.value = "";
  };

  // Open live camera modal or trigger native camera
  const startCamera = async () => {
    setShowAttachMenu(false);
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        setCameraStream(stream);
        setShowCameraModal(true);
        setTimeout(() => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
          }
        }, 100);
      } else {
        cameraInputRef.current?.click();
      }
    } catch {
      // Fallback to native camera input
      cameraInputRef.current?.click();
    }
  };

  const stopCamera = () => {
    if (cameraStream) {
      cameraStream.getTracks().forEach((track) => track.stop());
      setCameraStream(null);
    }
    setShowCameraModal(false);
  };

  const capturePhoto = () => {
    if (videoRef.current) {
      const canvas = document.createElement("canvas");
      canvas.width = videoRef.current.videoWidth || 640;
      canvas.height = videoRef.current.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg");
        const newMsg = {
          id: Date.now(),
          sender: "me",
          image: dataUrl,
          text: "Captured photo",
          time: getTimeStr(),
        };
        setMessages((prev) => [...prev, newMsg]);
        dispatch({ type: "SEND_MESSAGE", chatId: chatId!, message: newMsg as any });
      }
    }
    stopCamera();
  };

  return (
    <div className="flex flex-col h-screen max-h-screen w-full relative overflow-hidden bg-surface">
      {/* Hidden File Inputs */}
      <input
        type="file"
        ref={photoInputRef}
        accept="image/*"
        className="hidden"
        onChange={handlePhotoSelect}
      />
      <input
        type="file"
        ref={cameraInputRef}
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handlePhotoSelect}
      />
      <input
        type="file"
        ref={fileInputRef}
        accept="*"
        className="hidden"
        onChange={handleFileSelect}
      />

      {/* Live Camera Modal */}
      {showCameraModal && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-between p-4">
          <div className="w-full flex justify-between items-center text-white pt-2">
            <span className="font-bold text-sm tracking-wider uppercase">Camera Viewfinder</span>
            <button
              onClick={stopCamera}
              className="p-2 rounded-full bg-white/20 hover:bg-white/30 text-white cursor-pointer"
            >
              <X className="w-6 h-6" />
            </button>
          </div>

          <div className="relative w-full max-w-md aspect-[3/4] bg-black rounded-2xl overflow-hidden shadow-2xl my-auto flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              className="w-full h-full object-cover"
            />
          </div>

          <div className="w-full max-w-md flex justify-center pb-6">
            <button
              onClick={capturePhoto}
              className="w-16 h-16 rounded-full bg-white border-4 border-primary p-1 flex items-center justify-center active:scale-90 transition-transform cursor-pointer shadow-lg"
            >
              <div className="w-full h-full rounded-full bg-primary" />
            </button>
          </div>
        </div>
      )}

      <header className="bg-surface/90 backdrop-blur-xl sticky top-0 w-full z-50 border-b border-white/10 shadow-xs flex justify-between items-center px-4 sm:px-6 py-2 h-16 shrink-0">
        <button
          onClick={() => navigate("/chats")}
          className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-surface-container-high transition-colors text-on-surface-variant active:scale-95 duration-200 cursor-pointer"
        >
          <ArrowLeft className="w-6 h-6" />
        </button>
        <div className="flex items-center gap-3">
          <div
            className="relative w-10 h-10 rounded-full glass-blob flex items-center justify-center border border-white/40 shadow-xs overflow-hidden shrink-0"
            style={{
              borderRadius: "40% 60% 70% 30% / 40% 50% 60% 50%",
            }}
          >
            <div className="absolute inset-0 bg-gradient-to-br from-primary-fixed to-surface-tint opacity-50" />
            <span className="font-bold text-sm text-on-primary-container z-10">
              {partnerLetter}
            </span>
            <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-500 rounded-full border-2 border-surface z-20" />
          </div>
          <div className="flex flex-col min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-primary tracking-tighter truncate">{partnerName}</h1>
            <span className={`text-[10px] font-bold uppercase tracking-widest ${isPartnerTyping ? "text-primary animate-pulse" : "text-on-surface-variant/70"}`}>
              {isPartnerTyping ? "typing..." : partnerStatus}
            </span>
          </div>
        </div>
        <button className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-surface-container-high transition-colors text-on-surface-variant active:scale-95 duration-200 cursor-pointer shrink-0">
          <MoreVertical className="w-6 h-6" />
        </button>
      </header>

      {/* Gender-Themed Sliding Ready-to-Meet Bar (Option 07 Male / Option 09 Female) */}
      <ReadyToMeetSlider
        theme={chatTheme}
        myReadyToMeet={myReadyToMeet}
        isMutualReady={isMutualReady}
        disabled={readyToggling || !chatId}
        onOpenPerk={async () => {
          const active = await sponsorService.getActive(true).catch(() => null);
          if (active?.readyToMeet?.[0]) {
            setReadyOfferSponsor(active.readyToMeet[0]);
          }
        }}
        onToggle={async (nextMy) => {
          if (!chatId || readyToggling) return;
          const prevMy = myReadyToMeet;
          const prevMutual = isMutualReady;
          setMyReadyToMeet(nextMy);
          setIsMutualReady(nextMy && partnerReadyToMeet);
          setReadyToggling(true);
          setChatError("");
          try {
            const res = await chatService.toggleReadyToMeet(chatId, nextMy);
            const confirmedMy = Boolean(res?.myReadyToMeet);
            const confirmedPartner = Boolean(res?.partnerReadyToMeet);
            const confirmedMutual = Boolean(res?.isMutualReady);
            setMyReadyToMeet(confirmedMy);
            setPartnerReadyToMeet(confirmedPartner);
            setIsMutualReady(confirmedMutual);
            prevMutualRef.current = confirmedMutual;
            if (res?.justMatched && !dismissedReadyPopupRoomsRef.current.has(chatId)) {
              if (res?.sponsor) {
                setReadyOfferSponsor(res.sponsor);
              } else {
                const active = await sponsorService.getActive(true).catch(() => null);
                if (active?.readyToMeet?.[0]) {
                  setReadyOfferSponsor(active.readyToMeet[0]);
                }
              }
            }
          } catch {
            setMyReadyToMeet(prevMy);
            setIsMutualReady(prevMutual);
            setChatError("Couldn't update Ready to Meet right now. Please try again.");
          } finally {
            setReadyToggling(false);
          }
        }}
      />

      <main className="flex-1 overflow-y-auto overflow-x-hidden hide-scrollbar flex flex-col px-4 py-4 gap-4 relative">
        <div className="w-full max-w-md mx-auto mb-1 p-3.5 rounded-xl neo-inset bg-surface-container-low text-center">
          <p className="text-xs text-on-surface-variant/80 flex items-center justify-center gap-2">
            <Lock className="w-4 h-4 text-primary" />
            Messages are end-to-end encrypted and self-destruct after 24 hours.
          </p>
        </div>

        <div className="flex justify-center my-1">
          <span className="text-[10px] font-bold uppercase tracking-widest bg-surface-container-high px-4 py-1.5 rounded-full text-on-surface-variant/60 shadow-xs border border-white/50">
            Chat established today, 10:42 AM
          </span>
        </div>

        {hasOlderMessages && (
          <div className="flex justify-center my-1">
            <button
              type="button"
              onClick={handleLoadOlderMessages}
              disabled={loadingOlder}
              className="text-xs font-bold px-4 py-1.5 rounded-full bg-surface-container-high border border-outline-variant text-primary hover:bg-surface-container-highest transition-colors cursor-pointer disabled:opacity-50"
            >
              {loadingOlder ? "Loading..." : "Load older messages"}
            </button>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col gap-1 max-w-[85%] group ${
              msg.sender === "me" ? "self-end items-end" : "self-start items-start"
            }`}
          >
            <div
              className={`${
                msg.sender === "me"
                  ? "text-white rounded-[20px] rounded-bl-[4px] shadow-xs"
                  : "neo-inset bg-surface-container rounded-[20px] rounded-br-[4px] text-on-surface"
              } ${msg.image || msg.fileName ? "p-3" : "px-5 py-3.5"} text-base relative`}
              style={msg.sender === "me" ? { backgroundColor: chatTheme.primary } : undefined}
            >
              {msg.image && (
                <div className="rounded-lg overflow-hidden mb-1 relative max-w-xs">
                  <img
                    src={msg.image}
                    alt="Shared asset"
                    className="w-full max-h-60 object-cover rounded-lg"
                  />
                </div>
              )}
              {msg.fileName && (
                <div className="flex items-center gap-3 bg-black/10 dark:bg-white/10 p-2.5 rounded-xl mb-1">
                  <div className="w-10 h-10 rounded-lg bg-surface flex items-center justify-center text-primary shrink-0">
                    <Paperclip className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold truncate">{msg.fileName}</p>
                    <p className="text-[11px] opacity-75">{msg.fileSize}</p>
                  </div>
                </div>
              )}
              {msg.text && <p className={msg.image ? "px-1 pt-1" : ""}>{msg.text}</p>}
            </div>
            <div className="flex items-center gap-1 mx-2 opacity-60 group-hover:opacity-100 transition-opacity">
              <span className="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant/60">
                {msg.time}
              </span>
              {msg.sender === "me" && (
                <CheckCheck className="w-3.5 h-3.5" style={{ color: chatTheme.primary }} />
              )}
            </div>
          </div>
        ))}

        {isPartnerTyping && (
          <div className="self-start flex items-center gap-2 neo-inset bg-surface-container rounded-[20px] rounded-br-[4px] px-4 py-3 text-xs text-primary font-medium animate-pulse shadow-xs">
            <span>{partnerName} is typing</span>
            <span className="flex gap-1 items-center">
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce [animation-delay:0ms]" />
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce [animation-delay:150ms]" />
              <span className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce [animation-delay:300ms]" />
            </span>
          </div>
        )}

        <div ref={bottomRef} />
      </main>

      <footer className="bg-surface-container-low/95 backdrop-blur-2xl border-t border-white/30 px-4 py-3 shrink-0 z-40 relative">
        {/* Attach Menu Popup */}
        {showAttachMenu && (
          <div className="absolute bottom-16 left-4 bg-surface neo-outset rounded-2xl p-2 border border-white/40 shadow-xl flex flex-col gap-1 z-50 animate-in fade-in slide-in-from-bottom-2 duration-150 min-w-[180px]">
            <button
              type="button"
              onClick={() => {
                setShowAttachMenu(false);
                photoInputRef.current?.click();
              }}
              className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-surface-container-high rounded-xl text-left transition-colors cursor-pointer text-on-surface"
            >
              <div className="w-8 h-8 rounded-full bg-blue-500/15 text-blue-600 flex items-center justify-center shrink-0">
                <Image className="w-4 h-4" />
              </div>
              <span className="text-sm font-semibold">Photos</span>
            </button>

            <button
              type="button"
              onClick={startCamera}
              className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-surface-container-high rounded-xl text-left transition-colors cursor-pointer text-on-surface"
            >
              <div className="w-8 h-8 rounded-full bg-emerald-500/15 text-emerald-600 flex items-center justify-center shrink-0">
                <Camera className="w-4 h-4" />
              </div>
              <span className="text-sm font-semibold">Camera</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowAttachMenu(false);
                fileInputRef.current?.click();
              }}
              className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-surface-container-high rounded-xl text-left transition-colors cursor-pointer text-on-surface"
            >
              <div className="w-8 h-8 rounded-full bg-amber-500/15 text-amber-600 flex items-center justify-center shrink-0">
                <FileText className="w-4 h-4" />
              </div>
              <span className="text-sm font-semibold">Files</span>
            </button>
          </div>
        )}

        {chatError && (
          <div
            role="alert"
            className="max-w-3xl mx-auto w-full mb-2 px-3.5 py-2 rounded-xl bg-error-container/80 text-on-error-container text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>
              {chatError}
              {cooldownSec > 0 ? ` (${cooldownSec}s)` : ""}
            </span>
            <button
              type="button"
              onClick={() => setChatError("")}
              className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSendMessage();
          }}
          className="flex items-center gap-2 max-w-3xl mx-auto w-full"
        >
          <button
            type="button"
            onClick={() => setShowAttachMenu(!showAttachMenu)}
            className={`w-11 h-11 shrink-0 flex items-center justify-center rounded-full bg-surface-container neo-outset transition-all active:scale-95 cursor-pointer ${
              showAttachMenu
                ? "text-primary bg-primary-fixed/30 rotate-45"
                : "text-on-surface-variant hover:text-primary"
            }`}
          >
            <Plus className="w-5 h-5 transition-transform duration-200" />
          </button>

          <div className="flex-1 relative neo-inset bg-surface-container-lowest rounded-2xl overflow-hidden min-h-[46px] flex items-center">
            <button
              type="button"
              className="absolute left-3 w-7 h-7 flex items-center justify-center text-on-surface-variant/60 hover:text-primary transition-colors"
            >
              <Smile className="w-5 h-5" />
            </button>
            <input
              type="text"
              value={messageText}
              onChange={handleInputChange}
              className="w-full bg-transparent border-none focus:ring-0 text-base text-on-surface py-2.5 pl-11 pr-4 outline-none"
              placeholder="Type a story message..."
            />
          </div>

          <button
            type="submit"
            disabled={cooldownSec > 0}
            className="w-11 h-11 shrink-0 flex items-center justify-center rounded-[40%_60%_70%_30%/40%_50%_60%_50%] text-white shadow-xs hover:opacity-90 transition-opacity active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ backgroundColor: chatTheme.primary }}
          >
            <Send className="w-5 h-5" />
          </button>
        </form>
      </footer>

      {/* Ready-to-Meet Sponsor Offer Bottom Sheet */}
      <SponsorOfferSheet
        sponsor={readyOfferSponsor}
        chatRoomId={chatId || null}
        onClose={() => {
          if (chatId) dismissedReadyPopupRoomsRef.current.add(chatId);
          setReadyOfferSponsor(null);
        }}
        onSponsorUpdated={(updated) => setReadyOfferSponsor(updated)}
      />
    </div>
  );
}


