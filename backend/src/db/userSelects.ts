/**
 * Shared, explicit Prisma `select` allowlists for the User model.
 *
 * Always use one of these selectors instead of returning raw Prisma User rows
 * or bare `include: { user: true }` / `include: { author: true }`. This ensures
 * newly added schema columns never leak by default.
 */

export const publicAuthorSelect = {
  id: true,
  anonymousUsername: true,
} as const;

export const publicUserSelect = {
  id: true,
  anonymousUsername: true,
  collegeName: true,
  branch: true,
  yearSemester: true,
  avatarUrl: true,
  bio: true,
  isVerifiedBadge: true,
  createdAt: true,
} as const;

export const discoverUserSelect = {
  id: true,
  anonymousUsername: true,
  yearSemester: true,
  bio: true,
  isVerifiedBadge: true,
} as const;

export const userSearchSelect = {
  id: true,
  anonymousUsername: true,
  collegeName: true,
  branch: true,
  isVerifiedBadge: true,
} as const;

export const selfProfileSelect = {
  id: true,
  anonymousUsername: true,
  email: true,
  realName: true,
  gender: true,
  dateOfBirth: true,
  collegeName: true,
  branch: true,
  yearSemester: true,
  mobileNumber: true,
  avatarUrl: true,
  studentIdPhotoKey: true,
  bio: true,
  role: true,
  tokenVersion: true,
  isActive: true,
  isSetupComplete: true,
  isVerifiedBadge: true,
  lastActiveAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Deliberate policy decision: authorized Admins/Super Admins moderating chat
 * threads may view participant `realName` and `email` for safety/abuse review.
 * Private fields such as `passwordHash`, `mobileNumber`, `studentIdNumber`,
 * and `studentIdPhotoUrl` are intentionally excluded here.
 *
 * Change this single object to adjust what identity fields admin chat routes expose.
 */
export const adminChatParticipantSelect = {
  id: true,
  anonymousUsername: true,
  realName: true,
  email: true,
  role: true,
  isActive: true,
  isVerifiedBadge: true,
} as const;

export const adminUserSelect = {
  id: true,
  anonymousUsername: true,
  email: true,
  realName: true,
  studentIdNumber: true,
  studentIdPhotoKey: true,
  collegeName: true,
  branch: true,
  department: true,
  yearSemester: true,
  mobileNumber: true,
  section: true,
  avatarUrl: true,
  bio: true,
  dateOfBirth: true,
  gender: true,
  role: true,
  isActive: true,
  isSetupComplete: true,
  isVerifiedBadge: true,
  lastActiveAt: true,
  createdAt: true,
  updatedAt: true,
} as const;
