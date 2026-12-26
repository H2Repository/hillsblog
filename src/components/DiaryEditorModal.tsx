import React, { useState, useEffect, useRef, useMemo } from 'react';
import { BlogCategoryRecord, DiaryEntry, GeoLocation, TravelPhoto, WeatherType } from '../types';
import { getCurrentGpsPosition, reverseGeocode, POPULAR_SOLO_DESTINATIONS, getLocalDateString } from '../utils/geo';
import { formatCategoryDateSlash } from '../utils/htmlSanitizer';
import { 
  compressPhotoToHd, 
  MAX_DIARY_PAYLOAD_BYTES, 
  MAX_PHOTO_BYTES,
  getDiaryPayloadSizeBytes, 
  formatBytes 
} from '../utils/imageCompressor';
import { filterValidPhotos } from '../utils/storage';
import { useDisplayImageUrl } from '../utils/imageDisplay';
import { createOfflineOsmTileLayer } from '../utils/offlineMapTiles';
import L from 'leaflet';
import { 
  X, 
  MapPin, 
  Navigation, 
  Camera, 
  Upload, 
  Trash2, 
  Star, 
  Sparkles, 
  Loader2, 
  Check, 
  Calendar, 
  Clock, 
  Sun, 
  Cloud, 
  CloudRain, 
  Snowflake, 
  Wind, 
  Compass,
  Image as ImageIcon,
  Tag,
  AlertCircle,
  RotateCcw,
  WifiOff,
  FolderKanban
} from 'lucide-react';

interface DiaryEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (entry: DiaryEntry) => Promise<boolean | void> | boolean | void;
  initialEntry?: DiaryEntry | null;
  categories?: BlogCategoryRecord[];
  selectedCategoryIds?: string[];
}

const SAMPLE_TRAVEL_PHOTOS = [
  {
    url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1200&q=80',
    caption: '시원한 에메랄드빛 바다와 부서지는 파도',
  },
  {
    url: 'https://images.unsplash.com/photo-1519046904884-53103b34b206?auto=format&fit=crop&w=1200&q=80',
    caption: '수평선 너머로 저물어가는 황금빛 석양',
  },
  {
    url: 'https://images.unsplash.com/photo-1540959733332-eab4deabeeaf?auto=format&fit=crop&w=1200&q=80',
    caption: '조용하고 운치 있는 밤 골목길 산책',
  },
  {
    url: 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=1200&q=80',
    caption: '햇살이 잘 드는 아늑한 1인석 카페',
  },
];

const PRESET_TAGS = [
  '#자전거여행',
  '#로드바이크',
  '#해외라이딩',
  '#시마나미해도',
  '#르웨탄호수',
  '#도나우강',
  '#일출라이딩',
  '#노을라이딩',
  '#야간라이딩',
  '#자전거종주',
];

const EditorPhotoThumb: React.FC<{ src: string }> = ({ src }) => {
  const displayUrl = useDisplayImageUrl(src, 320, 0.72);
  if (!displayUrl) {
    return <div className="w-full h-full bg-stone-200 animate-pulse" />;
  }
  return (
    <img
      src={displayUrl}
      alt=""
      className="w-full h-full object-cover"
      loading="lazy"
      decoding="async"
    />
  );
};

