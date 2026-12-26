import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { DiaryEntry, DiaryVisitRecord, ExportedDiaryEntry } from '../types';
import { 
  ExportMode, 
  ExportOptions, 
  filterDiariesForExport, 
  isDiaryModified 
} from '../utils/storage';
import {
  fetchVisitsMapForExport,
  getLocalVisitCountMap,
  getLocalVisitsForDiary,
  ServerDiaryMeta,
} from '../services/diaryCloudSql';
import { 
  Download, 
  Upload,
  X, 
  Calendar, 
  FileText, 
  Edit3, 
  Check, 
  Loader2, 
  AlertCircle,
  Database,
  FileJson,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  CloudUpload,
  Route,
  MessageSquareText,
  ChevronDown,
  ChevronRight,
  ArrowUpDown,
  ExternalLink,
  RefreshCw,
  FileArchive
} from 'lucide-react';

interface DataManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  diaries: DiaryEntry[];
  initialTab?: 'export' | 'import' | 'visits' | 'diag';
  isAdmin?: boolean;
  serverMetaMap?: Record<string, ServerDiaryMeta>;
  visitSyncVersion?: number;
  unsyncedCount?: number;
  excludedDistanceCount?: number;
  onOpenDiaryVisits?: (diary: DiaryEntry) => void;
  onDownloadSourceZip?: () => Promise<void>;
  onBatchUploadToServer?: (
    onProgress?: (current: number, total: number, title: string) => void
  ) => Promise<{ uploaded: number; skipped: number; failed: number }>;
  onIncludeAllInDistance?: () => Promise<{ localUpdated: number; serverUpdated: number }>;
  onExport: (options: ExportOptions) => Promise<{ count: number; success: boolean }>;
  onImport: (
    importedDiaries: ExportedDiaryEntry[]
  ) => Promise<{ addedCount: number; updatedCount: number; total: number; importedVisitsCount?: number }>;
  onResetLocalDb?: () => void;
}

