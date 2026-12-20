import React, { useCallback, useState } from 'react';
import { Users, Activity, Power, RefreshCw, Info } from 'lucide-react';
import { api } from '../services/api';
import { formatDateTimeIst, formatFullIst } from '../../utils/time';
import { useSmartPoll } from '../../hooks/useSmartPoll';
import { AuditLog } from '../types/models';

export default function Settings() {
  const [activeTab, setActiveTab] = useState<'audit' | 'system' | 'staff'>('audit');
  const [settingsUnavailable, setSettingsUnavailable] = useState<string | null>(null);
  const [staffUnavailable, setStaffUnavailable] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    try {
      // Promise.allSettled ensures a 501/error from one endpoint never breaks the others.
      const [settingsRes, staffRes, logsRes] = await Promise.allSettled([
        api.getSystemSettings(),
        api.getStaffAdmins(),
        api.getAuditLogs(),
      ]);

      if (settingsRes.status === 'fulfilled') {
        setSettingsUnavailable(null);
      } else {
        setSettingsUnavailable(settingsRes.reason?.message || 'Not available yet');
      }

      if (staffRes.status === 'fulfilled') {
        setStaffUnavailable(null);
      } else {
        setStaffUnavailable(staffRes.reason?.message || 'Not available yet');
      }

      if (logsRes.status === 'fulfilled') {
        setAuditLogs(Array.isArray(logsRes.value) ? logsRes.value : []);
        setAuditError(null);
      } else {
        setAuditError(logsRes.reason?.message || 'Failed to load audit logs');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useSmartPoll(loadData, 30_000);

  return (
    <div className="space-y-4 animate-in fade-in duration-300 h-full flex flex-col min-h-0">
      <header className="flex justify-between items-start shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 text-[10px] font-bold uppercase bg-[#ffdad6] text-[#ba1a1a] rounded-md tracking-wider">
              Super Admin Mode
            </span>
            <span className="text-xs text-[var(--color-on-surface-variant)]">Audit & System Status</span>
          </div>
          <h2 className="text-2xl font-bold text-[var(--color-on-background)] mt-0.5">
            Super Admin Control Center
          </h2>
          <p className="text-[var(--color-on-surface-variant)] font-medium text-xs">
            Live audit trail backed by the database; system toggles and RBAC management are marked where unavailable.
          </p>
        </div>

        {/* Tab Navigation Buttons */}
        <div className="neo-outset p-1 flex gap-1 rounded-2xl bg-surface">
          <button
            onClick={() => setActiveTab('audit')}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer ${
              activeTab === 'audit'
                ? 'bg-[var(--color-primary-fixed)] text-[var(--color-primary)] shadow-xs'
                : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <Activity className="w-3.5 h-3.5" /> Live Audit Trail
          </button>
          <button
            onClick={() => setActiveTab('system')}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer ${
              activeTab === 'system'
                ? 'bg-[var(--color-primary-fixed)] text-[var(--color-primary)] shadow-xs'
                : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <Power className="w-3.5 h-3.5" /> System Controls
          </button>
          <button
            onClick={() => setActiveTab('staff')}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer ${
              activeTab === 'staff'
                ? 'bg-[var(--color-primary-fixed)] text-[var(--color-primary)] shadow-xs'
                : 'text-[var(--color-on-surface-variant)] hover:bg-[var(--color-surface-container)]'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Staff & RBAC
          </button>
        </div>
      </header>

      {loading ? (
        <div className="flex-1 flex items-center justify-center text-[var(--color-on-surface-variant)] animate-pulse font-bold text-sm">
          <RefreshCw className="w-5 h-5 animate-spin mr-2" /> Loading Super Admin Console...
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* TAB 1: LIVE AUDIT TRAIL */}
          {activeTab === 'audit' && (
            <div className="neo-outset p-6 flex flex-col h-full space-y-4">
              <div className="flex justify-between items-center border-b border-[var(--color-surface-variant)] pb-4">
                <div>
                  <h3 className="text-lg font-bold text-[var(--color-primary)]">System Audit Trail</h3>
                  <p className="text-xs text-[var(--color-on-surface-variant)]">
                    Latest 50 administrative actions (actor ID, role label, action, and target reference — no personal data).
                  </p>
                </div>
                <button
                  onClick={() => void loadData()}
                  className="neo-button px-3 py-1.5 text-xs font-bold text-[var(--color-primary)] flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" /> Refresh Logs
                </button>
              </div>

              {auditError ? (
                <div className="p-6 bg-[var(--color-error-container)] text-[var(--color-on-error-container)] rounded-2xl text-center">
                  <p className="font-bold text-sm">Failed to load audit logs: {auditError}</p>
                  <button
                    onClick={() => void loadData()}
                    className="mt-3 px-4 py-2 bg-primary text-on-primary rounded-xl text-xs font-bold cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              ) : auditLogs.length === 0 ? (
                <div className="flex-1 neo-inset p-8 rounded-2xl flex items-center justify-center text-center text-xs font-semibold text-[var(--color-on-surface-variant)]">
                  No audit log entries recorded yet.
                </div>
              ) : (
                <div className="flex-1 neo-inset p-4 overflow-y-auto space-y-2 font-mono text-xs">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="bg-white/40 p-3 rounded-xl flex items-center justify-between gap-3 border border-white/60"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                            log.type === 'security'
                              ? 'bg-red-100 text-red-800'
                              : log.type === 'user'
                              ? 'bg-blue-100 text-blue-800'
                              : log.type === 'content'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-gray-200 text-gray-800'
                          }`}
                        >
                          {log.type}
                        </span>
                        <div className="min-w-0 break-words">
                          <span className="font-bold text-[var(--color-primary)]">{log.adminName}</span>
                          {log.actorId && (
                            <span className="text-[10px] text-[var(--color-on-surface-variant)] ml-1.5">
                              ({log.actorId.slice(0, 8)})
                            </span>
                          )}
                          <span className="text-[var(--color-on-background)] ml-2">{log.action}</span>
                          <span className="text-[var(--color-on-surface-variant)] ml-2 font-normal">
                            &rarr; {log.target}
                          </span>
                        </div>
                      </div>
                      <span
                        className="opacity-70 text-[10px] shrink-0"
                        title={formatFullIst(log.timestamp)}
                      >
                        {formatDateTimeIst(log.timestamp)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: SYSTEM CONTROLS (Not available yet) */}
          {activeTab === 'system' && (
            <div className="neo-outset p-8 rounded-3xl bg-surface flex flex-col items-center justify-center text-center space-y-3">
              <div className="p-3 neo-inset rounded-2xl text-[var(--color-primary)]">
                <Info className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-[var(--color-on-background)]">
                System Controls — Not available yet
              </h3>
              <p className="text-xs text-[var(--color-on-surface-variant)] max-w-md">
                {settingsUnavailable ||
                  'Persistent system toggles (maintenance mode, read-only mode, broadcast banner) are not implemented on the backend yet. No placeholder data is shown.'}
              </p>
            </div>
          )}

          {/* TAB 3: STAFF ADMINS & RBAC (Not available yet) */}
          {activeTab === 'staff' && (
            <div className="neo-outset p-8 rounded-3xl bg-surface flex flex-col items-center justify-center text-center space-y-3">
              <div className="p-3 neo-inset rounded-2xl text-[var(--color-primary)]">
                <Info className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-[var(--color-on-background)]">
                Staff & RBAC — Not available yet
              </h3>
              <p className="text-xs text-[var(--color-on-surface-variant)] max-w-md">
                {staffUnavailable ||
                  'Dedicated staff RBAC management is not implemented on the backend yet. Promote or demote existing accounts from the Users page instead.'}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
