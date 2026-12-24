import React, { useCallback, useEffect, useState } from 'react';
import {
  Megaphone,
  Plus,
  Edit3,
  Trash2,
  RotateCcw,
  CheckCircle,
  AlertTriangle,
  MapPin,
  Globe,
  Ticket,
  Eye,
  Power,
  RefreshCw,
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../store/AuthContext';
import { SponsorCampaign } from '../types/models';

interface CampaignFormState {
  sponsorName: string;
  locationSubtitle: string;
  bannerMessage: string;
  popupTitle: string;
  popupSubtitle: string;
  offerDescription: string;
  iconEmojiOrUrl: string;
  bgColor: string;
  textColor: string;
  accentColor: string;
  couponCode: string;
  discountLabel: string;
  maxClaims: string;
  directionsUrl: string;
  showDirections: boolean;
  websiteUrl: string;
  showWebsite: boolean;
  showInStickyBar: boolean;
  showInFeed: boolean;
  feedInterval: number;
  showInReadyToMeet: boolean;
  priority: number;
  isActive: boolean;
}

const DEFAULT_FORM: CampaignFormState = {
  sponsorName: '',
  locationSubtitle: 'Near Campus • 2 min walk',
  bannerMessage: '',
  popupTitle: 'You Matched! Plan Your First Chai',
  popupSubtitle: 'Celebrate your connection with a campus perk',
  offerDescription: 'Show this match screen for 20% off for two',
  iconEmojiOrUrl: '☕',
  bgColor: '#FFF8F0',
  textColor: '#2B1E1A',
  accentColor: '#6B3E2E',
  couponCode: '',
  discountLabel: '20% OFF',
  maxClaims: '30',
  directionsUrl: '',
  showDirections: true,
  websiteUrl: '',
  showWebsite: false,
  showInStickyBar: true,
  showInFeed: true,
  feedInterval: 3,
  showInReadyToMeet: true,
  priority: 0,
  isActive: true,
};

function hexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim();
  if (!/^#[0-9A-Fa-f]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  return [r, g, b];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function getContrastRatio(hex1: string, hex2: string): number | null {
  const rgb1 = hexToRgb(hex1);
  const rgb2 = hexToRgb(hex2);
  if (!rgb1 || !rgb2) return null;
  const l1 = relativeLuminance(rgb1);
  const l2 = relativeLuminance(rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function toFormState(c: SponsorCampaign): CampaignFormState {
  return {
    sponsorName: c.sponsorName,
    locationSubtitle: c.locationSubtitle || '',
    bannerMessage: c.bannerMessage,
    popupTitle: c.popupTitle,
    popupSubtitle: c.popupSubtitle || '',
    offerDescription: c.offerDescription,
    iconEmojiOrUrl: c.iconEmojiOrUrl || '',
    bgColor: c.bgColor || '#FFF8F0',
    textColor: c.textColor || '#2B1E1A',
    accentColor: c.accentColor || '#6B3E2E',
    couponCode: c.couponCode || '',
    discountLabel: c.discountLabel || '',
    maxClaims: c.maxClaims === null || c.maxClaims === undefined ? '' : String(c.maxClaims),
    directionsUrl: c.directionsUrl || '',
    showDirections: Boolean(c.showDirections),
    websiteUrl: c.websiteUrl || '',
    showWebsite: Boolean(c.showWebsite),
    showInStickyBar: Boolean(c.showInStickyBar),
    showInFeed: Boolean(c.showInFeed),
    feedInterval: c.feedInterval || 3,
    showInReadyToMeet: Boolean(c.showInReadyToMeet),
    priority: c.priority ?? 0,
    isActive: Boolean(c.isActive),
  };
}

export default function Sponsorships() {
  const { isSuperAdmin } = useAuth();
  const [campaigns, setCampaigns] = useState<SponsorCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<CampaignFormState>(DEFAULT_FORM);

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.getSponsors();
      setCampaigns(list);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load sponsorships');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isSuperAdmin) {
      void loadCampaigns();
    } else {
      setLoading(false);
    }
  }, [isSuperAdmin, loadCampaigns]);

  if (!isSuperAdmin) {
    return (
      <div className="neo-outset p-8 rounded-3xl bg-surface text-center space-y-2">
        <AlertTriangle className="w-8 h-8 text-amber-600 mx-auto" />
        <h2 className="text-lg font-bold text-[var(--color-on-background)]">
          Super Admin Access Required
        </h2>
        <p className="text-xs text-[var(--color-on-surface-variant)]">
          Only Super Admin accounts can manage sponsorships, placements, and coupon caps.
        </p>
      </div>
    );
  }

  const contrast = getContrastRatio(form.bgColor, form.textColor);
  const lowContrast = contrast !== null && contrast < 4.5;

  const showTempNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  };

  const resetForm = () => {
    setEditingId(null);
    setForm(DEFAULT_FORM);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const trimmedMax = form.maxClaims.trim();
      const maxClaims = trimmedMax === '' ? null : Math.max(0, Math.floor(Number(trimmedMax) || 0));

      const payload: Partial<SponsorCampaign> = {
        sponsorName: form.sponsorName.trim(),
        locationSubtitle: form.locationSubtitle.trim(),
        bannerMessage: form.bannerMessage.trim(),
        popupTitle: form.popupTitle.trim(),
        popupSubtitle: form.popupSubtitle.trim(),
        offerDescription: form.offerDescription.trim(),
        iconEmojiOrUrl: form.iconEmojiOrUrl.trim() || null,
        bgColor: form.bgColor.trim(),
        textColor: form.textColor.trim(),
        accentColor: form.accentColor.trim(),
        couponCode: form.couponCode.trim() || null,
        discountLabel: form.discountLabel.trim(),
        maxClaims,
        directionsUrl: form.directionsUrl.trim() || null,
        showDirections: form.showDirections,
        websiteUrl: form.websiteUrl.trim() || null,
        showWebsite: form.showWebsite,
        showInStickyBar: form.showInStickyBar,
        showInFeed: form.showInFeed,
        feedInterval: Math.min(20, Math.max(1, Number(form.feedInterval) || 3)),
        showInReadyToMeet: form.showInReadyToMeet,
        priority: Number(form.priority) || 0,
        isActive: form.isActive,
      };

      if (editingId) {
        const updated = await api.updateSponsor(editingId, payload);
        setCampaigns((prev) => prev.map((c) => (c.id === editingId ? updated : c)));
        showTempNotice(`Updated "${updated.sponsorName}".`);
      } else {
        const created = await api.createSponsor(payload);
        setCampaigns((prev) => [created, ...prev]);
        showTempNotice(`Created "${created.sponsorName}".`);
      }
      resetForm();
    } catch (err: any) {
      setError(err?.message || 'Failed to save campaign');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (c: SponsorCampaign) => {
    try {
      const updated = await api.updateSponsor(c.id, { isActive: !c.isActive });
      setCampaigns((prev) => prev.map((item) => (item.id === c.id ? updated : item)));
      showTempNotice(`${updated.sponsorName} ${updated.isActive ? 'activated' : 'paused'}.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to update status');
    }
  };

  const handleDelete = async (c: SponsorCampaign) => {
    if (!window.confirm(`Delete campaign "${c.sponsorName}"? This also removes its claim records.`)) {
      return;
    }
    try {
      await api.deleteSponsor(c.id);
      setCampaigns((prev) => prev.filter((item) => item.id !== c.id));
      if (editingId === c.id) resetForm();
      showTempNotice(`Deleted "${c.sponsorName}".`);
    } catch (err: any) {
      setError(err?.message || 'Failed to delete campaign');
    }
  };

  const handleResetClaims = async (c: SponsorCampaign) => {
    if (!window.confirm(`Reset all claimed coupons for "${c.sponsorName}" to 0?`)) {
      return;
    }
    try {
      const updated = await api.resetSponsorClaims(c.id);
      setCampaigns((prev) => prev.map((item) => (item.id === c.id ? updated : item)));
      showTempNotice(`Reset claims for "${updated.sponsorName}".`);
    } catch (err: any) {
      setError(err?.message || 'Failed to reset claims');
    }
  };

  const editingCampaign = editingId ? campaigns.find((c) => c.id === editingId) : null;
  const previewClaimed = editingCampaign?.claimedCount ?? 0;
  const previewMax = form.maxClaims.trim() === '' ? null : Math.max(0, Number(form.maxClaims) || 0);
  const previewCapReached = previewMax !== null && previewClaimed >= previewMax;
  const previewHasCoupon = Boolean(form.couponCode.trim()) && !previewCapReached;

  return (
    <div className="space-y-4 animate-in fade-in duration-300 h-full flex flex-col min-h-0">
      <header className="flex flex-wrap justify-between items-start gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 text-[10px] font-bold uppercase bg-amber-100 text-amber-900 rounded">
              Super Admin Only
            </span>
            <span className="text-xs text-[var(--color-on-surface-variant)]">
              Campus Perks & Ready-to-Meet Studio
            </span>
          </div>
          <h2 className="text-2xl font-bold text-[var(--color-on-background)] mt-0.5 flex items-center gap-2">
            <Megaphone className="w-6 h-6 text-[var(--color-primary)]" /> Sponsorships
          </h2>
          <p className="text-xs text-[var(--color-on-surface-variant)] font-medium">
            Manage Sticky Feed Marquee, Inline Feed Cards (every N-th confession), and Ready-to-Meet popups.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadCampaigns()}
            className="neo-button px-3 py-2 text-xs font-bold text-[var(--color-on-surface)] flex items-center gap-1.5 rounded-xl cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="neo-button px-3 py-2 text-xs font-bold text-[var(--color-primary)] flex items-center gap-1.5 rounded-xl cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> New Campaign
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold flex items-center gap-2 shrink-0">
          <CheckCircle className="w-4 h-4" /> {notice}
        </div>
      )}
      {error && (
        <div className="p-3 bg-[var(--color-error-container)] text-[var(--color-on-error-container)] rounded-xl text-xs font-bold flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-4 h-4" /> {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-6">
        {/* Campaign List */}
        <section className="neo-outset p-5 rounded-3xl bg-surface space-y-3">
          <div className="flex justify-between items-center border-b border-[var(--color-outline-variant)] pb-3">
            <h3 className="text-sm font-bold text-[var(--color-primary)]">
              Active & Paused Campaigns ({campaigns.length})
            </h3>
          </div>

          {loading ? (
            <p className="text-xs font-semibold text-[var(--color-on-surface-variant)] py-6 text-center animate-pulse">
              Loading campaigns...
            </p>
          ) : campaigns.length === 0 ? (
            <p className="text-xs font-semibold text-[var(--color-on-surface-variant)] py-6 text-center">
              No sponsor campaigns yet. Create your first campaign below.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {campaigns.map((c) => {
                const ratio =
                  c.maxClaims && c.maxClaims > 0
                    ? Math.min(100, Math.round((c.claimedCount / c.maxClaims) * 100))
                    : 0;
                const exhausted = c.maxClaims !== null && c.claimedCount >= c.maxClaims;
                return (
                  <div
                    key={c.id}
                    className="p-4 rounded-2xl border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-lowest)] flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-base">{c.iconEmojiOrUrl && !c.iconEmojiOrUrl.startsWith('http') ? c.iconEmojiOrUrl : '🎁'}</span>
                          <span className="font-bold text-sm text-[var(--color-on-surface)] truncate">
                            {c.sponsorName}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              c.isActive
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-gray-200 text-gray-700'
                            }`}
                          >
                            {c.isActive ? 'ACTIVE' : 'PAUSED'}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--color-on-surface-variant)] mt-1 line-clamp-1">
                          {c.bannerMessage}
                        </p>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {c.showInStickyBar && (
                            <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold">
                              Sticky Bar
                            </span>
                          )}
                          {c.showInFeed && (
                            <span className="text-[10px] px-2 py-0.5 rounded bg-amber-50 text-amber-800 font-semibold">
                              Feed (every {c.feedInterval})
                            </span>
                          )}
                          {c.showInReadyToMeet && (
                            <span className="text-[10px] px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold">
                              Ready-to-Meet
                            </span>
                          )}
                        </div>
                      </div>

                      <div
                        className="w-7 h-7 rounded-lg border shrink-0"
                        style={{ backgroundColor: c.bgColor, borderColor: c.accentColor }}
                        title={`BG ${c.bgColor} / Accent ${c.accentColor}`}
                      />
                    </div>

                    {c.couponCode && (
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] font-semibold">
                          <span>
                            Code: <code className="font-mono font-bold">{c.couponCode}</code>
                          </span>
                          <span className={exhausted ? 'text-rose-600 font-bold' : ''}>
                            {c.claimedCount} / {c.maxClaims ?? '∞'} claimed
                            {exhausted ? ' (Cap Reached — Hidden)' : ''}
                          </span>
                        </div>
                        {c.maxClaims !== null && (
                          <div className="w-full h-1.5 bg-[var(--color-surface-variant)] rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all ${exhausted ? 'bg-rose-500' : 'bg-emerald-500'}`}
                              style={{ width: `${ratio}%` }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 pt-1 border-t border-[var(--color-outline-variant)]/50">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(c.id);
                          setForm(toFormState(c));
                        }}
                        className="neo-button px-2.5 py-1.5 text-[11px] font-bold text-[var(--color-primary)] rounded-lg flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(c)}
                        className="neo-button px-2.5 py-1.5 text-[11px] font-bold text-[var(--color-on-surface)] rounded-lg flex items-center gap-1 cursor-pointer"
                      >
                        <Power className="w-3 h-3" /> {c.isActive ? 'Pause' : 'Activate'}
                      </button>
                      {c.couponCode && (
                        <button
                          type="button"
                          onClick={() => void handleResetClaims(c)}
                          className="neo-button px-2.5 py-1.5 text-[11px] font-bold text-amber-700 rounded-lg flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" /> Reset Claims
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(c)}
                        className="neo-button px-2.5 py-1.5 text-[11px] font-bold text-rose-600 rounded-lg flex items-center gap-1 cursor-pointer ml-auto"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Editor + Live Preview Grid */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Form */}
          <form onSubmit={handleSubmit} className="xl:col-span-7 neo-outset p-5 rounded-3xl bg-surface space-y-5">
            <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)] pb-3">
              <h3 className="text-base font-bold text-[var(--color-primary)]">
                {editingId ? 'Edit Sponsor Campaign' : 'Create New Sponsor Campaign'}
              </h3>
              <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                />
                Campaign Active
              </label>
            </div>

            {/* 1. Content & Branding */}
            <div className="space-y-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                1. Content & Branding
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold">Sponsor Name *</label>
                  <input
                    required
                    value={form.sponsorName}
                    onChange={(e) => setForm({ ...form, sponsorName: e.target.value })}
                    placeholder="Chai Tapri Kukas"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Location Subtitle</label>
                  <input
                    value={form.locationSubtitle}
                    onChange={(e) => setForm({ ...form, locationSubtitle: e.target.value })}
                    placeholder="Near Campus • 2 min walk"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[11px] font-bold">Short Marquee / Feed Message *</label>
                  <input
                    required
                    value={form.bannerMessage}
                    onChange={(e) => setForm({ ...form, bannerMessage: e.target.value })}
                    placeholder="20% off first chai for campus matches!"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Popup Title *</label>
                  <input
                    required
                    value={form.popupTitle}
                    onChange={(e) => setForm({ ...form, popupTitle: e.target.value })}
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Popup Subtitle</label>
                  <input
                    value={form.popupSubtitle}
                    onChange={(e) => setForm({ ...form, popupSubtitle: e.target.value })}
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[11px] font-bold">Offer Description *</label>
                  <textarea
                    required
                    rows={2}
                    value={form.offerDescription}
                    onChange={(e) => setForm({ ...form, offerDescription: e.target.value })}
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Emoji or HTTPS Icon URL</label>
                  <input
                    value={form.iconEmojiOrUrl}
                    onChange={(e) => setForm({ ...form, iconEmojiOrUrl: e.target.value })}
                    placeholder="☕"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Priority (higher = first)</label>
                  <input
                    type="number"
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })}
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
              </div>

              {/* Colors + Contrast hint */}
              <div className="grid grid-cols-3 gap-3 pt-1">
                {(
                  [
                    ['bgColor', 'Background'],
                    ['textColor', 'Text'],
                    ['accentColor', 'Accent'],
                  ] as const
                ).map(([field, label]) => (
                  <div key={field}>
                    <label className="text-[11px] font-bold">{label}</label>
                    <div className="flex items-center gap-1.5 mt-1">
                      <input
                        type="color"
                        value={/^#[0-9A-Fa-f]{6}$/.test(form[field]) ? form[field] : '#FFFFFF'}
                        onChange={(e) => setForm({ ...form, [field]: e.target.value.toUpperCase() })}
                        className="w-8 h-8 rounded cursor-pointer border-0 bg-transparent"
                      />
                      <input
                        value={form[field]}
                        onChange={(e) => setForm({ ...form, [field]: e.target.value })}
                        placeholder="#FFFFFF"
                        className="w-full neo-inset p-2 rounded-lg text-[11px] font-mono"
                      />
                    </div>
                  </div>
                ))}
              </div>
              {contrast !== null && (
                <p
                  className={`text-[11px] font-semibold ${
                    lowContrast ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  Contrast ratio (Text vs BG): {contrast.toFixed(2)}:1{' '}
                  {lowContrast ? '— Low readability (< 4.5:1), consider darker text or lighter background.' : '— Good WCAG AA readability.'}
                </p>
              )}
            </div>

            {/* 2. Placement & Frequency */}
            <div className="space-y-2 border-t border-[var(--color-outline-variant)]/60 pt-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                2. Placement & Frequency
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="p-3 rounded-xl border border-[var(--color-outline-variant)] flex items-center gap-2 text-xs font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.showInStickyBar}
                    onChange={(e) => setForm({ ...form, showInStickyBar: e.target.checked })}
                  />
                  Sticky Feed Marquee
                </label>
                <label className="p-3 rounded-xl border border-[var(--color-outline-variant)] flex items-center gap-2 text-xs font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.showInFeed}
                    onChange={(e) => setForm({ ...form, showInFeed: e.target.checked })}
                  />
                  Inline Feed Card
                </label>
                <label className="p-3 rounded-xl border border-[var(--color-outline-variant)] flex items-center gap-2 text-xs font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.showInReadyToMeet}
                    onChange={(e) => setForm({ ...form, showInReadyToMeet: e.target.checked })}
                  />
                  Ready-to-Meet Popup
                </label>
              </div>
              {form.showInFeed && (
                <div className="flex items-center gap-3 pt-1">
                  <label className="text-xs font-bold">Show after every N confessions (1–20):</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={form.feedInterval}
                    onChange={(e) => setForm({ ...form, feedInterval: Number(e.target.value) })}
                    className="w-20 neo-inset p-2 rounded-xl text-xs font-bold text-center"
                  />
                </div>
              )}
            </div>

            {/* 3. Action Buttons */}
            <div className="space-y-3 border-t border-[var(--color-outline-variant)]/60 pt-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                3. Action Buttons (HTTPS Only)
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.showDirections}
                      onChange={(e) => setForm({ ...form, showDirections: e.target.checked })}
                    />
                    Show Get Directions
                  </label>
                  <input
                    value={form.directionsUrl}
                    onChange={(e) => setForm({ ...form, directionsUrl: e.target.value })}
                    placeholder="https://maps.google.com/?q=..."
                    className="w-full neo-inset p-2.5 rounded-xl text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.showWebsite}
                      onChange={(e) => setForm({ ...form, showWebsite: e.target.checked })}
                    />
                    Show Affiliated Website
                  </label>
                  <input
                    value={form.websiteUrl}
                    onChange={(e) => setForm({ ...form, websiteUrl: e.target.value })}
                    placeholder="https://sponsor-site.example.com"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs"
                  />
                </div>
              </div>
            </div>

            {/* 4. Coupon & Claim Cap */}
            <div className="space-y-3 border-t border-[var(--color-outline-variant)]/60 pt-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                4. Coupon & Claim Cap
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold">Coupon Code</label>
                  <input
                    value={form.couponCode}
                    onChange={(e) => setForm({ ...form, couponCode: e.target.value })}
                    placeholder="FINDING20"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs font-mono mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Discount Badge Label</label>
                  <input
                    value={form.discountLabel}
                    onChange={(e) => setForm({ ...form, discountLabel: e.target.value })}
                    placeholder="20% OFF"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold">Max Claims (blank = unlimited)</label>
                  <input
                    type="number"
                    min={0}
                    value={form.maxClaims}
                    onChange={(e) => setForm({ ...form, maxClaims: e.target.value })}
                    placeholder="30"
                    className="w-full neo-inset p-2.5 rounded-xl text-xs mt-1"
                  />
                </div>
              </div>
              <p className="text-[11px] text-[var(--color-on-surface-variant)]">
                Once <code>claimedCount</code> reaches <code>maxClaims</code>, the coupon code hides automatically while the sponsor placement continues running.
              </p>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-[var(--color-primary)] text-[var(--color-on-primary)] text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Create Campaign'}
              </button>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="neo-button px-4 py-2.5 rounded-xl text-xs font-bold text-[var(--color-on-surface-variant)] cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>
          </form>

          {/* Live Preview Pane */}
          <aside className="xl:col-span-5 neo-outset p-5 rounded-3xl bg-surface space-y-5 h-fit">
            <div className="flex items-center gap-2 border-b border-[var(--color-outline-variant)] pb-3">
              <Eye className="w-4 h-4 text-[var(--color-primary)]" />
              <h3 className="text-sm font-bold text-[var(--color-primary)]">
                Live Student Preview (3 Placements)
              </h3>
            </div>

            {/* Preview 1: Sticky Pill */}
            <div className="space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                1. Sticky Marquee Pill {form.showInStickyBar ? '' : '(Hidden)'}
              </p>
              <div
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-bold border shadow-xs ${
                  form.showInStickyBar ? '' : 'opacity-40'
                }`}
                style={{
                  backgroundColor: form.bgColor,
                  color: form.textColor,
                  borderColor: form.accentColor,
                }}
              >
                <span>{form.iconEmojiOrUrl && !form.iconEmojiOrUrl.startsWith('http') ? form.iconEmojiOrUrl : '🎁'}</span>
                <span>{form.sponsorName || 'Sponsor Name'}</span>
                {form.discountLabel && (
                  <span
                    className="px-1.5 py-0.5 rounded-full text-[10px] text-white"
                    style={{ backgroundColor: form.accentColor }}
                  >
                    {form.discountLabel}
                  </span>
                )}
              </div>
            </div>

            {/* Preview 2: Inline Feed Card */}
            <div className="space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                2. Inline Feed Card (every {form.feedInterval} posts){form.showInFeed ? '' : ' — Hidden'}
              </p>
              <div
                className={`p-4 rounded-2xl border-l-4 shadow-xs ${form.showInFeed ? '' : 'opacity-40'}`}
                style={{
                  backgroundColor: form.bgColor,
                  color: form.textColor,
                  borderLeftColor: form.accentColor,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-lg">
                      {form.iconEmojiOrUrl && !form.iconEmojiOrUrl.startsWith('http') ? form.iconEmojiOrUrl : '🎁'}
                    </span>
                    <div>
                      <p className="text-xs font-bold">{form.sponsorName || 'Sponsor Name'}</p>
                      <p className="text-[10px] opacity-75">{form.locationSubtitle || 'Near Campus'}</p>
                    </div>
                  </div>
                  <span
                    className="text-[10px] font-bold px-2 py-0.5 rounded-full text-white"
                    style={{ backgroundColor: form.accentColor }}
                  >
                    {form.discountLabel || 'Campus Perk'}
                  </span>
                </div>
                <p className="text-xs mt-2 font-medium">{form.bannerMessage || 'Short sponsor message...'}</p>
              </div>
            </div>

            {/* Preview 3: Ready-to-Meet Bottom Sheet */}
            <div className="space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-on-surface-variant)]">
                3. Ready-to-Meet Bottom Sheet {form.showInReadyToMeet ? '' : '(Hidden)'}
              </p>
              <div
                className={`p-5 rounded-3xl border shadow-sm space-y-3 ${
                  form.showInReadyToMeet ? '' : 'opacity-40'
                }`}
                style={{
                  backgroundColor: form.bgColor,
                  color: form.textColor,
                  borderColor: form.accentColor,
                }}
              >
                <div>
                  <h4 className="text-sm font-extrabold">{form.popupTitle || 'Popup Title'}</h4>
                  {form.popupSubtitle && <p className="text-[11px] opacity-80">{form.popupSubtitle}</p>}
                </div>

                <div className="p-3 rounded-2xl bg-black/5 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">{form.sponsorName || 'Sponsor Name'}</span>
                    {form.discountLabel && (
                      <span
                        className="text-[10px] font-bold px-2 py-0.5 rounded-full text-white"
                        style={{ backgroundColor: form.accentColor }}
                      >
                        {form.discountLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-xs opacity-90">{form.offerDescription || 'Offer description'}</p>
                </div>

                {previewHasCoupon && (
                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-dashed" style={{ borderColor: form.accentColor }}>
                    <span className="text-xs font-mono font-bold flex items-center gap-1.5">
                      <Ticket className="w-3.5 h-3.5" /> {form.couponCode}
                    </span>
                    <span
                      className="text-[10px] font-bold px-2.5 py-1 rounded-lg text-white"
                      style={{ backgroundColor: form.accentColor }}
                    >
                      Claim & Copy
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {form.showDirections && form.directionsUrl.trim() && (
                    <span
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-bold text-white"
                      style={{ backgroundColor: form.accentColor }}
                    >
                      <MapPin className="w-3 h-3" /> Get Directions
                    </span>
                  )}
                  {form.showWebsite && form.websiteUrl.trim() && (
                    <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-bold border border-current/25">
                      <Globe className="w-3 h-3" /> Visit Website
                    </span>
                  )}
                  <span className="inline-flex items-center px-3 py-1.5 rounded-xl text-[11px] font-semibold opacity-70 ml-auto">
                    Maybe Later
                  </span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