export const DataManagementModal: React.FC<DataManagementModalProps> = ({
  isOpen,
  onClose,
  diaries,
  initialTab = 'export',
  isAdmin = false,
  serverMetaMap,
  visitSyncVersion = 0,
  unsyncedCount = 0,
  excludedDistanceCount = 0,
  onOpenDiaryVisits,
  onDownloadSourceZip,
  onBatchUploadToServer,
  onIncludeAllInDistance,
  onExport,
  onImport,
  onResetLocalDb,
}) => {
  const [activeTab, setActiveTab] = useState<'export' | 'import' | 'visits' | 'diag'>(initialTab);
  const wasOpenRef = useRef(false);
  const [exportMode, setExportMode] = useState<ExportMode>('all');
  const [isExporting, setIsExporting] = useState(false);
  const [isDownloadingSource, setIsDownloadingSource] = useState(false);
  const [sourceDownloadError, setSourceDownloadError] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [dbDiag, setDbDiag] = useState<{ count: number; persistent: boolean } | null>(null);
  const [visitsMap, setVisitsMap] = useState<Record<string, DiaryVisitRecord[]>>({});
  const [visitsLoading, setVisitsLoading] = useState(false);
  const [visitsSortOrder, setVisitsSortOrder] = useState<'desc' | 'asc'>('desc');
  const [expandedVisitDiaryIds, setExpandedVisitDiaryIds] = useState<Record<string, boolean>>({});
  const [importStatus, setImportStatus] = useState<{ type: 'idle' | 'loading' | 'success' | 'error'; message: string }>({ 
    type: 'idle', 
    message: '' 
  });
  const [batchUploadState, setBatchUploadState] = useState<{
    running: boolean;
    message: string;
    error?: boolean;
  }>({ running: false, message: '' });
  const [includeAllState, setIncludeAllState] = useState<{
    running: boolean;
    message: string;
    error?: boolean;
  }>({ running: false, message: '' });
  const [confirmLocalReset, setConfirmLocalReset] = useState(false);
  
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Default: 5 days ago to today
  const [startDate, setStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 5);
    return d.toISOString().slice(0, 10);
  });
  const [endDate, setEndDate] = useState(() => {
    return new Date().toISOString().slice(0, 10);
  });

  const loadVisitsOverview = useCallback(async () => {
    setVisitsLoading(true);
    try {
      const map = await fetchVisitsMapForExport();
      setVisitsMap(map);
    } catch {
      // Keep local fallback counts
    } finally {
      setVisitsLoading(false);
    }
  }, []);

  // Sync activeTab when opening modal
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setActiveTab(initialTab);
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, initialTab]);

  // Reset state on open
  useEffect(() => {
    if (isOpen) {
      setIsExporting(false);
      setIsDownloadingSource(false);
      setSourceDownloadError('');
      setIsImporting(false);
      setImportStatus({ type: 'idle', message: '' });
      setBatchUploadState({ running: false, message: '' });
      setIncludeAllState({ running: false, message: '' });
      setConfirmLocalReset(false);
      setExpandedVisitDiaryIds({});
      const d = new Date();
      d.setDate(d.getDate() - 5);
      setStartDate(d.toISOString().slice(0, 10));
      setEndDate(new Date().toISOString().slice(0, 10));
      
      // Load diagnostics
      const loadDiag = async () => {
        try {
          const { getLocalDiaryCount, isLocalDbPersistent } = await import('../utils/localDb');
          const count = await getLocalDiaryCount();
          const persistent = isLocalDbPersistent();
          setDbDiag({ count, persistent });
        } catch {}
      };
      loadDiag();
      loadVisitsOverview();
    }
  }, [isOpen, visitSyncVersion, loadVisitsOverview]);

  // Handle ESC key press
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Calculate live counts
  const allCount = diaries.length;
  const modifiedCount = useMemo(() => diaries.filter(isDiaryModified).length, [diaries]);
  const rangeCount = useMemo(() => filterDiariesForExport(diaries, { mode: 'range', startDate, endDate }).length, [diaries, startDate, endDate]);

  const { visitDateGroups, totalDiariesWithVisits, totalVisitsCount } = useMemo(() => {
    const localCounts = getLocalVisitCountMap();
    const byDate = new Map<
      string,
      {
        date: string;
        totalCount: number;
        items: Array<{ diary: DiaryEntry; count: number; records: DiaryVisitRecord[] }>;
      }
    >();

    for (const diary of diaries) {
      const records =
        visitsMap[diary.id] && visitsMap[diary.id].length > 0
          ? visitsMap[diary.id]
          : getLocalVisitsForDiary(diary.id);
      const fallbackCount =
        (serverMetaMap?.[diary.id]?.visitCount ?? 0) + (localCounts[diary.id] ?? 0);
      const count = Math.max(records.length, fallbackCount);
      if (count <= 0) continue;

      const dateKey = (diary.date || '날짜 미상').trim();
      const existing = byDate.get(dateKey);
      const entryItem = { diary, count, records };
      if (!existing) {
        byDate.set(dateKey, {
          date: dateKey,
          totalCount: count,
          items: [entryItem],
        });
      } else {
        existing.totalCount += count;
        existing.items.push(entryItem);
      }
    }

    const groups = Array.from(byDate.values()).map((group) => ({
      ...group,
      items: [...group.items].sort((a, b) => {
        const tA = (a.diary.time || '').localeCompare(b.diary.time || '');
        if (tA !== 0) return tA;
        return (a.diary.createdAt || 0) - (b.diary.createdAt || 0);
      }),
    }));

    groups.sort((a, b) =>
      visitsSortOrder === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)
    );

    const diariesTotal = groups.reduce((acc, g) => acc + g.items.length, 0);
    const visitsTotal = groups.reduce((acc, g) => acc + g.totalCount, 0);

    return {
      visitDateGroups: groups,
      totalDiariesWithVisits: diariesTotal,
      totalVisitsCount: visitsTotal,
    };
  }, [diaries, visitsMap, serverMetaMap, visitsSortOrder]);

  const currentSelectedCount = useMemo(() => {
    if (exportMode === 'all') return allCount;
    if (exportMode === 'modified') return modifiedCount;
    if (exportMode === 'range') return rangeCount;
    return 0;
  }, [exportMode, allCount, modifiedCount, rangeCount]);

  const handleDownload = async () => {
    if (currentSelectedCount === 0 || isExporting) return;
    setIsExporting(true);
    try {
      await onExport({
        mode: exportMode,
        startDate: exportMode === 'range' ? startDate : undefined,
        endDate: exportMode === 'range' ? endDate : undefined,
      });
      onClose();
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadSourceZip = async () => {
    if (!onDownloadSourceZip || isDownloadingSource) return;
    setSourceDownloadError('');
    setIsDownloadingSource(true);
    try {
      await onDownloadSourceZip();
    } catch (err: any) {
      setSourceDownloadError(err?.message || '소스 파일 ZIP 다운로드에 실패했습니다.');
    } finally {
      setIsDownloadingSource(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    setImportStatus({ type: 'loading', message: '파일을 읽고 분석하는 중...' });

    try {
      const reader = new FileReader();
      const content = await new Promise<string>((resolve, reject) => {
        reader.onload = (event) => resolve(event.target?.result as string);
        reader.onerror = (error) => reject(error);
        reader.readAsText(file);
      });

      const parsed = JSON.parse(content);
      const rawArray = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.diaries)
          ? parsed.diaries
          : null;
      if (!rawArray) {
        throw new Error('유효한 일기 데이터 형식이 아닙니다. (배열 형태여야 함)');
      }

      // Basic structure validation
      const validEntries = rawArray.filter(
        (item: any) => item && typeof item === 'object' && item.id && item.date
      ) as ExportedDiaryEntry[];
      if (validEntries.length === 0) {
        throw new Error('가져올 수 있는 유효한 일기 항목이 없습니다.');
      }

      setImportStatus({ type: 'loading', message: `${validEntries.length}개의 일기와 방문기록을 저장 중...` });
      
      const result = await onImport(validEntries);
      const visitsText =
        result.importedVisitsCount && result.importedVisitsCount > 0
          ? `, 방문기록 ${result.importedVisitsCount}개 반영`
          : '';
      
      setImportStatus({ 
        type: 'success', 
        message: `가져오기 성공: 신규 ${result.addedCount}개 추가, ${result.updatedCount}개 업데이트${visitsText} 완료.` 
      });
      
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err: any) {
      setImportStatus({ 
        type: 'error', 
        message: err.message || '파일을 읽는 중 오류가 발생했습니다.' 
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleBatchUpload = async () => {
    if (!onBatchUploadToServer || batchUploadState.running) return;
    setBatchUploadState({ running: true, message: 'Cloud SQL 서버에 업로드를 시작합니다...', error: false });
    try {
      const res = await onBatchUploadToServer((current, total, title) => {
        setBatchUploadState({
          running: true,
          message: `업로드 중 (${current}/${total}): ${title}`,
          error: false,
        });
      });
      setBatchUploadState({
        running: false,
        message: `완료: ${res.uploaded}개 업로드, ${res.skipped}개 이미 최신${res.failed > 0 ? `, ${res.failed}개 실패` : ''}`,
        error: res.failed > 0,
      });
    } catch (err: any) {
      setBatchUploadState({
        running: false,
        message: err?.message || '일괄 업로드 중 오류가 발생했습니다.',
        error: true,
      });
    }
  };

  const handleIncludeAllDistance = async () => {
    if (!onIncludeAllInDistance || includeAllState.running) return;
    setIncludeAllState({ running: true, message: '로컬 및 서버 일기를 누적거리 포함으로 업데이트 중...', error: false });
    try {
      const res = await onIncludeAllInDistance();
      setIncludeAllState({
        running: false,
        message: `완료: 로컬 ${res.localUpdated}개, 서버 ${res.serverUpdated}개 누적거리 포함으로 업데이트됨`,
        error: false,
      });
    } catch (err: any) {
      setIncludeAllState({
        running: false,
        message: err?.message || '누적거리 포함 일괄 적용 중 오류가 발생했습니다.',
        error: true,
      });
    }
  };

  if (!isOpen) return null;

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-stone-950/70 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div 
        className="relative w-full max-w-lg bg-stone-900 text-stone-100 rounded-2xl shadow-2xl border border-stone-800 overflow-hidden transform transition-all scale-100 my-auto flex flex-col max-h-[92dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-stone-800 bg-stone-900/95 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30">
                <Database className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-bold text-white tracking-tight">
                  데이터 관리
                </h3>
                <p className="text-xs text-stone-400 mt-0.5">
                  일기 백업 다운로드, JSON 가져오기 및 Cloud SQL 동기화
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-400 hover:text-stone-200 hover:bg-stone-800 transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Tabs */}
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-stone-800/60 border border-stone-700/50">
            <button
              type="button"
              onClick={() => setActiveTab('export')}
              className={`flex items-center justify-center gap-1 py-2 px-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'export' ? 'bg-stone-700 text-amber-400 shadow-sm' : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>백업</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('import')}
              className={`flex items-center justify-center gap-1 py-2 px-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'import' ? 'bg-stone-700 text-sky-400 shadow-sm' : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span>가져오기</span>
            </button>
            <button
              id="tab-data-visits"
              type="button"
              onClick={() => setActiveTab('visits')}
              className={`flex items-center justify-center gap-1 py-2 px-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'visits' ? 'bg-stone-700 text-emerald-400 shadow-sm' : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              <MessageSquareText className="w-3.5 h-3.5 shrink-0" />
              <span>방문록</span>
              {totalVisitsCount > 0 && (
                <span className="text-[10px] font-mono tabular-nums opacity-85">
                  ({totalVisitsCount})
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('diag')}
              className={`flex items-center justify-center gap-1 py-2 px-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'diag' ? 'bg-stone-700 text-amber-400 shadow-sm' : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>동기화·진단</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-3 overflow-y-auto">
          {activeTab === 'export' ? (
            <div className="space-y-3">
              {/* Option 1: 전체 일기 */}
              <div 
                onClick={() => setExportMode('all')}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                  exportMode === 'all'
                    ? 'bg-amber-950/30 border-amber-500/50 ring-1 ring-amber-500/40'
                    : 'bg-stone-800/60 border-stone-700/70 hover:bg-stone-800'
                }`}
              >
                <div className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                  exportMode === 'all' ? 'border-amber-400 bg-amber-500 text-stone-900' : 'border-stone-500 bg-stone-900'
                }`}>
                  {exportMode === 'all' && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-white flex items-center gap-1.5">
                      <FileText className="w-4 h-4 text-amber-400" />
                      1. 전체 일기
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-xs font-bold font-mono border bg-stone-700/60 text-stone-300 border-stone-600">
                      {allCount}개
                    </span>
                  </div>
                  <p className="text-xs text-stone-400 mt-1">현재 보관 중인 전체 여행일기와 방문기록을 모두 다운로드합니다.</p>
                </div>
              </div>

              {/* Option 2: 수정된 일기 */}
              <div 
                onClick={() => setExportMode('modified')}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                  exportMode === 'modified'
                    ? 'bg-emerald-950/30 border-emerald-500/50 ring-1 ring-emerald-500/40'
                    : 'bg-stone-800/60 border-stone-700/70 hover:bg-stone-800'
                }`}
              >
                <div className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                  exportMode === 'modified' ? 'border-emerald-400 bg-emerald-500 text-stone-900' : 'border-stone-500 bg-stone-900'
                }`}>
                  {exportMode === 'modified' && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-white flex items-center gap-1.5">
                      <Edit3 className="w-4 h-4 text-emerald-400" />
                      2. 수정된 일기 (최근 2주일)
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-xs font-bold font-mono border bg-stone-700/60 text-stone-300 border-stone-600">
                      {modifiedCount}개
                    </span>
                  </div>
                  <p className="text-xs text-stone-400 mt-1">최근 2주일 이내에 수정된 일기만 다운로드합니다.</p>
                </div>
              </div>

              {/* Option 3: 기간 설정 */}
              <div 
                onClick={() => setExportMode('range')}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer flex flex-col gap-2.5 ${
                  exportMode === 'range'
                    ? 'bg-sky-950/30 border-sky-500/50 ring-1 ring-sky-500/40'
                    : 'bg-stone-800/60 border-stone-700/70 hover:bg-stone-800'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    exportMode === 'range' ? 'border-sky-400 bg-sky-500 text-stone-900' : 'border-stone-500 bg-stone-900'
                  }`}>
                    {exportMode === 'range' && <Check className="w-3 h-3 stroke-[3]" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-white flex items-center gap-1.5">
                        <Calendar className="w-4 h-4 text-sky-400" />
                        3. 기간 설정
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold font-mono border bg-stone-700/60 text-stone-300 border-stone-600">
                        {rangeCount}개
                      </span>
                    </div>
                  </div>
                </div>
                <div className={`pt-2.5 mt-1 border-t border-stone-700/60 flex items-center gap-2 ${exportMode === 'range' ? 'opacity-100' : 'opacity-40 pointer-events-none'}`}>
                  <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="bg-stone-900 px-2 py-1 rounded border border-stone-700 text-xs text-white outline-none flex-1" />
                  <span className="text-stone-500 text-xs">~</span>
                  <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="bg-stone-900 px-2 py-1 rounded border border-stone-700 text-xs text-white outline-none flex-1" />
                </div>
              </div>

              {/* Project Source Code ZIP Download */}
              {onDownloadSourceZip && (
                <div className="p-3.5 rounded-xl border border-stone-700/70 bg-stone-800/40 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-stone-200 flex items-center gap-1.5">
                      <FileArchive className="w-4 h-4 text-violet-400" />
                      앱 전체 소스 파일 (Flutter 이식·참고용)
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-500/15 text-violet-300 border border-violet-500/30">
                      ZIP
                    </span>
                  </div>
                  <p className="text-[11px] text-stone-400 leading-relaxed">
                    현재 앱의 프론트엔드·서버 소스 코드와 설정 파일(시크릿·대용량 제외)을 ZIP으로 내려받습니다.
                  </p>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <button
                      id="btn-download-source-zip"
                      type="button"
                      disabled={isDownloadingSource}
                      onClick={handleDownloadSourceZip}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold transition disabled:opacity-45 cursor-pointer"
                    >
                      {isDownloadingSource ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {isDownloadingSource
                          ? '압축 파일 생성 중...'
                          : isAdmin
                            ? '소스 파일 ZIP 다운로드'
                            : 'Google 관리자 로그인 후 다운로드'}
                      </span>
                    </button>
                  </div>
                  {sourceDownloadError && (
                    <p className="text-[11px] font-medium text-rose-300">
                      {sourceDownloadError}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : activeTab === 'import' ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-stone-800/40 border border-stone-700/60 flex flex-col items-center text-center gap-3">
                <div className="p-3 rounded-2xl bg-sky-500/10 text-sky-400 border border-sky-500/20">
                  <FileJson className="w-8 h-8" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white">JSON 파일 가져오기</h4>
                  <p className="text-xs text-stone-400 mt-1 max-w-[260px] mx-auto">
                    백업된 일기 JSON 파일(방문기록 포함)을 선택하여 저장소에 복원합니다.
                  </p>
                </div>
                
                <input 
                  type="file" 
                  ref={fileInputRef}
                  accept=".json"
                  onChange={handleFileChange}
                  className="hidden"
                />
                
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isImporting}
                  className="mt-2 flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold shadow-lg shadow-sky-900/40 transition active:scale-95 disabled:opacity-50"
                >
                  {isImporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  <span>일기 JSON 파일 선택</span>
                </button>
              </div>

              {importStatus.type !== 'idle' && (
                <div className={`p-4 rounded-xl border flex items-start gap-3 animate-in slide-in-from-top-2 duration-300 ${
                  importStatus.type === 'loading' ? 'bg-stone-800/60 border-stone-700 text-stone-300' :
                  importStatus.type === 'success' ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300' :
                  'bg-rose-950/30 border-rose-500/40 text-rose-300'
                }`}>
                  {importStatus.type === 'loading' ? <Loader2 className="w-4 h-4 animate-spin shrink-0 mt-0.5" /> :
                   importStatus.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> :
                   <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
                  <p className="text-xs leading-relaxed font-medium">{importStatus.message}</p>
                </div>
              )}
              
              {importStatus.type === 'success' && (
                <div className="bg-emerald-950/20 border border-emerald-500/30 rounded-xl p-3 flex items-start gap-2.5">
                  <div className="p-1 rounded bg-emerald-500/20 text-emerald-400 mt-0.5">
                    <Database className="w-3.5 h-3.5" />
                  </div>
                  <p className="text-[11px] text-emerald-300/90 leading-relaxed">
                    로컬 저장소(IndexedDB)에 안전하게 저장되었습니다.
                  </p>
                </div>
              )}
            </div>
          ) : activeTab === 'visits' ? (
            <div className="space-y-3">
              {/* Summary Strip */}
              <div className="grid grid-cols-3 gap-2">
                <div className="p-2.5 rounded-xl bg-stone-800/60 border border-stone-700/70">
                  <div className="text-[10px] text-stone-400 font-semibold">방문록 일자</div>
                  <div className="mt-0.5 text-base font-extrabold text-white font-mono tabular-nums">
                    {visitDateGroups.length}
                    <span className="text-xs font-semibold text-stone-400 ml-0.5">일</span>
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-stone-800/60 border border-stone-700/70">
                  <div className="text-[10px] text-stone-400 font-semibold">기록된 일기</div>
                  <div className="mt-0.5 text-base font-extrabold text-amber-400 font-mono tabular-nums">
                    {totalDiariesWithVisits}
                    <span className="text-xs font-semibold text-amber-300/80 ml-0.5">개</span>
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-stone-800/60 border border-stone-700/70">
                  <div className="text-[10px] text-stone-400 font-semibold">총 등록 건수</div>
                  <div className="mt-0.5 text-base font-extrabold text-emerald-400 font-mono tabular-nums">
                    {totalVisitsCount}
                    <span className="text-xs font-semibold text-emerald-300/80 ml-0.5">건</span>
                  </div>
                </div>
              </div>

              {/* Sort & Refresh Controls */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-stone-400">
                  일자별 방문록이 기록된 일기와 등록 건수
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setVisitsSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))
                    }
                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-stone-800 hover:bg-stone-700 border border-stone-700 text-stone-200 text-[11px] font-semibold transition flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    <span>{visitsSortOrder === 'desc' ? '최근 일자순' : '오래된 순'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={loadVisitsOverview}
                    disabled={visitsLoading}
                    aria-label="방문록 새로고침"
                    className="min-h-[32px] px-2 py-1 rounded-lg bg-stone-800 hover:bg-stone-700 border border-stone-700 text-stone-200 text-[11px] font-semibold transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${visitsLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* List by Date */}
              {visitsLoading && visitDateGroups.length === 0 ? (
                <div className="py-10 flex flex-col items-center justify-center gap-2 text-stone-400">
                  <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
                  <span className="text-xs">일자별 방문록 현황을 불러오는 중...</span>
                </div>
              ) : visitDateGroups.length === 0 ? (
                <div className="py-10 px-4 rounded-xl bg-stone-800/40 border border-stone-700/60 text-center space-y-1.5">
                  <MessageSquareText className="w-7 h-7 text-stone-500 mx-auto" />
                  <p className="text-xs font-bold text-stone-300">방문록이 기록된 일기가 아직 없습니다</p>
                  <p className="text-[11px] text-stone-500">
                    일기 상세 화면에서 방문 기록을 남기면 이곳에 일자별 건수가 집계됩니다.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {visitDateGroups.map((group) => (
                    <div
                      key={group.date}
                      className="rounded-xl bg-stone-800/50 border border-stone-700/70 overflow-hidden"
                    >
                      {/* Date Group Header */}
                      <div className="px-3 py-2 bg-stone-800/90 border-b border-stone-700/60 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-white font-mono tabular-nums">
                          <Calendar className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{group.date}</span>
                        </div>
                        <div className="text-[11px] font-semibold text-stone-300 font-mono tabular-nums">
                          일기 {group.items.length}개 ·{' '}
                          <span className="text-emerald-400 font-bold">등록 {group.totalCount}건</span>
                        </div>
                      </div>

                      {/* Diaries on this date */}
                      <div className="divide-y divide-stone-800/80">
                        {group.items.map(({ diary, count, records }) => {
                          const isExpanded = Boolean(expandedVisitDiaryIds[diary.id]);
                          const displayTitle =
                            (diary.title || '').trim() ||
                            (diary.location?.region || '').trim() ||
                            '제목 없는 일기';

                          return (
                            <div key={diary.id} className="px-3 py-2.5 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    {records.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedVisitDiaryIds((prev) => ({
                                            ...prev,
                                            [diary.id]: !prev[diary.id],
                                          }))
                                        }
                                        className="p-0.5 rounded text-stone-400 hover:text-white hover:bg-stone-700 transition shrink-0 cursor-pointer"
                                        aria-label={isExpanded ? '방문록 접기' : '방문록 펼치기'}
                                      >
                                        {isExpanded ? (
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        ) : (
                                          <ChevronRight className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    )}
                                    <span className="text-xs font-bold text-stone-100 truncate">
                                      {displayTitle}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-stone-400 truncate pl-0.5 mt-0.5">
                                    {(diary.time || '').slice(0, 5)}
                                    {diary.location?.region ? ` · ${diary.location.region}` : ''}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="px-2 py-0.5 rounded-lg text-[11px] font-bold font-mono tabular-nums bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                    {count}건
                                  </span>
                                  {onOpenDiaryVisits && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onClose();
                                        onOpenDiaryVisits(diary);
                                      }}
                                      className="min-h-[28px] px-2 py-1 rounded-lg bg-stone-700/80 hover:bg-amber-600 text-stone-200 hover:text-white text-[11px] font-semibold transition flex items-center gap-1 cursor-pointer"
                                    >
                                      <span>보기</span>
                                      <ExternalLink className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {isExpanded && records.length > 0 && (
                                <div className="ml-2 pl-2.5 border-l border-stone-700 space-y-1.5">
                                  {records.map((visit) => (
                                    <div
                                      key={visit.id}
                                      className="p-2 rounded-lg bg-stone-900/70 border border-stone-800 text-[11px] space-y-0.5"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-semibold text-amber-300 truncate">
                                          {visit.reaction} {visit.visitorName || '방문자'}
                                        </span>
                                        <span className="text-[10px] text-stone-500 font-mono tabular-nums shrink-0">
                                          {new Date(visit.visitedAt).toLocaleString('ko-KR', {
                                            month: '2-digit',
                                            day: '2-digit',
                                            hour: '2-digit',
                                            minute: '2-digit',
                                          })}
                                        </span>
                                      </div>
                                      <p className="text-stone-300 leading-snug break-words">
                                        {visit.message}
                                      </p>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : activeTab === 'diag' ? (
            <div className="space-y-4">
              {/* Cloud SQL Batch Upload */}
              {onBatchUploadToServer && (
                <div className="p-4 rounded-xl bg-emerald-950/20 border border-emerald-800/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                      <CloudUpload className="w-4 h-4" />
                      Cloud SQL 서버 일괄 업로드
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      대기 {unsyncedCount}개
                    </span>
                  </div>
                  <p className="text-[11px] text-stone-300 leading-relaxed">
                    로컬 기기에 보관 중인 미등록·수정된 일기를 Cloud SQL(PostgreSQL) 서버로 한 번에 업로드합니다.
                  </p>
                  <button
                    type="button"
                    disabled={batchUploadState.running || unsyncedCount === 0}
                    onClick={handleBatchUpload}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition disabled:opacity-45 cursor-pointer"
                  >
                    {batchUploadState.running ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {batchUploadState.running
                        ? '업로드 진행 중...'
                        : unsyncedCount > 0
                          ? `미등록 일기 ${unsyncedCount}개 일괄 업로드`
                          : '모두 Cloud SQL에 동기화됨'}
                    </span>
                  </button>
                  {batchUploadState.message && (
                    <p className={`text-[11px] font-medium ${batchUploadState.error ? 'text-rose-300' : 'text-emerald-300'}`}>
                      {batchUploadState.message}
                    </p>
                  )}
                </div>
              )}

              {/* Include All Diaries in Cumulative Distance */}
              {onIncludeAllInDistance && (
                <div className="p-4 rounded-xl bg-amber-950/20 border border-amber-800/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-bold text-amber-300">
                      <Route className="w-4 h-4" />
                      모든 일기 누적거리 포함 적용
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      제외 {excludedDistanceCount}개
                    </span>
                  </div>
                  <p className="text-[11px] text-stone-300 leading-relaxed">
                    누적 주행거리 계산에서 제외된 일기를 로컬 저장소와 Cloud SQL 서버 모두 포함 상태로 일괄 업데이트합니다.
                  </p>
                  <button
                    type="button"
                    disabled={includeAllState.running}
                    onClick={handleIncludeAllDistance}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold transition disabled:opacity-45 cursor-pointer"
                  >
                    {includeAllState.running ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Route className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {includeAllState.running
                        ? '업데이트 중...'
                        : '로컬·서버 모두 누적거리 포함 적용'}
                    </span>
                  </button>
                  {includeAllState.message && (
                    <p className={`text-[11px] font-medium ${includeAllState.error ? 'text-rose-300' : 'text-emerald-300'}`}>
                      {includeAllState.message}
                    </p>
                  )}
                </div>
              )}

              <div className="p-4 rounded-xl bg-stone-800/40 border border-stone-700/60 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-white mb-2">
                  <Database className="w-4 h-4 text-amber-400" />
                  로컬 저장소 진단
                </div>
                
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-3 rounded-lg bg-stone-900/50 border border-stone-700/50">
                    <p className="text-[10px] text-stone-500 uppercase font-bold tracking-wider mb-1">저장된 일기 수</p>
                    <p className="text-xl font-black text-amber-400 font-mono">{dbDiag?.count ?? '...'}개</p>
                  </div>
                  <div className="p-3 rounded-lg bg-stone-900/50 border border-stone-700/50">
                    <p className="text-[10px] text-stone-500 uppercase font-bold tracking-wider mb-1">영구 저장 상태</p>
                    <p className={`text-sm font-bold ${dbDiag?.persistent ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {dbDiag?.persistent ? '지원됨 (IndexedDB)' : '미지원 (휘발성)'}
                    </p>
                  </div>
                </div>

                {!dbDiag?.persistent && (
                  <div className="p-3 rounded-lg bg-rose-950/20 border border-rose-900/30 text-[11px] text-rose-300 space-y-2">
                    <p className="font-bold">영구 저장이 비활성된 상태입니다.</p>
                    <p className="leading-relaxed opacity-90">
                      현재 브라우저에서 IndexedDB 영구 저장이 차단되어 있습니다. 시크릿 모드를 해제하고 일반 브라우저 모드를 사용해주세요.
                    </p>
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl bg-rose-950/10 border border-rose-900/20 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-rose-300 mb-1">
                  <AlertTriangle className="w-4 h-4" />
                  위험 구역
                </div>
                <p className="text-[11px] text-stone-400 leading-relaxed">
                  로컬 데이터베이스를 완전히 초기화합니다. 저장되지 않은 데이터는 삭제되며 복구할 수 없습니다.
                </p>
                {confirmLocalReset ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmLocalReset(false);
                        onResetLocalDb?.();
                        onClose();
                      }}
                      className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition cursor-pointer"
                    >
                      확인: 로컬 데이터 전체 삭제
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmLocalReset(false)}
                      className="px-3 py-2 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 text-xs font-semibold transition cursor-pointer"
                    >
                      취소
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmLocalReset(true)}
                    className="px-4 py-2 rounded-lg bg-rose-900/40 hover:bg-rose-900/60 text-rose-200 text-xs font-bold border border-rose-800/40 transition cursor-pointer"
                  >
                    로컬 데이터베이스 초기화
                  </button>
                )}
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="p-4 sm:p-5 border-t border-stone-800 bg-stone-900/90 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-stone-800 hover:bg-stone-700 text-stone-300 text-xs font-semibold border border-stone-700 transition"
          >
            닫기
          </button>
          
          {activeTab === 'export' && (
            <button
              type="button"
              onClick={handleDownload}
              disabled={currentSelectedCount === 0 || isExporting}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-md shadow-amber-900/40 transition active:scale-95 disabled:opacity-40"
            >
              {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{currentSelectedCount}개 일기 다운로드</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