export const DiaryEditorModal: React.FC<DiaryEditorModalProps> = ({
  isOpen,
  onClose,
  onSave,
  initialEntry,
  categories = [],
  selectedCategoryIds = [],
}) => {
  const getTodayDateString = () => {
    return getLocalDateString();
  };

  const validSelectedCategories = useMemo(
    () => categories.filter((c) => selectedCategoryIds.includes(c.id)),
    [categories, selectedCategoryIds]
  );

  const getDefaultNewCategoryId = () => {
    if (selectedCategoryIds.length >= 1) return selectedCategoryIds[0];
    return '';
  };

  // Form State
  const [categoryId, setCategoryId] = useState<string>(() =>
    initialEntry?.categoryId || getDefaultNewCategoryId()
  );
  const selectedCategoryRecord = useMemo(
    () => categories.find((c) => c.id === categoryId) || null,
    [categories, categoryId]
  );
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [date, setDate] = useState(() => getTodayDateString());
  const [time, setTime] = useState(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  });
  const [weather, setWeather] = useState<WeatherType>('sunny');
  const [rating, setRating] = useState(5);
  const [moodTags, setMoodTags] = useState<string[]>(['#나홀로여행', '#힐링산책']);
  const [tagInput, setTagInput] = useState('');

  // Offline detection state
  const [isOffline, setIsOffline] = useState(() => {
    return typeof navigator !== 'undefined' ? !navigator.onLine : false;
  });

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Location State
  const [location, setLocation] = useState<GeoLocation>({
    lat: 33.4619,
    lng: 126.3113,
    address: '제주특별자치도 제주시 애월읍 애월로 11',
    region: '제주 애월 한담해변',
    landmark: '한담해안산책로',
    isRealtimeGps: false,
    includeInDistance: true,
  });
  const [isGpsLoading, setIsGpsLoading] = useState(false);
  const [gpsMessage, setGpsMessage] = useState<string | null>(null);

  // Photos State
  const [photos, setPhotos] = useState<TravelPhoto[]>([]);
  const [isCompressingPhotos, setIsCompressingPhotos] = useState(false);
  const [compressionNote, setCompressionNote] = useState<{ text: string; isError: boolean } | null>(null);
  const compressionNoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // Regional Insights
  const [recommendedForSolo, setRecommendedForSolo] = useState('');
  const [localFood, setLocalFood] = useState('');
  const [transportTip, setTransportTip] = useState('');
  const [soloTravelTip, setSoloTravelTip] = useState('');

  // Reset notification & validation/save states
  const [showResetNotice, setShowResetNotice] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const isSubmittingRef = useRef(false);
  const editingEntryIdRef = useRef<string | null>(initialEntry?.id || null);
  const editingEntryCreatedAtRef = useRef<number | null>(initialEntry?.createdAt || null);
  const editingEntryStatusRef = useRef<DiaryEntry['localSyncStatus'] | undefined>(initialEntry?.localSyncStatus);

  // Mini Map ref
  const miniMapContainerRef = useRef<HTMLDivElement>(null);
  const miniMapRef = useRef<L.Map | null>(null);
  const miniMarkerRef = useRef<L.Marker | null>(null);

  useEffect(() => {
    return () => {
      if (compressionNoteTimerRef.current) {
        clearTimeout(compressionNoteTimerRef.current);
      }
    };
  }, []);

  // Clean Reset Form Handler
  const resetForm = () => {
    const now = new Date();
    if (compressionNoteTimerRef.current) {
      clearTimeout(compressionNoteTimerRef.current);
      compressionNoteTimerRef.current = null;
    }
    setCategoryId(initialEntry?.categoryId || getDefaultNewCategoryId());
    setTitle('');
    setContent('');
    setDate(getTodayDateString());
    setTime(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`);
    setWeather('sunny');
    setRating(5);
    setMoodTags(['#자전거여행', '#라이딩']);
    setTagInput('');
    setLocation({
      lat: 33.4619,
      lng: 126.3113,
      address: '제주특별자치도 제주시 애월읍 애월로 11',
      region: '제주 애월 한담해변',
      landmark: '한담해안산책로',
      isRealtimeGps: false,
      includeInDistance: true,
    });
    setPhotos([]);
    setIsCompressingPhotos(false);
    setCompressionNote(null);
    setRecommendedForSolo('');
    setLocalFood('');
    setTransportTip('');
    setSoloTravelTip('');
    setGpsMessage(null);
    setFormError(null);
    setIsSaving(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (cameraInputRef.current) cameraInputRef.current.value = '';
  };

  const handleResetForm = () => {
    resetForm();
    setShowResetNotice(true);
    setTimeout(() => setShowResetNotice(false), 2500);
  };

  // Initialize or populate when opened
  useEffect(() => {
    if (!isOpen) return;

    if (initialEntry) {
      editingEntryIdRef.current = initialEntry.id;
      editingEntryCreatedAtRef.current = initialEntry.createdAt || null;
      editingEntryStatusRef.current = initialEntry.localSyncStatus;
      setCategoryId(initialEntry.categoryId || '');
      setTitle(initialEntry.title || '');
      setContent(initialEntry.content || '');
      setDate(initialEntry.date);
      setTime(initialEntry.time);
      setWeather(initialEntry.weather || 'sunny');
      setRating(initialEntry.rating || 5);
      setMoodTags(initialEntry.moodTags || []);
      setLocation({
        ...initialEntry.location,
        includeInDistance: initialEntry.location?.includeInDistance !== false && initialEntry.includeInDistance !== false,
      });
      setPhotos(filterValidPhotos(initialEntry.photos));
      setRecommendedForSolo(initialEntry.localInsights.recommendedForSolo || '');
      setLocalFood(initialEntry.localInsights.localFood || '');
      setTransportTip(initialEntry.localInsights.transportTip || '');
      setSoloTravelTip(initialEntry.localInsights.soloTravelTip || '');
      setTagInput('');
      setGpsMessage(null);
    } else {
      editingEntryIdRef.current = null;
      editingEntryCreatedAtRef.current = null;
      editingEntryStatusRef.current = undefined;
      // Clean reset to empty defaults for new diary
      resetForm();
      // Try auto-fetching real-time GPS on new modal open if available
      handleAutoFetchGps();
    }
  }, [isOpen, initialEntry]);

  // Initialize Mini Map
  useEffect(() => {
    if (!isOpen) return;

    let resizeObserver: ResizeObserver | null = null;
    const timer = setTimeout(() => {
      if (!miniMapContainerRef.current) return;

      if (miniMapRef.current) {
        miniMapRef.current.remove();
        miniMapRef.current = null;
      }

      const initialLat = typeof location.lat === 'number' && !isNaN(location.lat) ? location.lat : 33.4619;
      const initialLng = typeof location.lng === 'number' && !isNaN(location.lng) ? location.lng : 126.3113;

      const map = L.map(miniMapContainerRef.current, {
        center: [initialLat, initialLng],
        zoom: 13,
        zoomControl: true,
      });

      createOfflineOsmTileLayer().addTo(map);

      const pinIcon = L.divIcon({
        className: 'editor-map-pin',
        html: `
          <div class="w-8 h-8 rounded-full bg-amber-600 border-2 border-white shadow-lg flex items-center justify-center text-white text-xs font-bold animate-bounce">
            📍
          </div>
        `,
        iconSize: [32, 32],
        iconAnchor: [16, 32],
      });

      const marker = L.marker([initialLat, initialLng], {
        icon: pinIcon,
        draggable: true,
      }).addTo(map);

      marker.on('dragend', async () => {
        const pos = marker.getLatLng();
        await updateLocationFromCoords(pos.lat, pos.lng);
      });

      map.on('click', async (e) => {
        marker.setLatLng(e.latlng);
        await updateLocationFromCoords(e.latlng.lat, e.latlng.lng);
      });

      miniMapRef.current = map;
      miniMarkerRef.current = marker;

      setTimeout(() => {
        map.invalidateSize();
      }, 100);

      if (typeof ResizeObserver !== 'undefined' && miniMapContainerRef.current) {
        resizeObserver = new ResizeObserver(() => {
          map.invalidateSize();
        });
        resizeObserver.observe(miniMapContainerRef.current);
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      if (resizeObserver) resizeObserver.disconnect();
      if (miniMapRef.current) {
        miniMapRef.current.remove();
        miniMapRef.current = null;
      }
      miniMarkerRef.current = null;
    };
  }, [isOpen]);

  // Keep mini-map view and marker synced whenever coordinates update (e.g., async offline GPS)
  useEffect(() => {
    if (!isOpen || !miniMapRef.current || !miniMarkerRef.current) return;
    if (typeof location.lat === 'number' && !isNaN(location.lat) && typeof location.lng === 'number' && !isNaN(location.lng)) {
      miniMarkerRef.current.setLatLng([location.lat, location.lng]);
      miniMapRef.current.setView([location.lat, location.lng], miniMapRef.current.getZoom());
    }
  }, [isOpen, location.lat, location.lng]);

  const updateLocationFromCoords = async (lat: number, lng: number, isRealtime = false) => {
    setIsGpsLoading(true);
    try {
      const info = await reverseGeocode(lat, lng);
      setLocation(prev => ({
        ...prev,
        lat,
        lng,
        address: info.address || prev.address,
        region: info.region || prev.region,
        landmark: info.landmark || prev.landmark,
        isRealtimeGps: isRealtime,
      }));
    } catch {
      setLocation(prev => ({
        ...prev,
        lat,
        lng,
        isRealtimeGps: isRealtime,
      }));
    } finally {
      setIsGpsLoading(false);
    }
  };

  const manualGeocodeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleManualCoordChange = (type: 'lat' | 'lng', val: string) => {
    const num = parseFloat(val);
    if (isNaN(num)) {
      setLocation(prev => ({ ...prev, [type]: val }));
      return;
    }

    const newLoc = { ...location, [type]: num, isRealtimeGps: false };
    setLocation(newLoc);

    if (miniMapRef.current && miniMarkerRef.current) {
      miniMapRef.current.setView([newLoc.lat, newLoc.lng], miniMapRef.current.getZoom());
      miniMarkerRef.current.setLatLng([newLoc.lat, newLoc.lng]);
      // Small delay to ensure container sizing is correct if called during state transitions
      setTimeout(() => {
        miniMapRef.current?.invalidateSize();
      }, 50);
    }

    // Debounced reverse geocoding to auto-fill address fields from manual coordinates
    if (manualGeocodeTimerRef.current) clearTimeout(manualGeocodeTimerRef.current);
    manualGeocodeTimerRef.current = setTimeout(async () => {
      if (!isNaN(newLoc.lat) && !isNaN(newLoc.lng)) {
        await updateLocationFromCoords(newLoc.lat, newLoc.lng, false);
      }
    }, 1500); // 1.5s delay to wait for user to finish typing
  };

  const handleAutoFetchGps = async () => {
    setIsGpsLoading(true);
    setGpsMessage('현재 실시간 GPS 위치 확인 중...');
    try {
      const pos = await getCurrentGpsPosition();
      const info = await reverseGeocode(pos.lat, pos.lng);
      setLocation(prev => ({
        lat: pos.lat,
        lng: pos.lng,
        accuracy: pos.accuracy,
        address: info.address,
        region: info.region,
        landmark: info.landmark,
        isRealtimeGps: true,
        includeInDistance: prev.includeInDistance ?? true,
      }));
      setGpsMessage(`실시간 위치 수신 완료 (오차 ±${pos.accuracy}m)`);

      if (miniMapRef.current && miniMarkerRef.current) {
        miniMapRef.current.setView([pos.lat, pos.lng], 14);
        miniMarkerRef.current.setLatLng([pos.lat, pos.lng]);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '위치를 가져올 수 없습니다.';
      setGpsMessage(msg);
    } finally {
      setIsGpsLoading(false);
    }
  };

  const handleSelectPresetDestination = (dest: GeoLocation) => {
    setLocation(prev => ({
      ...dest,
      isRealtimeGps: false,
      includeInDistance: prev.includeInDistance ?? true,
    }));
    if (miniMapRef.current && miniMarkerRef.current) {
      miniMapRef.current.setView([dest.lat, dest.lng], 14);
      miniMarkerRef.current.setLatLng([dest.lat, dest.lng]);
    }
  };

  // Handle Photo Upload: Limits photo size to 3MB (최대 3메가 제한) and optimizes resolution up to 2K
  const handlePhotoFiles = async (filesInput: File[] | FileList | null) => {
    const fileArray = filesInput ? Array.from(filesInput) : [];
    if (fileArray.length === 0) return;

    if (compressionNoteTimerRef.current) {
      clearTimeout(compressionNoteTimerRef.current);
      compressionNoteTimerRef.current = null;
    }
    setFormError(null);
    setIsCompressingPhotos(true);

    let successCount = 0;
    let lastSuccessSummary = '';
    const errors: string[] = [];

    for (let i = 0; i < fileArray.length; i++) {
      const file = fileArray[i];
      try {
        setCompressionNote({
          text: `사진 최적화 중 (최대 3MB 지원, ${i + 1}/${fileArray.length})...`,
          isError: false,
        });
        const result = await compressPhotoToHd(file);
        if (!result.dataUrl || !result.dataUrl.startsWith('data:image/')) {
          throw new Error('변환된 이미지 데이터가 올바르지 않습니다.');
        }

        setPhotos((prev) => {
          const newPhoto: TravelPhoto = {
            id: `photo-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            url: result.dataUrl,
            caption: '',
            timestamp: new Date().toISOString(),
            isCover: prev.length === 0, // first photo becomes cover
          };
          return [...prev, newPhoto];
        });

        successCount++;
        const sizeKb = Math.round(result.sizeBytes / 1024);
        lastSuccessSummary = `사진 ${successCount}장 최적화 완료 (${result.width}×${result.height}px, ${sizeKb}KB / 최대 3MB 이내)`;
      } catch (err: any) {
        console.error('Failed to compress photo:', err);
        const msg = err instanceof Error && err.message ? err.message : '사진 처리 중 오류가 발생했습니다.';
        errors.push(msg);
      }
    }

    setIsCompressingPhotos(false);

    if (errors.length > 0) {
      const detail =
        errors.length === fileArray.length
          ? `사진 등록 실패: ${errors[0]}`
          : `${successCount}장 추가 완료, ${errors.length}장 실패 (${errors[0]})`;
      setCompressionNote({ text: detail, isError: true });
    } else if (successCount > 0) {
      setCompressionNote({ text: lastSuccessSummary, isError: false });
      compressionNoteTimerRef.current = setTimeout(() => {
        setCompressionNote(null);
        compressionNoteTimerRef.current = null;
      }, 3500);
    } else {
      setCompressionNote(null);
    }
  };

  const handleAddSamplePhoto = (sample: { url: string; caption: string }) => {
    setPhotos(prev => [
      ...prev,
      {
        id: `photo-sample-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        url: sample.url,
        caption: sample.caption,
        timestamp: new Date().toISOString(),
        isCover: prev.length === 0,
      },
    ]);
  };

  const handleSetCoverPhoto = (id: string) => {
    setPhotos(prev =>
      prev.map(p => ({
        ...p,
        isCover: p.id === id,
      }))
    );
  };

  const handleRemovePhoto = (id: string) => {
    setPhotos(prev => {
      const filtered = prev.filter(p => p.id !== id);
      if (filtered.length > 0 && !filtered.some(p => p.isCover)) {
        filtered[0].isCover = true;
      }
      return filtered;
    });
  };

  const handleUpdateCaption = (id: string, caption: string) => {
    setPhotos(prev =>
      prev.map(p => (p.id === id ? { ...p, caption } : p))
    );
  };

  // Mood Tag handling
  const handleAddTag = (tagToAdd: string) => {
    const formatted = tagToAdd.trim().startsWith('#') ? tagToAdd.trim() : `#${tagToAdd.trim()}`;
    if (formatted.length > 1 && !moodTags.includes(formatted)) {
      setMoodTags(prev => [...prev, formatted]);
    }
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setMoodTags(prev => prev.filter(t => t !== tagToRemove));
  };

  // Fast byte-size calculation without re-serializing multi-MB base64 photo strings on every keystroke
  const photosPayloadBytes = useMemo(() => {
    let total = 0;
    for (const p of photos) {
      total += (p.url?.length || 0) + (p.thumbnailUrl?.length || 0) + (p.caption?.length || 0) * 3 + 128;
    }
    return total;
  }, [photos]);

  const textPayloadBytes = useMemo(() => {
    return getDiaryPayloadSizeBytes({
      title,
      content,
      date,
      time,
      location,
      weather,
      moodTags,
      rating,
      localInsights: {
        recommendedForSolo,
        localFood,
        transportTip,
        soloTravelTip,
      },
    });
  }, [title, content, date, time, location, weather, moodTags, rating, recommendedForSolo, localFood, transportTip, soloTravelTip]);

  const currentPayloadBytes = textPayloadBytes + photosPayloadBytes;

  const isOverLimit = currentPayloadBytes > MAX_DIARY_PAYLOAD_BYTES;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || isSubmittingRef.current) return;
    setFormError(null);

    if (isCompressingPhotos) {
      setFormError('사진을 최적화하는 중입니다. 잠시 후 다시 눌러주세요.');
      return;
    }
    if (!title.trim()) {
      setFormError('일기 제목을 입력해주세요.');
      return;
    }
    if (!content.trim()) {
      setFormError('여행 일기 내용을 작성해주세요.');
      return;
    }

    isSubmittingRef.current = true;
    setIsSaving(true);
    try {
      let finalPhotos = photos;
      if (isOverLimit && photos.length > 0) {
        const perPhotoMaxBytes = Math.max(
          450_000,
          Math.floor((MAX_DIARY_PAYLOAD_BYTES * 0.65) / Math.max(1, photos.length))
        );
        const compressedList: TravelPhoto[] = [];
        for (const p of photos) {
          if (p.url && p.url.startsWith('data:image/') && Math.round((p.url.length * 3) / 4) > perPhotoMaxBytes) {
            try {
              const res = await compressPhotoToHd(p.url, 0.82, perPhotoMaxBytes, 1920);
              compressedList.push({ ...p, url: res.dataUrl });
              continue;
            } catch {}
          }
          compressedList.push(p);
        }
        finalPhotos = compressedList;
        setPhotos(compressedList);
      }

      const resolvedEditId = editingEntryIdRef.current || initialEntry?.id || null;
      const isEditMode = Boolean(resolvedEditId);
      const preservedCreatedAt = isEditMode
        ? (editingEntryCreatedAtRef.current || initialEntry?.createdAt || (Date.now() - 3600000))
        : Date.now();

      const newDiary: DiaryEntry = {
        id: resolvedEditId || `diary-${Date.now()}`,
        categoryId: categoryId || null,
        title: title.trim(),
        content: content.trim(),
        date,
        time,
        location: {
          ...location,
          includeInDistance: location.includeInDistance !== false,
        },
        photos: finalPhotos,
        weather,
        moodTags,
        localInsights: {
          recommendedForSolo: recommendedForSolo.trim() || '혼자만의 시간을 오롯이 느끼기 좋은 여유로운 장소',
          localFood: localFood.trim() || undefined,
          transportTip: transportTip.trim() || undefined,
          soloTravelTip: soloTravelTip.trim() || undefined,
        },
        rating,
        includeInDistance: location.includeInDistance !== false,
        createdAt: preservedCreatedAt,
        updatedAt: Date.now(),
        isModified: isEditMode,
        localSyncStatus: isEditMode ? editingEntryStatusRef.current : 'not_on_server',
      };

      const result = await onSave(newDiary);
      if (result !== false) {
        onClose();
      } else {
        setFormError('일기 저장 중 오류가 발생했습니다. 다시 시도해주세요.');
      }
    } catch (err: any) {
      const msg = err instanceof Error && err.message ? err.message : '일기 저장 중 오류가 발생했습니다. 다시 시도해주세요.';
      setFormError(msg);
    } finally {
      isSubmittingRef.current = false;
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      id="diary-editor-modal"
      data-skip-keepalive-unlock="true"
      className="fixed inset-0 z-50 overflow-y-auto bg-stone-950/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
    >
      <div className="relative w-full max-w-4xl bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 rounded-2xl shadow-2xl border border-stone-200 dark:border-stone-800 overflow-hidden my-auto max-h-[95dvh] flex flex-col">
        {/* Header */}
        <div className="px-3.5 sm:px-6 py-3 sm:py-4 bg-stone-900 text-white flex items-center justify-between border-b border-stone-800 gap-2">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <div 
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-white shrink-0 transition-all ${
                isOffline 
                  ? 'bg-rose-600 ring-2 ring-rose-500/60 shadow-lg shadow-rose-950/60' 
                  : 'bg-amber-600'
              }`}
              title={isOffline ? 'Off Mode (오프라인 모드)' : '새로운 여행 일기 쓰기'}
            >
              {isOffline ? (
                <WifiOff className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
              ) : (
                <Compass className="w-4 h-4 sm:w-5 sm:h-5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-lg font-bold truncate">
                  {initialEntry ? '여행 일기 수정' : '새로운 여행 일기 쓰기'}
                </h2>
                {isOffline && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-600 text-white tracking-wider uppercase shadow-xs flex items-center gap-1 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse"></span>
                    Off Mode
                  </span>
                )}
              </div>
              <p className="text-xs text-stone-400 hidden sm:block">
                {isOffline 
                  ? '인터넷 연결이 없는 Off Mode 상태입니다. 작성한 일기는 로컬 기기에 안전하게 저장됩니다.'
                  : '실시간 위치와 사진을 연동하여 오늘의 여행 순간을 기록하세요'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              id="btn-editor-reset-header"
              type="button"
              onClick={handleResetForm}
              className="flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 hover:text-white text-[11px] sm:text-xs font-medium transition border border-stone-700 active:scale-95"
              title="입력한 모든 일기 내용을 깨끗하게 초기화합니다"
            >
              <RotateCcw className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>
                <span className="hidden sm:inline">내용 </span>초기화
              </span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-400 hover:text-white hover:bg-stone-800 transition"
              title="닫기"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Reset Notification Toast */}
        {showResetNotice && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-50 bg-stone-900/95 text-white text-xs px-4 py-2 rounded-full shadow-xl border border-amber-500/40 flex items-center gap-2 animate-in fade-in slide-in-from-top-2 duration-200">
            <RotateCcw className="w-3.5 h-3.5 text-amber-400 animate-spin" />
            <span className="font-medium">일기 작성 내용이 깨끗하게 초기화되었습니다.</span>
          </div>
        )}

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-3.5 sm:p-6 space-y-5 sm:space-y-6">
          {/* SECTION 0: Blog Category Assignment */}
          {categories.length > 0 && (
            <div className="bg-stone-50 dark:bg-stone-800/60 rounded-xl p-3.5 sm:p-4 border border-stone-200 dark:border-stone-700 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderKanban className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <h3 className="text-xs sm:text-sm font-bold text-stone-900 dark:text-stone-100">
                    블로그 분류 (분류 코드 부여)
                  </h3>
                </div>
                <span
                  className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-md border ${
                    selectedCategoryRecord
                      ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700/70'
                      : 'bg-stone-200/80 dark:bg-stone-700 text-stone-600 dark:text-stone-300 border-stone-300 dark:border-stone-600'
                  }`}
                >
                  {selectedCategoryRecord ? `코드: ${selectedCategoryRecord.code}` : '미지정'}
                </span>
              </div>

              {validSelectedCategories.length > 1 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    여러 블로그 분류가 선택되어 있습니다. 이 일기에 부여할 분류를 선택하세요.
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {validSelectedCategories.map((cat) => {
                      const active = categoryId === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCategoryId(cat.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                            active
                              ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                              : 'bg-white dark:bg-stone-900 text-stone-700 dark:text-stone-200 border-stone-300 dark:border-stone-600 hover:border-amber-400'
                          }`}
                        >
                          <span className={`font-mono font-bold ${active ? 'text-amber-100' : 'text-amber-700 dark:text-amber-400'}`}>
                            {formatCategoryDateSlash(cat.tripDate)}
                          </span>
                          <span>{cat.title}</span>
                          <span className={`font-mono text-[10px] ${active ? 'text-amber-100' : 'text-stone-500 dark:text-stone-400'}`}>
                            ({cat.code})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <select
                  id="select-diary-blog-category"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-xs sm:text-sm font-medium text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                >
                  <option value="">분류 없음 (미지정)</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {formatCategoryDateSlash(cat.tripDate)} · {cat.title} ({cat.code})
                    </option>
                  ))}
                </select>
                {!initialEntry && validSelectedCategories.length === 1 && categoryId === validSelectedCategories[0].id && (
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-1">
                    현재 선택된 블로그 분류 코드가 자동으로 부여됩니다.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* SECTION 1: Real-time Location & Map Integration */}
          <div className="bg-amber-50/50 dark:bg-amber-950/20 rounded-xl p-3.5 sm:p-5 border border-amber-200/80 dark:border-amber-900/50">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <MapPin className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0" />
                <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100">
                  실시간 위치 연동 & 여행지 지정
                </h3>
              </div>

              {/* Real-time GPS Button */}
              <button
                type="button"
                id="btn-modal-gps-fetch"
                onClick={handleAutoFetchGps}
                disabled={isGpsLoading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm transition active:scale-95"
              >
                {isGpsLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Navigation className="w-3.5 h-3.5" />
                )}
                <span>내 현재 GPS 위치 연동</span>
              </button>
            </div>

            {gpsMessage && (
              <div className="mb-3 text-xs px-3 py-1.5 rounded bg-stone-900 dark:bg-stone-800 text-stone-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">{gpsMessage}</span>
              </div>
            )}

            {/* Location Inputs & Interactive Mini Map Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Mini Map */}
              <div className="lg:col-span-5 h-44 sm:h-48 rounded-xl overflow-hidden border border-stone-300 dark:border-stone-700 relative">
                <div ref={miniMapContainerRef} className="w-full h-full" />
                <div className="absolute bottom-1.5 left-1.5 bg-stone-900/80 text-white text-[10px] px-2 py-0.5 rounded shadow pointer-events-none">
                  지도를 클릭하거나 핀을 드래그하여 위치 변경
                </div>
              </div>

              {/* Location Text Details */}
              <div className="lg:col-span-7 space-y-2.5">
                <div>
                  <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                    지역 명칭
                  </label>
                  <input
                    type="text"
                    value={location.region}
                    onChange={(e) => setLocation({ ...location, region: e.target.value })}
                    placeholder="예: TP. Thanh Hóa, Quận Hoàn Kiếm, Hà Nội, 경기도 수원시"
                    className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                    상세 주소
                  </label>
                  <input
                    type="text"
                    value={location.address}
                    onChange={(e) => setLocation({ ...location, address: e.target.value })}
                    placeholder="예: Đường Hồ Xuân Hương, Phố Lý Quốc Sư, 만석로"
                    className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                  />
                </div>

                <div className="flex gap-2">
                  <div className="flex-1 min-w-0">
                    <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                      구체적 여행 포인트 / 명소
                    </label>
                    <input
                      type="text"
                      value={location.landmark || ''}
                      onChange={(e) => setLocation({ ...location, landmark: e.target.value })}
                      placeholder="예: Nhà thờ Lớn Hà Nội, Cầu Hữu Nghị, Cảng HKQT Nội Bài"
                      className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                    />
                  </div>
                  <div className="w-full sm:w-auto flex-1">
                    <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                      좌표 (위도, 경도)
                    </label>
                    <div className="flex gap-1">
                      <div className="relative flex-1">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[9px] font-bold text-stone-400 dark:text-stone-500">LAT</span>
                        <input
                          type="number"
                          step="0.000001"
                          value={location.lat}
                          onChange={(e) => handleManualCoordChange('lat', e.target.value)}
                          className="w-full pl-8 pr-2 py-2 text-[11px] rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 focus:ring-2 focus:ring-amber-500/50"
                        />
                      </div>
                      <div className="relative flex-1">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[9px] font-bold text-stone-400 dark:text-stone-500">LNG</span>
                        <input
                          type="number"
                          step="0.000001"
                          value={location.lng}
                          onChange={(e) => handleManualCoordChange('lng', e.target.value)}
                          className="w-full pl-8 pr-2 py-2 text-[11px] rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 focus:ring-2 focus:ring-amber-500/50"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Popular Presets */}
                <div className="pt-1">
                  <span className="text-[11px] text-stone-500 dark:text-stone-400 mr-1.5">추천 코스:</span>
                  <div className="inline-flex flex-wrap gap-1">
                    {POPULAR_SOLO_DESTINATIONS.map((dest) => (
                      <button
                        key={dest.region}
                        type="button"
                        onClick={() => handleSelectPresetDestination(dest)}
                        className="text-[10px] px-2 py-0.5 rounded bg-white dark:bg-stone-800 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-stone-700 dark:text-stone-300 border border-stone-200 dark:border-stone-700 transition"
                      >
                        {dest.region}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Include / Exclude in Cumulative Riding Distance Setting */}
                <div className="pt-2.5 border-t border-amber-200/80 dark:border-amber-900/50">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white/90 dark:bg-stone-900/90 p-2.5 rounded-xl border border-amber-200/90 dark:border-amber-900/50 shadow-2xs">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-stone-900 dark:text-stone-100">🚴 누적 주행거리 계산</span>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                          location.includeInDistance !== false
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                            : 'bg-stone-200 dark:bg-stone-800 text-stone-700 dark:text-stone-300 border border-stone-300 dark:border-stone-700'
                        }`}>
                          {location.includeInDistance !== false ? '✓ 포함' : '✕ 제외'}
                        </span>
                      </div>
                      <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                        {location.includeInDistance !== false
                          ? '이 위치까지의 자전거 이동 거리가 총 누적 주행거리에 합산됩니다.'
                          : '경유지나 대중교통 이동, 단순 체크인으로 누적 주행거리 합산에서 제외됩니다.'}
                      </p>
                    </div>

                    <div className="inline-flex rounded-lg border border-stone-300 dark:border-stone-700 bg-stone-100 dark:bg-stone-800 p-0.5 shrink-0 self-start sm:self-center">
                      <button
                        type="button"
                        onClick={() => setLocation((prev) => ({ ...prev, includeInDistance: true }))}
                        className={`px-3 py-1.5 text-xs rounded-md font-bold transition cursor-pointer ${
                          location.includeInDistance !== false
                            ? 'bg-amber-600 text-white shadow-sm'
                            : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
                        }`}
                      >
                        포함
                      </button>
                      <button
                        type="button"
                        onClick={() => setLocation((prev) => ({ ...prev, includeInDistance: false }))}
                        className={`px-3 py-1.5 text-xs rounded-md font-bold transition cursor-pointer ${
                          location.includeInDistance === false
                            ? 'bg-stone-800 dark:bg-stone-700 text-white shadow-sm'
                            : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
                        }`}
                      >
                        제외
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* SECTION 2: Photo Upload & Live Camera Integration */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Camera className="w-5 h-5 text-amber-700 dark:text-amber-400" />
                  <h3 className="text-sm font-bold text-stone-900 dark:text-stone-100">
                    여행 사진 연동 ({photos.length}장)
                  </h3>
                </div>
                <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                  사진 용량은 장당 최대 3MB까지 자동 최적화되며, 여러 장의 사진도 안전하게 저장 및 업로드됩니다.
                </p>
              </div>

              {/* Upload & Camera Buttons */}
              <div className="flex items-center gap-2">
                <label
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-white text-xs font-medium transition cursor-pointer"
                  title="카메라로 실시간 촬영하기"
                >
                  <input
                    ref={cameraInputRef}
                    type="file"
                    onChange={(e) => {
                      const inputEl = e.currentTarget;
                      const selected: File[] = inputEl.files ? Array.from(inputEl.files) : [];
                      handlePhotoFiles(selected).finally(() => {
                        inputEl.value = '';
                      });
                    }}
                    accept="image/*,.heic,.heif"
                    capture="environment"
                    className="sr-only"
                    name="cameraInput"
                  />
                  <Camera className="w-3.5 h-3.5 text-amber-400" />
                  <span>카메라 촬영</span>
                </label>
                <label
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium transition shadow-sm cursor-pointer"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    onChange={(e) => {
                      const inputEl = e.currentTarget;
                      const selected: File[] = inputEl.files ? Array.from(inputEl.files) : [];
                      handlePhotoFiles(selected).finally(() => {
                        inputEl.value = '';
                      });
                    }}
                    accept="image/*,.heic,.heif,.webp,.png,.jpg,.jpeg"
                    multiple
                    className="sr-only"
                    name="photoInput"
                  />
                  <Upload className="w-3.5 h-3.5" />
                  <span>사진 업로드</span>
                </label>
              </div>
            </div>

            {/* Compression Progress Notification */}
            {compressionNote && (
              <div
                className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-medium animate-fadeIn ${
                  compressionNote.isError
                    ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200'
                    : 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                }`}
              >
                {isCompressingPhotos ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600 dark:text-amber-400 shrink-0" />
                ) : compressionNote.isError ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                ) : (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
                <span>{compressionNote.text}</span>
              </div>
            )}

            {/* Photo List Grid */}
            {photos.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {photos.map((photo) => (
                  <div
                    key={photo.id}
                    className="group relative rounded-xl overflow-hidden border border-stone-200 dark:border-stone-700 bg-stone-100 dark:bg-stone-800 flex flex-col"
                  >
                    <div className="relative h-28 w-full">
                      <EditorPhotoThumb src={photo.thumbnailUrl || photo.url} />
                      {photo.isCover && (
                        <span className="absolute top-2 left-2 bg-amber-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded shadow">
                          대표 사진
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemovePhoto(photo.id)}
                        className="absolute top-2 right-2 p-1 rounded-full bg-stone-900/70 hover:bg-rose-600 text-white transition"
                        title="사진 삭제"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="p-2 space-y-1.5 bg-white dark:bg-stone-900 flex-1 flex flex-col justify-between">
                      <input
                        type="text"
                        value={photo.caption || ''}
                        onChange={(e) => handleUpdateCaption(photo.id, e.target.value)}
                        placeholder="사진 설명 입력..."
                        className="w-full text-xs px-2 py-1 rounded border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                      />
                      {!photo.isCover && (
                        <button
                          type="button"
                          onClick={() => handleSetCoverPhoto(photo.id)}
                          className="text-[10px] text-stone-500 dark:text-stone-400 hover:text-amber-700 dark:hover:text-amber-400 font-medium text-left"
                        >
                          ⭐️ 대표 사진으로 설정
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="border-2 border-dashed border-stone-300 dark:border-stone-700 rounded-xl p-6 text-center bg-stone-50/50 dark:bg-stone-950/50">
                <ImageIcon className="w-8 h-8 mx-auto text-stone-400 dark:text-stone-500 mb-2" />
                <p className="text-xs text-stone-600 dark:text-stone-400 font-medium">
                  여행 중 촬영한 사진을 업로드하거나 실시간 카메라로 바로 담아보세요.
                </p>
                <div className="mt-3 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-lg bg-stone-200 dark:bg-stone-800 hover:bg-stone-300 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 text-xs font-medium transition"
                  >
                    사진 파일 선택
                  </button>
                  <span className="text-xs text-stone-400 dark:text-stone-500">또는</span>
                  <div className="flex gap-1">
                    {SAMPLE_TRAVEL_PHOTOS.slice(0, 2).map((s, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleAddSamplePhoto(s)}
                        className="text-[11px] px-2 py-1 rounded bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-300 transition"
                      >
                        샘플 사진 {idx + 1} 추가
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* SECTION 3: Date, Time, Weather, Rating */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1 flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-stone-500 dark:text-stone-400" />
                <span>날짜</span>
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-stone-500 dark:text-stone-400" />
                <span>시간</span>
              </label>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full px-3 py-2 text-xs sm:text-sm rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                날씨
              </label>
              <div className="flex items-center gap-1">
                {(
                  [
                    { type: 'sunny', label: '맑음', icon: Sun },
                    { type: 'cloudy', label: '흐림', icon: Cloud },
                    { type: 'rainy', label: '비', icon: CloudRain },
                    { type: 'windy', label: '바람', icon: Wind },
                  ] as const
                ).map(({ type, label, icon: Icon }) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setWeather(type)}
                    className={`flex-1 p-2 rounded-lg border flex flex-col items-center gap-0.5 text-[10px] transition ${
                      weather === type
                        ? 'bg-amber-600 text-white border-amber-600 font-bold'
                        : 'bg-white dark:bg-stone-950 text-stone-600 dark:text-stone-400 border-stone-200 dark:border-stone-700 hover:bg-stone-50 dark:hover:bg-stone-800'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                만족도 별점
              </label>
              <div className="flex items-center h-10 px-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 gap-1">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setRating(star)}
                    className="p-1 text-stone-300 dark:text-stone-600 hover:scale-110 transition"
                  >
                    <Star
                      className={`w-5 h-5 ${
                        star <= rating
                          ? 'text-amber-500 fill-amber-500'
                          : 'text-stone-300 dark:text-stone-600'
                      }`}
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* SECTION 4: Title & Story Content */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1">
                일기 제목
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="오늘의 여정을 한 문장으로 표현해보세요 (예: 고요한 바닷가 골목길에서 마주친 작은 위로)"
                className="w-full px-4 py-2.5 text-sm font-semibold rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-stone-700 dark:text-stone-300">
                  나홀로 여행 일기 이야기
                </label>
                <span className="text-[11px] text-stone-400 dark:text-stone-500">
                  {content.length}자
                </span>
              </div>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={5}
                placeholder="혼자 여행하며 보고 느낀 점, 길 위에서의 생각, 마주친 풍경과 사람들, 나 자신과의 대화를 자유롭게 기록해보세요..."
                className="w-full px-4 py-3 text-sm rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 focus:outline-none focus:ring-2 focus:ring-amber-500/50 leading-relaxed font-sans"
              />
            </div>
          </div>

          {/* SECTION 5: Regional Insights for Travelers */}
          <div className="bg-stone-50 dark:bg-stone-950/60 rounded-xl p-4 sm:p-5 border border-stone-200 dark:border-stone-800 space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h4 className="text-xs font-bold text-stone-900 dark:text-stone-100 uppercase tracking-wider">
                코스 정보 & 여행자 맞춤 팁 (Route Guide)
              </h4>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1">
                  여행 추천 이유 & 코스 특징
                </label>
                <input
                  type="text"
                  value={recommendedForSolo}
                  onChange={(e) => setRecommendedForSolo(e.target.value)}
                  placeholder="예: 완만한 경사로와 전용 도로 완비, 호수/해안 파노라마 뷰"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1">
                  라이더 추천 보급식 / 로컬 카페
                </label>
                <input
                  type="text"
                  value={localFood}
                  onChange={(e) => setLocalFood(e.target.value)}
                  placeholder="예: 갓 구운 와플, 지역 특산 과일 주스, 따뜻한 에스프레소"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1">
                  코스 접근성 & 교통 팁
                </label>
                <input
                  type="text"
                  value={transportTip}
                  onChange={(e) => setTransportTip(e.target.value)}
                  placeholder="예: 인접 기차역에서 대여 및 열차 내 거치 가능"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-stone-600 dark:text-stone-400 mb-1">
                  여행 꿀팁
                </label>
                <input
                  type="text"
                  value={soloTravelTip}
                  onChange={(e) => setSoloTravelTip(e.target.value)}
                  placeholder="예: 일몰 30분 전 골든아워 진입 추천, 전조등/후미등 점등 필수"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500"
                />
              </div>
            </div>
          </div>

          {/* SECTION 6: Mood Tags */}
          <div>
            <label className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1.5 flex items-center gap-1">
              <Tag className="w-3.5 h-3.5 text-stone-500 dark:text-stone-400" />
              <span>여행 태그 & 무드</span>
            </label>
            <div className="flex flex-wrap items-center gap-1.5 mb-2">
              {moodTags.map((t) => (
                <span
                  key={t}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60"
                >
                  <span>{t}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveTag(t)}
                    className="hover:text-rose-700 dark:hover:text-rose-400"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag(tagInput);
                  }
                }}
                placeholder="#태그 직접 입력 후 엔터"
                className="px-3 py-1.5 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 text-stone-900 dark:text-stone-100 placeholder:text-stone-400 dark:placeholder:text-stone-500 flex-1 max-w-xs"
              />
              <button
                type="button"
                onClick={() => handleAddTag(tagInput)}
                className="px-3 py-1.5 rounded-lg bg-stone-200 dark:bg-stone-800 hover:bg-stone-300 dark:hover:bg-stone-700 text-xs font-medium text-stone-800 dark:text-stone-200"
              >
                추가
              </button>

              <div className="hidden sm:flex items-center gap-1 ml-2">
                <span className="text-[11px] text-stone-400 dark:text-stone-500">추천:</span>
                {PRESET_TAGS.slice(0, 4).map((pt) => (
                  <button
                    key={pt}
                    type="button"
                    onClick={() => handleAddTag(pt)}
                    className="text-[10px] px-2 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-amber-50 dark:hover:bg-amber-950/50"
                  >
                    {pt}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {formError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300 font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Footer Buttons & 10MB Capacity Meter */}
          <div className="pt-3 sm:pt-4 border-t border-stone-200 dark:border-stone-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-between sm:justify-start">
              <button
                id="btn-editor-reset-footer"
                type="button"
                onClick={handleResetForm}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-stone-600 dark:text-stone-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl transition border border-stone-200 dark:border-stone-700 hover:border-rose-300 dark:hover:border-rose-800 active:scale-95 cursor-pointer"
                title="작성 중인 모든 입력 내용을 깨끗하게 초기화합니다"
              >
                <RotateCcw className="w-3.5 h-3.5 text-stone-400 dark:text-stone-500" />
                <span>
                  <span className="hidden sm:inline">내용 </span>초기화
                </span>
              </button>

              {/* 30MB Capacity Meter & 3MB Photo limit */}
              <div className="flex items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 text-[11px] sm:text-xs">
                <span className="text-stone-500 dark:text-stone-400 text-[10px] sm:text-[11px]">용량:</span>
                <span className={`font-mono text-[11px] sm:text-xs font-bold ${isOverLimit ? 'text-amber-600 dark:text-amber-400' : 'text-stone-700 dark:text-stone-200'}`}>
                  {formatBytes(currentPayloadBytes)} / 30MB
                </span>
                <div className="w-12 sm:w-16 h-1.5 rounded-full bg-stone-200 dark:bg-stone-700 overflow-hidden hidden xs:block">
                  <div
                    className={`h-full transition-all duration-300 ${
                      isOverLimit ? 'bg-amber-500' : currentPayloadBytes > 21_000_000 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${Math.min(100, (currentPayloadBytes / MAX_DIARY_PAYLOAD_BYTES) * 100)}%` }}
                  />
                </div>
                <span className="text-[10px] text-amber-700 dark:text-amber-300 font-semibold hidden md:inline-block bg-amber-50 dark:bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-200/60 dark:border-amber-800/60">
                  사진당 최대 3MB
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 sm:flex-initial px-4 py-2 text-xs font-semibold text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-stone-800 rounded-xl transition cursor-pointer text-center justify-center"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="flex-1 sm:flex-initial px-5 sm:px-6 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold shadow-md shadow-amber-900/30 transition active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer text-center"
              >
                {isSaving ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" /> : <Check className="w-4 h-4 shrink-0" />}
                <span>{isSaving ? '저장 중...' : initialEntry ? '일기 수정 완료' : '일기 등록'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
