import React, { useState, useEffect, useRef } from 'react';
import { BlogCategoryRecord, BlogCategorySelection, SiteSettings, ViewMode } from '../types';
import { 
  Compass, 
  MapPin, 
  Database,
  BookOpen, 
  Map as MapIcon, 
  Plus, 
  Navigation,
  Loader2,
  Lock,
  LogOut,
  ShieldCheck,
  Menu,
  X,
  Wifi,
  WifiOff,
  RefreshCw,
  KeyRound,
  Clock,
  HelpCircle,
  Route,
  Monitor,
  Moon,
  Sun,
  FolderOpen,
  FolderKanban,
  Image as ImageIcon
} from 'lucide-react';
import { formatCategoryDateSlash } from '../utils/htmlSanitizer';
import { getCurrentGpsPosition, reverseGeocode } from '../utils/geo';
import { useLanguage } from '../context/LanguageContext';
import { LanguageSelector } from './LanguageSelector';
import { useAuth } from '../context/AuthContext';
import { useTheme, ThemeMode } from '../context/ThemeContext';
import { getInitialDisplayVersion, syncDeployedVersion } from '../services/appVersionService';
import {
  clampAutoDiaryInterval,
  formatScheduledClock,
  normalizeScheduledTime,
} from '../services/autoDiaryScheduler';

