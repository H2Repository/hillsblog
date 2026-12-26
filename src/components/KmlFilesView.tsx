import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DiaryEntry, KmlFileRecord } from '../types';
import {
  buildCountryKmlXml,
  detectCountryFromDiary,
  detectCountryFromKml,
  formatKmlBytes,
  getCountryFlagByCode,
  parseKmlContent,
  readKmlOrKmzFile,
  sanitizeKmlFileName,
  triggerKmlFileDownload,
} from '../utils/kml';
import {
  buildGoogleMapsUrl,
  calculateDistanceKm,
  getLocalDateString,
  hasValidCoordinates,
} from '../utils/geo';
import { sortDiariesChronological } from '../services/roadDistanceService';
import {
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  FolderOpen,
  Globe,
  Loader2,
  MapPin,
  RefreshCw,
  Trash2,
  AlertCircle,
  Check,
  Edit3,
} from 'lucide-react';
import { KmlEditorModal } from './KmlEditorModal';

interface KmlFilesViewProps {
  diaries: DiaryEntry[];
  kmlFiles: KmlFileRecord[];
  canManageKml: boolean;
  onSaveKml: (record: KmlFileRecord) => Promise<void>;
  onUpdateKmlMeta: (
    kmlId: string,
    patch: Partial<
      Pick<KmlFileRecord, 'visibleOnMap' | 'downloadCount' | 'lastDownloadedAt' | 'updatedAt'>
    >
  ) => Promise<void>;
  onDeleteKml: (kmlId: string) => Promise<void>;
  onOpenOnMap: (kmlId: string) => void;
  onRequireLogin: (reason: string) => void;
}

interface CountryGroupSummary {
  countryCode: string;
  country: string;
  flag: string;
  diaries: DiaryEntry[];
  pointsCount: number;
  distanceKm: number;
  dateRange: string;
  savedRecord: KmlFileRecord | null;
}

