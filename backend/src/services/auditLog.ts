import { prisma } from "../prisma";
import { logSafeError } from "../utils/errorHandler";

export type AuditLogType = "security" | "user" | "content" | "moderation";

export interface RecordAuditLogInput {
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  type: AuditLogType;
}

export const AUDIT_LOG_READ_CAP = 50;

/**
 * Persists a minimal, PII-free admin audit entry.
 * Stores only actor id, role label (never real name or email), action,
 * "type:id" target reference, category, and timestamp.
 *
 * Non-fatal by design: a logging failure never aborts the admin action.
 */
export async function recordAuditLog(input: RecordAuditLogInput): Promise<void> {
  try {
    const safeRoleLabel =
      input.actorRole === "Super Admin" || input.actorRole === "Admin"
        ? input.actorRole
        : "Admin";
    const targetId = input.targetId ? String(input.targetId) : null;
    const target = targetId ? `${input.targetType}:${targetId}` : input.targetType;

    await prisma.auditLog.create({
      data: {
        actorId: input.actorId ? String(input.actorId) : null,
        adminName: safeRoleLabel,
        action: input.action,
        targetId,
        target,
        type: input.type,
      },
    });
  } catch (err) {
    logSafeError("audit_log_write", "none", err);
  }
}

export interface AuditLogDto {
  id: string;
  actorId: string | null;
  adminName: string;
  action: string;
  targetId: string | null;
  target: string;
  type: string;
  timestamp: string;
}

export async function getRecentAuditLogs(limit = AUDIT_LOG_READ_CAP): Promise<AuditLogDto[]> {
  const safeLimit = Number.isFinite(limit)
    ? Math.min(AUDIT_LOG_READ_CAP, Math.max(1, Math.floor(limit)))
    : AUDIT_LOG_READ_CAP;

  const rows = await prisma.auditLog.findMany({
    select: {
      id: true,
      actorId: true,
      adminName: true,
      action: true,
      targetId: true,
      target: true,
      type: true,
      timestamp: true,
    },
    orderBy: [{ timestamp: "desc" }, { id: "desc" }],
    take: safeLimit,
  });

  return rows.map((row) => ({
    id: row.id,
    actorId: row.actorId ?? null,
    adminName: row.adminName,
    action: row.action,
    targetId: row.targetId ?? null,
    target: row.target,
    type: row.type,
    timestamp: new Date(row.timestamp).toISOString(),
  }));
}
