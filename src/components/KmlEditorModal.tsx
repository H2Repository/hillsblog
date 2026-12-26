import React, { useEffect, useState } from 'react';
import { KmlFileRecord, KmlPathFeature, KmlPointFeature } from '../types';
import {
  buildEditedKmlXml,
  KNOWN_COUNTRIES,
  parseKmlContent,
} from '../utils/kml';
import {
  buildGoogleMapsUrl,
  getCurrentGpsPosition,
  hasValidCoordinates,
} from '../utils/geo';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Crosshair,
  ExternalLink,
  Loader2,
  MapPin,
  Plus,
  Route,
  Save,
  Trash2,
  X,
} from 'lucide-react';

interface KmlEditorModalProps {
  isOpen: boolean;
  record: KmlFileRecord | null;
  onClose: () => void;
  onSave: (updatedRecord: KmlFileRecord) => Promise<void>;
}

export const KmlEditorModal: React.FC<KmlEditorModalProps> = ({
  isOpen,
  record,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [countryCode, setCountryCode] = useState('OTHER');
  const [country, setCountry] = useState('기타 지역');
  const [points, setPoints] = useState<KmlPointFeature[]>([]);
  const [paths, setPaths] = useState<KmlPathFeature[]>([]);
  const [rebuildRouteFromPoints, setRebuildRouteFromPoints] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [locatingIdx, setLocatingIdx] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !record) return;
    setName(record.name || '');
    setCountryCode(record.countryCode || 'OTHER');
    setCountry(record.country || '기타 지역');
    setErrorMsg(null);

    try {
      const parsed = parseKmlContent(record.kmlContent);
      setPoints(parsed.points.map((pt) => ({ ...pt })));
      setPaths(parsed.paths.map((p) => ({ ...p, coordinates: [...p.coordinates] })));
      setRebuildRouteFromPoints(
        record.sourceType === 'country_export' ||
          parsed.paths.some((p) => !p.isPolygon) ||
          parsed.points.length >= 2
      );
    } catch (err: any) {
      setPoints([]);
      setPaths([]);
      setErrorMsg(err?.message || 'KML 데이터를 불러오지 못했습니다.');
    }
  }, [isOpen, record]);

  if (!isOpen || !record) return null;

  const movePoint = (idx: number, direction: -1 | 1) => {
    const target = idx + direction;
    if (target < 0 || target >= points.length) return;
    setPoints((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const reverseAllPoints = () => {
    setPoints((prev) => [...prev].reverse());
  };

  const updatePointField = <K extends keyof KmlPointFeature>(
    idx: number,
    key: K,
    value: KmlPointFeature[K]
  ) => {
    setPoints((prev) =>
      prev.map((pt, i) => (i === idx ? { ...pt, [key]: value } : pt))
    );
  };

  const deletePoint = (idx: number) => {
    setPoints((prev) => prev.filter((_, i) => i !== idx));
  };

  const addPoint = () => {
    const last = points[points.length - 1];
    const baseLat = last ? last.lat : 17.9757;
    const baseLng = last ? last.lng : 102.6331;
    setPoints((prev) => [
      ...prev,
      {
        id: `kml-pt-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `새 포인트 ${prev.length + 1}`,
        description: '',
        lat: Number(baseLat.toFixed(6)),
        lng: Number(baseLng.toFixed(6)),
      },
    ]);
  };

  const applyCurrentGpsToPoint = async (idx: number) => {
    setLocatingIdx(idx);
    setErrorMsg(null);
    try {
      const pos = await getCurrentGpsPosition();
      setPoints((prev) =>
        prev.map((pt, i) =>
          i === idx
            ? {
                ...pt,
                lat: Number(pos.lat.toFixed(6)),
                lng: Number(pos.lng.toFixed(6)),
              }
            : pt
        )
      );
    } catch (err: any) {
      setErrorMsg(err?.message || '현재 GPS 위치를 가져오지 못했습니다.');
    } finally {
      setLocatingIdx(null);
    }
  };

  const updatePathField = <K extends keyof KmlPathFeature>(
    idx: number,
    key: K,
    value: KmlPathFeature[K]
  ) => {
    setPaths((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, [key]: value } : p))
    );
  };

  const reversePathCoordinates = (idx: number) => {
    setPaths((prev) =>
      prev.map((p, i) =>
        i === idx ? { ...p, coordinates: [...p.coordinates].reverse() } : p
      )
    );
  };

  const deletePath = (idx: number) => {
    setPaths((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async () => {
    const validPoints = points.filter(
      (pt) =>
        Number.isFinite(pt.lat) &&
        Number.isFinite(pt.lng) &&
        pt.lat >= -90 &&
        pt.lat <= 90 &&
        pt.lng >= -180 &&
        pt.lng <= 180 &&
        (pt.lat !== 0 || pt.lng !== 0)
    );

    if (validPoints.length === 0 && paths.length === 0) {
      setErrorMsg('최소 1개 이상의 유효한 포인트 또는 경로가 필요합니다.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);
    try {
      const trimmedName = name.trim() || record.name;
      const kmlContent = buildEditedKmlXml({
        documentName: trimmedName,
        country,
        points: validPoints,
        paths,
        rebuildRouteFromPoints: rebuildRouteFromPoints && validPoints.length >= 2,
      });
      const parsed = parseKmlContent(kmlContent);
      const now = Date.now();
      const updatedRecord: KmlFileRecord = {
        ...record,
        name: trimmedName,
        country,
        countryCode,
        kmlContent,
        pointsCount: parsed.points.length,
        linesCount: parsed.paths.length,
        byteSize: new Blob([kmlContent]).size,
        updatedAt: now,
      };
      await onSave(updatedRecord);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'KML 수정 저장 중 오류가 발생했습니다.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-950/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kml-editor-modal-title"
    >
      <div className="w-full sm:max-w-4xl lg:max-w-5xl max-h-[92dvh] bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-stone-200 dark:border-stone-800 flex items-center justify-between gap-3 shrink-0 bg-stone-50 dark:bg-stone-950/70">
          <div className="min-w-0">
            <h3
              id="kml-editor-modal-title"
              className="text-sm sm:text-base font-bold text-stone-900 dark:text-stone-100 truncate"
            >
              KML 경로 및 포인트 수정 (위치 · 설명 · 순서)
            </h3>
            <p className="text-[11px] text-stone-500 dark:text-stone-400 truncate">
              {record.fileName}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 hover:bg-stone-200/70 dark:hover:bg-stone-800 cursor-pointer shrink-0"
            aria-label="닫기"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sticky Top Bar: Map Name & Add Point button */}
        <div className="sticky top-0 z-20 bg-white/95 dark:bg-stone-900/95 backdrop-blur-md px-4 py-3 border-b border-stone-200 dark:border-stone-800 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shrink-0 text-[11px]">
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <label className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 shrink-0">
              지도 이름
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="flex-1 min-w-0 h-[34px] px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-[11px] font-medium"
              placeholder="KML 지도 이름"
            />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {points.length >= 2 && (
              <button
                type="button"
                onClick={reverseAllPoints}
                className="h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200 text-[11px] font-semibold cursor-pointer"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>순서 뒤집기</span>
              </button>
            )}
            <button
              type="button"
              onClick={addPoint}
              className="h-[34px] inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-stone-800 hover:bg-stone-700 dark:bg-stone-100 dark:hover:bg-stone-200 text-white dark:text-stone-900 text-[11px] font-semibold cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>포인트 추가</span>
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-[11px]">
          {errorMsg && (
            <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 text-[11px] font-medium">
              {errorMsg}
            </div>
          )}

          {/* Rebuild route line checkbox */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/70 dark:bg-stone-950/50 cursor-pointer text-[11px]">
            <input
              type="checkbox"
              checked={rebuildRouteFromPoints}
              onChange={(e) => setRebuildRouteFromPoints(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-amber-600 rounded"
            />
            <div className="space-y-0.5 text-[11px]">
              <span className="font-semibold text-stone-800 dark:text-stone-200 block text-[11px]">
                포인트 순서·위치 변경에 맞춰 이동 경로(선) 자동 연결
              </span>
              <span className="text-[11px] text-stone-500 dark:text-stone-400 block">
                체크 시 저장할 때 1번부터 마지막 포인트 순서대로 이동 경로 선을 다시 생성합니다.
              </span>
            </div>
          </label>

          {/* Points Section */}
          <div className="space-y-2.5 text-[11px]">
            <div className="flex items-center justify-between">
              <h4 className="text-[11px] font-bold text-stone-900 dark:text-stone-100 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>포인트 목록 ({points.length}개)</span>
              </h4>
            </div>

            {points.length === 0 ? (
              <div className="py-6 text-center text-[11px] text-stone-500 dark:text-stone-400 border border-dashed border-stone-300 dark:border-stone-700 rounded-xl">
                포인트가 없습니다. &ldquo;포인트 추가&rdquo;를 눌러 추가할 수 있습니다.
              </div>
            ) : (
              <div className="space-y-2.5">
                {points.map((pt, idx) => (
                  <div
                    key={pt.id || idx}
                    className="p-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/70 dark:bg-stone-950/50 space-y-2 text-[11px]"
                  >
                    {/* Point row top bar: Number, Name, Order controls, Delete */}
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="min-w-[24px] h-[24px] px-1 rounded-full bg-teal-700 text-white text-[11px] font-extrabold flex items-center justify-center shrink-0 tabular-nums">
                        {idx + 1}
                      </span>

                      <input
                        type="text"
                        value={pt.name}
                        onChange={(e) => updatePointField(idx, 'name', e.target.value)}
                        className="flex-1 min-w-0 h-[34px] px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-[11px] font-semibold"
                        placeholder={`포인트 ${idx + 1} 이름`}
                      />

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => movePoint(idx, -1)}
                          className="p-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 disabled:opacity-35 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200 cursor-pointer"
                          title="순서 위로"
                          aria-label="순서 위로"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === points.length - 1}
                          onClick={() => movePoint(idx, 1)}
                          className="p-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 disabled:opacity-35 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200 cursor-pointer"
                          title="순서 아래로"
                          aria-label="순서 아래로"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deletePoint(idx)}
                          className="p-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900 text-rose-600 dark:text-rose-400 font-bold cursor-pointer"
                          title="포인트 삭제"
                          aria-label="포인트 삭제"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Row 1: Description in one line */}
                    <div className="flex items-center gap-2 text-[11px] pl-[30px]">
                      <label className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 shrink-0">
                        설명
                      </label>
                      <input
                        type="text"
                        value={pt.description || ''}
                        onChange={(e) => updatePointField(idx, 'description', e.target.value)}
                        placeholder="위치 메모나 설명을 입력하세요..."
                        className="flex-1 min-w-0 h-[32px] px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-800 dark:text-stone-200 text-[11px]"
                      />
                    </div>

                    {/* Row 2: Lat, Lng, GPS in one row */}
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-center text-[11px] pl-[30px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <label className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 shrink-0">
                          위도
                        </label>
                        <input
                          type="number"
                          step="0.00001"
                          value={Number.isFinite(pt.lat) ? pt.lat : ''}
                          onChange={(e) =>
                            updatePointField(idx, 'lat', parseFloat(e.target.value) || 0)
                          }
                          className="w-full h-[32px] px-2 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-800 dark:text-stone-200 text-[11px] tabular-nums"
                        />
                      </div>

                      <div className="flex items-center gap-1.5 min-w-0">
                        <label className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 shrink-0">
                          경도
                        </label>
                        <input
                          type="number"
                          step="0.00001"
                          value={Number.isFinite(pt.lng) ? pt.lng : ''}
                          onChange={(e) =>
                            updatePointField(idx, 'lng', parseFloat(e.target.value) || 0)
                          }
                          className="w-full h-[32px] px-2 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-800 dark:text-stone-200 text-[11px] tabular-nums"
                        />
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={locatingIdx === idx}
                          onClick={() => applyCurrentGpsToPoint(idx)}
                          className="h-[32px] inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300 text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                        >
                          {locatingIdx === idx ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Crosshair className="w-3.5 h-3.5" />
                          )}
                          <span>현재 GPS</span>
                        </button>
                        {hasValidCoordinates(pt.lat, pt.lng) && (
                          <a
                            href={buildGoogleMapsUrl(pt.lat, pt.lng, { usePin: true })}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="h-[32px] inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold whitespace-nowrap"
                            title="이 KML 포인트를 구글맵으로 보기"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>구글맵</span>
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Existing Paths Section (if not auto-rebuilt, or polygons / named tracks) */}
          {paths.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-stone-200 dark:border-stone-800">
              <h4 className="text-[13px] font-bold text-stone-900 dark:text-stone-100 flex items-center gap-1.5">
                <Route className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>저장된 선/영역 경로 ({paths.length}개)</span>
              </h4>
              <div className="space-y-2">
                {paths.map((path, idx) => (
                  <div
                    key={path.id || idx}
                    className="p-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/70 dark:bg-stone-950/50 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={path.name}
                        onChange={(e) => updatePathField(idx, 'name', e.target.value)}
                        className="flex-1 min-w-0 min-h-[36px] px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-[13px] font-semibold"
                        placeholder="경로 이름"
                      />
                      <span className="text-[13px] text-stone-500 dark:text-stone-400 tabular-nums shrink-0">
                        {path.coordinates.length}점
                      </span>
                      <button
                        type="button"
                        onClick={() => reversePathCoordinates(idx)}
                        className="px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-[13px] font-medium hover:bg-stone-100 dark:hover:bg-stone-800 cursor-pointer shrink-0"
                        title="경로 방향 뒤집기"
                      >
                        역순
                      </button>
                      <button
                        type="button"
                        onClick={() => deletePath(idx)}
                        className="p-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-500 hover:text-rose-600 cursor-pointer shrink-0"
                        title="경로 삭제"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={path.description || ''}
                      onChange={(e) => updatePathField(idx, 'description', e.target.value)}
                      placeholder="경로 설명"
                      className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-800 dark:text-stone-200 text-[13px]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-stone-200 dark:border-stone-800 bg-stone-50 dark:bg-stone-950/70 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-stone-300 dark:border-stone-700 text-stone-700 dark:text-stone-300 text-xs font-semibold hover:bg-stone-100 dark:hover:bg-stone-800 cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
          >
            {isSaving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>수정 저장</span>
          </button>
        </div>
      </div>
    </div>
  );
};
