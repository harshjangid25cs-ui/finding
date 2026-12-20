import React, { useCallback, useState } from 'react';
import { api } from '../services/api';
import { formatRelativeIst, formatFullIst, useNowTick } from '../../utils/time';
import { useSmartPoll } from '../../hooks/useSmartPoll';
import { AuditLog, DashboardStats } from '../types/models';
import {
  Users,
  FileText,
  AlertTriangle,
  UserCheck,
  MessageSquareQuote,
  ShieldAlert,
  Sparkles,
  RefreshCw,
  ArrowRight,
  Lock,
} from 'lucide-react';
import { Link } from 'react-router-dom';

export default function Dashboard() {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [activities, setActivities] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  useNowTick();

  const loadData = useCallback(async () => {
    try {
      const [statsResult, activityResult] = await Promise.allSettled([
        api.getStats(),
        api.getActivityLog(),
      ]);

      if (statsResult.status === 'fulfilled') {
        setStats(statsResult.value);
        setError(null);
      } else {
        setError(statsResult.reason?.message || 'Failed to load dashboard metrics');
      }

      if (activityResult.status === 'fulfilled') {
        setActivities(Array.isArray(activityResult.value) ? activityResult.value : []);
        setActivityError(null);
      } else {
        setActivityError(activityResult.reason?.message || 'Failed to load admin activity log');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Poll every 30s with jitter, visibility pause, and backoff (replaces 3s setInterval)
  useSmartPoll(loadData, 30_000);

  const handleRefresh = () => {
    setRefreshing(true);
    void loadData();
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3">
        <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-sm font-semibold text-[var(--color-on-surface-variant)] animate-pulse">
          Loading live dashboard metrics...
        </p>
      </div>
    );
  }

  if (error && !stats) {
    return (
      <div className="p-6 bg-[var(--color-error-container)] text-[var(--color-on-error-container)] rounded-2xl text-center">
        <p className="font-bold">Failed to load live metrics: {error}</p>
        <button
          onClick={handleRefresh}
          className="mt-3 px-4 py-2 bg-primary text-on-primary rounded-xl text-xs font-bold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const getActivityIcon = (type: string) => {
    switch (type) {
      case 'content':
        return <MessageSquareQuote className="w-5 h-5 text-indigo-600" />;
      case 'user':
        return <Users className="w-5 h-5 text-emerald-600" />;
      case 'security':
        return <Lock className="w-5 h-5 text-rose-600" />;
      case 'moderation':
        return <ShieldAlert className="w-5 h-5 text-amber-600" />;
      default:
        return <Sparkles className="w-5 h-5 text-amber-600" />;
    }
  };

  const getActivityBadge = (type: string) => {
    if (type === 'content') {
      return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">Content</span>;
    }
    if (type === 'user') {
      return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">User</span>;
    }
    if (type === 'security') {
      return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">Security</span>;
    }
    if (type === 'moderation') {
      return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">Moderation</span>;
    }
    return null;
  };

  return (
    <div className="space-y-4 animate-in fade-in duration-300 h-full flex flex-col min-h-0">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
        <div>
          <h2 className="text-2xl font-bold text-[var(--color-on-background)] tracking-tight">
            Admin Overview
          </h2>
          <p className="text-[var(--color-on-surface-variant)] text-xs font-medium mt-0.5">
            Live campus metrics and recent admin audit activity.
          </p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-2 px-3.5 py-2 bg-[var(--color-surface)] hover:bg-[var(--color-surface-container-high)] border border-[var(--color-outline-variant)] rounded-xl text-xs font-bold text-[var(--color-on-surface)] transition-all active:scale-95 shadow-sm cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-primary ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="p-3 bg-[var(--color-error-container)] text-[var(--color-on-error-container)] rounded-xl text-xs font-bold shrink-0">
          Metrics refresh failed: {error}
        </div>
      )}

      {/* 4 Primary Metric KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <Link to="/admin/users" className="neo-outset p-4 bg-[var(--color-surface)] rounded-2xl block hover:border-primary/40 transition-all group">
          <div className="flex justify-between items-start mb-2">
            <p className="text-[10px] uppercase text-[var(--color-on-surface-variant)] font-bold tracking-wider">Total Users</p>
            <div className="p-2 rounded-xl bg-primary/10 text-primary">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-extrabold text-[var(--color-primary)] group-hover:scale-105 transition-transform origin-left">
            {stats?.totalUsers ?? 0}
          </h3>
          <p className="text-[10px] text-emerald-600 mt-1 font-semibold">
            {stats?.activeAdmins ?? 0} active admin{(stats?.activeAdmins ?? 0) === 1 ? '' : 's'}
          </p>
        </Link>

        <Link to="/admin/verifications" className="neo-outset p-4 bg-[var(--color-surface)] rounded-2xl block hover:border-primary/40 transition-all group">
          <div className="flex justify-between items-start mb-2">
            <p className="text-[10px] uppercase text-[var(--color-on-surface-variant)] font-bold tracking-wider">Pending IDs</p>
            <div className="p-2 rounded-xl bg-amber-500/10 text-amber-600">
              <UserCheck className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-extrabold text-[var(--color-primary)] group-hover:scale-105 transition-transform origin-left">
            {stats?.pendingVerifications ?? 0}
          </h3>
          <p className="text-[10px] text-amber-600 mt-1 font-semibold underline">Review student ID badges</p>
        </Link>

        <Link to="/admin/confessions" className="neo-outset p-4 bg-[var(--color-surface)] rounded-2xl block hover:border-primary/40 transition-all group">
          <div className="flex justify-between items-start mb-2">
            <p className="text-[10px] uppercase text-[var(--color-on-surface-variant)] font-bold tracking-wider">Confessions</p>
            <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-600">
              <FileText className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-extrabold text-[var(--color-primary)] group-hover:scale-105 transition-transform origin-left">
            {stats?.totalConfessions ?? 0}
          </h3>
          <p className="text-[10px] text-[var(--color-on-surface-variant)] mt-1 font-medium">
            {stats?.confessionsToday ?? 0} posted today (UTC)
          </p>
        </Link>

        <Link to="/admin/requests" className="neo-outset p-4 bg-[var(--color-surface)] rounded-2xl block hover:border-primary/40 transition-all group">
          <div className="flex justify-between items-start mb-2">
            <p className="text-[10px] uppercase text-[var(--color-on-surface-variant)] font-bold tracking-wider">Open Reports</p>
            <div className="p-2 rounded-xl bg-rose-500/10 text-rose-600">
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-extrabold text-[var(--color-primary)] group-hover:scale-105 transition-transform origin-left">
            {stats?.openReports ?? 0}
          </h3>
          <p className="text-[10px] text-rose-600 mt-1 font-semibold">Moderation requests queue</p>
        </Link>
      </div>

      {/* ─── RECENT ADMIN AUDIT ACTIVITY ─── */}
      <div className="flex-1 min-h-0 neo-outset bg-[var(--color-surface)] p-5 sm:p-6 rounded-3xl flex flex-col overflow-hidden shadow-xs">
        <div className="flex justify-between items-center border-b border-[var(--color-outline-variant)] pb-3.5 shrink-0">
          <div>
            <h3 className="text-base font-bold text-[var(--color-on-background)] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-primary" /> Admin Activity Log
            </h3>
            <p className="text-[11px] text-[var(--color-on-surface-variant)] font-medium mt-0.5">
              Recent administrative actions (role label, action, and target reference — no personal data).
            </p>
          </div>
          <span className="text-xs font-bold text-emerald-600 flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200">
            <span className="w-2 h-2 rounded-full bg-emerald-500" /> {stats?.dbStatus === 'ok' ? 'DB Connected' : 'Status Unknown'}
          </span>
        </div>

        {activityError ? (
          <div className="flex-1 flex flex-col items-center justify-center py-12 px-4 text-center">
            <p className="text-sm font-bold text-[var(--color-error)]">Failed to load activity log: {activityError}</p>
            <button
              onClick={handleRefresh}
              className="mt-3 px-4 py-2 bg-primary text-on-primary rounded-xl text-xs font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : activities.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center py-12 px-4 bg-[var(--color-surface-container-lowest)] border border-dashed border-[var(--color-outline-variant)] rounded-2xl m-3 text-center">
            <MessageSquareQuote className="w-10 h-10 text-[var(--color-on-surface-variant)] opacity-40 mx-auto mb-2" />
            <p className="text-sm font-bold text-[var(--color-on-surface)]">No admin actions recorded yet</p>
            <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
              Verifications, moderations, user actions, and chat freezes will appear here.
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--color-outline-variant)]/60 pr-1 mt-2">
            {activities.map((item) => (
              <div
                key={item.id}
                className="py-3.5 flex items-start justify-between gap-4 group hover:bg-[var(--color-surface-container)]/30 px-3 rounded-2xl transition-colors"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-[var(--color-surface-container)] border border-[var(--color-outline-variant)] shadow-sm flex-shrink-0 mt-0.5">
                    {getActivityIcon(item.type)}
                  </div>
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-[var(--color-on-surface)]">
                        {item.adminName}
                      </span>
                      {getActivityBadge(item.type)}
                    </div>
                    <p className="text-xs text-[var(--color-on-surface-variant)] font-mono break-words">
                      {item.action} &rarr; {item.target}
                    </p>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1.5 flex-shrink-0 text-right">
                  <span
                    className="text-[10px] font-semibold text-[var(--color-on-surface-variant)]"
                    title={formatFullIst(item.timestamp)}
                  >
                    {formatRelativeIst(item.timestamp)}
                  </span>
                  {item.type === 'content' && (
                    <Link to="/admin/confessions" className="text-[10px] font-bold text-primary hover:underline flex items-center gap-1">
                      Confessions <ArrowRight className="w-3 h-3" />
                    </Link>
                  )}
                  {item.type === 'user' && (
                    <Link to="/admin/users" className="text-[10px] font-bold text-emerald-700 hover:underline flex items-center gap-1">
                      Users <ArrowRight className="w-3 h-3" />
                    </Link>
                  )}
                  {item.type === 'security' && (
                    <Link to="/admin/settings" className="text-[10px] font-bold text-rose-600 hover:underline flex items-center gap-1">
                      Audit Trail <ArrowRight className="w-3 h-3" />
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