interface NavbarProps {
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  onOpenNewDiary: () => void;
  onExportData: () => void;
  onOpenDistanceAnalytics?: () => void;
  onOpenHelp: () => void;
  totalDiariesCount: number;
  totalKmlCount?: number;
  serverDiariesCount: number | null;
  isServerOnline: boolean;
  isQuotaExceeded?: boolean;
  isCheckingServer?: boolean;
  onRefreshServerStatus?: () => void;
  onQuickLocate?: (lat: number, lng: number, address: string, region: string) => void;
  onTriggerAutoDiaryNow?: () => Promise<void> | void;
  isAutoDiaryRunning?: boolean;
  isAutoWakeLockActive?: boolean;
  isBackgroundKeepAliveActive?: boolean;
  isKeepAliveBlockedByAutoplay?: boolean;
  onUnlockKeepAlive?: () => void;
  categories?: BlogCategoryRecord[];
  selectedCategory?: BlogCategoryRecord | null;
  categorySelection?: BlogCategorySelection;
  onOpenCategoryModal?: () => void;
  siteSettings?: SiteSettings;
  onOpenSiteSettings?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  viewMode,
  onViewModeChange,
  onOpenNewDiary,
  onExportData,
  onOpenDistanceAnalytics,
  onOpenHelp,
  totalDiariesCount,
  totalKmlCount = 0,
  serverDiariesCount,
  isServerOnline,
  isQuotaExceeded = false,
  isCheckingServer = false,
  onRefreshServerStatus,
  onQuickLocate,
  onTriggerAutoDiaryNow,
  isAutoDiaryRunning = false,
  isAutoWakeLockActive = false,
  isBackgroundKeepAliveActive = false,
  isKeepAliveBlockedByAutoplay = false,
  onUnlockKeepAlive,
  categories = [],
  selectedCategory = null,
  categorySelection,
  onOpenCategoryModal,
  siteSettings,
  onOpenSiteSettings,
}) => {
  const { t } = useLanguage();
  const { themeMode, systemTheme, setThemeMode } = useTheme();
  const {
    isAdmin,
    isLocalEditUnlocked,
    canEditLocal,
    lockLocalEdit,
    currentUser,
    autoDiarySettings,
    updateAutoDiarySettings,
    openLoginModal,
    logout,
  } = useAuth();
  const [gpsLoading, setGpsLoading] = useState(false);
  const [currentGpsInfo, setCurrentGpsInfo] = useState<{ region: string; address: string } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [appVersion, setAppVersion] = useState<string>(() => getInitialDisplayVersion());
  const [intervalDraft, setIntervalDraft] = useState<string>(() =>
    String(autoDiarySettings.intervalMinutes || 60)
  );
  const [timeDraft, setTimeDraft] = useState<string>(
    () => autoDiarySettings.scheduledTime || '18:00'
  );
  const [autoSavedNotice, setAutoSavedNotice] = useState(false);
  const isEditingIntervalRef = useRef(false);
  const autoSavedTimerRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isOffline = !isServerOnline;
  const isStatusAlert = isOffline || isQuotaExceeded;

  const flashAutoSaved = () => {
    setAutoSavedNotice(true);
    if (autoSavedTimerRef.current !== null) {
      window.clearTimeout(autoSavedTimerRef.current);
    }
    autoSavedTimerRef.current = window.setTimeout(() => {
      setAutoSavedNotice(false);
      autoSavedTimerRef.current = null;
    }, 2000);
  };

  useEffect(() => {
    if (!isMenuOpen || !autoDiarySettings.enabled) {
      isEditingIntervalRef.current = false;
    }
    if (!isEditingIntervalRef.current) {
      setIntervalDraft(String(autoDiarySettings.intervalMinutes || 60));
    }
  }, [autoDiarySettings.intervalMinutes, autoDiarySettings.enabled, isMenuOpen]);

  useEffect(() => {
    setTimeDraft(autoDiarySettings.scheduledTime || '18:00');
  }, [autoDiarySettings.scheduledTime, autoDiarySettings.enabled]);

  useEffect(() => {
    return () => {
      if (autoSavedTimerRef.current !== null) {
        window.clearTimeout(autoSavedTimerRef.current);
      }
    };
  }, []);

  const handleIntervalInputChange = (raw: string) => {
    if (!autoDiarySettings.enabled) return;
    const digitsOnly = raw.replace(/[^0-9]/g, '');
    setIntervalDraft(digitsOnly);
    const num = Number(digitsOnly);
    if (digitsOnly !== '' && Number.isFinite(num) && num >= 1) {
      updateAutoDiarySettings({ intervalMinutes: clampAutoDiaryInterval(num) });
    }
  };

  const commitIntervalDraft = (explicitMinutes?: number) => {
    if (!autoDiarySettings.enabled) return;
    isEditingIntervalRef.current = false;
    const rawNum = explicitMinutes !== undefined ? explicitMinutes : Number(intervalDraft);
    const clamped =
      Number.isFinite(rawNum) && rawNum >= 1
        ? clampAutoDiaryInterval(rawNum)
        : autoDiarySettings.intervalMinutes || 60;
    setIntervalDraft(String(clamped));
    updateAutoDiarySettings({ intervalMinutes: clamped });
    flashAutoSaved();
  };

  const handleTimeInputChange = (raw: string) => {
    if (!autoDiarySettings.enabled) return;
    setTimeDraft(raw);
    if (/^\d{1,2}:\d{1,2}$/.test(raw.trim())) {
      updateAutoDiarySettings({ scheduledTime: normalizeScheduledTime(raw) });
      flashAutoSaved();
    }
  };

  const commitTimeDraft = (explicitTime?: string) => {
    if (!autoDiarySettings.enabled) return;
    const rawTime = explicitTime !== undefined ? explicitTime : timeDraft;
    const normalized = /^\d{1,2}:\d{1,2}$/.test(rawTime.trim())
      ? normalizeScheduledTime(rawTime)
      : autoDiarySettings.scheduledTime || '18:00';
    setTimeDraft(normalized);
    updateAutoDiarySettings({ scheduledTime: normalized });
    flashAutoSaved();
  };

  useEffect(() => {
    let active = true;
    syncDeployedVersion().then((resolved) => {
      if (active && resolved) {
        setAppVersion(resolved);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Close hamburger menu when clicking outside or pressing Escape
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMenuOpen(false);
      }
    };

    if (isMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMenuOpen]);

  const handleFetchCurrentGps = async () => {
    setGpsLoading(true);
    setGpsError(null);
    try {
      const pos = await getCurrentGpsPosition();
      const info = await reverseGeocode(pos.lat, pos.lng);
      setCurrentGpsInfo({
        region: info.region,
        address: info.address,
      });
      if (onQuickLocate) {
        onQuickLocate(pos.lat, pos.lng, info.address, info.region);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('menuGpsUnavailable');
      setGpsError(msg);
      setTimeout(() => setGpsError(null), 4000);
    } finally {
      setGpsLoading(false);
    }
  };

  return (
    <>
      {isMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/45 backdrop-blur-md transition-opacity"
          onClick={() => setIsMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      <header className="fixed top-0 left-0 right-0 z-50 bg-stone-900/95 text-stone-100 backdrop-blur-md border-b border-stone-800 shadow-md">
      <div className="max-w-7xl mx-auto px-2 sm:px-3 lg:px-4">
        {/* Top Bar: Logo, Language, Actions */}
        <div className="flex items-center justify-between h-12 sm:h-14 gap-1.5">
          {/* Logo & Blog Identity */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl overflow-hidden shadow-lg shrink-0 border flex items-center justify-center relative transition-all ${
              isOffline ? 'border-rose-500 ring-2 ring-rose-500/60 shadow-rose-950/50' : 'border-amber-500/30 shadow-amber-900/30'
            }`}>
              <img 
                src={siteSettings?.logoDataUrl || '/icon.png'} 
                alt="App Icon" 
                className="w-full h-full object-cover" 
              />
              {isOffline && (
                <span className="absolute bottom-0 inset-x-0 bg-rose-600 text-[8px] font-black text-center text-white py-0.2 tracking-wider">
                  OFF
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base sm:text-xl font-bold tracking-tight text-white flex items-center gap-1.5 truncate">
                  {siteSettings?.blogTitle?.trim() || t('appTitle')}
                </h1>
              </div>
              <p className="text-xs text-stone-400 hidden sm:block truncate">
                {siteSettings?.blogDescription?.trim() || t('appSubtitle')}
              </p>
            </div>
          </div>

          {/* Online Icon + Server Diary Count & Language Selector */}
          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <button
              id="btn-server-status-count"
              type="button"
              onClick={onRefreshServerStatus}
              className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                !isStatusAlert
                  ? 'bg-emerald-950/60 hover:bg-emerald-900/70 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-950/70 hover:bg-rose-900/70 border-rose-500/50 text-rose-300'
              }`}
              title={
                !isServerOnline
                  ? t('navTooltipOffline', { count: serverDiariesCount !== null ? serverDiariesCount : '-' })
                  : isQuotaExceeded
                    ? t('navTooltipQuotaExceeded', { count: serverDiariesCount !== null ? serverDiariesCount : '-' })
                    : t('navTooltipOnline', { count: serverDiariesCount !== null ? serverDiariesCount : '-' })
              }
            >
              {isCheckingServer ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-300 shrink-0" />
              ) : !isServerOnline ? (
                <WifiOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : isQuotaExceeded ? (
                <span className="relative flex items-center justify-center shrink-0">
                  <Wifi className="w-3.5 h-3.5 text-rose-400" />
                  <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-rose-400" />
                </span>
              ) : (
                <span className="relative flex items-center justify-center shrink-0">
                  <Wifi className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                </span>
              )}
              <span className="hidden md:inline text-[11px] font-bold">
                {!isServerOnline
                  ? t('navStatusOffline')
                  : isQuotaExceeded
                    ? t('navStatusQuotaExceeded')
                    : t('navStatusOnline')}
              </span>
              <span className="text-stone-500 hidden md:inline">·</span>
              <span
                className={`text-[11px] font-bold font-mono px-1.5 py-0.2 rounded-md ${
                  !isStatusAlert
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/30'
                    : 'bg-rose-500/20 text-rose-200 border border-rose-500/30'
                }`}
              >
                {serverDiariesCount !== null ? serverDiariesCount : '-'}
              </span>
            </button>

            <LanguageSelector />
          </div>

          {/* Action Buttons: New Diary & Hamburger Menu */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* New Diary Write Button (only shown when app usage mode or blog admin is logged in) */}
            {(canEditLocal || isAdmin) && (
              <button
                id="btn-new-diary-modal"
                data-skip-keepalive-unlock="true"
                type="button"
                onClick={onOpenNewDiary}
                className={`flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold shadow-md active:scale-95 transition-all duration-150 cursor-pointer ${
                  isStatusAlert
                    ? 'bg-rose-700 hover:bg-rose-600 text-white shadow-rose-950/50 ring-1 ring-rose-500/80'
                    : 'bg-amber-600 hover:bg-amber-500 text-white shadow-amber-900/40'
                }`}
                title={
                  isOffline
                    ? t('navWriteTooltipOffline')
                    : isQuotaExceeded
                      ? t('navWriteTooltipQuota')
                      : t('navWriteTooltipOnline')
                }
              >
                {isOffline ? (
                  <WifiOff className="w-4 h-4 text-rose-200" />
                ) : (
                  <Plus className={`w-4 h-4 ${isQuotaExceeded ? 'text-rose-200' : 'text-white'}`} />
                )}
                <span className="hidden sm:inline">
                  {t('writeDiary')}
                </span>
                {isOffline && (
                  <span className="sm:hidden px-1 rounded text-[9px] font-bold bg-white text-rose-700">
                    OFF
                  </span>
                )}
              </button>
            )}

            {/* Hamburger Menu Area */}
            <div className="relative" ref={menuRef}>
              <button
                id="btn-hamburger-menu"
                type="button"
                onClick={() => setIsMenuOpen((prev) => !prev)}
                className={`relative p-2 rounded-xl border transition-all duration-150 flex items-center justify-center cursor-pointer ${
                  isMenuOpen
                    ? 'bg-stone-700/90 border-stone-500 text-stone-100 shadow-inner'
                    : 'bg-stone-800 hover:bg-stone-700 text-stone-300 hover:text-white border-stone-700'
                }`}
                title={t('navMenuTitle')}
                aria-expanded={isMenuOpen}
                aria-label={t('navMenuOpenAria')}
              >
                {isMenuOpen ? (
                  <X className="w-5 h-5 text-stone-200" />
                ) : (
                  <Menu className="w-5 h-5" />
                )}
                {/* Admin / Local edit indicator dot on hamburger icon */}
                {(isAdmin || isLocalEditUnlocked) && (
                  <span 
                    className={`absolute top-1 right-1 w-2 h-2 rounded-full ring-2 ring-stone-900 ${
                      isAdmin ? 'bg-emerald-400' : 'bg-amber-400'
                    }`}
                    title={isAdmin ? t('navMenuIndicatorAdmin') : t('navMenuIndicatorLocal')}
                  />
                )}
              </button>

              {/* Hamburger Dropdown Menu Modal */}
              {isMenuOpen && (
                <div className="absolute right-0 top-full mt-2 w-[calc(100vw-2rem)] max-w-[284px] sm:w-[288px] max-h-[calc(100dvh-4.5rem)] overflow-y-auto overscroll-contain rounded-2xl bg-stone-900/98 border border-stone-700/90 shadow-2xl backdrop-blur-xl p-2 z-50 text-stone-200">
                  {/* Menu Title Header */}
                  <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-stone-800">
                    <span className="text-xs font-bold text-stone-400 uppercase tracking-wider flex items-center gap-1.5">
                      <Compass className="w-3.5 h-3.5 text-stone-300" />
                      {t('menuTitle')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsMenuOpen(false)}
                      className="p-1 rounded-lg text-stone-400 hover:text-stone-200 hover:bg-stone-800 transition"
                      aria-label={t('navMenuCloseAria')}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* 0. 블로그 분류 선택 / 등록 (관리자 모드 로그온 위) */}
                  {onOpenCategoryModal && (
                    <div className="p-2 rounded-xl bg-stone-800/90 border border-stone-700/80 mb-1.5 shadow-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5 min-w-0 truncate">
                          <FolderKanban className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="truncate">블로그 분류</span>
                        </span>
                        <span className="text-[10px] font-mono text-stone-400 shrink-0">
                          {categories.length}개
                        </span>
                      </div>
                      <button
                        id="btn-menu-blog-category"
                        type="button"
                        onClick={() => {
                          setIsMenuOpen(false);
                          onOpenCategoryModal();
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-stone-900/75 hover:bg-stone-700/80 border border-stone-700/70 text-left transition cursor-pointer"
                      >
                        <div className="min-w-0 flex-1">
                          {(() => {
                            const activeIds =
                              Array.isArray(categorySelection?.selectedCategoryIds) &&
                              categorySelection.selectedCategoryIds.length > 0
                                ? categorySelection.selectedCategoryIds
                                : selectedCategory
                                  ? [selectedCategory.id]
                                  : [];
                            const activeCats = categories.filter((c) => activeIds.includes(c.id));
                            if (activeCats.length > 1) {
                              return (
                                <>
                                  <div className="text-[10px] font-bold text-amber-400 truncate">
                                    {activeCats.length}개 분류 선택됨
                                  </div>
                                  <div className="text-[11px] font-bold text-white truncate">
                                    {activeCats[0].title} 외 {activeCats.length - 1}개
                                  </div>
                                </>
                              );
                            }
                            const single = activeCats[0] || selectedCategory;
                            if (single) {
                              return (
                                <>
                                  <div className="text-[10px] font-mono font-bold text-amber-400 truncate">
                                    {formatCategoryDateSlash(single.tripDate)}
                                  </div>
                                  <div className="text-[11px] font-bold text-white truncate">
                                    {single.title}
                                  </div>
                                </>
                              );
                            }
                            if (
                              categorySelection?.filterMode === 'period' &&
                              (categorySelection.periodStart || categorySelection.periodEnd)
                            ) {
                              return (
                                <div className="text-[11px] font-bold text-sky-300 truncate">
                                  기간: {formatCategoryDateSlash(categorySelection.periodStart) || '전체'} ~{' '}
                                  {formatCategoryDateSlash(categorySelection.periodEnd) || '전체'}
                                </div>
                              );
                            }
                            return (
                              <div className="text-[11px] font-semibold text-stone-300 truncate">
                                선택 없음 (전체 보기)
                              </div>
                            );
                          })()}
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-amber-600/90 text-white text-[10px] font-bold shrink-0">
                          {canEditLocal || isAdmin ? '선택·등록' : '선택'}
                        </span>
                      </button>
                    </div>
                  )}

                  {onOpenSiteSettings && (canEditLocal || isAdmin) && (
                    <div className="p-2 rounded-xl bg-stone-800/90 border border-stone-700/80 mb-1.5 shadow-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5 min-w-0 truncate">
                          <ImageIcon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="truncate">화면 로고 변경</span>
                        </span>
                      </div>
                      <button
                        id="btn-menu-site-settings"
                        type="button"
                        onClick={() => {
                          setIsMenuOpen(false);
                          onOpenSiteSettings();
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-stone-900/75 hover:bg-stone-700/80 border border-stone-700/70 text-left transition cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <img
                            src={siteSettings?.logoDataUrl || '/icon.png'}
                            alt=""
                            className="w-7 h-7 rounded-lg object-cover border border-stone-600 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-bold text-white truncate">
                              {siteSettings?.blogTitle?.trim() || t('appTitle')}
                            </div>
                            <div className="text-[10px] text-stone-400 truncate">
                              이 기기 전용 · PNG 로고 · 제목 · 설명
                            </div>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-md bg-amber-600/90 text-white text-[10px] font-bold shrink-0">
                          변경
                        </span>
                      </button>
                    </div>
                  )}

                  {/* 1. 관리자 모드 로그온 (블로그 관리자 로그인 / 앱 사용 패스워드 구분) */}
                  <div className="p-2 rounded-xl bg-stone-800/90 border border-stone-700/80 mb-1.5 shadow-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-bold text-white flex items-center gap-1.5 min-w-0 truncate">
                        <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="truncate">{t('menuAdminModeTitle')}</span>
                      </span>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold shrink-0 ${
                        isAdmin
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : canEditLocal
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-stone-700/60 text-stone-400'
                      }`}>
                        {isAdmin ? t('menuRoleAdmin') : canEditLocal ? t('menuRoleLocalEdit') : t('menuRoleReadOnly')}
                      </span>
                    </div>

                    {/* Local & Server Diary Count */}
                    <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-stone-900/50 border border-stone-700/50 text-[11px] gap-1.5">
                      <span className="text-stone-400 truncate">{t('menuDiaryCountLabel')}</span>
                      <div className="flex items-center gap-1.5 font-mono font-bold shrink-0">
                        <span className="text-amber-400">{t('menuLocalCount', { count: totalDiariesCount })}</span>
                        <span className="text-stone-600">/</span>
                        <span className={isServerOnline ? 'text-emerald-400' : 'text-rose-400'}>
                          {t('menuServerCount', { count: serverDiariesCount !== null ? serverDiariesCount : '-' })}
                        </span>
                      </div>
                    </div>

                    {/* 1-A. 앱 사용 패스워드 (로컬 추가/수정/삭제 + 자동 위치 일기) */}
                    <div className="p-2 rounded-lg bg-stone-900/60 border border-stone-700/60 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <KeyRound className={`w-3.5 h-3.5 shrink-0 ${canEditLocal ? 'text-amber-400' : 'text-stone-400'}`} />
                          <span className="text-[11px] font-bold text-stone-200 truncate">{t('menuPasscodeTitle')}</span>
                        </div>
                        <span className={`text-[10px] font-semibold shrink-0 ${canEditLocal ? 'text-amber-300' : 'text-stone-500'}`}>
                          {isLocalEditUnlocked ? t('menuPasscodeUnlocked') : t('menuPasscodeLockedHint')}
                        </span>
                      </div>

                      {isLocalEditUnlocked ? (
                        <button
                          id="btn-menu-lock-local"
                          type="button"
                          onClick={async () => {
                            await lockLocalEdit();
                            setIsMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-stone-700/70 hover:bg-rose-950/60 hover:text-rose-300 text-stone-300 text-[11px] font-semibold border border-stone-600/80 transition cursor-pointer"
                        >
                          <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="truncate">{isAdmin ? t('menuLockLocalWithLogout') : t('menuLockLocal')}</span>
                        </button>
                      ) : (
                        <button
                          id="btn-menu-local-passcode"
                          type="button"
                          onClick={() => {
                            setIsMenuOpen(false);
                            openLoginModal(undefined, 'local');
                          }}
                          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold shadow-sm shadow-amber-900/30 transition cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5 shrink-0" />
                          <span>{t('menuEnterPasscode')}</span>
                        </button>
                      )}
                    </div>

                    {/* 1-B. 블로그 관리자 로그인 (앱 사용 패스워드 해제 시에만 표시) */}
                    {isLocalEditUnlocked && (
                      <div className="p-2 rounded-lg bg-stone-900/60 border border-stone-700/60 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <ShieldCheck
                              className={`w-3.5 h-3.5 shrink-0 ${
                                currentUser ? 'text-emerald-400' : 'text-stone-400'
                              }`}
                            />
                            <span className="text-[11px] font-bold text-stone-200 truncate">{t('menuBlogAdminTitle')}</span>
                          </div>
                          <span
                            className={`text-[10px] font-semibold shrink-0 ${
                              currentUser ? 'text-emerald-400' : 'text-stone-500'
                            }`}
                          >
                            {currentUser ? t('menuGoogleVerified') : t('menuServerSyncHint')}
                          </span>
                        </div>

                        {currentUser ? (
                          <button
                            id="btn-menu-logout"
                            type="button"
                            onClick={() => {
                              logout();
                              setIsMenuOpen(false);
                            }}
                            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-stone-700/70 hover:bg-rose-950/60 hover:text-rose-300 text-stone-300 text-[11px] font-semibold border border-stone-600/80 transition cursor-pointer"
                          >
                            <LogOut className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            <span className="truncate">{t('menuAdminLogout')}</span>
                          </button>
                        ) : (
                          <button
                            id="btn-menu-login"
                            type="button"
                            onClick={() => {
                              setIsMenuOpen(false);
                              openLoginModal(undefined, 'admin');
                            }}
                            className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-stone-700 hover:bg-stone-600 text-white text-[11px] font-bold border border-stone-600 transition cursor-pointer"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span className="truncate">{t('menuAdminLoginGoogle')}</span>
                          </button>
                        )}
                      </div>
                    )}
                    {/* 1-C. 자동 위치·일기 작성 (블로그 관리자 로그인 아래에 배치) */}
                    {isLocalEditUnlocked && (
                      <div className="p-2 rounded-lg bg-stone-900/60 border border-stone-700/60 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold text-stone-200 flex items-center gap-1 min-w-0 truncate">
                            <Clock className="w-3 h-3 text-emerald-400 shrink-0" />
                            <span className="truncate">{t('menuAutoDiaryTitle')}</span>
                            {autoSavedNotice && (
                              <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[9px] font-bold shrink-0">
                                ✓ {t('menuAutoSavedBadge')}
                              </span>
                            )}
                          </span>
                          <button
                            id="btn-menu-toggle-auto-diary"
                            type="button"
                            onClick={() => {
                              const nextEnabled = !autoDiarySettings.enabled;
                              if (
                                nextEnabled &&
                                typeof Notification !== 'undefined' &&
                                Notification.permission === 'default'
                              ) {
                                Notification.requestPermission?.().catch(() => {});
                              }
                              updateAutoDiarySettings({ enabled: nextEnabled });
                            }}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition cursor-pointer shrink-0 ${
                              autoDiarySettings.enabled
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                : 'bg-stone-700/70 text-stone-400 border-stone-600'
                            }`}
                          >
                            {autoDiarySettings.enabled ? 'ON' : 'OFF'}
                          </button>
                        </div>

                        {/* Schedule Mode & Options (펼침: ON 상태일 때만 표시) */}
                        {autoDiarySettings.enabled && (
                          <div className="space-y-1.5 pt-1 border-t border-stone-700/60">
                            <div className="grid grid-cols-2 gap-1 p-0.5 rounded border transition bg-stone-900/90 border-stone-700/70">
                              <button
                                type="button"
                                onClick={() => {
                                  updateAutoDiarySettings({ scheduleMode: 'interval' });
                                  flashAutoSaved();
                                }}
                                className={`py-0.5 px-1.5 rounded text-[10px] font-bold transition cursor-pointer ${
                                  autoDiarySettings.scheduleMode !== 'time'
                                    ? 'bg-stone-600 text-white shadow-xs'
                                    : 'text-stone-400 hover:text-stone-200'
                                }`}
                              >
                                {t('menuAutoModeInterval')}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  updateAutoDiarySettings({ scheduleMode: 'time' });
                                  flashAutoSaved();
                                }}
                                className={`py-0.5 px-1.5 rounded text-[10px] font-bold transition cursor-pointer ${
                                  autoDiarySettings.scheduleMode === 'time'
                                    ? 'bg-stone-600 text-white shadow-xs'
                                    : 'text-stone-400 hover:text-stone-200'
                                }`}
                              >
                                {t('menuAutoModeTime')}
                              </button>
                            </div>

                            {autoDiarySettings.scheduleMode === 'time' ? (
                              <>
                                <div className="flex items-center justify-between gap-1 text-[10px] text-stone-300">
                                  <div className="flex items-center gap-1 min-w-0">
                                    <span className="shrink-0 text-stone-400">
                                      {t('menuAutoTimeLabel')}
                                    </span>
                                    <input
                                      id="input-menu-auto-diary-time"
                                      type="time"
                                      value={timeDraft}
                                      onChange={(e) => handleTimeInputChange(e.target.value)}
                                      onBlur={() => commitTimeDraft()}
                                      className="px-1.5 py-0.5 rounded bg-stone-900 border border-stone-600 text-stone-100 !text-xs font-bold focus:outline-none focus:border-stone-400"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => commitTimeDraft()}
                                      className="px-1.5 py-0.5 rounded bg-stone-700 hover:bg-emerald-600 text-stone-100 text-[10px] font-bold transition cursor-pointer shrink-0"
                                    >
                                      {t('menuAutoSaveBtn')}
                                    </button>
                                  </div>
                                  {onTriggerAutoDiaryNow && (
                                    <button
                                      id="btn-menu-run-auto-diary-now"
                                      type="button"
                                      disabled={isAutoDiaryRunning}
                                      onClick={() => onTriggerAutoDiaryNow()}
                                      className="px-2 py-0.5 rounded text-[10px] font-bold transition shrink-0 bg-stone-600 hover:bg-stone-500 text-white disabled:opacity-50 cursor-pointer"
                                    >
                                      {isAutoDiaryRunning ? t('menuAutoChecking') : t('menuAutoRunNow')}
                                    </button>
                                  )}
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  {['09:00', '12:00', '18:00', '21:00'].map((tm) => (
                                    <button
                                      key={tm}
                                      type="button"
                                      onClick={() => commitTimeDraft(tm)}
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                                        autoDiarySettings.scheduledTime === tm
                                          ? 'bg-stone-600 text-white border-stone-500'
                                          : 'bg-stone-900/80 text-stone-400 border-stone-700 hover:text-stone-200 hover:bg-stone-700/70'
                                      }`}
                                    >
                                      {tm}
                                    </button>
                                  ))}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="flex items-center justify-between gap-1 text-[10px] text-stone-300">
                                  <div className="flex items-center gap-1 min-w-0">
                                    <span className="shrink-0 text-stone-400">
                                      {t('menuAutoIntervalLabel')}
                                    </span>
                                    <input
                                      id="input-menu-auto-diary-interval"
                                      type="text"
                                      inputMode="numeric"
                                      pattern="[0-9]*"
                                      value={intervalDraft}
                                      onFocus={() => {
                                        isEditingIntervalRef.current = true;
                                      }}
                                      onChange={(e) => handleIntervalInputChange(e.target.value)}
                                      onBlur={() => commitIntervalDraft()}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          commitIntervalDraft();
                                          (e.target as HTMLInputElement).blur();
                                        }
                                      }}
                                      className="w-[54px] px-1.5 py-0.5 rounded bg-stone-900 border border-stone-600 text-stone-100 text-center !text-xs font-bold focus:outline-none focus:border-stone-400"
                                    />
                                    <span className="shrink-0 text-stone-300">
                                      {t('menuAutoUnitMin')}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => commitIntervalDraft()}
                                      className="px-1.5 py-0.5 rounded bg-stone-700 hover:bg-emerald-600 text-stone-100 text-[10px] font-bold transition cursor-pointer shrink-0"
                                    >
                                      {t('menuAutoSaveBtn')}
                                    </button>
                                  </div>
                                  {onTriggerAutoDiaryNow && (
                                    <button
                                      id="btn-menu-run-auto-diary-now"
                                      type="button"
                                      disabled={isAutoDiaryRunning}
                                      onClick={() => onTriggerAutoDiaryNow()}
                                      className="px-2 py-0.5 rounded text-[10px] font-bold transition shrink-0 bg-stone-600 hover:bg-stone-500 text-white disabled:opacity-50 cursor-pointer"
                                    >
                                      {isAutoDiaryRunning ? t('menuAutoChecking') : t('menuAutoRunNow')}
                                    </button>
                                  )}
                                </div>

                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {[5, 10, 15, 30, 60].map((mins) => (
                                    <button
                                      key={mins}
                                      type="button"
                                      onClick={() => commitIntervalDraft(mins)}
                                      className={`px-2 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                                        autoDiarySettings.intervalMinutes === mins
                                          ? 'bg-stone-600 text-white border-stone-500'
                                          : 'bg-stone-900/80 text-stone-400 border-stone-700 hover:text-stone-200 hover:bg-stone-700/70'
                                      }`}
                                    >
                                      {mins}
                                    </button>
                                  ))}
                                </div>
                              </>
                            )}

                            {/* Background Keep-Alive Toggle */}
                            <div className="flex items-center justify-between gap-2 pt-1 mt-0.5 border-t border-stone-700/60">
                              <span className="text-[10px] font-semibold truncate text-stone-300">
                                {t('menuAutoKeepAliveLabel')}
                              </span>
                              <button
                                id="btn-menu-toggle-bg-keepalive"
                                type="button"
                                onClick={() => {
                                  const nextKeepAlive = autoDiarySettings.backgroundKeepAlive === false;
                                  updateAutoDiarySettings({ backgroundKeepAlive: nextKeepAlive });
                                  if (nextKeepAlive) {
                                    onUnlockKeepAlive?.();
                                  }
                                  flashAutoSaved();
                                }}
                                className={`px-2 py-0.5 rounded-full text-[9.5px] font-bold border transition shrink-0 cursor-pointer ${
                                  autoDiarySettings.backgroundKeepAlive !== false
                                    ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                                    : 'bg-stone-700/70 text-stone-400 border-stone-600'
                                }`}
                              >
                                {autoDiarySettings.backgroundKeepAlive !== false ? 'ON' : 'OFF'}
                              </button>
                            </div>

                            <div className="text-[9px] text-stone-400 space-y-0.5 pt-0.5">
                              <div className="flex items-center justify-between gap-1">
                                {autoDiarySettings.nextAutoDiaryAt ? (
                                  <span className="text-emerald-400/90 truncate font-mono">
                                    {t('menuAutoNextCheck', {
                                      time: formatScheduledClock(autoDiarySettings.nextAutoDiaryAt, {
                                        includeSeconds: autoDiarySettings.scheduleMode !== 'time',
                                        showTomorrowPrefix: autoDiarySettings.scheduleMode === 'time',
                                      }),
                                    })}
                                  </span>
                                ) : (
                                  <span />
                                )}
                                {autoDiarySettings.lastAutoDiaryAt && (
                                  <span className="shrink-0 font-mono">
                                    {t('menuAutoLastRun', {
                                      time: formatScheduledClock(autoDiarySettings.lastAutoDiaryAt, {
                                        includeSeconds: false,
                                      }),
                                    })}
                                  </span>
                                )}
                              </div>
                              <div className="space-y-1 text-[8.5px] leading-tight text-stone-400/90">
                                <span>{t('menuAutoForegroundHint')}</span>
                                <div className="flex flex-wrap items-center gap-1">
                                  {isBackgroundKeepAliveActive && (
                                    <span className="shrink-0 px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 font-semibold">
                                      {t('menuAutoKeepAliveOn')}
                                    </span>
                                  )}
                                  {isKeepAliveBlockedByAutoplay && autoDiarySettings.backgroundKeepAlive !== false && (
                                    <button
                                      type="button"
                                      onClick={() => onUnlockKeepAlive?.()}
                                      className="shrink-0 px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-semibold cursor-pointer"
                                    >
                                      {t('menuAutoKeepAliveTapHint')}
                                    </button>
                                  )}
                                  {isAutoWakeLockActive && (
                                    <span className="shrink-0 px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                                      {t('menuAutoWakeLockOn')}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 2. Menu Action Items List (앱사용 관리자 / 블로그 관리자 전용) */}
                  {(canEditLocal || isAdmin) && (
                    <div className="space-y-1">
                      {/* 거리 측정 (일별 최다 이동 · 구간별 최장 거리) */}
                      {onOpenDistanceAnalytics && (
                        <button
                          id="btn-menu-distance-analytics"
                          type="button"
                          onClick={() => {
                            setIsMenuOpen(false);
                            onOpenDistanceAnalytics();
                          }}
                          className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-stone-800 text-left transition group cursor-pointer border border-transparent hover:border-stone-700"
                        >
                          <div className="w-7 h-7 rounded-lg bg-stone-800 group-hover:bg-sky-600/20 flex items-center justify-center text-sky-400 border border-stone-700 group-hover:border-sky-500/40 transition shrink-0">
                            <Route className="w-3.5 h-3.5" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-bold text-white group-hover:text-sky-300 transition truncate">
                              {t('menuDistanceAnalyticsTitle')}
                            </p>
                            <p className="text-[10px] text-stone-400 truncate">
                              {t('menuDistanceAnalyticsDesc')}
                            </p>
                          </div>
                        </button>
                      )}

                      {/* 데이터 관리 (백업 및 가져오기) */}
                      <button
                        id="btn-menu-export-backup"
                        type="button"
                        onClick={() => {
                          setIsMenuOpen(false);
                          onExportData();
                        }}
                        className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-stone-800 text-left transition group cursor-pointer border border-transparent hover:border-stone-700"
                      >
                        <div className="w-7 h-7 rounded-lg bg-stone-800 group-hover:bg-amber-600/20 flex items-center justify-center text-amber-400 border border-stone-700 group-hover:border-amber-500/40 transition shrink-0">
                          <Database className="w-3.5 h-3.5" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-white group-hover:text-amber-300 transition truncate">
                            {t('menuDataManagementTitle')}
                          </p>
                          <p className="text-[10px] text-stone-400 truncate">
                            {t('menuDataManagementDesc')}
                          </p>
                        </div>
                      </button>
                    </div>
                  )}

                  {/* 테마 선택 (시스템 / 다크 / 라이트 - 전체 사용자 설정 가능) */}
                  <div className="p-2 rounded-xl bg-stone-800/60 border border-stone-700/60 mt-1.5 mb-1.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-stone-400 uppercase tracking-wider flex items-center gap-1.5">
                        {themeMode === 'dark' ? (
                          <Moon className="w-3.5 h-3.5 text-stone-300 shrink-0" />
                        ) : themeMode === 'light' ? (
                          <Sun className="w-3.5 h-3.5 text-stone-300 shrink-0" />
                        ) : (
                          <Monitor className="w-3.5 h-3.5 text-stone-300 shrink-0" />
                        )}
                        <span>{t('menuThemeTitle')}</span>
                      </span>
                      {themeMode === 'system' && (
                        <span className="text-[10px] font-semibold text-stone-400 shrink-0">
                          {systemTheme === 'dark' ? t('menuThemeDark') : t('menuThemeLight')}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-stone-900/90 border border-stone-700/70">
                      {(
                        [
                          { id: 'system', label: t('menuThemeSystem'), Icon: Monitor },
                          { id: 'dark', label: t('menuThemeDark'), Icon: Moon },
                          { id: 'light', label: t('menuThemeLight'), Icon: Sun },
                        ] as Array<{ id: ThemeMode; label: string; Icon: React.ComponentType<{ className?: string }> }>
                      ).map(({ id, label, Icon }) => {
                        const active = themeMode === id;
                        return (
                          <button
                            key={id}
                            id={`btn-theme-${id}`}
                            type="button"
                            onClick={() => setThemeMode(id)}
                            aria-pressed={active}
                            className={`flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-md text-[11px] font-bold transition cursor-pointer whitespace-nowrap border ${
                              active
                                ? 'bg-stone-600 text-white border-stone-500/80 shadow-xs'
                                : 'border-transparent text-stone-400 hover:text-stone-200 hover:bg-stone-800/80'
                            }`}
                          >
                            <Icon className="w-3 h-3 shrink-0" />
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 실시간 내 위치 확인 (앱 도움말 위) */}
                  <div className="p-2 rounded-xl bg-stone-800/60 border border-stone-700/60 mb-1.5">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-stone-400 uppercase tracking-wider flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>{t('gpsCheck')}</span>
                      </span>
                    </div>
                    {currentGpsInfo ? (
                      <div className="flex items-center gap-2 p-1.5 rounded-lg bg-emerald-950/40 border border-emerald-500/30">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping shrink-0" />
                        <div className="min-w-0">
                          <p className="text-[11px] text-emerald-300 font-bold truncate">{currentGpsInfo.region}</p>
                          <p className="text-[10px] text-emerald-400/80 truncate">{currentGpsInfo.address}</p>
                        </div>
                        <button
                          onClick={handleFetchCurrentGps}
                          disabled={gpsLoading}
                          className="ml-auto p-1 rounded-lg bg-emerald-900/50 hover:bg-emerald-800 text-emerald-400 transition"
                        >
                          {gpsLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Navigation className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleFetchCurrentGps}
                        disabled={gpsLoading}
                        className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl bg-stone-700 hover:bg-stone-600 text-white text-xs font-bold transition disabled:opacity-50 cursor-pointer"
                      >
                        {gpsLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                        ) : (
                          <Navigation className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        <span>{gpsLoading ? t('gpsChecking') : t('menuCheckLocationBtn')}</span>
                      </button>
                    )}
                    {gpsError && (
                      <p className="text-[10px] text-rose-400 mt-1 px-1">{gpsError}</p>
                    )}
                  </div>

                  {/* 앱 도움말 (전체 사용자 열람 가능) */}
                  <div>
                    <button
                      id="btn-menu-app-help"
                      type="button"
                      onClick={() => {
                        setIsMenuOpen(false);
                        onOpenHelp();
                      }}
                      className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-stone-800 text-left transition group cursor-pointer border border-transparent hover:border-stone-700"
                    >
                      <div className="w-7 h-7 rounded-lg bg-stone-800 group-hover:bg-emerald-600/20 flex items-center justify-center text-emerald-400 border border-stone-700 group-hover:border-emerald-500/40 transition shrink-0">
                        <HelpCircle className="w-3.5 h-3.5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-white group-hover:text-emerald-300 transition truncate">
                          {t('menuAppHelpTitle')}
                        </p>
                        <p className="text-[10px] text-stone-400 truncate">
                          {t('menuAppHelpDesc')}
                        </p>
                      </div>
                    </button>
                  </div>

                  {/* 앱 버전 정보 */}
                  <div className="mt-1.5 pt-1.5 border-t border-stone-800 flex items-center justify-between gap-2 px-1 text-[10px] text-stone-400 whitespace-nowrap">
                    <span className="flex items-center gap-1.5">
                      <span>{t('menuAppVersion')}</span>
                      <span className="font-mono font-semibold text-stone-300">{appVersion}</span>
                    </span>
                    <span className="font-mono font-semibold text-stone-300">{__APP_BUILD_TIME__}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* View Switcher Sub-bar */}
        <div className="flex items-center justify-between pb-1.5 pt-1 border-t border-stone-800/60 overflow-x-auto gap-2">
          <nav className="flex items-center gap-1 sm:gap-2">
            <button
              id="nav-view-blog"
              type="button"
              onClick={() => onViewModeChange('blog')}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition ${
                viewMode === 'blog'
                  ? 'bg-amber-600/20 text-amber-300 border border-amber-500/30 font-semibold'
                  : 'text-stone-400 hover:text-stone-200 hover:bg-stone-800/50'
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span>{t('tabBlog')}</span>
              <span className="text-xs px-1.5 py-0.2 rounded-full bg-stone-800 text-stone-400">
                {totalDiariesCount}
              </span>
            </button>

            <button
              id="nav-view-map"
              type="button"
              onClick={() => onViewModeChange('map')}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'map'
                  ? 'bg-amber-600/20 text-amber-300 border border-amber-500/30 font-semibold'
                  : 'text-stone-400 hover:text-stone-200 hover:bg-stone-800/50'
              }`}
            >
              <MapIcon className="w-4 h-4" />
              <span>{t('tabMap')}</span>
            </button>

            {(canEditLocal || isAdmin) && (
              <button
                id="nav-view-kml"
                type="button"
                onClick={() => onViewModeChange('kml')}
                className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'kml'
                    ? 'bg-amber-600/20 text-amber-300 border border-amber-500/30 font-semibold'
                    : 'text-stone-400 hover:text-stone-200 hover:bg-stone-800/50'
                }`}
              >
                <FolderOpen className="w-4 h-4" />
                <span>{t('tabKml')}</span>
              </button>
            )}
          </nav>

          {/* Mobile GPS Tracker indicator (compact) */}
          <div className="md:hidden flex items-center gap-1.5">
            {/* Mobile GPS trigger moved to menu */}
          </div>
        </div>
      </div>
    </header>
    </>
  );
};