export const KmlFilesView: React.FC<KmlFilesViewProps> = ({
  diaries,
  kmlFiles,
  canManageKml,
  onSaveKml,
  onUpdateKmlMeta,
  onDeleteKml,
  onOpenOnMap,
  onRequireLogin,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedCountryCode, setSelectedCountryCode] = useState<string>('');
  const [isImporting, setIsImporting] = useState(false);
  const [busyCountryCode, setBusyCountryCode] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingRecord, setEditingRecord] = useState<KmlFileRecord | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [statusNote, setStatusNote] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const showStatus = (type: 'success' | 'error', text: string) => {
    setStatusNote({ type, text });
    window.setTimeout(() => {
      setStatusNote((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  // Group diary points by country for country-by-country KML download
  const countryGroups = useMemo<CountryGroupSummary[]>(() => {
    const validDiaries = diaries.filter(
      (d) =>
        d.location &&
        Number.isFinite(d.location.lat) &&
        Number.isFinite(d.location.lng) &&
        (d.location.lat !== 0 || d.location.lng !== 0)
    );
    if (validDiaries.length === 0) return [];

    const byCountry = new Map<
      string,
      { countryCode: string; country: string; flag: string; diaries: DiaryEntry[] }
    >();

    validDiaries.forEach((d) => {
      const detected = detectCountryFromDiary(d);
      const existing = byCountry.get(detected.countryCode);
      if (existing) {
        existing.diaries.push(d);
      } else {
        byCountry.set(detected.countryCode, {
          countryCode: detected.countryCode,
          country: detected.country,
          flag: detected.flag,
          diaries: [d],
        });
      }
    });

    const summarize = (
      countryCode: string,
      country: string,
      flag: string,
      list: DiaryEntry[]
    ): CountryGroupSummary => {
      const sorted = sortDiariesChronological(list);
      let distanceKm = 0;
      const routePts = sorted.filter(
        (d) => (d.location?.includeInDistance ?? d.includeInDistance ?? true) !== false
      );
      for (let i = 1; i < routePts.length; i++) {
        distanceKm += calculateDistanceKm(
          routePts[i - 1].location.lat,
          routePts[i - 1].location.lng,
          routePts[i].location.lat,
          routePts[i].location.lng
        );
      }
      const firstDate = sorted[0]?.date || '';
      const lastDate = sorted[sorted.length - 1]?.date || '';
      const dateRange =
        firstDate && lastDate && firstDate !== lastDate
          ? `${firstDate} ~ ${lastDate}`
          : firstDate || '-';

      const savedId = `country-kml-${countryCode.toLowerCase()}`;
      const savedRecord =
        kmlFiles.find(
          (k) =>
            k.id === savedId ||
            (k.sourceType === 'country_export' && k.countryCode === countryCode)
        ) || null;

      return {
        countryCode,
        country,
        flag,
        diaries: sorted,
        pointsCount: sorted.length,
        distanceKm: Math.round(distanceKm * 10) / 10,
        dateRange,
        savedRecord,
      };
    };

    const individual = Array.from(byCountry.values())
      .map((g) => summarize(g.countryCode, g.country, g.flag, g.diaries))
      .sort((a, b) => b.pointsCount - a.pointsCount);

    if (individual.length > 1) {
      individual.unshift(summarize('ALL', '전체 국가', '🌐', validDiaries));
    }

    return individual;
  }, [diaries, kmlFiles]);

  useEffect(() => {
    if (countryGroups.length === 0) {
      if (selectedCountryCode !== '') setSelectedCountryCode('');
      return;
    }
    const exists = countryGroups.some((g) => g.countryCode === selectedCountryCode);
    if (!exists) {
      const preferred = countryGroups.find((g) => g.countryCode !== 'ALL') || countryGroups[0];
      setSelectedCountryCode(preferred.countryCode);
    }
  }, [countryGroups, selectedCountryCode]);

  const selectedCountryGroup = useMemo(() => {
    if (countryGroups.length === 0) return null;
    return countryGroups.find((g) => g.countryCode === selectedCountryCode) || countryGroups[0];
  }, [countryGroups, selectedCountryCode]);

  const uploadedKmlFiles = useMemo(
    () => kmlFiles.filter((k) => k.sourceType !== 'country_export'),
    [kmlFiles]
  );

  const buildOrRefreshCountryKml = async (
    group: CountryGroupSummary,
    options: { downloadFile: boolean }
  ): Promise<KmlFileRecord> => {
    const kmlContent = buildCountryKmlXml({
      country: group.country,
      countryCode: group.countryCode,
      diaries: group.diaries,
    });
    const parsed = parseKmlContent(kmlContent);
    const now = Date.now();
    const today = getLocalDateString();
    const id = `country-kml-${group.countryCode.toLowerCase()}`;
    const existing = group.savedRecord;
    const fileName = sanitizeKmlFileName(`hills_blog_${group.country}_${today}`);
    const nextDownloadCount = options.downloadFile
      ? (existing?.downloadCount || 0) + 1
      : existing?.downloadCount || 0;

    const record: KmlFileRecord = {
      id,
      name: `${group.country} 여행 지도`,
      fileName,
      country: group.country,
      countryCode: group.countryCode,
      sourceType: 'country_export',
      kmlContent,
      pointsCount: parsed.points.length,
      linesCount: parsed.paths.length,
      byteSize: new Blob([kmlContent]).size,
      visibleOnMap: true,
      downloadCount: nextDownloadCount,
      lastDownloadedAt: options.downloadFile ? now : existing?.lastDownloadedAt ?? null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    if (canManageKml) {
      await onSaveKml(record);
    }
    if (options.downloadFile) {
      triggerKmlFileDownload(fileName, kmlContent);
    }
    return record;
  };

  const handleDownloadCountryKml = async (group: CountryGroupSummary) => {
    setBusyCountryCode(group.countryCode);
    try {
      const record = await buildOrRefreshCountryKml(group, { downloadFile: true });
      showStatus(
        'success',
        `${group.flag} ${group.country} KML 지도 파일(${record.pointsCount}개 포인트)을 다운로드했습니다.`
      );
    } catch (err: any) {
      showStatus('error', err?.message || '국가별 KML 파일 생성 중 오류가 발생했습니다.');
    } finally {
      setBusyCountryCode(null);
    }
  };

  const handleViewCountryOnMap = async (group: CountryGroupSummary) => {
    setBusyCountryCode(group.countryCode);
    try {
      if (!canManageKml) {
        if (group.savedRecord) {
          onOpenOnMap(group.savedRecord.id);
          return;
        }
        onRequireLogin('국가별 KML 지도를 보관함에 저장해 보려면 앱 사용 패스워드 해제가 필요합니다.');
        return;
      }
      const record = await buildOrRefreshCountryKml(group, { downloadFile: false });
      onOpenOnMap(record.id);
    } catch (err: any) {
      showStatus('error', err?.message || 'KML 지도를 여는 중 오류가 발생했습니다.');
    } finally {
      setBusyCountryCode(null);
    }
  };

  const handleImportFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    if (!canManageKml) {
      onRequireLogin('KML 파일을 추가·저장하려면 앱 사용 패스워드를 해제하거나 로그인해주세요.');
      return;
    }

    setIsImporting(true);
    let addedCount = 0;
    let totalPoints = 0;
    let lastError = '';

    try {
      for (const file of files) {
        try {
          const { kmlContent, baseName } = await readKmlOrKmzFile(file);
          const parsed = parseKmlContent(kmlContent);
          const detected = detectCountryFromKml(
            parsed,
            file.name,
            'AUTO'
          );
          const now = Date.now();
          const record: KmlFileRecord = {
            id: `kml-${now}-${Math.random().toString(36).slice(2, 7)}`,
            name: parsed.documentName || baseName || 'KML 지도',
            fileName: sanitizeKmlFileName(baseName || file.name),
            country: detected.country,
            countryCode: detected.countryCode,
            sourceType: 'uploaded',
            kmlContent,
            pointsCount: parsed.points.length,
            linesCount: parsed.paths.length,
            byteSize: new Blob([kmlContent]).size,
            visibleOnMap: true,
            downloadCount: 0,
            lastDownloadedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          await onSaveKml(record);
          addedCount += 1;
          totalPoints += parsed.points.length;
        } catch (fileErr: any) {
          lastError = fileErr?.message || `${file.name} 처리 실패`;
        }
      }

      if (addedCount > 0) {
        showStatus(
          'success',
          `KML 파일 ${addedCount}개(포인트 ${totalPoints}개)를 추가했습니다. 히스토리 지도에서 바로 확인할 수 있습니다.`
        );
      } else if (lastError) {
        showStatus('error', lastError);
      }
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleReDownloadKml = async (record: KmlFileRecord) => {
    triggerKmlFileDownload(record.fileName || record.name, record.kmlContent);
    if (canManageKml) {
      const now = Date.now();
      await onUpdateKmlMeta(record.id, {
        downloadCount: (record.downloadCount || 0) + 1,
        lastDownloadedAt: now,
        updatedAt: now,
      });
    }
    showStatus('success', `${record.fileName} 파일을 다운로드했습니다.`);
  };

  const handleToggleVisibility = async (record: KmlFileRecord) => {
    await onUpdateKmlMeta(record.id, {
      visibleOnMap: !record.visibleOnMap,
      updatedAt: Date.now(),
    });
  };

  const handleDeleteRecord = async (record: KmlFileRecord) => {
    if (!canManageKml) {
      onRequireLogin('KML 파일을 삭제하려면 앱 사용 패스워드를 해제해주세요.');
      return;
    }
    await onDeleteKml(record.id);
    setConfirmDeleteId(null);
    showStatus('success', `"${record.name}" KML 파일을 삭제했습니다.`);
  };

  return (
    <div className="space-y-5 pb-6">
      {/* Feedback toast banner */}
      {statusNote && (
        <div
          className={`flex items-center gap-2.5 px-4 py-3 rounded-xl border text-xs sm:text-sm font-medium ${
            statusNote.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/70 text-rose-800 dark:text-rose-200'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/70 text-emerald-800 dark:text-emerald-200'
          }`}
        >
          {statusNote.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
          ) : (
            <Check className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <span className="flex-1">{statusNote.text}</span>
        </div>
      )}

      {/* Section 1: Add / Import External KML Files & Manage Library */}
      <section className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-stone-200/80 dark:border-stone-800">
          <div className="space-y-1">
            <h2 className="text-base sm:text-lg font-bold text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <FolderOpen className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>KML 추가 및 보관함</span>
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              외부에서 받은 .kml 또는 .kmz 파일을 추가하면 히스토리 지도에 포인트와 경로가 그대로 표시되며, 언제든 재다운로드·삭제할 수 있습니다.
            </p>
          </div>
          <div className="text-xs text-stone-500 dark:text-stone-400 tabular-nums whitespace-nowrap shrink-0">
            보관 파일 {uploadedKmlFiles.length}개 · 표시 중{' '}
            {uploadedKmlFiles.filter((k) => k.visibleOnMap).length}개
          </div>
        </div>

        {/* Upload / Dropzone Bar */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer?.files?.length) {
              handleImportFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-xl border-2 border-dashed p-4 transition flex flex-col md:flex-row md:items-center justify-between gap-3 ${
            isDragging
              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
              : 'border-stone-300 dark:border-stone-700 bg-stone-50/60 dark:bg-stone-950/50'
          }`}
        >
          <div className="space-y-1">
            <div className="text-xs sm:text-sm font-semibold text-stone-800 dark:text-stone-200">
              .kml / .kmz 파일을 선택하거나 이곳에 끌어다 놓으세요
            </div>
            <div className="text-[11px] text-stone-500 dark:text-stone-400">
              Google 지도, Maps.me, Google Earth 등에서 내보낸 KML 포인트를 그대로 불러옵니다.
            </div>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".kml,.kmz,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  handleImportFiles(e.target.files);
                }
              }}
            />

            <button
              id="btn-kml-upload"
              type="button"
              disabled={isImporting}
              onClick={() => {
                if (!canManageKml) {
                  onRequireLogin(
                    'KML 파일을 추가하려면 앱 사용 패스워드를 해제하거나 로그인해주세요.'
                  );
                  return;
                }
                fileInputRef.current?.click();
              }}
              className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-stone-800 hover:bg-stone-700 dark:bg-stone-100 dark:hover:bg-stone-200 text-white dark:text-stone-900 text-xs font-semibold transition cursor-pointer whitespace-nowrap"
            >
              {isImporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileUp className="w-4 h-4" />
              )}
              <span>KML 추가</span>
            </button>
          </div>
        </div>

        {/* Saved KML File List */}
        {uploadedKmlFiles.length === 0 ? (
          <div className="py-10 text-center space-y-2 text-stone-500 dark:text-stone-400">
            <p className="text-sm font-medium">저장된 KML이 없습니다.</p>
            <p className="text-xs">
              보유 중인 .kml 파일을 추가하거나 아래에서 국가별 KML을 다운로드해 히스토리 지도에 표시해보세요.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-stone-200 dark:divide-stone-800 rounded-xl border border-stone-200 dark:border-stone-800 overflow-hidden">
            {uploadedKmlFiles.map((item) => {
              const flag = getCountryFlagByCode(item.countryCode);
              const isConfirming = confirmDeleteId === item.id;
              let firstKmlCoord: { lat: number; lng: number } | null = null;
              try {
                const parsedItem = parseKmlContent(item.kmlContent);
                if (parsedItem.points[0]) {
                  firstKmlCoord = { lat: parsedItem.points[0].lat, lng: parsedItem.points[0].lng };
                } else if (parsedItem.paths[0]?.coordinates[0]) {
                  firstKmlCoord = {
                    lat: parsedItem.paths[0].coordinates[0][0],
                    lng: parsedItem.paths[0].coordinates[0][1],
                  };
                }
              } catch {}
              const hasFirstKmlCoord = hasValidCoordinates(firstKmlCoord?.lat, firstKmlCoord?.lng);

              return (
                <div
                  key={item.id}
                  className="p-3.5 sm:p-4 bg-white dark:bg-stone-900 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm shrink-0">{flag}</span>
                      <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100 truncate">
                        {item.name}
                      </h3>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-stone-400 tabular-nums">
                      <span>{item.country}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {item.sourceType === 'country_export' ? '국가별 지도' : '추가된 KML'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-stone-700 dark:text-stone-300 font-medium">
                        포인트 {item.pointsCount.toLocaleString()}개
                      </span>
                      {item.linesCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>경로 {item.linesCount}개</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{formatKmlBytes(item.byteSize)}</span>
                      {item.downloadCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 dark:text-emerald-400">
                            다운로드 {item.downloadCount}회
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {isConfirming ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDeleteRecord(item)}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                      >
                        삭제 확인
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 text-stone-700 dark:text-stone-300 text-xs font-medium hover:bg-stone-100 dark:hover:bg-stone-800 transition cursor-pointer whitespace-nowrap"
                      >
                        취소
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleVisibility(item)}
                        className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                          item.visibleOnMap
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300'
                            : 'bg-stone-100 dark:bg-stone-800 border-stone-300 dark:border-stone-700 text-stone-600 dark:text-stone-400'
                        }`}
                      >
                        {item.visibleOnMap ? (
                          <Eye className="w-3.5 h-3.5" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5" />
                        )}
                        <span>{item.visibleOnMap ? '지도 표시' : '숨김'}</span>
                      </button>

                      {hasFirstKmlCoord && firstKmlCoord && (
                        <a
                          href={buildGoogleMapsUrl(firstKmlCoord.lat, firstKmlCoord.lng, {
                            usePin: true,
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 text-xs font-semibold transition whitespace-nowrap"
                          title="구글맵에서 대표 위치 보기"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>구글맵</span>
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => handleReDownloadKml(item)}
                        className="min-h-[40px] w-[40px] inline-flex items-center justify-center rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-200 transition cursor-pointer"
                        title={item.downloadCount > 0 ? '재다운로드' : '다운로드'}
                        aria-label={item.downloadCount > 0 ? '재다운로드' : '다운로드'}
                      >
                        {item.downloadCount > 0 ? (
                          <RefreshCw className="w-4 h-4" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                      </button>

                      {canManageKml && (
                        <>
                          <button
                            type="button"
                            onClick={() => setEditingRecord(item)}
                            className="min-h-[40px] w-[40px] inline-flex items-center justify-center rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-200 transition cursor-pointer"
                            title="경로 수정"
                            aria-label="경로 수정"
                          >
                            <Edit3 className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="min-h-[40px] w-[40px] inline-flex items-center justify-center rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-600 dark:text-stone-300 hover:text-rose-600 dark:hover:text-rose-400 transition cursor-pointer"
                            title="삭제"
                            aria-label="삭제"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: Country-by-Country KML Map Download */}
      <section className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-stone-200/80 dark:border-stone-800">
          <div className="space-y-1">
            <h2 className="text-base sm:text-lg font-bold text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <Globe className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>국가별 지도 KML 다운로드</span>
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              다운로드할 국가를 선택한 뒤 KML 파일로 저장하고, 히스토리 지도에서 포인트를 바로 확인하거나 재다운·삭제할 수 있습니다.
            </p>
          </div>
          <div className="text-xs text-stone-500 dark:text-stone-400 tabular-nums whitespace-nowrap shrink-0">
            국가 {countryGroups.filter((g) => g.countryCode !== 'ALL').length}개 · 전체 포인트{' '}
            {diaries.length}개
          </div>
        </div>

        {!selectedCountryGroup ? (
          <div className="py-8 text-center text-xs sm:text-sm text-stone-500 dark:text-stone-400">
            위치 좌표가 포함된 여행 일기가 아직 없습니다. 일기를 작성하거나 위에서 KML 파일을 추가해보세요.
          </div>
        ) : (
          <div className="space-y-3">
            {/* Country selection dropdown & quick buttons */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              <label
                htmlFor="select-country-kml"
                className="text-xs font-semibold text-stone-700 dark:text-stone-300 shrink-0"
              >
                국가 선택
              </label>
              <select
                id="select-country-kml"
                aria-label="다운로드할 국가 선택"
                value={selectedCountryGroup.countryCode}
                onChange={(e) => {
                  setConfirmDeleteId(null);
                  setSelectedCountryCode(e.target.value);
                }}
                className="w-full sm:w-auto sm:min-w-[260px] min-h-[42px] px-3 py-2 rounded-xl border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100 text-xs sm:text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-amber-500/40"
              >
                {countryGroups.map((g) => (
                  <option key={g.countryCode} value={g.countryCode}>
                    {g.flag} {g.country} ({g.pointsCount.toLocaleString()}포인트 · 약{' '}
                    {g.distanceKm.toLocaleString()} km)
                  </option>
                ))}
              </select>
            </div>

            {/* Selected Country KML Card */}
            {(() => {
              const group = selectedCountryGroup;
              const saved = group.savedRecord;
              const isBusy = busyCountryCode === group.countryCode;
              const hasDownloaded = Boolean(saved && saved.downloadCount > 0);
              const isConfirmingDelete = Boolean(saved && confirmDeleteId === saved.id);

              return (
                <div className="rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/80 dark:bg-stone-950/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-lg shrink-0">{group.flag}</span>
                      <h3 className="text-sm sm:text-base font-bold text-stone-900 dark:text-stone-100 truncate">
                        {group.country}
                      </h3>
                      <span className="text-xs font-semibold text-amber-700 dark:text-amber-400 tabular-nums whitespace-nowrap shrink-0">
                        {group.pointsCount.toLocaleString()}포인트
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-stone-500 dark:text-stone-400 tabular-nums">
                      <span>약 {group.distanceKm.toLocaleString()} km</span>
                      <span aria-hidden="true">·</span>
                      <span>{group.dateRange}</span>
                    </div>

                    <div className="text-xs text-stone-500 dark:text-stone-400 tabular-nums">
                      {hasDownloaded && saved ? (
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                          다운완료 ({saved.downloadCount}회) ·{' '}
                          {saved.lastDownloadedAt
                            ? new Date(saved.lastDownloadedAt).toLocaleDateString()
                            : ''}
                        </span>
                      ) : saved ? (
                        <span>지도 보관함에 저장됨</span>
                      ) : (
                        <span>미다운로드</span>
                      )}
                    </div>
                  </div>

                  {isConfirmingDelete && saved ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDeleteRecord(saved)}
                        className="min-h-[42px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                      >
                        삭제 확인
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[42px] px-3.5 py-2 rounded-lg border border-stone-300 dark:border-stone-700 text-stone-700 dark:text-stone-300 text-xs font-medium hover:bg-stone-100 dark:hover:bg-stone-800 transition cursor-pointer whitespace-nowrap"
                      >
                        취소
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                      <button
                        id="btn-download-selected-country-kml"
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDownloadCountryKml(group)}
                        className="flex-1 sm:flex-none min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : hasDownloaded ? (
                          <RefreshCw className="w-3.5 h-3.5" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>{hasDownloaded ? '재다운' : 'KML 다운로드'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleViewCountryOnMap(group)}
                        className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-200 text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                        title="히스토리 지도에서 포인트 보기"
                      >
                        <MapPin className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>지도 보기</span>
                      </button>

                      {group.diaries[0] &&
                        hasValidCoordinates(
                          group.diaries[0].location?.lat,
                          group.diaries[0].location?.lng
                        ) && (
                          <a
                            href={buildGoogleMapsUrl(
                              group.diaries[0].location.lat,
                              group.diaries[0].location.lng,
                              { usePin: true }
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 text-xs font-semibold transition whitespace-nowrap shrink-0"
                            title="구글맵에서 대표 위치 보기"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>구글맵</span>
                          </a>
                        )}

                      {saved && canManageKml && (
                        <>
                          <button
                            type="button"
                            onClick={() => setEditingRecord(saved)}
                            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-200 text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                            title="경로·위치·설명·순서 수정"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            <span>수정</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(saved.id)}
                            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-stone-600 dark:text-stone-300 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                            title="저장된 국가 KML 삭제"
                            aria-label={`${group.country} KML 삭제`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>삭제</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </section>

      <KmlEditorModal
        isOpen={Boolean(editingRecord)}
        record={editingRecord}
        onClose={() => setEditingRecord(null)}
        onSave={async (updatedRecord) => {
          await onSaveKml(updatedRecord);
          showStatus(
            'success',
            `"${updatedRecord.name}" KML 경로(위치·설명·순서)를 저장했습니다.`
          );
        }}
      />
    </div>
  );
};
