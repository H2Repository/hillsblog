import React, { useEffect, useRef, useState, useMemo } from 'react';
import L from 'leaflet';
import { DiaryEntry, KmlFileRecord, KmlPointFeature, ParsedKmlData } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { getLocalizedDiary } from '../utils/translationService';
import { useTranslationVersion } from '../utils/translationService';
import {
  buildGoogleMapsUrl,
  getCurrentGpsPosition,
  getCurrentGpsPositionFast,
  getLastKnownGps,
  GpsResult,
  hasValidCoordinates,
  reverseGeocode,
  saveLastKnownGps,
} from '../utils/geo';
import { filterValidPhotos } from '../utils/storage';
import { getCompactDisplayUrl, useDisplayImageUrl } from '../utils/imageDisplay';
import { sortDiariesChronological, useRoadDistances } from '../services/roadDistanceService';
import {
  KNOWN_COUNTRIES,
  buildEditedKmlXml,
  detectCountryFromDiary,
  getCountryFlagByCode,
  parseKmlContent,
} from '../utils/kml';
import {
  OfflineCountryMapRecord,
  OfflineMapResolution,
  OfflineTileDownloadProgress,
  OSM_TILE_MAX_ENTRIES,
  clearOfflineTileCache,
  collectBoundsTileCoords,
  collectCountryTileCoords,
  collectRouteTileCoords,
  createOfflineOsmTileLayer,
  deleteOfflineCountryMap,
  downloadOfflineTiles,
  getCachedOfflineTileCountFast,
  getCountryOfflineBounds,
  getOfflineTileCount,
  getSavedOfflineCountryMaps,
  saveOfflineCountryMapRecord,
} from '../utils/offlineMapTiles';
import {
  MapPin,
  Navigation,
  Layers,
  ChevronRight,
  Loader2,
  Eye,
  EyeOff,
  Download,
  Trash2,
  FileUp,
  FolderOpen,
  X,
  Maximize2,
  Minimize2,
  CloudDownload,
  WifiOff,
  CheckCircle2,
  Globe,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';

interface TravelMapViewProps {
  diaries: DiaryEntry[];
  onSelectDiary: (diary: DiaryEntry) => void;
  selectedDiaryId?: string | null;
  kmlFiles?: KmlFileRecord[];
  focusedKmlId?: string | null;
  onClearFocusedKml?: () => void;
  canManageKml?: boolean;
  isAdmin?: boolean;
  onToggleKmlVisibility?: (kmlId: string, visible: boolean) => Promise<void>;
  onSaveKml?: (record: KmlFileRecord) => Promise<void>;
  onDownloadKml?: (record: KmlFileRecord) => Promise<void>;
  onDeleteKml?: (kmlId: string) => Promise<void>;
  onImportKmlFiles?: (files: FileList | File[]) => Promise<void>;
  onOpenKmlManager?: () => void;
}

const KML_LAYER_COLORS = ['#0d9488', '#0284c7', '#7c3aed', '#e11d48', '#16a34a', '#4f46e5'];

function calculateExactDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistanceLabel(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '-';
  if (km < 1) {
    return `${Math.round(km * 1000).toLocaleString()} m`;
  }
  if (km < 100) {
    return `${km.toFixed(2)} km`;
  }
  return `${km.toFixed(1)} km`;
}

function formatElapsedTimeLabel(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return '0';
  return String(Math.floor(elapsedMs / 60000));
}

interface KmlPopupHandles {
  root: HTMLElement;
  prevClickedDistEl?: HTMLElement;
  currentDistEl?: HTMLElement;
}

function createSafeKmlPopupNode(params: {
  kmlName: string;
  country: string;
  countryCode: string;
  pointName: string;
  pointNumber?: number;
  previousPointNumber?: number;
  previousPointName?: string;
  previousDistanceKm?: number | null;
  folder?: string;
  description?: string;
  lat?: number;
  lng?: number;
  googleMapsLat?: number;
  googleMapsLng?: number;
  accentColor: string;
}): KmlPopupHandles {
  const root = document.createElement('div');
  root.style.fontFamily = 'inherit';
  root.style.minWidth = '205px';
  root.style.maxWidth = '270px';

  const meta = document.createElement('div');
  meta.style.fontSize = '11px';
  meta.style.fontWeight = '700';
  meta.style.color = params.accentColor;
  meta.style.marginBottom = '3px';
  const seqPrefix = params.pointNumber ? `#${params.pointNumber} · ` : '';
  meta.textContent = `${seqPrefix}${getCountryFlagByCode(params.countryCode)} ${params.country} · ${params.kmlName}`;
  root.appendChild(meta);

  const title = document.createElement('div');
  title.className = 'travel-popup-title';
  title.style.fontSize = '14px';
  title.style.fontWeight = '700';
  title.style.lineHeight = '1.3';
  title.style.marginBottom = '4px';
  title.textContent = params.pointName;
  root.appendChild(title);

  if (params.folder) {
    const folderEl = document.createElement('div');
    folderEl.className = 'travel-popup-region';
    folderEl.style.fontSize = '11px';
    folderEl.style.marginBottom = '4px';
    folderEl.textContent = `📁 ${params.folder}`;
    root.appendChild(folderEl);
  }

  if (params.description) {
    const descEl = document.createElement('div');
    descEl.className = 'travel-popup-region';
    descEl.style.fontSize = '12px';
    descEl.style.lineHeight = '1.4';
    descEl.style.whiteSpace = 'pre-line';
    descEl.style.maxHeight = '95px';
    descEl.style.overflowY = 'auto';
    descEl.style.marginBottom = '4px';
    descEl.textContent = params.description.slice(0, 320);
    root.appendChild(descEl);
  }

  let prevClickedDistEl: HTMLElement | undefined;
  let currentDistEl: HTMLElement | undefined;

  if (typeof params.lat === 'number' && typeof params.lng === 'number') {
    const coordEl = document.createElement('div');
    coordEl.style.fontSize = '11px';
    coordEl.style.opacity = '0.75';
    coordEl.style.fontVariantNumeric = 'tabular-nums';
    coordEl.textContent = `${params.lat.toFixed(5)}, ${params.lng.toFixed(5)}`;
    root.appendChild(coordEl);

    const distBox = document.createElement('div');
    distBox.className =
      'mt-1.5 p-2 rounded-lg bg-stone-100/90 dark:bg-stone-800/80 border border-stone-200 dark:border-stone-700 text-stone-800 dark:text-stone-100 space-y-1';
    distBox.style.fontSize = '11px';
    distBox.style.lineHeight = '1.35';
    distBox.style.fontVariantNumeric = 'tabular-nums';

    const prevSeqEl = document.createElement('div');
    prevSeqEl.style.fontWeight = '600';
    if (
      typeof params.previousDistanceKm === 'number' &&
      typeof params.previousPointNumber === 'number'
    ) {
      const prevLabel = params.previousPointName
        ? `#${params.previousPointNumber}(${params.previousPointName})`
        : `#${params.previousPointNumber}`;
      prevSeqEl.textContent = `이전 위치 ${prevLabel} → 거리: ${formatDistanceLabel(params.previousDistanceKm)}`;
    } else {
      prevSeqEl.textContent = '이전 위치 → 거리: 첫 번째 포인트';
    }
    distBox.appendChild(prevSeqEl);

    prevClickedDistEl = document.createElement('div');
    prevClickedDistEl.style.display = 'none';
    prevClickedDistEl.style.fontWeight = '600';
    distBox.appendChild(prevClickedDistEl);

    currentDistEl = document.createElement('div');
    currentDistEl.style.fontWeight = '700';
    currentDistEl.textContent = '현재 위치 → 거리: 확인 중...';
    distBox.appendChild(currentDistEl);

    root.appendChild(distBox);
  }

  const gmapsLat = typeof params.googleMapsLat === 'number' ? params.googleMapsLat : params.lat;
  const gmapsLng = typeof params.googleMapsLng === 'number' ? params.googleMapsLng : params.lng;
  if (hasValidCoordinates(gmapsLat, gmapsLng)) {
    const gmapsLink = document.createElement('a');
    gmapsLink.href = buildGoogleMapsUrl(gmapsLat!, gmapsLng!, { usePin: true });
    gmapsLink.target = '_blank';
    gmapsLink.rel = 'noopener noreferrer';
    gmapsLink.textContent = '구글맵으로 보기 ↗';
    gmapsLink.style.display = 'inline-flex';
    gmapsLink.style.alignItems = 'center';
    gmapsLink.style.justifyContent = 'center';
    gmapsLink.style.width = '100%';
    gmapsLink.style.marginTop = '6px';
    gmapsLink.style.padding = '5px 10px';
    gmapsLink.style.borderRadius = '6px';
    gmapsLink.style.background = '#059669';
    gmapsLink.style.color = '#ffffff';
    gmapsLink.style.fontSize = '11px';
    gmapsLink.style.fontWeight = '600';
    gmapsLink.style.textDecoration = 'none';
    root.appendChild(gmapsLink);
  }

  return { root, prevClickedDistEl, currentDistEl };
}

const MapSidebarThumb: React.FC<{ src: string; onError: () => void }> = ({ src, onError }) => {
  const displayUrl = useDisplayImageUrl(src, 140, 0.7);
  if (!displayUrl) {
    return <div className="w-full h-full bg-stone-200 dark:bg-stone-800 animate-pulse" />;
  }
  return (
    <img
      src={displayUrl}
      alt=""
      className="w-full h-full object-cover"
      loading="lazy"
      decoding="async"
      onError={onError}
    />
  );
};

export const TravelMapView: React.FC<TravelMapViewProps> = ({
  diaries,
  onSelectDiary,
  selectedDiaryId,
  kmlFiles = [],
  focusedKmlId = null,
  onClearFocusedKml,
  canManageKml = false,
  onToggleKmlVisibility,
  onSaveKml,
  onDownloadKml,
  onDeleteKml,
  onImportKmlFiles,
  onOpenKmlManager,
}) => {
  const { t, language } = useLanguage();
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersRef = useRef<{ [id: string]: L.Marker }>({});
  const kmlLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const kmlMarkersByKeyRef = useRef<Record<string, L.Layer>>({});
  const polylineRef = useRef<L.Polyline | null>(null);
  const currentGpsMarkerRef = useRef<L.Marker | null>(null);
  const lastLiveGpsRef = useRef<GpsResult | null>(null);
  const lastClickedKmlPointRef = useRef<{
    key: string;
    pointNumber: number;
    name: string;
    lat: number;
    lng: number;
  } | null>(null);
  const activeKmlPopupRef = useRef<{
    key: string;
    lat: number;
    lng: number;
    el: HTMLElement | null;
  } | null>(null);
  const kmlUploadInputRef = useRef<HTMLInputElement>(null);
  const locateMeButtonRef = useRef<HTMLButtonElement>(null);
  const isAutoLocateClickRef = useRef(false);
  const isLocatingRef = useRef(false);
  const lastLocateRunAtRef = useRef<number>(Date.now());
  const lastUserActionAtRef = useRef<number>(Date.now());
  const autoTrackActiveRef = useRef(false);
  const autoTrackResetOnNextRef = useRef(true);
  const autoTrackLastPointRef = useRef<{ lat: number; lng: number } | null>(null);
  const autoTrackDistanceKmRef = useRef(0);
  const autoTrackStartAtRef = useRef<number | null>(null);
  const lastKmlDragEndAtRef = useRef(0);
  const onSaveKmlRef = useRef(onSaveKml);
  onSaveKmlRef.current = onSaveKml;
  const canManageKmlRef = useRef(canManageKml);
  canManageKmlRef.current = canManageKml;
  const [kmlDragNotice, setKmlDragNotice] = useState<{
    text: string;
    tone: 'holding' | 'dragging' | 'saved' | 'error';
  } | null>(null);
  const kmlDragNoticeTimerRef = useRef<number | null>(null);
  const [showAutoLocateIntro, setShowAutoLocateIntro] = useState(false);
  const [activeGoogleMapsTarget, setActiveGoogleMapsTarget] = useState<{
    key: string;
    lat: number;
    lng: number;
  } | null>(null);
  const [mapViewportCenter, setMapViewportCenter] = useState<{
    lat: number;
    lng: number;
    zoom: number;
  } | null>(null);
  const translationVersion = useTranslationVersion();
  const hasInitialFitRef = useRef(false);
  const prevSelectedIdRef = useRef<string | null>(null);

  // Localize diaries
  const localizedDiaries = useMemo(() => {
    return diaries.map((d) => getLocalizedDiary(d, language));
  }, [diaries, language, translationVersion]);

  // Sort diaries chronologically for travel route
  const sortedDiaries = useMemo(() => {
    return sortDiariesChronological(localizedDiaries);
  }, [localizedDiaries]);

  // Reversed list for the side itinerary (newest first)
  const listDiaries = useMemo(() => {
    return [...sortedDiaries].reverse();
  }, [sortedDiaries]);

  // Parse KML files safely
  const parsedKmlLayers = useMemo(() => {
    return kmlFiles.map((record, idx) => {
      let parsed: ParsedKmlData = { points: [], paths: [] };
      try {
        parsed = parseKmlContent(record.kmlContent);
      } catch {}
      const color = KML_LAYER_COLORS[idx % KML_LAYER_COLORS.length];
      return { record, parsed, color };
    });
  }, [kmlFiles]);

  const visibleKmlLayers = useMemo(
    () => parsedKmlLayers.filter((item) => item.record.visibleOnMap),
    [parsedKmlLayers]
  );

  const visibleKmlPointsList = useMemo(() => {
    const items: Array<{
      key: string;
      kmlId: string;
      kmlName: string;
      country: string;
      countryCode: string;
      color: string;
      point: KmlPointFeature;
    }> = [];
    visibleKmlLayers.forEach(({ record, parsed, color }) => {
      parsed.points.forEach((pt, idx) => {
        items.push({
          key: `${record.id}::${pt.id || idx}`,
          kmlId: record.id,
          kmlName: record.name,
          country: record.country,
          countryCode: record.countryCode,
          color,
          point: pt,
        });
      });
    });
    return items;
  }, [visibleKmlLayers]);

  const [isLocating, setIsLocating] = useState(false);
  const [failedPhotoKeys, setFailedPhotoKeys] = useState<Record<string, boolean>>({});
  const [locateError, setLocateError] = useState<string | null>(null);
  const [isKmlPanelOpen, setIsKmlPanelOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'diaries' | 'kml'>('diaries');
  const [confirmDeleteKmlId, setConfirmDeleteKmlId] = useState<string | null>(null);
  const [isMapExpanded, setIsMapExpanded] = useState(false);
  const isMapExpandedRef = useRef(false);
  const [zoomLevel, setZoomLevel] = useState<number>(13);
  const [isOfflinePanelOpen, setIsOfflinePanelOpen] = useState(false);
  const [cachedTileCount, setCachedTileCount] = useState<number>(() => getCachedOfflineTileCountFast());
  const isSmallDiaryPin = zoomLevel < 9;
  const isSmallKmlPin = zoomLevel < 11;
  const [isDownloadingTiles, setIsDownloadingTiles] = useState(false);
  const [tileDownloadProgress, setTileDownloadProgress] = useState<OfflineTileDownloadProgress | null>(null);
  const [offlineMapNotice, setOfflineMapNotice] = useState<string | null>(null);
  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const tileDownloadAbortRef = useRef<AbortController | null>(null);

  const offlineCountryOptions = useMemo(() => {
    const map = new Map<
      string,
      {
        code: string;
        name: string;
        flag: string;
        diaryCount: number;
        kmlCount: number;
        standalonePoints: Array<[number, number]>;
        routeSegments: Array<Array<[number, number]>>;
      }
    >();

    const ensureEntry = (code: string, name: string, flag: string) => {
      const upper = (code || 'OTHER').toUpperCase();
      let entry = map.get(upper);
      if (!entry) {
        entry = {
          code: upper,
          name,
          flag,
          diaryCount: 0,
          kmlCount: 0,
          standalonePoints: [],
          routeSegments: [],
        };
        map.set(upper, entry);
      }
      return entry;
    };

    const diaryCoordsByCountry = new Map<string, Array<[number, number]>>();
    sortedDiaries.forEach((diary) => {
      const lat = diary.location?.lat;
      const lng = diary.location?.lng;
      if (typeof lat !== 'number' || typeof lng !== 'number' || (lat === 0 && lng === 0)) return;
      const detected = detectCountryFromDiary(diary);
      const entry = ensureEntry(detected.countryCode, detected.country, detected.flag);
      entry.diaryCount += 1;
      entry.standalonePoints.push([lat, lng]);
      const list = diaryCoordsByCountry.get(entry.code) || [];
      list.push([lat, lng]);
      diaryCoordsByCountry.set(entry.code, list);
    });
    diaryCoordsByCountry.forEach((coords, code) => {
      const entry = map.get(code);
      if (entry && coords.length > 1) {
        entry.routeSegments.push(coords);
      }
    });

    parsedKmlLayers.forEach(({ record, parsed }) => {
      const code = (record.countryCode || 'OTHER').toUpperCase();
      const entry = ensureEntry(
        code,
        record.country || code,
        getCountryFlagByCode(code)
      );
      entry.kmlCount += 1;
      parsed.points.forEach((pt) => entry.standalonePoints.push([pt.lat, pt.lng]));
      parsed.paths.forEach((path) => {
        if (path.coordinates.length > 0) {
          entry.routeSegments.push(path.coordinates);
        }
      });
    });

    const activeCountries = Array.from(map.values()).sort(
      (a, b) => b.diaryCount + b.kmlCount - (a.diaryCount + a.kmlCount)
    );
    const presetCountries = KNOWN_COUNTRIES.filter((c) => !map.has(c.code)).map((c) => ({
      code: c.code,
      name: c.nameKo,
      flag: c.flag,
      diaryCount: 0,
      kmlCount: 0,
      standalonePoints: [] as Array<[number, number]>,
      routeSegments: [] as Array<Array<[number, number]>>,
    }));

    return { activeCountries, presetCountries, byCode: map };
  }, [sortedDiaries, parsedKmlLayers]);

  const [selectedOfflineCountryCode, setSelectedOfflineCountryCode] = useState<string>('KR');
  const [offlineResolution, setOfflineResolution] = useState<OfflineMapResolution>('7x');
  const [savedCountryMaps, setSavedCountryMaps] = useState<OfflineCountryMapRecord[]>([]);
  const [confirmDeleteOfflineCountryCode, setConfirmDeleteOfflineCountryCode] = useState<string | null>(null);
  const [confirmClearOfflineTiles, setConfirmClearOfflineTiles] = useState(false);

  useEffect(() => {
    const allCodes = new Set([
      ...offlineCountryOptions.activeCountries.map((c) => c.code),
      ...offlineCountryOptions.presetCountries.map((c) => c.code),
    ]);
    if (!allCodes.has(selectedOfflineCountryCode)) {
      const first =
        offlineCountryOptions.activeCountries[0]?.code ||
        offlineCountryOptions.presetCountries[0]?.code ||
        'KR';
      setSelectedOfflineCountryCode(first);
    } else if (
      offlineCountryOptions.activeCountries.length > 0 &&
      selectedOfflineCountryCode === 'KR' &&
      !offlineCountryOptions.activeCountries.some((c) => c.code === 'KR')
    ) {
      setSelectedOfflineCountryCode(offlineCountryOptions.activeCountries[0].code);
    }
  }, [offlineCountryOptions, selectedOfflineCountryCode]);

  const {
    cumulativeDistanceKm: totalDistance,
    cumulativeHasRoadData,
    isCalculatingRoadDistances,
  } = useRoadDistances(diaries);

  // Switch sidebar to KML points automatically when viewing a focused KML if diaries are empty
  useEffect(() => {
    if (focusedKmlId && visibleKmlPointsList.length > 0 && sortedDiaries.length === 0) {
      setSidebarTab('kml');
    }
  }, [focusedKmlId, visibleKmlPointsList.length, sortedDiaries.length]);

  // Initialize map
  useEffect(() => {
    if (!mapContainerRef.current) return;

    if (mapInstanceRef.current) {
      mapInstanceRef.current.remove();
      mapInstanceRef.current = null;
    }

    const latestDiary = sortedDiaries.length > 0 ? sortedDiaries[sortedDiaries.length - 1] : null;
    const defaultCenter: [number, number] = latestDiary
      ? [latestDiary.location.lat, latestDiary.location.lng]
      : [34.1205, 133.0076];
    const initialZoom = latestDiary ? 13 : 7;

    const map = L.map(mapContainerRef.current, {
      center: defaultCenter,
      zoom: initialZoom,
      zoomControl: false,
      preferCanvas: true,
      dragging: true,
      keyboard: true,
      inertia: true,
      scrollWheelZoom: true,
    });

    if (latestDiary && !focusedKmlId) {
      hasInitialFitRef.current = true;
    }

    const updateViewportCenter = () => {
      const center = map.getCenter();
      setMapViewportCenter({ lat: center.lat, lng: center.lng, zoom: map.getZoom() });
    };

    setZoomLevel(map.getZoom());
    updateViewportCenter();

    map.on('zoomend', () => {
      setZoomLevel(map.getZoom());
    });
    map.on('moveend', updateViewportCenter);

    // OpenStreetMap tiles with Cache API offline support
    createOfflineOsmTileLayer().addTo(map);

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    kmlLayerGroupRef.current = L.layerGroup().addTo(map);

    // 모바일에서 히스토리 지도 클릭 시 크게 보기로 전환 (이미 크게 보기 상태면 +2 확대 유지)
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (Date.now() - lastKmlDragEndAtRef.current < 500) return;
      const isNarrowMobile = window.innerWidth < 768;
      if (isNarrowMobile && !isMapExpandedRef.current) {
        isMapExpandedRef.current = true;
        setIsMapExpanded(true);
        return;
      }

      const isMobile =
        /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
        window.innerWidth <= 768;

      if (isMobile) {
        const currentZoom = map.getZoom();
        const maxZoom = map.getMaxZoom() || 19;
        const newZoom = Math.min(currentZoom + 2, maxZoom);
        map.setView(e.latlng, newZoom, { animate: true });
      }
    });

    mapInstanceRef.current = map;

    const initSizeTimer = window.setTimeout(() => {
      if (mapInstanceRef.current === map) {
        map.invalidateSize({ animate: false });
      }
    }, 150);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && mapContainerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        if (mapInstanceRef.current === map) {
          map.invalidateSize({ animate: false, pan: false });
        }
      });
      resizeObserver.observe(mapContainerRef.current);
    }

    return () => {
      window.clearTimeout(initSizeTimer);
      if (resizeObserver) resizeObserver.disconnect();
      kmlLayerGroupRef.current = null;
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    isMapExpandedRef.current = isMapExpanded;
    const map = mapInstanceRef.current;
    if (!map) return;
    map.invalidateSize();
    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 320);
    return () => window.clearTimeout(timer);
  }, [isMapExpanded]);

  useEffect(() => {
    let active = true;
    const metaTimer = window.setTimeout(() => {
      getSavedOfflineCountryMaps().then((records) => {
        if (active) setSavedCountryMaps(records);
      });
    }, 500);

    const onOnline = () => setIsBrowserOnline(true);
    const onOffline = () => setIsBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      active = false;
      window.clearTimeout(metaTimer);
      tileDownloadAbortRef.current?.abort();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (isOfflinePanelOpen) {
      getOfflineTileCount().then(setCachedTileCount);
      getSavedOfflineCountryMaps().then(setSavedCountryMaps);
    } else {
      setConfirmClearOfflineTiles(false);
      setConfirmDeleteOfflineCountryCode(null);
    }
  }, [isOfflinePanelOpen]);

  // Update diary markers and route line whenever sortedDiaries or zoomLevel changes
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    (Object.values(markersRef.current) as L.Marker[]).forEach((m) => m.remove());
    markersRef.current = {};

    if (polylineRef.current) {
      polylineRef.current.remove();
      polylineRef.current = null;
    }

    if (sortedDiaries.length === 0) return;

    const latLngs: [number, number][] = [];
    let isCancelled = false;

    const createMarkerIcon = (index: number, isIncluded: boolean) => {
      const isSmall = isSmallDiaryPin;
      const badgeClass = isIncluded
        ? 'bg-amber-600 border-white text-white shadow-md'
        : 'bg-stone-600 border-stone-200 text-stone-100 shadow-md';
      const arrowColor = isIncluded ? 'bg-amber-600' : 'bg-stone-600';

      if (isSmall) {
        return L.divIcon({
          className: 'custom-travel-pin',
          html: `
            <div class="relative flex flex-col items-center group cursor-pointer transition-transform duration-150 hover:scale-125">
              <div class="w-[13.5px] h-[13.5px] rounded-full ${badgeClass} border-[1.5px] flex items-center justify-center"></div>
              <div class="w-[4px] h-[4px] ${arrowColor} rotate-45 -mt-[2.5px] border-r border-b ${isIncluded ? 'border-white/90' : 'border-stone-200/90'}"></div>
            </div>
          `,
          iconSize: [16, 16],
          iconAnchor: [8, 15],
          popupAnchor: [0, -14],
        });
      }

      return L.divIcon({
        className: 'custom-travel-pin',
        html: `
          <div class="relative flex flex-col items-center group cursor-pointer transition-transform duration-150 hover:scale-110">
            <div class="min-w-[26px] h-[26px] px-1.5 rounded-full ${badgeClass} border-2 flex items-center justify-center text-[11px] font-extrabold leading-none tracking-tight">
              ${!isIncluded ? '<span class="mr-0.5 text-[9px]">🚫</span>' : ''}${index + 1}
            </div>
            <div class="w-2 h-2 ${arrowColor} rotate-45 -mt-1 border-r border-b ${isIncluded ? 'border-white/90' : 'border-stone-200/90'}"></div>
          </div>
        `,
        iconSize: [32, 32],
        iconAnchor: [16, 31],
        popupAnchor: [0, -30],
      });
    };

    sortedDiaries.forEach((diary, index) => {
      const { lat, lng } = diary.location;
      latLngs.push([lat, lng]);

      const isIncluded = (diary.location?.includeInDistance ?? diary.includeInDistance ?? true) !== false;
      const validPhotos = filterValidPhotos(diary.photos);
      const coverPhoto = validPhotos.find((p) => p.isCover) || validPhotos[0];

      const marker = L.marker([lat, lng], {
        icon: createMarkerIcon(index, isIncluded),
      }).addTo(map);

      const popupImgId = `popup-img-${diary.id}`;
      const popupContent = `
        <div style="font-family: inherit; min-width: 200px; max-width: 260px;">
          ${coverPhoto ? `<img id="${popupImgId}" src="" style="display: none; width: 100%; height: 110px; object-fit: cover; border-radius: 8px; margin-bottom: 8px;" />` : ''}
          <div class="${isIncluded ? 'travel-popup-meta-included' : 'travel-popup-meta-excluded'}" style="font-size: 11px; font-weight: 600; margin-bottom: 2px;">
            ${index + 1} • ${diary.date}
          </div>
          <div class="travel-popup-title" style="font-size: 14px; font-weight: 700; margin-bottom: 4px; line-height: 1.3;">
            ${diary.title}
          </div>
          <div class="travel-popup-region" style="font-size: 12px; margin-bottom: 4px;">
            📍 ${diary.location.region}
          </div>
          ${!isIncluded ? `
          <div style="margin-bottom: 6px;">
            <span class="travel-popup-excluded" style="display: inline-block; font-size: 10px; padding: 2px 8px; border-radius: 9999px; font-weight: 600;">
              🚫 누적 주행거리 제외 위치
            </span>
          </div>
          ` : ''}
          <div style="display: flex; align-items: center; gap: 6px;">
            <button id="popup-btn-${diary.id}" style="flex: 1; padding: 6px 12px; background: ${isIncluded ? '#d97706' : '#57534e'}; color: white; border: none; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer;">
              ${t('mapRead')}
            </button>
            <a
              href="${buildGoogleMapsUrl(lat, lng, { usePin: true })}"
              target="_blank"
              rel="noopener noreferrer"
              title="구글맵으로 보기"
              style="display: inline-flex; align-items: center; justify-content: center; padding: 6px 10px; background: #059669; color: white; border-radius: 6px; font-size: 12px; font-weight: 600; text-decoration: none; white-space: nowrap;"
            >
              구글맵 ↗
            </a>
          </div>
        </div>
      `;

      marker.bindPopup(popupContent, {
        closeButton: true,
        className: 'modern-travel-popup',
      });

      const diaryTargetKey = `diary:${diary.id}`;
      marker.on('popupopen', () => {
        setActiveGoogleMapsTarget({ key: diaryTargetKey, lat, lng });
        if (coverPhoto) {
          const imgEl = document.getElementById(popupImgId) as HTMLImageElement | null;
          if (imgEl) {
            getCompactDisplayUrl(coverPhoto.url, 360, 0.74).then((url) => {
              if (!isCancelled && imgEl && url) {
                imgEl.src = url;
                imgEl.style.display = 'block';
              }
            }).catch(() => {});
          }
        }
        const btn = document.getElementById(`popup-btn-${diary.id}`);
        if (btn) {
          btn.onclick = () => {
            const original = diaries.find((item) => item.id === diary.id) || diary;
            onSelectDiary(original);
          };
        }
      });

      marker.on('popupclose', () => {
        setActiveGoogleMapsTarget((prev) => (prev?.key === diaryTargetKey ? null : prev));
      });

      markersRef.current[diary.id] = marker;
    });

    const ridingDiaries = sortedDiaries.filter(
      (d) => (d.location?.includeInDistance ?? d.includeInDistance ?? true) !== false
    );
    const ridingLatLngs: [number, number][] = ridingDiaries.map((d) => [d.location.lat, d.location.lng]);

    if (ridingLatLngs.length > 1) {
      const polyline = L.polyline(ridingLatLngs, {
        color: '#d97706',
        weight: 1.75,
        opacity: 0.85,
        dashArray: '6, 8',
        lineCap: 'round',
      }).addTo(map);
      polylineRef.current = polyline;
    }

    if (!hasInitialFitRef.current && !focusedKmlId && sortedDiaries.length > 0) {
      const latestDiary = sortedDiaries[sortedDiaries.length - 1];
      map.setView([latestDiary.location.lat, latestDiary.location.lng], 13);
      hasInitialFitRef.current = true;
    }

    return () => {
      isCancelled = true;
    };
  }, [sortedDiaries, onSelectDiary, t, diaries, focusedKmlId, isSmallDiaryPin]);

  // Render visible KML points & paths on the Leaflet map
  useEffect(() => {
    const map = mapInstanceRef.current;
    const layerGroup = kmlLayerGroupRef.current;
    if (!map || !layerGroup) return;

    layerGroup.clearLayers();
    kmlMarkersByKeyRef.current = {};

    const createKmlPointIcon = (color: string, numberLabel: number) => {
      const isSmall = isSmallKmlPin;
      if (isSmall) {
        return L.divIcon({
          className: 'custom-kml-pin',
          html: `
            <div style="display:flex;flex-direction:column;align-items:center;cursor:pointer;">
              <div style="width:13.5px;height:13.5px;border-radius:9999px;background:${color};border:1.5px solid #ffffff;box-shadow:0 1px 4px rgba(0,0,0,0.3);"></div>
              <div style="width:4px;height:4px;background:${color};transform:rotate(45deg);margin-top:-2.5px;border-right:1px solid #fff;border-bottom:1px solid #fff;"></div>
            </div>
          `,
          iconSize: [16, 16],
          iconAnchor: [8, 15],
          popupAnchor: [0, -14],
        });
      }

      const text = String(numberLabel);
      const minWidth = text.length >= 3 ? 28 : text.length === 2 ? 24 : 22;
      return L.divIcon({
        className: 'custom-kml-pin',
        html: `
          <div style="display:flex;flex-direction:column;align-items:center;cursor:pointer;">
            <div style="min-width:${minWidth}px;height:22px;padding:0 5px;border-radius:9999px;background:${color};border:2px solid #ffffff;box-shadow:0 2px 6px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;color:#fff;font-size:10px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;">
              ${text}
            </div>
            <div style="width:6px;height:6px;background:${color};transform:rotate(45deg);margin-top:-4px;border-right:1px solid #fff;border-bottom:1px solid #fff;"></div>
          </div>
        `,
        iconSize: [Math.max(minWidth + 2, 26), 28],
        iconAnchor: [Math.max(minWidth + 2, 26) / 2, 26],
        popupAnchor: [0, -24],
      });
    };

    const resolveGpsForDistance = async (): Promise<{ pos: GpsResult; isCachedFallback: boolean } | null> => {
      const recentInMem = lastLiveGpsRef.current;
      if (recentInMem && Date.now() - recentInMem.timestamp <= 20_000) {
        return { pos: recentInMem, isCachedFallback: false };
      }
      try {
        const fast = await getCurrentGpsPositionFast(4500);
        lastLiveGpsRef.current = fast;
        return { pos: fast, isCachedFallback: false };
      } catch {
        try {
          const accurate = await getCurrentGpsPosition();
          lastLiveGpsRef.current = accurate;
          return { pos: accurate, isCachedFallback: false };
        } catch {
          const cached = lastLiveGpsRef.current || getLastKnownGps();
          if (cached) {
            return { pos: cached, isCachedFallback: true };
          }
          return null;
        }
      }
    };

    visibleKmlLayers.forEach(({ record, parsed, color }) => {
      const COORD_MATCH_EPS = 2e-5;
      const renderedPathEntries: Array<{
        pathIndex: number;
        isPolygon: boolean;
        originalCoords: Array<[number, number]>;
        shape: L.Polyline | L.Polygon;
      }> = [];

      // Draw KML paths / polygons first so points stay on top
      parsed.paths.forEach((path, pathIndex) => {
        if (path.coordinates.length < 2) return;
        const shape = path.isPolygon
          ? L.polygon(path.coordinates, {
              color,
              weight: 1.25,
              opacity: 0.85,
              fillColor: color,
              fillOpacity: 0.14,
            })
          : L.polyline(path.coordinates, {
              color,
              weight: 1.75,
              opacity: 0.88,
            });
        const midCoord = path.coordinates[Math.floor(path.coordinates.length / 2)];
        const pathTargetKey = `kml-path:${record.id}::${pathIndex}`;
        shape.bindPopup(
          createSafeKmlPopupNode({
            kmlName: record.name,
            country: record.country,
            countryCode: record.countryCode,
            pointName: path.name,
            folder: path.folder,
            description: path.description,
            googleMapsLat: midCoord?.[0],
            googleMapsLng: midCoord?.[1],
            accentColor: color,
          }).root,
          { className: 'modern-travel-popup' }
        );
        if (midCoord && hasValidCoordinates(midCoord[0], midCoord[1])) {
          shape.on('popupopen', () => {
            setActiveGoogleMapsTarget({ key: pathTargetKey, lat: midCoord[0], lng: midCoord[1] });
          });
          shape.on('popupclose', () => {
            setActiveGoogleMapsTarget((prev) => (prev?.key === pathTargetKey ? null : prev));
          });
        }
        shape.addTo(layerGroup);
        renderedPathEntries.push({
          pathIndex,
          isPolygon: Boolean(path.isPolygon),
          originalCoords: path.coordinates.map(([cLat, cLng]) => [cLat, cLng] as [number, number]),
          shape,
        });
      });

      const useCircleMarkers = parsed.points.length > 1500;
      parsed.points.forEach((pt, idx) => {
        const linkedPaths = renderedPathEntries.reduce<
          Array<{ entry: (typeof renderedPathEntries)[number]; coordIndices: number[] }>
        >((acc, entry) => {
          const sameLengthPointMatch =
            !entry.isPolygon &&
            entry.originalCoords.length === parsed.points.length &&
            Math.abs(entry.originalCoords[idx][0] - pt.lat) <= COORD_MATCH_EPS &&
            Math.abs(entry.originalCoords[idx][1] - pt.lng) <= COORD_MATCH_EPS;

          let matched: number[];
          if (sameLengthPointMatch) {
            matched = [idx];
          } else {
            const exactIndices: number[] = [];
            const nearIndices: number[] = [];
            entry.originalCoords.forEach(([cLat, cLng], ci) => {
              const dLat = Math.abs(cLat - pt.lat);
              const dLng = Math.abs(cLng - pt.lng);
              if (dLat < 1e-7 && dLng < 1e-7) {
                exactIndices.push(ci);
              } else if (dLat <= COORD_MATCH_EPS && dLng <= COORD_MATCH_EPS) {
                nearIndices.push(ci);
              }
            });
            matched = exactIndices.length > 0 ? exactIndices : nearIndices;
          }

          if (matched.length > 0) {
            acc.push({ entry, coordIndices: matched });
          }
          return acc;
        }, []);

        const previewLinkedPaths = (nextLat: number, nextLng: number) => {
          linkedPaths.forEach(({ entry, coordIndices }) => {
            const nextCoords = entry.originalCoords.map(([cLat, cLng], ci) =>
              coordIndices.includes(ci)
                ? ([nextLat, nextLng] as [number, number])
                : ([cLat, cLng] as [number, number])
            );
            entry.shape.setLatLngs(nextCoords);
          });
        };

        const restoreLinkedPaths = () => {
          linkedPaths.forEach(({ entry }) => {
            entry.shape.setLatLngs(entry.originalCoords);
          });
        };
        const pointNumber = idx + 1;
        const key = `${record.id}::${pt.id || idx}`;
        const prevPt = idx > 0 ? parsed.points[idx - 1] : null;
        const prevKey = prevPt ? `${record.id}::${prevPt.id || idx - 1}` : null;
        const prevDistanceKm = prevPt
          ? calculateExactDistanceKm(prevPt.lat, prevPt.lng, pt.lat, pt.lng)
          : null;

        const marker: L.Layer = useCircleMarkers
          ? L.circleMarker([pt.lat, pt.lng], {
              radius: 6.3,
              color: '#ffffff',
              weight: 1.5,
              fillColor: color,
              fillOpacity: 0.92,
            })
          : L.marker([pt.lat, pt.lng], {
              icon: createKmlPointIcon(color, pointNumber),
            });

        const popupHandles = createSafeKmlPopupNode({
          kmlName: record.name,
          country: record.country,
          countryCode: record.countryCode,
          pointName: pt.name,
          pointNumber,
          previousPointNumber: prevPt ? idx : undefined,
          previousPointName: prevPt?.name,
          previousDistanceKm: prevDistanceKm,
          folder: pt.folder,
          description: pt.description,
          lat: pt.lat,
          lng: pt.lng,
          accentColor: color,
        });

        marker.bindPopup(popupHandles.root, { className: 'modern-travel-popup' });

        const showDragNotice = (
          text: string,
          tone: 'holding' | 'dragging' | 'saved' | 'error',
          autoClearMs?: number
        ) => {
          if (kmlDragNoticeTimerRef.current) {
            window.clearTimeout(kmlDragNoticeTimerRef.current);
            kmlDragNoticeTimerRef.current = null;
          }
          setKmlDragNotice({ text, tone });
          if (autoClearMs) {
            kmlDragNoticeTimerRef.current = window.setTimeout(() => {
              setKmlDragNotice(null);
              kmlDragNoticeTimerRef.current = null;
            }, autoClearMs);
          }
        };

        let holdHintTimer: number | null = null;
        let holdCountdownTimers: number[] = [];
        let holdTimer: number | null = null;
        let isDraggingThisMarker = false;
        let suppressNextPopupOpen = false;
        let startClientX = 0;
        let startClientY = 0;
        let dragLatLng: L.LatLng | null = null;
        let originalElFilter = '';
        let lastTouchAt = 0;

        const clearHoldTimers = () => {
          if (holdHintTimer !== null) {
            window.clearTimeout(holdHintTimer);
            holdHintTimer = null;
          }
          if (holdCountdownTimers.length > 0) {
            holdCountdownTimers.forEach((tid) => window.clearTimeout(tid));
            holdCountdownTimers = [];
          }
          if (holdTimer !== null) {
            window.clearTimeout(holdTimer);
            holdTimer = null;
          }
        };

        const cleanupActiveDragListeners = () => {
          window.removeEventListener('touchmove', handleMove);
          window.removeEventListener('mousemove', handleMove);
          window.removeEventListener('touchend', handleRelease);
          window.removeEventListener('touchcancel', handleRelease);
          window.removeEventListener('mouseup', handleRelease);
          window.removeEventListener('blur', handleRelease);
          window.removeEventListener('contextmenu', preventContextMenu);
        };

        const preventContextMenu = (ev: Event) => {
          ev.preventDefault();
        };

        const getClientCoords = (ev: MouseEvent | TouchEvent): { x: number; y: number } | null => {
          if ('touches' in ev) {
            const touch = ev.touches[0] || ev.changedTouches[0];
            return touch ? { x: touch.clientX, y: touch.clientY } : null;
          }
          return { x: ev.clientX, y: ev.clientY };
        };

        const setMarkerVisualDragging = (active: boolean) => {
          const el =
            marker instanceof L.Marker
              ? marker.getElement()
              : (marker as L.CircleMarker).getElement?.();
          if (el instanceof HTMLElement) {
            if (active) {
              originalElFilter = el.style.filter;
              el.style.filter = 'drop-shadow(0 0 8px rgba(245, 158, 11, 0.95))';
              el.style.cursor = 'grabbing';
              el.style.zIndex = '1200';
            } else {
              el.style.filter = originalElFilter;
              el.style.cursor = '';
              el.style.zIndex = '';
            }
          }
          if (marker instanceof L.Marker) {
            marker.setZIndexOffset(active ? 1200 : 0);
          } else if (marker instanceof L.CircleMarker) {
            marker.setStyle(
              active
                ? { color: '#f59e0b', weight: 3.5, radius: 9 }
                : { color: '#ffffff', weight: 1.5, radius: 6.3 }
            );
          }
        };

        const persistMovedPoint = async (nextLatLng: L.LatLng) => {
          const saveFn = onSaveKmlRef.current;
          if (!canManageKmlRef.current || !saveFn) {
            if (marker instanceof L.Marker || marker instanceof L.CircleMarker) {
              marker.setLatLng([pt.lat, pt.lng]);
            }
            restoreLinkedPaths();
            showDragNotice(
              '위치 변경은 편집 잠금 해제 또는 관리자 로그인 후 저장됩니다.',
              'error',
              3200
            );
            return;
          }
          const newLat = Number(nextLatLng.lat.toFixed(6));
          const newLng = Number(nextLatLng.lng.toFixed(6));
          if (Math.abs(newLat - pt.lat) < 1e-6 && Math.abs(newLng - pt.lng) < 1e-6) {
            if (marker instanceof L.Marker || marker instanceof L.CircleMarker) {
              marker.setLatLng([pt.lat, pt.lng]);
            }
            restoreLinkedPaths();
            setKmlDragNotice(null);
            return;
          }
          try {
            const nextPoints = parsed.points.map((p, i) =>
              i === idx ? { ...p, lat: newLat, lng: newLng } : { ...p }
            );
            const nextPaths = parsed.paths.map((path, pathIndex) => {
              const linked = linkedPaths.find((item) => item.entry.pathIndex === pathIndex);
              if (!linked) return path;
              return {
                ...path,
                coordinates: path.coordinates.map(([cLat, cLng], ci) =>
                  linked.coordIndices.includes(ci)
                    ? ([newLat, newLng] as [number, number])
                    : ([cLat, cLng] as [number, number])
                ),
              };
            });
            const nextKmlContent = buildEditedKmlXml({
              documentName: record.name,
              country: record.country,
              points: nextPoints,
              paths: nextPaths,
              rebuildRouteFromPoints: false,
            });
            const reparsed = parseKmlContent(nextKmlContent);
            const updatedRecord: KmlFileRecord = {
              ...record,
              kmlContent: nextKmlContent,
              pointsCount: reparsed.points.length,
              linesCount: reparsed.paths.length,
              byteSize: new Blob([nextKmlContent]).size,
              updatedAt: Date.now(),
            };
            await saveFn(updatedRecord);
            showDragNotice(
              `#${pointNumber} "${pt.name}" 위치${linkedPaths.length > 0 ? '와 연결선' : ''}을 이동하여 저장했습니다.`,
              'saved',
              2800
            );
          } catch (err: any) {
            if (marker instanceof L.Marker || marker instanceof L.CircleMarker) {
              marker.setLatLng([pt.lat, pt.lng]);
            }
            restoreLinkedPaths();
            showDragNotice(err?.message || 'KML 위치 저장 중 오류가 발생했습니다.', 'error', 3500);
          }
        };

        const handleMove = (ev: MouseEvent | TouchEvent) => {
          const coords = getClientCoords(ev);
          if (!coords) return;

          if (!isDraggingThisMarker) {
            const movedPx = Math.hypot(coords.x - startClientX, coords.y - startClientY);
            if (movedPx > 10) {
              clearHoldTimers();
              cleanupActiveDragListeners();
              setKmlDragNotice((prev) => (prev?.tone === 'holding' ? null : prev));
            }
            return;
          }

          if (ev.cancelable) ev.preventDefault();
          const containerEl = map.getContainer();
          const rect = containerEl.getBoundingClientRect();
          const relPoint = L.point(coords.x - rect.left, coords.y - rect.top);
          const nextLatLng = map.containerPointToLatLng(relPoint);
          dragLatLng = nextLatLng;
          if (marker instanceof L.Marker || marker instanceof L.CircleMarker) {
            marker.setLatLng(nextLatLng);
          }
          previewLinkedPaths(nextLatLng.lat, nextLatLng.lng);
        };

        const handleRelease = () => {
          const wasDragging = isDraggingThisMarker;
          clearHoldTimers();
          cleanupActiveDragListeners();

          if (!wasDragging) {
            setKmlDragNotice((prev) => (prev?.tone === 'holding' ? null : prev));
            return;
          }

          isDraggingThisMarker = false;
          lastKmlDragEndAtRef.current = Date.now();
          suppressNextPopupOpen = true;
          window.setTimeout(() => {
            suppressNextPopupOpen = false;
          }, 450);

          setMarkerVisualDragging(false);
          if (mapInstanceRef.current === map) {
            map.dragging.enable();
          }

          const finalPos = dragLatLng;
          dragLatLng = null;
          if (finalPos) {
            void persistMovedPoint(finalPos);
          } else {
            restoreLinkedPaths();
            setKmlDragNotice(null);
          }
        };

        const startLongPress = (ev: MouseEvent | TouchEvent) => {
          if ('touches' in ev) {
            lastTouchAt = Date.now();
            if (ev.touches.length !== 1) return;
          } else {
            if (ev.button !== 0) return;
            if (Date.now() - lastTouchAt < 700) return;
          }
          const coords = getClientCoords(ev);
          if (!coords) return;

          clearHoldTimers();
          cleanupActiveDragListeners();
          startClientX = coords.x;
          startClientY = coords.y;
          isDraggingThisMarker = false;
          dragLatLng = null;

          window.addEventListener('touchmove', handleMove, { passive: false });
          window.addEventListener('mousemove', handleMove);
          window.addEventListener('touchend', handleRelease);
          window.addEventListener('touchcancel', handleRelease);
          window.addEventListener('mouseup', handleRelease);
          window.addEventListener('blur', handleRelease);
          window.addEventListener('contextmenu', preventContextMenu);

          holdHintTimer = window.setTimeout(() => {
            if (isDraggingThisMarker) return;
            if (!canManageKmlRef.current || !onSaveKmlRef.current) {
              showDragNotice(
                '편집 권한이 있어야 KML 포인터 위치를 변경할 수 있습니다',
                'holding'
              );
              return;
            }
            showDragNotice('계속 누르고 있으면 이동 모드가 시작됩니다 (3초)', 'holding');
          }, 350);

          holdCountdownTimers = [
            window.setTimeout(() => {
              if (!isDraggingThisMarker && canManageKmlRef.current && onSaveKmlRef.current) {
                showDragNotice('계속 누르고 있으면 이동 모드가 시작됩니다 (2초)', 'holding');
              }
            }, 1000),
            window.setTimeout(() => {
              if (!isDraggingThisMarker && canManageKmlRef.current && onSaveKmlRef.current) {
                showDragNotice('계속 누르고 있으면 이동 모드가 시작됩니다 (1초)', 'holding');
              }
            }, 2000),
          ];

          holdTimer = window.setTimeout(() => {
            if (!canManageKmlRef.current || !onSaveKmlRef.current) {
              cleanupActiveDragListeners();
              clearHoldTimers();
              showDragNotice(
                '위치 변경은 편집 잠금 해제 또는 관리자 로그인 후 이용할 수 있습니다.',
                'error',
                3200
              );
              return;
            }
            isDraggingThisMarker = true;
            suppressNextPopupOpen = true;
            lastKmlDragEndAtRef.current = Date.now();
            try {
              navigator.vibrate?.(45);
            } catch {}
            marker.closePopup();
            map.dragging.disable();
            setMarkerVisualDragging(true);
            showDragNotice(
              `이동 모드: #${pointNumber} "${pt.name}" 드래그 후 손을 떼세요`,
              'dragging'
            );
          }, 3000);
        };

        marker.on('popupopen', () => {
          if (suppressNextPopupOpen || isDraggingThisMarker) {
            marker.closePopup();
            return;
          }
          activeKmlPopupRef.current = {
            key,
            lat: pt.lat,
            lng: pt.lng,
            el: popupHandles.currentDistEl || null,
          };
          setActiveGoogleMapsTarget({ key: `kml:${key}`, lat: pt.lat, lng: pt.lng });

          const prevClicked = lastClickedKmlPointRef.current;
          if (popupHandles.prevClickedDistEl) {
            if (prevClicked && prevClicked.key !== key && prevClicked.key !== prevKey) {
              const clickedDistKm = calculateExactDistanceKm(
                prevClicked.lat,
                prevClicked.lng,
                pt.lat,
                pt.lng
              );
              popupHandles.prevClickedDistEl.style.display = 'block';
              popupHandles.prevClickedDistEl.textContent = `직전 클릭 #${prevClicked.pointNumber}(${prevClicked.name}) → 거리: ${formatDistanceLabel(clickedDistKm)}`;
            } else {
              popupHandles.prevClickedDistEl.style.display = 'none';
            }
          }

          lastClickedKmlPointRef.current = {
            key,
            pointNumber,
            name: pt.name,
            lat: pt.lat,
            lng: pt.lng,
          };

          if (popupHandles.currentDistEl) {
            const quickGps = lastLiveGpsRef.current || getLastKnownGps(120_000);
            if (quickGps) {
              const quickKm = calculateExactDistanceKm(quickGps.lat, quickGps.lng, pt.lat, pt.lng);
              popupHandles.currentDistEl.textContent = `현재 위치 → 거리: ${formatDistanceLabel(quickKm)} (갱신 중...)`;
            } else {
              popupHandles.currentDistEl.textContent = '현재 위치 → 거리: 확인 중...';
            }

            void resolveGpsForDistance().then((resolved) => {
              if (activeKmlPopupRef.current?.key !== key || !popupHandles.currentDistEl) return;
              if (!resolved) {
                popupHandles.currentDistEl.textContent = '현재 위치 → 거리: 위치 확인 불가';
                return;
              }
              const distKm = calculateExactDistanceKm(
                resolved.pos.lat,
                resolved.pos.lng,
                pt.lat,
                pt.lng
              );
              popupHandles.currentDistEl.textContent = resolved.isCachedFallback
                ? `현재 위치 → 거리: ${formatDistanceLabel(distKm)} (최근 위치 기준)`
                : `현재 위치 → 거리: ${formatDistanceLabel(distKm)}`;
            });
          }
        });

        marker.on('popupclose', () => {
          if (activeKmlPopupRef.current?.key === key) {
            activeKmlPopupRef.current = null;
          }
          setActiveGoogleMapsTarget((prev) => (prev?.key === `kml:${key}` ? null : prev));
        });

        marker.on('add', () => {
          const el =
            marker instanceof L.Marker
              ? marker.getElement()
              : (marker as L.CircleMarker).getElement?.();
          if (el instanceof HTMLElement) {
            el.addEventListener('touchstart', startLongPress, { passive: true });
            el.addEventListener('mousedown', startLongPress);
            el.addEventListener('dragstart', preventContextMenu);
            el.style.webkitUserSelect = 'none';
            el.style.userSelect = 'none';
            (el.style as CSSStyleDeclaration & { webkitTouchCallout?: string }).webkitTouchCallout =
              'none';
          }
        });

        marker.on('remove', () => {
          clearHoldTimers();
          if (isDraggingThisMarker) {
            isDraggingThisMarker = false;
            cleanupActiveDragListeners();
            restoreLinkedPaths();
            if (mapInstanceRef.current === map) {
              map.dragging.enable();
            }
          }
          const el =
            marker instanceof L.Marker
              ? marker.getElement()
              : (marker as L.CircleMarker).getElement?.();
          if (el instanceof HTMLElement) {
            el.removeEventListener('touchstart', startLongPress);
            el.removeEventListener('mousedown', startLongPress);
            el.removeEventListener('dragstart', preventContextMenu);
          }
        });

        marker.addTo(layerGroup);
        kmlMarkersByKeyRef.current[key] = marker;
      });
    });

    return () => {
      if (mapInstanceRef.current === map) {
        map.dragging.enable();
      }
      setKmlDragNotice((prev) =>
        prev?.tone === 'holding' || prev?.tone === 'dragging' ? null : prev
      );
    };
  }, [visibleKmlLayers, isSmallKmlPin]);

  useEffect(() => {
    return () => {
      if (kmlDragNoticeTimerRef.current) {
        window.clearTimeout(kmlDragNoticeTimerRef.current);
        kmlDragNoticeTimerRef.current = null;
      }
    };
  }, []);

  const fitBoundsToKml = (kmlId: string) => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const found = parsedKmlLayers.find((item) => item.record.id === kmlId);
    if (!found) return;
    const coords: [number, number][] = [];
    found.parsed.points.forEach((p) => coords.push([p.lat, p.lng]));
    found.parsed.paths.forEach((path) => {
      path.coordinates.forEach(([lat, lng]) => coords.push([lat, lng]));
    });
    if (coords.length === 1) {
      map.flyTo(coords[0], 14, { duration: 1.0 });
    } else if (coords.length > 1) {
      const bounds = L.latLngBounds(coords);
      map.fitBounds(bounds, { padding: [56, 56], maxZoom: 15 });
    }
  };

  // Focus KML bounds when requested from KML Files view
  useEffect(() => {
    if (!focusedKmlId || !mapInstanceRef.current) return;
    const timer = window.setTimeout(() => {
      fitBoundsToKml(focusedKmlId);
      hasInitialFitRef.current = true;
      onClearFocusedKml?.();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [focusedKmlId, parsedKmlLayers]);

  // Pan to selected diary if changed externally
  useEffect(() => {
    if (!selectedDiaryId || !mapInstanceRef.current) {
      prevSelectedIdRef.current = selectedDiaryId || null;
      return;
    }
    if (prevSelectedIdRef.current !== selectedDiaryId) {
      prevSelectedIdRef.current = selectedDiaryId;
      const diary = diaries.find((d) => d.id === selectedDiaryId);
      if (diary) {
        mapInstanceRef.current.flyTo([diary.location.lat, diary.location.lng], 13, { duration: 1.2 });
        const marker = markersRef.current[diary.id];
        if (marker) {
          setTimeout(() => marker.openPopup(), 400);
        }
      }
    }
  }, [selectedDiaryId, diaries]);

  // Manually fit entire route + visible KML overview on demand
  const handleFitAllRoute = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const latLngs: [number, number][] = sortedDiaries.map((d) => [d.location.lat, d.location.lng]);
    visibleKmlLayers.forEach(({ parsed }) => {
      parsed.points.forEach((p) => latLngs.push([p.lat, p.lng]));
      parsed.paths.forEach((path) => path.coordinates.forEach((c) => latLngs.push(c)));
    });
    if (latLngs.length === 1) {
      map.flyTo(latLngs[0], 13);
    } else if (latLngs.length > 1) {
      const bounds = L.latLngBounds(latLngs);
      map.fitBounds(bounds, { padding: [60, 60], maxZoom: 14 });
    }
  };

  const upsertBlueGpsMarker = (
    map: L.Map,
    pos: GpsResult,
    options?: {
      address?: string;
      openPopup?: boolean;
      autoDistanceKm?: number | null;
      autoElapsedMs?: number | null;
    }
  ) => {
    const autoDistanceKm = options?.autoDistanceKm;
    const autoElapsedMs = options?.autoElapsedMs;
    const hasAutoDistance =
      typeof autoDistanceKm === 'number' && Number.isFinite(autoDistanceKm) && autoDistanceKm >= 0;
    const hasAutoElapsed =
      typeof autoElapsedMs === 'number' && Number.isFinite(autoElapsedMs) && autoElapsedMs >= 0;
    const elapsedBadgeText = hasAutoElapsed ? formatElapsedTimeLabel(autoElapsedMs) : '';

    const createBlueIcon = () =>
      L.divIcon({
        className: 'gps-live-dot',
        html: `
          <div class="relative flex items-center justify-center w-7 h-7">
            <div class="w-7 h-7 rounded-full bg-blue-500/35 animate-ping absolute"></div>
            <div class="w-4 h-4 rounded-full bg-blue-600 border-2 border-white shadow-lg z-10"></div>
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

    let gpsMarker = currentGpsMarkerRef.current;
    if (!gpsMarker) {
      gpsMarker = L.marker([pos.lat, pos.lng], { icon: createBlueIcon(), zIndexOffset: 900 }).addTo(
        map
      );
      currentGpsMarkerRef.current = gpsMarker;
    } else {
      gpsMarker.setLatLng([pos.lat, pos.lng]);
      gpsMarker.setIcon(createBlueIcon());
    }

    const isAutoMode = hasAutoDistance || hasAutoElapsed;

    const popupRoot = document.createElement('div');
    popupRoot.style.fontFamily = 'inherit';
    popupRoot.style.fontSize = '12px';
    popupRoot.style.padding = isAutoMode ? '0' : '4px';

    if (!isAutoMode) {
      const titleEl = document.createElement('b');
      titleEl.style.color = '#2563eb';
      titleEl.textContent = `🔵 ${t('mapRealtimeLocation')}`;
      popupRoot.appendChild(titleEl);
      popupRoot.appendChild(document.createElement('br'));

      const addrEl = document.createElement('span');
      addrEl.textContent =
        options?.address || `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)} (±${pos.accuracy}m)`;
      popupRoot.appendChild(addrEl);

      const gmapsLink = document.createElement('a');
      gmapsLink.href = buildGoogleMapsUrl(pos.lat, pos.lng, { usePin: true });
      gmapsLink.target = '_blank';
      gmapsLink.rel = 'noopener noreferrer';
      gmapsLink.textContent = '구글맵으로 보기 ↗';
      gmapsLink.style.display = 'inline-flex';
      gmapsLink.style.alignItems = 'center';
      gmapsLink.style.justifyContent = 'center';
      gmapsLink.style.width = '100%';
      gmapsLink.style.marginTop = '6px';
      gmapsLink.style.padding = '5px 10px';
      gmapsLink.style.borderRadius = '6px';
      gmapsLink.style.background = '#059669';
      gmapsLink.style.color = '#ffffff';
      gmapsLink.style.fontSize = '11px';
      gmapsLink.style.fontWeight = '600';
      gmapsLink.style.textDecoration = 'none';
      popupRoot.appendChild(gmapsLink);
    }

    if (hasAutoDistance) {
      if (popupRoot.childNodes.length > 0) {
        popupRoot.appendChild(document.createElement('br'));
      }
      const distEl = document.createElement('span');
      distEl.style.color = '#1d4ed8';
      distEl.style.fontWeight = '700';
      distEl.textContent = `이동거리: ${formatDistanceLabel(autoDistanceKm)}`;
      popupRoot.appendChild(distEl);
    }

    if (hasAutoElapsed) {
      if (popupRoot.childNodes.length > 0) {
        popupRoot.appendChild(document.createElement('br'));
      }
      const elapsedEl = document.createElement('span');
      elapsedEl.style.color = '#1d4ed8';
      elapsedEl.style.fontWeight = '700';
      elapsedEl.textContent = `경과(분): ${elapsedBadgeText}`;
      popupRoot.appendChild(elapsedEl);
    }

    gpsMarker.off('popupopen');
    gpsMarker.off('popupclose');
    gpsMarker.on('popupopen', () => {
      if (!isAutoMode) {
        setActiveGoogleMapsTarget({ key: 'gps', lat: pos.lat, lng: pos.lng });
      } else {
        setActiveGoogleMapsTarget((prev) => (prev?.key === 'gps' ? null : prev));
      }
    });
    gpsMarker.on('popupclose', () => {
      setActiveGoogleMapsTarget((prev) => (prev?.key === 'gps' ? null : prev));
    });

    gpsMarker.unbindPopup();
    gpsMarker.bindPopup(
      popupRoot,
      isAutoMode
        ? {
            className: 'auto-locate-transparent-popup',
            closeButton: false,
            autoPan: false,
            offset: [0, -11],
          }
        : undefined
    );
    if (options?.openPopup || isAutoMode) {
      gpsMarker.openPopup();
    }
  };

  // After 30 seconds of no user activity in History Mode, auto-click the real-time My Location button every 30 seconds
  useEffect(() => {
    if (!('geolocation' in navigator)) return;

    const now = Date.now();
    lastUserActionAtRef.current = now;
    lastLocateRunAtRef.current = now;
    setShowAutoLocateIntro(true);
    const introTimer = window.setTimeout(() => {
      setShowAutoLocateIntro(false);
    }, 5000);

    const markUserAction = (event: Event) => {
      // Ignore synthetic clicks triggered by the auto-locate timer itself
      if (!event.isTrusted) return;
      lastUserActionAtRef.current = Date.now();
      autoTrackResetOnNextRef.current = true;
    };

    const activityEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'touchstart',
      'touchmove',
      'wheel',
      'keydown',
      'click',
    ];
    activityEvents.forEach((evt) => {
      window.addEventListener(evt, markUserAction, { capture: true, passive: true });
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        lastUserActionAtRef.current = Date.now();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const btn = locateMeButtonRef.current;
      if (!btn || btn.disabled || isLocatingRef.current) return;
      const current = Date.now();
      if (current - lastUserActionAtRef.current < 30_000) return;
      if (current - lastLocateRunAtRef.current < 30_000) return;
      isAutoLocateClickRef.current = true;
      btn.click();
    }, 1000);

    return () => {
      window.clearTimeout(introTimer);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      activityEvents.forEach((evt) => {
        window.removeEventListener(evt, markUserAction, { capture: true });
      });
    };
  }, []);

  // Real-time GPS locate action
  const handleLocateMe = async () => {
    const isAutoClick = isAutoLocateClickRef.current;
    isAutoLocateClickRef.current = false;
    lastLocateRunAtRef.current = Date.now();
    isLocatingRef.current = true;
    setIsLocating(true);
    try {
      const pos = await getCurrentGpsPosition();
      lastLiveGpsRef.current = pos;
      saveLastKnownGps(pos);
      const map = mapInstanceRef.current;
      if (!map) return;

      let displayAutoDistanceKm: number | null = null;
      let displayAutoElapsedMs: number | null = null;
      if (isAutoClick) {
        const trackNow = Date.now();
        if (
          !autoTrackActiveRef.current ||
          autoTrackResetOnNextRef.current ||
          !autoTrackLastPointRef.current ||
          autoTrackStartAtRef.current === null
        ) {
          autoTrackActiveRef.current = true;
          autoTrackResetOnNextRef.current = false;
          autoTrackDistanceKmRef.current = 0;
          autoTrackStartAtRef.current = trackNow;
          autoTrackLastPointRef.current = { lat: pos.lat, lng: pos.lng };
        } else {
          const prevPt = autoTrackLastPointRef.current;
          const deltaKm = calculateExactDistanceKm(prevPt.lat, prevPt.lng, pos.lat, pos.lng);
          // Ignore tiny GPS drift under 5m while stationary
          if (Number.isFinite(deltaKm) && deltaKm >= 0.005) {
            autoTrackDistanceKmRef.current += deltaKm;
            autoTrackLastPointRef.current = { lat: pos.lat, lng: pos.lng };
          }
        }
        displayAutoDistanceKm = autoTrackDistanceKmRef.current;
        displayAutoElapsedMs = Math.max(0, trackNow - autoTrackStartAtRef.current);
      } else {
        autoTrackActiveRef.current = false;
        autoTrackResetOnNextRef.current = true;
        autoTrackLastPointRef.current = null;
        autoTrackDistanceKmRef.current = 0;
        autoTrackStartAtRef.current = null;
      }

      upsertBlueGpsMarker(map, pos, {
        openPopup: !isAutoClick,
        autoDistanceKm: displayAutoDistanceKm,
        autoElapsedMs: displayAutoElapsedMs,
      });
      if (!isAutoClick) {
        map.flyTo([pos.lat, pos.lng], 14, { duration: 1.5 });
      }

      const activePopup = activeKmlPopupRef.current;
      if (activePopup?.el) {
        const distKm = calculateExactDistanceKm(pos.lat, pos.lng, activePopup.lat, activePopup.lng);
        activePopup.el.textContent = `현재 위치 → 거리: ${formatDistanceLabel(distKm)}`;
      }

      if (!isAutoClick && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const info = await reverseGeocode(pos.lat, pos.lng);
        if (mapInstanceRef.current === map) {
          upsertBlueGpsMarker(map, pos, {
            address: info.address,
            openPopup: true,
            autoDistanceKm: displayAutoDistanceKm,
            autoElapsedMs: displayAutoElapsedMs,
          });
        }
      }
    } catch (err: unknown) {
      if (!isAutoClick) {
        const msg = err instanceof Error ? err.message : '위치를 확인할 수 없습니다.';
        setLocateError(msg);
        setTimeout(() => setLocateError(null), 4000);
      }
    } finally {
      lastLocateRunAtRef.current = Date.now();
      isLocatingRef.current = false;
      setIsLocating(false);
    }
  };

  const runOfflineTileDownload = async (
    mode: 'viewport' | 'routes' | 'country',
    options?: { countryCode?: string; forceRefresh?: boolean; resolution?: OfflineMapResolution }
  ) => {
    if (isDownloadingTiles) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setOfflineMapNotice('오프라인 상태에서는 새 지도를 저장할 수 없습니다. 온라인 상태에서 먼저 저장해 주세요.');
      return;
    }

    const map = mapInstanceRef.current;
    if (!map) return;

    const targetCountryCode = (options?.countryCode || selectedOfflineCountryCode).toUpperCase();
    const forceRefresh = Boolean(options?.forceRefresh);
    const activeResolution: OfflineMapResolution = options?.resolution || offlineResolution;
    const resolutionLabel =
      activeResolution === '7x'
        ? '7배 초고해상도'
        : activeResolution === '5x'
          ? '5배 고해상도'
          : '표준 해상도';
    let coords = [] as ReturnType<typeof collectBoundsTileCoords>;
    let targetLabel = '';
    let countryMeta: { code: string; name: string; flag: string } | null = null;

    if (mode === 'viewport') {
      coords = collectBoundsTileCoords(map.getBounds(), map.getZoom(), undefined, activeResolution);
      targetLabel = '현재 지도 화면';
    } else if (mode === 'country') {
      const countryEntry = offlineCountryOptions.byCode.get(targetCountryCode);
      const knownCountry = KNOWN_COUNTRIES.find((c) => c.code === targetCountryCode);
      const existingSaved = savedCountryMaps.find((c) => c.countryCode === targetCountryCode);
      const countryName =
        countryEntry?.name || knownCountry?.nameKo || existingSaved?.countryName || targetCountryCode;
      const flag =
        countryEntry?.flag || knownCountry?.flag || existingSaved?.flag || getCountryFlagByCode(targetCountryCode);
      targetLabel = `${flag} ${countryName}`;
      countryMeta = { code: targetCountryCode, name: countryName, flag };

      coords = collectCountryTileCoords({
        countryCode: targetCountryCode,
        standalonePoints: countryEntry?.standalonePoints || [],
        routeSegments: countryEntry?.routeSegments || [],
        resolution: activeResolution,
      });
    } else {
      const standalonePoints: Array<[number, number]> = [];
      const routeSegments: Array<Array<[number, number]>> = [];

      const diaryCoords: Array<[number, number]> = sortedDiaries.map((d) => [
        d.location.lat,
        d.location.lng,
      ]);
      diaryCoords.forEach((pt) => standalonePoints.push(pt));
      if (diaryCoords.length > 1) {
        routeSegments.push(diaryCoords);
      }

      visibleKmlLayers.forEach(({ parsed }) => {
        parsed.points.forEach((pt) => standalonePoints.push([pt.lat, pt.lng]));
        parsed.paths.forEach((path) => {
          if (path.coordinates.length > 0) {
            routeSegments.push(path.coordinates);
          }
        });
      });

      coords = collectRouteTileCoords({
        standalonePoints,
        routeSegments,
        resolution: activeResolution,
      });
      targetLabel = '전체 여행·KML 경로';
    }

    if (coords.length === 0) {
      setOfflineMapNotice('저장할 지도 위치가 없습니다. 국가·일기·KML을 선택하거나 지도를 이동한 후 시도해 주세요.');
      return;
    }

    const controller = new AbortController();
    tileDownloadAbortRef.current = controller;
    setIsDownloadingTiles(true);
    setOfflineMapNotice(null);
    setTileDownloadProgress({
      total: coords.length,
      completed: 0,
      downloaded: 0,
      skipped: 0,
      failed: 0,
    });

    try {
      const finalResult = await downloadOfflineTiles({
        coords,
        signal: controller.signal,
        concurrency: activeResolution === '7x' ? 8 : activeResolution === '5x' ? 6 : 4,
        forceRefresh,
        onProgress: (p) => setTileDownloadProgress(p),
      });

      if (mode === 'country' && countryMeta && finalResult.cachedTileKeys.length > 0) {
        const updatedRecords = await saveOfflineCountryMapRecord({
          countryCode: countryMeta.code,
          countryName: countryMeta.name,
          flag: countryMeta.flag,
          tileKeys: finalResult.cachedTileKeys,
          tileCount: finalResult.cachedTileKeys.length,
          updatedAt: Date.now(),
          resolution: activeResolution,
        });
        setSavedCountryMaps(updatedRecords);
      }

      const updatedCount = await getOfflineTileCount();
      setCachedTileCount(updatedCount);

      if (controller.signal.aborted) {
        setOfflineMapNotice(
          `${targetLabel} (${resolutionLabel}) 저장이 중지되었습니다. (${finalResult.downloaded.toLocaleString()}장 신규 · 총 ${updatedCount.toLocaleString()}장 보관)`
        );
      } else if (forceRefresh) {
        setOfflineMapNotice(
          `${targetLabel} (${resolutionLabel}) 재다운로드 완료! (${finalResult.downloaded.toLocaleString()}장 갱신 · 총 ${updatedCount.toLocaleString()}장 보관)`
        );
      } else {
        setOfflineMapNotice(
          `${targetLabel} (${resolutionLabel}) 저장 완료! 신규 ${finalResult.downloaded.toLocaleString()}장 · 기존 ${finalResult.skipped.toLocaleString()}장 (총 ${updatedCount.toLocaleString()}장 보관)`
        );
      }
    } finally {
      tileDownloadAbortRef.current = null;
      setIsDownloadingTiles(false);
    }
  };

  const handleFocusOfflineCountry = (countryCodeParam?: string) => {
    const map = mapInstanceRef.current;
    if (!map) return;
    const code = (countryCodeParam || selectedOfflineCountryCode).toUpperCase();
    const countryEntry = offlineCountryOptions.byCode.get(code);
    const box = getCountryOfflineBounds(code, countryEntry?.standalonePoints || []);
    if (!box) return;
    map.fitBounds(
      [
        [box.minLat, box.minLng],
        [box.maxLat, box.maxLng],
      ],
      { padding: [32, 32], maxZoom: 12 }
    );
  };

  const handleDeleteOfflineCountry = async (countryCode: string, label: string) => {
    if (isDownloadingTiles) return;
    const { records, deletedTiles } = await deleteOfflineCountryMap(countryCode);
    setSavedCountryMaps(records);
    setConfirmDeleteOfflineCountryCode(null);
    const updatedCount = await getOfflineTileCount();
    setCachedTileCount(updatedCount);
    setOfflineMapNotice(
      `${label} 지도를 삭제했습니다. (${deletedTiles.toLocaleString()}장 정리 · 총 ${updatedCount.toLocaleString()}장 보관)`
    );
  };

  const handleClearOfflineTiles = async () => {
    if (isDownloadingTiles) return;
    await clearOfflineTileCache();
    setCachedTileCount(0);
    setSavedCountryMaps([]);
    setConfirmDeleteOfflineCountryCode(null);
    setConfirmClearOfflineTiles(false);
    setTileDownloadProgress(null);
    setOfflineMapNotice('기기에 저장된 오프라인 지도 타일을 비웠습니다.');
  };

  const latestDiaryForMaps = sortedDiaries.length > 0 ? sortedDiaries[sortedDiaries.length - 1] : null;
  const topRightGoogleMapsUrl = activeGoogleMapsTarget
    ? buildGoogleMapsUrl(activeGoogleMapsTarget.lat, activeGoogleMapsTarget.lng, { usePin: true })
    : mapViewportCenter
      ? buildGoogleMapsUrl(mapViewportCenter.lat, mapViewportCenter.lng, {
          zoom: mapViewportCenter.zoom,
          usePin: false,
        })
      : latestDiaryForMaps
        ? buildGoogleMapsUrl(latestDiaryForMaps.location.lat, latestDiaryForMaps.location.lng, {
            usePin: true,
          })
        : buildGoogleMapsUrl(34.1205, 133.0076, { zoom: 7, usePin: false });

  return (
    <div
      className="relative z-10 isolate w-full bg-stone-100 dark:bg-stone-950 flex flex-col md:flex-row overflow-hidden rounded-2xl border border-stone-300/80 dark:border-stone-800 shadow-lg transition-all duration-300 h-[calc(100dvh-136px-env(safe-area-inset-bottom,0px))] md:h-[calc(100dvh-155px)] min-h-[360px] md:min-h-[520px]"
    >
      {/* Map Container */}
      <div className={`relative isolate flex-1 ${isMapExpanded ? 'h-full min-h-0 md:h-full' : 'h-[56%] min-h-[240px] md:h-full'} w-full transition-all duration-300`}>
        <div ref={mapContainerRef} className="w-full h-full min-h-0 z-0 isolate" />

        {/* Floating Quick Locate, KML & Expand Controls (Fixed at top right) */}
        <div className="absolute top-2 right-2.5 z-[1100] flex flex-col gap-1.5 items-end max-w-[calc(100%-20px)] pointer-events-none">
          <div className="flex flex-wrap items-center justify-end gap-1.5 pointer-events-auto">
            <button
              id="btn-map-expand-toggle"
              type="button"
              onClick={() => setIsMapExpanded((prev) => !prev)}
              className="md:hidden w-8 h-8 flex items-center justify-center rounded-lg bg-stone-900/90 hover:bg-stone-800 text-white shadow-md hover:shadow-lg border border-stone-700/90 transition active:scale-95 cursor-pointer"
              title={isMapExpanded ? '기본 크기로 축소' : '크게 보기'}
              aria-label={isMapExpanded ? '기본 크기로 축소' : '크게 보기'}
            >
              {isMapExpanded ? (
                <Minimize2 className="w-4 h-4 text-amber-400" />
              ) : (
                <Maximize2 className="w-4 h-4 text-amber-400" />
              )}
            </button>

            <button
              id="btn-fit-all-route"
              type="button"
              onClick={handleFitAllRoute}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-stone-900/90 hover:bg-stone-800 text-white shadow-md hover:shadow-lg border border-stone-700/90 transition active:scale-95 cursor-pointer"
              title="전체 여행 경로 한눈에 보기"
              aria-label="전체 여행 경로 한눈에 보기"
            >
              <Layers className="w-4 h-4 text-amber-400" />
            </button>

            {canManageKml && (
              <button
                id="btn-map-offline-cache"
                type="button"
                onClick={() => {
                  const nextOpen = !isOfflinePanelOpen;
                  setIsKmlPanelOpen(false);
                  setIsOfflinePanelOpen(nextOpen);
                  if (nextOpen && typeof window !== 'undefined' && window.innerWidth < 768) {
                    setIsMapExpanded(true);
                  }
                }}
                className={`w-8 h-8 flex items-center justify-center rounded-lg text-white shadow-md hover:shadow-lg border transition active:scale-95 cursor-pointer ${
                  isOfflinePanelOpen
                    ? 'bg-teal-700 border-teal-500'
                    : 'bg-stone-900/90 hover:bg-stone-800 border-stone-700/90'
                }`}
                title="오프라인 지도 미리 저장 및 캐시 관리"
                aria-label="오프라인 지도 미리 저장 및 캐시 관리"
              >
                {isDownloadingTiles ? (
                  <Loader2 className="w-4 h-4 animate-spin text-teal-300" />
                ) : !isBrowserOnline ? (
                  <WifiOff className="w-4 h-4 text-amber-300" />
                ) : (
                  <CloudDownload className="w-4 h-4 text-teal-400" />
                )}
              </button>
            )}

            <button
              ref={locateMeButtonRef}
              id="btn-map-locate-me"
              type="button"
              onClick={handleLocateMe}
              disabled={isLocating}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-stone-900/90 hover:bg-stone-800 text-white shadow-md hover:shadow-lg border border-stone-700/90 transition active:scale-95 cursor-pointer"
              title={t('mapRealtimeLocation')}
              aria-label={t('mapRealtimeLocation')}
            >
              {isLocating ? (
                <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
              ) : (
                <Navigation className="w-4 h-4 text-blue-400" />
              )}
            </button>

            <a
              id="btn-map-open-google-maps"
              href={topRightGoogleMapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-stone-900/90 hover:bg-stone-800 text-white shadow-md hover:shadow-lg border border-stone-700/90 transition active:scale-95 cursor-pointer"
              title="선택한 포인터 또는 현재 위치를 구글맵으로 열기"
              aria-label="구글맵으로 보기"
            >
              <ExternalLink className="w-4 h-4 text-emerald-400" />
            </a>
          </div>

          {/* Offline Map Tile Download Drawer */}
          {canManageKml && isOfflinePanelOpen && (
            <div className="pointer-events-auto w-72 sm:w-80 max-h-[calc(100dvh-210px)] overflow-y-auto rounded-xl bg-white/95 dark:bg-stone-900/95 backdrop-blur-md border border-stone-200 dark:border-stone-700 shadow-2xl p-3 space-y-2.5 text-stone-900 dark:text-stone-100">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-200 dark:border-stone-800">
                <span className="text-xs font-bold flex items-center gap-1.5">
                  <CloudDownload className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  <span>오프라인 지도 저장</span>
                </span>
                <button
                  type="button"
                  onClick={() => setIsOfflinePanelOpen(false)}
                  className="p-1 rounded-md text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                  aria-label="닫기"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {!isBrowserOnline && (
                <div className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span>현재 오프라인입니다. 저장된 지도가 자동 표시됩니다.</span>
                </div>
              )}

              <div className="px-2.5 py-2 rounded-lg bg-stone-50 dark:bg-stone-950/70 border border-stone-200 dark:border-stone-800 text-[11px] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-stone-800 dark:text-stone-200">
                      저장된 지도 타일: <span className="text-teal-600 dark:text-teal-400 tabular-nums">{cachedTileCount.toLocaleString()}장</span>
                    </div>
                    <div className="text-[10px] text-stone-500 dark:text-stone-400">
                      최대 {OSM_TILE_MAX_ENTRIES.toLocaleString()}장 · 90일 보관
                    </div>
                  </div>
                  {cachedTileCount > 0 && !isDownloadingTiles && !confirmClearOfflineTiles && (
                    <button
                      type="button"
                      onClick={() => setConfirmClearOfflineTiles(true)}
                      className="px-2 py-1 rounded border border-stone-300 dark:border-stone-700 text-[10px] text-stone-600 dark:text-stone-300 hover:text-rose-600 hover:border-rose-400 cursor-pointer shrink-0"
                    >
                      전체 비우기
                    </button>
                  )}
                </div>
                {cachedTileCount > 0 && !isDownloadingTiles && confirmClearOfflineTiles && (
                  <div className="pt-1.5 border-t border-stone-200 dark:border-stone-800 space-y-1.5">
                    <p className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                      저장된 지도 타일 {cachedTileCount.toLocaleString()}장을 모두 삭제할까요?
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleClearOfflineTiles}
                        className="flex-1 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        삭제 확인
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearOfflineTiles(false)}
                        className="px-2.5 py-1 rounded border border-stone-300 dark:border-stone-700 text-[10px] text-stone-600 dark:text-stone-300 cursor-pointer"
                      >
                        취소
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Offline Download Resolution Selector */}
              <div className="p-2 rounded-lg bg-stone-50 dark:bg-stone-950/70 border border-stone-200 dark:border-stone-800 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-stone-800 dark:text-stone-200">
                    다운로드 해상도
                  </span>
                  <span className="text-[10px] font-semibold text-teal-700 dark:text-teal-400">
                    {offlineResolution === '7x'
                      ? '건물·골목 7배 확대 (최대 z19)'
                      : offlineResolution === '5x'
                        ? '도로·골목 5배 확대 (최대 z18)'
                        : '표준 (최대 z14~15)'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <button
                    id="btn-offline-res-standard"
                    type="button"
                    disabled={isDownloadingTiles}
                    onClick={() => setOfflineResolution('standard')}
                    className={`py-1.5 px-1.5 rounded-md text-[11px] font-semibold border transition cursor-pointer disabled:opacity-50 ${
                      offlineResolution === 'standard'
                        ? 'bg-stone-800 dark:bg-stone-100 text-white dark:text-stone-900 border-stone-800 dark:border-stone-100'
                        : 'bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 border-stone-200 dark:border-stone-700 hover:border-stone-400'
                    }`}
                  >
                    표준 (1x)
                  </button>
                  <button
                    id="btn-offline-res-5x"
                    type="button"
                    disabled={isDownloadingTiles}
                    onClick={() => setOfflineResolution('5x')}
                    className={`py-1.5 px-1.5 rounded-md text-[11px] font-bold border transition cursor-pointer disabled:opacity-50 ${
                      offlineResolution === '5x'
                        ? 'bg-teal-700 text-white border-teal-600 shadow-sm'
                        : 'bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 border-stone-200 dark:border-stone-700 hover:border-teal-500'
                    }`}
                  >
                    5배 확대
                  </button>
                  <button
                    id="btn-offline-res-7x"
                    type="button"
                    disabled={isDownloadingTiles}
                    onClick={() => setOfflineResolution('7x')}
                    className={`py-1.5 px-1.5 rounded-md text-[11px] font-bold border transition cursor-pointer disabled:opacity-50 ${
                      offlineResolution === '7x'
                        ? 'bg-amber-600 text-white border-amber-500 shadow-sm'
                        : 'bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 border-stone-200 dark:border-stone-700 hover:border-amber-500'
                    }`}
                  >
                    7배 초정밀
                  </button>
                </div>
                <p className="text-[10px] text-stone-500 dark:text-stone-400 leading-snug">
                  {offlineResolution === '7x'
                    ? '현재 화면 +4단계 확대(최대 z19), 경로 z18·일기 지점 z19 초정밀 지도를 저장합니다.'
                    : offlineResolution === '5x'
                      ? '현재 화면 +3단계 확대(최대 z18), 경로·일기 지점 z17~18 정밀 지도를 저장합니다.'
                      : '기본 확대 단계(최대 z14~15)로 빠르게 가볍게 저장합니다.'}
                </p>
              </div>

              {/* Country-by-country offline map download */}
              <div className="p-2 rounded-lg bg-stone-50 dark:bg-stone-950/70 border border-stone-200 dark:border-stone-800 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold flex items-center gap-1 text-stone-800 dark:text-stone-200">
                    <Globe className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>국가별 지도 다운로드</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleFocusOfflineCountry()}
                    className="text-[10px] font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    지도 이동
                  </button>
                </div>

                <select
                  id="select-offline-country"
                  value={selectedOfflineCountryCode}
                  disabled={isDownloadingTiles}
                  onChange={(e) => setSelectedOfflineCountryCode(e.target.value)}
                  className="w-full px-2 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                >
                  {offlineCountryOptions.activeCountries.length > 0 && (
                    <optgroup label="내 여행·KML 국가">
                      {offlineCountryOptions.activeCountries.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.flag} {c.name} (일기 {c.diaryCount} · KML {c.kmlCount})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="전체 주요 국가">
                    {offlineCountryOptions.presetCountries.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.flag} {c.name}
                      </option>
                    ))}
                  </optgroup>
                </select>

                <button
                  id="btn-offline-save-country"
                  type="button"
                  disabled={isDownloadingTiles || !isBrowserOnline}
                  onClick={() => runOfflineTileDownload('country')}
                  className="w-full py-1.5 px-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-[11px] font-bold transition cursor-pointer disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {offlineResolution === '7x'
                      ? '선택 국가 7배 초정밀 다운로드'
                      : offlineResolution === '5x'
                        ? '선택 국가 5배 고해상도 다운로드'
                        : '선택 국가 지도 다운로드'}
                  </span>
                </button>
              </div>

              {isDownloadingTiles && tileDownloadProgress && (
                <div className="p-2 rounded-lg bg-teal-50/80 dark:bg-teal-950/35 border border-teal-200 dark:border-teal-800/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-semibold text-stone-700 dark:text-stone-200 tabular-nums">
                    <span>
                      저장 중 {tileDownloadProgress.completed.toLocaleString()} / {tileDownloadProgress.total.toLocaleString()}
                    </span>
                    <button
                      type="button"
                      onClick={() => tileDownloadAbortRef.current?.abort()}
                      className="text-rose-600 dark:text-rose-400 font-bold hover:underline cursor-pointer"
                    >
                      중지
                    </button>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-stone-200 dark:bg-stone-800 overflow-hidden">
                    <div
                      className="h-full bg-teal-600 transition-all duration-150"
                      style={{
                        width: `${tileDownloadProgress.total > 0 ? Math.round((tileDownloadProgress.completed / tileDownloadProgress.total) * 100) : 0}%`,
                      }}
                    />
                  </div>
                  <div className="text-[10px] text-stone-600 dark:text-stone-300 tabular-nums">
                    신규 {tileDownloadProgress.downloaded.toLocaleString()} · 기존 {tileDownloadProgress.skipped.toLocaleString()}
                    {tileDownloadProgress.failed > 0 ? ` · 실패 ${tileDownloadProgress.failed.toLocaleString()}` : ''}
                  </div>
                </div>
              )}

              {offlineMapNotice && (
                <div className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-[10px] text-emerald-800 dark:text-emerald-200 flex items-start gap-1.5 leading-snug">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{offlineMapNotice}</span>
                </div>
              )}

              {/* Downloaded Country Maps Management (Re-download & Delete) */}
              {savedCountryMaps.length > 0 && (
                <div className="p-2 rounded-lg bg-stone-50 dark:bg-stone-950/70 border border-stone-200 dark:border-stone-800 space-y-1.5">
                  <div className="text-[11px] font-bold text-stone-800 dark:text-stone-200">
                    국가별 다운 관리 ({savedCountryMaps.length})
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-1.5 pr-0.5">
                    {savedCountryMaps.map((item) => {
                      const label = `${item.flag} ${item.countryName}`;
                      const savedDate = new Date(item.updatedAt).toLocaleDateString('ko-KR', {
                        month: 'numeric',
                        day: 'numeric',
                      });
                      const savedResLabel =
                        item.resolution === '7x' ? '7배' : item.resolution === '5x' ? '5배' : '표준';
                      const redownloadLabel =
                        offlineResolution === '7x'
                          ? '7배 재다운'
                          : offlineResolution === '5x'
                            ? '5배 재다운'
                            : '재다운';
                      return (
                        <div
                          key={item.countryCode}
                          className="rounded-md border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-1.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleFocusOfflineCountry(item.countryCode)}
                              className="flex-1 min-w-0 text-left text-[11px] font-semibold truncate hover:text-teal-700 dark:hover:text-teal-400 cursor-pointer"
                              title={`${label} 지도 위치로 이동`}
                            >
                              {label}
                            </button>
                            <span className="text-[10px] text-stone-500 dark:text-stone-400 tabular-nums shrink-0">
                              {savedResLabel} · {item.tileCount.toLocaleString()}장 · {savedDate}
                            </span>
                          </div>

                          {confirmDeleteOfflineCountryCode === item.countryCode ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isDownloadingTiles}
                                onClick={() => handleDeleteOfflineCountry(item.countryCode, label)}
                                className="flex-1 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold cursor-pointer"
                              >
                                삭제 확인
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteOfflineCountryCode(null)}
                                className="px-2 py-1 rounded border border-stone-300 dark:border-stone-700 text-[10px] cursor-pointer"
                              >
                                취소
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isDownloadingTiles || !isBrowserOnline}
                                onClick={() =>
                                  runOfflineTileDownload('country', {
                                    countryCode: item.countryCode,
                                    forceRefresh: true,
                                    resolution: offlineResolution,
                                  })
                                }
                                className="flex-1 py-1 px-2 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 hover:bg-teal-50 dark:hover:bg-teal-950/40 hover:border-teal-400 text-[10px] font-semibold text-stone-700 dark:text-stone-200 disabled:opacity-50 flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                                title={
                                  offlineResolution === '7x'
                                    ? '7배 초고해상도 최신 타일로 다시 다운로드'
                                    : offlineResolution === '5x'
                                      ? '5배 고해상도 최신 타일로 다시 다운로드'
                                      : '표준 해상도 최신 타일로 다시 다운로드'
                                }
                              >
                                <RefreshCw className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                                <span>{redownloadLabel}</span>
                              </button>

                              <button
                                type="button"
                                disabled={isDownloadingTiles}
                                onClick={() => setConfirmDeleteOfflineCountryCode(item.countryCode)}
                                className="py-1 px-2 rounded border border-stone-300 dark:border-stone-700 bg-stone-50 dark:bg-stone-800 hover:text-rose-600 hover:border-rose-400 text-[10px] font-semibold text-stone-600 dark:text-stone-300 disabled:opacity-50 flex items-center justify-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                                title="이 국가 오프라인 지도 삭제"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>삭제</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <button
                  id="btn-offline-save-viewport"
                  type="button"
                  disabled={isDownloadingTiles || !isBrowserOnline}
                  onClick={() => runOfflineTileDownload('viewport')}
                  className="w-full py-2 px-2.5 rounded-lg bg-teal-700 hover:bg-teal-600 disabled:opacity-50 text-white text-left transition cursor-pointer disabled:cursor-not-allowed"
                >
                  <div className="text-[11px] font-bold">
                    {offlineResolution === '7x'
                      ? '현재 지도 화면 7배 초정밀 저장'
                      : offlineResolution === '5x'
                        ? '현재 지도 화면 5배 고해상도 저장'
                        : '현재 지도 화면 저장'}
                  </div>
                  <div className="text-[10px] text-teal-100/90">
                    {offlineResolution === '7x'
                      ? '보고 있는 지역 +4단계 확대(최대 z19) 초정밀 저장'
                      : offlineResolution === '5x'
                        ? '보고 있는 지역 +3단계 확대(최대 z18) 정밀 저장'
                        : '지금 보고 있는 지역 + 주변 확대 단계'}
                  </div>
                </button>

                <button
                  id="btn-offline-save-routes"
                  type="button"
                  disabled={isDownloadingTiles || !isBrowserOnline}
                  onClick={() => runOfflineTileDownload('routes')}
                  className="w-full py-2 px-2.5 rounded-lg bg-stone-800 hover:bg-stone-700 dark:bg-stone-100 dark:hover:bg-stone-200 disabled:opacity-50 text-white dark:text-stone-900 text-left transition cursor-pointer disabled:cursor-not-allowed"
                >
                  <div className="text-[11px] font-bold">
                    {offlineResolution === '7x'
                      ? '전체 일기·KML 경로 7배 초정밀 저장'
                      : offlineResolution === '5x'
                        ? '전체 일기·KML 경로 5배 고해상도 저장'
                        : '전체 일기·KML 경로 주변 저장'}
                  </div>
                  <div className="text-[10px] opacity-80">
                    {offlineResolution === '7x'
                      ? '일기·KML 경로 따라 건물/골목(z18~19) 초정밀 저장'
                      : offlineResolution === '5x'
                        ? '일기·KML 경로 따라 골목/도로(z17~18) 정밀 저장'
                        : '일기 위치와 표시 중인 KML 경로 따라 저장'}
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* KML Quick Layer Drawer */}
          {isKmlPanelOpen && (
            <div className="pointer-events-auto w-72 sm:w-80 rounded-xl bg-white/95 dark:bg-stone-900/95 backdrop-blur-md border border-stone-200 dark:border-stone-700 shadow-2xl p-3 space-y-2.5 text-stone-900 dark:text-stone-100">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-200 dark:border-stone-800">
                <span className="text-xs font-bold flex items-center gap-1.5">
                  <FolderOpen className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  <span>히스토리 지도 KML ({kmlFiles.length})</span>
                </span>
                <button
                  type="button"
                  onClick={() => setIsKmlPanelOpen(false)}
                  className="p-1 rounded-md text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                  aria-label="닫기"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {kmlFiles.length === 0 ? (
                <p className="text-[11px] text-stone-500 dark:text-stone-400 py-2">
                  추가되거나 다운로드된 KML이 없습니다. KML을 추가하거나 국가별로 다운로드해보세요.
                </p>
              ) : (
                <div className="max-h-52 overflow-y-auto space-y-1.5 pr-0.5">
                  {parsedKmlLayers.map(({ record, parsed, color }) => {
                    const firstPoint =
                      parsed.points[0] ||
                      (parsed.paths[0]?.coordinates[0]
                        ? {
                            lat: parsed.paths[0].coordinates[0][0],
                            lng: parsed.paths[0].coordinates[0][1],
                          }
                        : null);
                    const hasFirstCoord = hasValidCoordinates(firstPoint?.lat, firstPoint?.lng);

                    return (
                    <div
                      key={record.id}
                      className="rounded-lg border border-stone-200 dark:border-stone-800 bg-stone-50/80 dark:bg-stone-950/70 p-2 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (!record.visibleOnMap && onToggleKmlVisibility) {
                              onToggleKmlVisibility(record.id, true);
                            }
                            fitBoundsToKml(record.id);
                          }}
                          className="flex-1 min-w-0 text-left flex items-center gap-1.5 cursor-pointer"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: color }}
                          />
                          <span className="text-xs font-semibold truncate">
                            {getCountryFlagByCode(record.countryCode)} {record.name}
                          </span>
                        </button>
                        <span className="text-[10px] text-stone-500 dark:text-stone-400 tabular-nums shrink-0">
                          {record.pointsCount}pt
                        </span>
                      </div>

                      {confirmDeleteKmlId === record.id ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteKml?.(record.id);
                              setConfirmDeleteKmlId(null);
                            }}
                            className="flex-1 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            삭제 확인
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteKmlId(null)}
                            className="px-2.5 py-1 rounded border border-stone-300 dark:border-stone-700 text-[11px] cursor-pointer"
                          >
                            취소
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onToggleKmlVisibility?.(record.id, !record.visibleOnMap)}
                            className={`flex-1 py-1 px-2 rounded text-[11px] font-medium flex items-center justify-center gap-1 border cursor-pointer ${
                              record.visibleOnMap
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300'
                                : 'bg-white dark:bg-stone-900 border-stone-300 dark:border-stone-700 text-stone-500'
                            }`}
                          >
                            {record.visibleOnMap ? (
                              <Eye className="w-3 h-3" />
                            ) : (
                              <EyeOff className="w-3 h-3" />
                            )}
                            <span>{record.visibleOnMap ? '표시' : '숨김'}</span>
                          </button>

                          {hasFirstCoord && firstPoint && (
                            <a
                              href={buildGoogleMapsUrl(firstPoint.lat, firstPoint.lng, {
                                usePin: true,
                              })}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="py-1 px-2 rounded text-[11px] font-medium border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              title="구글맵에서 대표 위치 보기"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>구글맵</span>
                            </a>
                          )}

                          <button
                            type="button"
                            onClick={() => onDownloadKml?.(record)}
                            className="py-1 px-2 rounded text-[11px] font-medium border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:bg-stone-100 dark:hover:bg-stone-800 flex items-center gap-1 cursor-pointer"
                            title="KML 재다운로드"
                          >
                            <Download className="w-3 h-3" />
                            <span>다운</span>
                          </button>

                          {canManageKml && onDeleteKml && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKmlId(record.id)}
                              className="p-1.5 rounded border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 hover:text-rose-600 text-stone-500 cursor-pointer"
                              title="삭제"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center gap-1.5 pt-1 border-t border-stone-200 dark:border-stone-800">
                <input
                  ref={kmlUploadInputRef}
                  type="file"
                  accept=".kml,.kmz"
                  multiple
                  className="hidden"
                  onChange={async (e) => {
                    if (e.target.files?.length && onImportKmlFiles) {
                      await onImportKmlFiles(e.target.files);
                      e.target.value = '';
                    }
                  }}
                />
                {canManageKml && onImportKmlFiles && (
                  <button
                    type="button"
                    onClick={() => kmlUploadInputRef.current?.click()}
                    className="flex-1 py-1.5 px-2.5 rounded-lg bg-stone-800 hover:bg-stone-700 dark:bg-stone-100 dark:hover:bg-stone-200 text-white dark:text-stone-900 text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>KML 추가</span>
                  </button>
                )}
                {canManageKml && onOpenKmlManager && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsKmlPanelOpen(false);
                      onOpenKmlManager();
                    }}
                    className="flex-1 py-1.5 px-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    국가별 KML 관리
                  </button>
                )}
              </div>
            </div>
          )}

          {showAutoLocateIntro && (
            <div className="pointer-events-none flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-stone-900/90 text-white border border-blue-400/50 text-[11px] font-medium shadow-lg backdrop-blur-md max-w-[290px] leading-snug">
              <Navigation className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>30초 동안 조작이 없으면 30초 단위로 실시간 내 위치가 자동 실행됩니다.</span>
            </div>
          )}

          {kmlDragNotice && (
            <div
              className={`pointer-events-auto px-3 py-1.5 rounded-xl border text-[11px] font-semibold shadow-lg backdrop-blur-md max-w-[260px] text-right ${
                kmlDragNotice.tone === 'dragging'
                  ? 'bg-amber-600/95 text-white border-amber-300/80'
                  : kmlDragNotice.tone === 'saved'
                    ? 'bg-emerald-900/95 text-emerald-100 border-emerald-500/70'
                    : kmlDragNotice.tone === 'error'
                      ? 'bg-rose-950/90 text-rose-200 border-rose-700/70'
                      : 'bg-stone-900/90 text-amber-200 border-amber-500/60'
              }`}
            >
              {kmlDragNotice.text}
            </div>
          )}

          {locateError && (
            <div className="pointer-events-auto px-3 py-1.5 rounded-xl bg-rose-950/90 text-rose-200 border border-rose-700/70 text-[11px] font-semibold shadow-lg">
              {locateError}
            </div>
          )}
        </div>
      </div>

      {/* Side Travel Log & KML Points Itinerary */}
      <div className={`w-full md:w-88 lg:w-96 ${isMapExpanded ? 'hidden md:flex' : 'h-[42%] md:h-full'} bg-white dark:bg-stone-900 border-t md:border-t-0 md:border-l border-stone-200 dark:border-stone-800 flex flex-col z-10 shadow-lg transition-all duration-300`}>
        <div className="p-2.5 sm:p-3 border-b border-stone-200/80 dark:border-stone-800 bg-stone-50/70 dark:bg-stone-950/60 shrink-0 space-y-2">
          <div className="rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-2.5 sm:px-3 py-2 shadow-2xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center font-bold text-xs shrink-0">
                👣
              </div>
              <div className="min-w-0 leading-tight space-y-0.5">
                <h3 className="text-xs sm:text-sm font-bold text-stone-900 dark:text-stone-100 truncate">
                  {t('mapTrailOrder')}
                </h3>
                <p className="text-[10px] sm:text-[11px] text-stone-500 dark:text-stone-400 truncate">
                  {t('mapTrailSubtitle')}
                </p>
              </div>
            </div>

            <div
              className="rounded-lg bg-amber-100 dark:bg-amber-950/70 border border-amber-300/90 dark:border-amber-700/60 text-black dark:text-amber-100 px-3 py-1.5 min-w-[164px] sm:min-w-[180px] space-y-0.5 text-[11px] shrink-0 leading-tight shadow-2xs"
              title={
                cumulativeHasRoadData
                  ? '실제 도로 거리 합산 (미연결 구간은 직선거리 반영)'
                  : '경로 거리 계산 중'
              }
            >
              <div className="flex items-center justify-between gap-3 whitespace-nowrap">
                <span className="font-medium text-black dark:text-amber-200">{t('mapTotalDistance')}</span>
                <span className="font-bold text-black dark:text-amber-100 text-right tabular-nums flex items-center justify-end gap-1">
                  <span>{totalDistance.toLocaleString()}km</span>
                  {isCalculatingRoadDistances && (
                    <Loader2 className="w-3 h-3 animate-spin text-black dark:text-amber-200" />
                  )}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 whitespace-nowrap">
                <span className="font-medium text-black dark:text-amber-200">
                  {t('mapVisitedPlaces')}
                </span>
                <span className="font-bold text-black dark:text-amber-100 text-right tabular-nums">
                  {sortedDiaries.length}
                </span>
              </div>
            </div>
          </div>

          {(canManageKml ? kmlFiles.length > 0 : visibleKmlPointsList.length > 0) && (
            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-stone-200/70 dark:bg-stone-800 border border-stone-300/70 dark:border-stone-700">
              <button
                type="button"
                onClick={() => setSidebarTab('diaries')}
                className={`py-1.5 px-2 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  sidebarTab === 'diaries'
                    ? 'bg-white dark:bg-stone-900 text-stone-900 dark:text-white shadow-2xs'
                    : 'text-stone-600 dark:text-stone-400'
                }`}
              >
                일기 발자취 ({sortedDiaries.length})
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab('kml')}
                className={`py-1.5 px-2 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  sidebarTab === 'kml'
                    ? 'bg-white dark:bg-stone-900 text-teal-700 dark:text-teal-300 shadow-2xs'
                    : 'text-stone-600 dark:text-stone-400'
                }`}
              >
                KML 포인트 ({visibleKmlPointsList.length})
              </button>
            </div>
          )}
        </div>

        {/* Scrollable list */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {sidebarTab === 'kml' ? (
            visibleKmlPointsList.length === 0 ? (
              <div className="py-8 text-center space-y-2 text-xs text-stone-500 dark:text-stone-400">
                <p>현재 지도에 표시 중인 KML 포인트가 없습니다.</p>
                {canManageKml && onOpenKmlManager && (
                  <button
                    type="button"
                    onClick={onOpenKmlManager}
                    className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-600 text-white font-semibold cursor-pointer"
                  >
                    KML 파일 관리 열기
                  </button>
                )}
              </div>
            ) : (
              visibleKmlPointsList.map((item, idx) => (
                <div
                  key={item.key}
                  onClick={() => {
                    if (mapInstanceRef.current) {
                      mapInstanceRef.current.flyTo([item.point.lat, item.point.lng], 15, {
                        duration: 0.9,
                      });
                      const layer = kmlMarkersByKeyRef.current[item.key] as any;
                      if (layer && typeof layer.openPopup === 'function') {
                        window.setTimeout(() => layer.openPopup(), 350);
                      }
                    }
                  }}
                  className="p-3 rounded-xl border border-stone-200 dark:border-stone-800 hover:border-teal-500/60 bg-white dark:bg-stone-800/70 hover:bg-stone-50/60 dark:hover:bg-stone-800 transition-all cursor-pointer space-y-1 shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-stone-400">
                    <span className="font-semibold truncate flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="truncate">
                        {getCountryFlagByCode(item.countryCode)} {item.country} · {item.kmlName}
                      </span>
                    </span>
                    <span className="tabular-nums shrink-0">#{idx + 1}</span>
                  </div>
                  <h4 className="text-xs font-bold text-stone-900 dark:text-stone-100 truncate">
                    {item.point.name}
                  </h4>
                  {item.point.description && (
                    <p className="text-[11px] text-stone-500 dark:text-stone-400 line-clamp-2">
                      {item.point.description}
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[10px] text-stone-400 tabular-nums">
                      {item.point.lat.toFixed(5)}, {item.point.lng.toFixed(5)}
                    </span>
                    <a
                      href={buildGoogleMapsUrl(item.point.lat, item.point.lng, { usePin: true })}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition whitespace-nowrap shrink-0"
                      title="이 KML 포인트를 구글맵으로 보기"
                    >
                      <ExternalLink className="w-2.5 h-2.5" />
                      <span>구글맵</span>
                    </a>
                  </div>
                </div>
              ))
            )
          ) : (
            listDiaries.map((diary, index) => {
              const validPhotos = filterValidPhotos(diary.photos).filter(
                (p) => !failedPhotoKeys[`${diary.id}:${p.id}`]
              );
              const coverPhoto = validPhotos.find((p) => p.isCover) || validPhotos[0];
              const originalDiary = diaries.find((item) => item.id === diary.id) || diary;
              const sequenceNumber = sortedDiaries.length - index;

              return (
                <div
                  key={diary.id}
                  onClick={() => {
                    if (mapInstanceRef.current) {
                      mapInstanceRef.current.flyTo([diary.location.lat, diary.location.lng], 13, {
                        duration: 1,
                      });
                      const marker = markersRef.current[diary.id];
                      if (marker) {
                        marker.openPopup();
                      }
                    }
                  }}
                  className="p-3 rounded-xl border border-stone-200 dark:border-stone-800 hover:border-amber-400 dark:hover:border-amber-500/60 bg-white dark:bg-stone-800/70 hover:bg-stone-50/50 dark:hover:bg-stone-800 transition-all cursor-pointer flex gap-3 shadow-2xs"
                >
                  <div className="w-16 h-16 rounded-lg overflow-hidden bg-stone-100 dark:bg-stone-800 shrink-0 border border-stone-200 dark:border-stone-700 relative">
                    {coverPhoto ? (
                      <MapSidebarThumb
                        src={coverPhoto.url}
                        onError={() =>
                          setFailedPhotoKeys((prev) => ({
                            ...prev,
                            [`${diary.id}:${coverPhoto.id}`]: true,
                          }))
                        }
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-stone-400 dark:text-stone-500 text-xs">
                        No photo
                      </div>
                    )}
                    <span className="absolute top-1 left-1 w-4 h-4 rounded-full bg-stone-900/80 text-white text-[10px] font-bold flex items-center justify-center">
                      {sequenceNumber}
                    </span>
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between gap-1 text-[11px] text-stone-500 dark:text-stone-400 mb-0.5">
                        <span className="flex items-center gap-1 text-amber-700 dark:text-amber-400 font-semibold">
                          <MapPin className="w-3 h-3" />
                          {diary.location.region}
                        </span>
                        <span>{diary.date}</span>
                      </div>
                      <h4 className="text-xs font-bold text-stone-900 dark:text-stone-100 truncate leading-snug">
                        {diary.title}
                      </h4>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-stone-500 dark:text-stone-400 truncate max-w-[115px]">
                        {diary.location.landmark || diary.location.address}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {hasValidCoordinates(diary.location?.lat, diary.location?.lng) && (
                          <a
                            href={buildGoogleMapsUrl(diary.location.lat, diary.location.lng, {
                              usePin: true,
                            })}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition whitespace-nowrap"
                            title="이 일기 포인트를 구글맵으로 보기"
                          >
                            <ExternalLink className="w-2.5 h-2.5" />
                            <span>구글맵</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectDiary(originalDiary);
                          }}
                          className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 flex items-center cursor-pointer whitespace-nowrap"
                        >
                          <span>{t('mapRead')}</span>
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
