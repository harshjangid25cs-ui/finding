export interface UserProfile {
  id: string; // ADMIN-ONLY
  status: 'active' | 'suspended' | 'pending_verification'; // ADMIN-ONLY
  createdAt: string; // ADMIN-ONLY
  lastActiveAt: string; // ADMIN-ONLY
  secretName: string;
  gender: string;
  name: string;
  college?: string;
  semester: string;
  branch?: string;
  section?: string;
  dob: string;
  mobile: string;
  email: string;
  capturedIdImage: string | null;
  hasIdPhoto?: boolean;
  isSetupComplete: boolean;
  isVerifiedBadge?: boolean;
}

export interface Confession {
  id: string;
  status: 'visible' | 'hidden' | 'removed'; // ADMIN-ONLY
  reportCount: number; // ADMIN-ONLY
  author: string;
  time: string;
  content: string;
  likes: number;
  likedByMe: boolean;
  isRequested: boolean;
  type: 'public' | 'tagged';
  targetPerson?: string;
  targetCollege?: string;
  targetSemester?: string;
  authorCollege?: string;
  isMine?: boolean;
  isPinned?: boolean;
}

export interface ConnectionRequest {
  id: string;
  fromUser: string;
  avatarUrl: string;
  status: 'pending' | 'accepted' | 'declined';
  reason?: string;
  timestamp?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'me' | 'them' | 'system';
  senderId?: string;
  senderName?: string;
  senderRealName?: string;
  senderEmail?: string;
  text?: string;
  image?: string;
  fileName?: string;
  fileSize?: string;
  time: string;
}

export interface ChatThread {
  id: string;
  name: string;
  letter: string;
  status: 'active' | 'frozen' | 'archived';
  lastMessage: string;
  time: string;
  unread: number;
  user1?: { id: string; name: string; realName?: string; email?: string };
  user2?: { id: string; name: string; realName?: string; email?: string };
  messages: ChatMessage[];
}

export interface DashboardStats {
  totalUsers: number;
  totalConfessions?: number;
  pendingVerifications: number;
  confessionsToday: number;
  openReports: number;
  bannedUsers?: number;
  activeAdmins: number;
  dbStatus?: string;
}

export interface StaffAdmin {
  id: string;
  name: string;
  email: string;
  role: 'Super Admin' | 'Senior Moderator' | 'Content Auditor' | 'Support Staff';
  status: 'active' | 'inactive';
  lastLogin: string;
  permissions: string[];
}

export interface SystemSettings {
  maintenanceMode: boolean;
  readOnlyMode: boolean;
  allowRegistrations: boolean;
  autoModSensitivity: 'strict' | 'balanced' | 'off';
  postRateLimit: number; // per hour
  broadcastMessage: string;
  broadcastActive: boolean;
}

export interface AuditLog {
  id: string;
  actorId?: string | null;
  adminName: string;
  action: string;
  targetId?: string | null;
  target: string;
  timestamp: string;
  type: 'security' | 'user' | 'content' | 'moderation' | 'system';
}

export interface SponsorCampaign {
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
  discountLabel: string;
  maxClaims: number | null;
  claimedCount: number;
  totalClaimRows?: number;
  directionsUrl: string | null;
  showDirections: boolean;
  websiteUrl: string | null;
  showWebsite: boolean;
  showInStickyBar: boolean;
  showInFeed: boolean;
  feedInterval: number;
  showInReadyToMeet: boolean;
  priority: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

