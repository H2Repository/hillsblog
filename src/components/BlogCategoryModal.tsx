import React, { useEffect, useMemo, useState } from 'react';
import {
  BlogCategoryRecord,
  BlogCategorySelection,
  CategoryFilterMode,
  DiaryEntry,
} from '../types';
import {
  BookOpen,
  Calendar,
  CalendarRange,
  Check,
  Edit3,
  FolderKanban,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { HtmlConceptEditor } from './HtmlConceptEditor';
import {
  formatCategoryDateSlash,
  normalizeCategoryDate,
  sanitizeConceptHtml,
  stripHtmlToText,
} from '../utils/htmlSanitizer';
import { generateCategoryCode, getSelectedCategoryIds } from '../services/categoryCloudSql';

interface BlogCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  categories: BlogCategoryRecord[];
  diaries: DiaryEntry[];
  selection: BlogCategorySelection;
  canManage: boolean;
  isAdmin: boolean;
  onApplySelection: (next: BlogCategorySelection) => void;
  onSaveCategory: (record: BlogCategoryRecord) => Promise<void>;
  onDeleteCategory: (categoryId: string) => Promise<void>;
}

export const BlogCategoryModal: React.FC<BlogCategoryModalProps> = ({
  isOpen,
  onClose,
  categories,
  diaries,
  selection,
  canManage,
  isAdmin,
  onApplySelection,
  onSaveCategory,
  onDeleteCategory,
}) => {
  const [activeTab, setActiveTab] = useState<'select' | 'manage'>('select');
  const [draftMode, setDraftMode] = useState<CategoryFilterMode>(selection.filterMode);
  const [draftCategoryId, setDraftCategoryId] = useState<string | null>(
    () => getSelectedCategoryIds(selection)[0] || null
  );
  const [draftPeriodStart, setDraftPeriodStart] = useState(selection.periodStart);
  const [draftPeriodEnd, setDraftPeriodEnd] = useState(selection.periodEnd);
  const [readingCategory, setReadingCategory] = useState<BlogCategoryRecord | null>(null);

  // Form state for create/edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tripDate, setTripDate] = useState('');
  const [title, setTitle] = useState('');
  const [code, setCode] = useState('');
  const [conceptHtml, setConceptHtml] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const initialId = getSelectedCategoryIds(selection)[0] || null;
    setActiveTab('select');
    setDraftMode(selection.filterMode);
    setDraftCategoryId(initialId);
    setDraftPeriodStart(selection.periodStart);
    setDraftPeriodEnd(selection.periodEnd);
    setReadingCategory(null);
    setConfirmDeleteId(null);
    setFormError(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (readingCategory) {
          setReadingCategory(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose, readingCategory]);

  const linkedCountByCategory = useMemo(() => {
    const counts: Record<string, number> = {};
    diaries.forEach((d) => {
      if (d.categoryId) {
        counts[d.categoryId] = (counts[d.categoryId] || 0) + 1;
      }
    });
    return counts;
  }, [diaries]);

  if (!isOpen) return null;

  const startCreateForm = () => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const defaultDate = `${yyyy}-${mm}-${dd}`;
    setEditingId(null);
    setTripDate(defaultDate);
    setTitle('');
    setCode(generateCategoryCode(defaultDate, categories));
    setConceptHtml('');
    setFormError(null);
    setActiveTab('manage');
  };

  const startEditForm = (cat: BlogCategoryRecord) => {
    setEditingId(cat.id);
    setTripDate(cat.tripDate || '');
    setTitle(cat.title || '');
    setCode(cat.code || '');
    setConceptHtml(sanitizeConceptHtml(cat.conceptHtml || ''));
    setFormError(null);
    setActiveTab('manage');
  };

  const handleTripDateChange = (raw: string) => {
    setTripDate(raw);
    if (!editingId) {
      const normalized = normalizeCategoryDate(raw);
      if (normalized) {
        setCode(generateCategoryCode(normalized, categories));
      }
    }
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedDate = normalizeCategoryDate(tripDate);
    if (!normalizedDate) {
      setFormError('년/월/일을 올바르게 선택해 주세요.');
      return;
    }
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('분류 여행 내용을 입력해 주세요.');
      return;
    }

    const existing = editingId ? categories.find((c) => c.id === editingId) : undefined;
    const finalCode =
      existing?.code ||
      code.trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 48) ||
      generateCategoryCode(normalizedDate, categories);
    const now = Date.now();
    const record: BlogCategoryRecord = {
      id: existing?.id || `cat_${normalizedDate.replace(/-/g, '')}_${now.toString(36)}`,
      code: finalCode,
      tripDate: normalizedDate,
      endDate: null,
      title: trimmedTitle.slice(0, 120),
      conceptHtml: sanitizeConceptHtml(conceptHtml),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    setIsSaving(true);
    setFormError(null);
    try {
      await onSaveCategory(record);
      setDraftCategoryId(record.id);
      setActiveTab('select');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '블로그 분류 저장에 실패했습니다.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async (categoryId: string) => {
    await onDeleteCategory(categoryId);
    setConfirmDeleteId(null);
    setDraftCategoryId((prev) => (prev === categoryId ? null : prev));
    if (readingCategory?.id === categoryId) setReadingCategory(null);
    if (editingId === categoryId) {
      setEditingId(null);
      setActiveTab('select');
    }
  };

  const handleApply = () => {
    if (draftMode === 'period') {
      const start = draftPeriodStart ? normalizeCategoryDate(draftPeriodStart) : '';
      const end = draftPeriodEnd ? normalizeCategoryDate(draftPeriodEnd) : '';
      if (start && end && end < start) {
        setFormError('종료일은 시작일보다 빠를 수 없습니다.');
        return;
      }
      onApplySelection({
        selectedCategoryId: draftCategoryId,
        selectedCategoryIds: draftCategoryId ? [draftCategoryId] : [],
        filterMode: 'period',
        periodStart: start,
        periodEnd: end,
      });
      onClose();
      return;
    }

    onApplySelection({
      selectedCategoryId: draftCategoryId,
      selectedCategoryIds: draftCategoryId ? [draftCategoryId] : [],
      filterMode: 'category',
      periodStart: '',
      periodEnd: '',
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 backdrop-blur-md p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[90dvh] rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 bg-stone-900 text-white border-b border-stone-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center shrink-0">
              <FolderKanban className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate">블로그 분류 · 보기 선택</h2>
              <p className="text-[11px] text-stone-400 truncate">
                {canManage
                  ? '년/월/일별 여행 분류 등록, HTML 컨셉 작성 및 일기 보기 기준을 설정합니다.'
                  : '등록된 여행 분류 또는 기간(년월일)을 선택하여 열람할 수 있습니다.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-400 hover:text-white hover:bg-stone-800 transition cursor-pointer shrink-0"
            aria-label="닫기"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Action Bar (manage button for app users only; '선택 · 필터 보기' removed) */}
        {canManage && (
          <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-2.5 bg-stone-100 dark:bg-stone-800/70 border-b border-stone-200 dark:border-stone-700 shrink-0">
            <button
              type="button"
              onClick={startCreateForm}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer inline-flex items-center gap-1 ${
                activeTab === 'manage'
                  ? 'bg-stone-900 dark:bg-amber-600 text-white shadow-2xs'
                  : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-200 hover:bg-stone-50 dark:hover:bg-stone-800'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              {editingId ? '분류 수정' : '새 분류 등록'}
            </button>

            {!isAdmin && (
              <span className="text-[10.5px] font-medium text-amber-700 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-950/50 border border-amber-300/70 dark:border-amber-700/60 px-2.5 py-1 rounded-lg truncate">
                로컬 저장됨 · 서버 반영은 블로그 관리자 로그인 시 자동 동기화
              </span>
            )}
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {activeTab === 'select' ? (
            <>
              {/* Filter Mode Selector: 분류 선택 / 기간(년월일) */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-stone-100 dark:bg-stone-800 border border-stone-200 dark:border-stone-700">
                <button
                  type="button"
                  onClick={() => setDraftMode('category')}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-xs font-bold transition cursor-pointer ${
                    draftMode === 'category'
                      ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-2xs'
                      : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>분류 선택</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDraftMode('period')}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg text-xs font-bold transition cursor-pointer ${
                    draftMode === 'period'
                      ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-2xs'
                      : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                  }`}
                >
                  <CalendarRange className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span>기간 (년월일)</span>
                </button>
              </div>

              {/* Mode: Period (Date-only YYYY-MM-DD) */}
              {draftMode === 'period' && (
                <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-800/60 space-y-2.5">
                  <div className="text-xs font-bold text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                    <Calendar className="w-4 h-4" />
                    <span>년/월/일 기간 선택</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] font-semibold text-stone-600 dark:text-stone-300">
                        시작일
                      </span>
                      <input
                        type="date"
                        value={draftPeriodStart}
                        onChange={(e) => setDraftPeriodStart(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-xs font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] font-semibold text-stone-600 dark:text-stone-300">
                        종료일
                      </span>
                      <input
                        type="date"
                        value={draftPeriodEnd}
                        onChange={(e) => setDraftPeriodEnd(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-xs font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                      />
                    </label>
                  </div>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400">
                    시간 제외하고 날짜(년/월/일) 기준으로 일기를 필터링합니다.
                  </p>
                </div>
              )}

              {/* Registered Categories List */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-stone-700 dark:text-stone-200">
                    등록된 블로그 분류 ({categories.length})
                  </span>
                </div>

                {categories.length === 0 ? (
                  <div className="p-6 rounded-xl border border-dashed border-stone-300 dark:border-stone-700 text-center space-y-2">
                    <p className="text-xs text-stone-500 dark:text-stone-400">
                      등록된 블로그 분류가 아직 없습니다.
                    </p>
                    {canManage && (
                      <button
                        type="button"
                        onClick={startCreateForm}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        첫 분류 등록하기
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {categories.map((cat) => {
                      const isSelected = draftCategoryId === cat.id;
                      const linkedCount = linkedCountByCategory[cat.id] || 0;
                      const snippet = stripHtmlToText(cat.conceptHtml || '');
                      const toggleCategory = () => {
                        setDraftCategoryId((prev) => (prev === cat.id ? null : cat.id));
                        if (!isSelected && draftMode !== 'category') {
                          setDraftMode('category');
                        }
                      };
                      return (
                        <div
                          key={cat.id}
                          role="button"
                          tabIndex={0}
                          aria-pressed={isSelected}
                          onClick={toggleCategory}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggleCategory();
                            }
                          }}
                          className={`p-3 rounded-xl border transition cursor-pointer ${
                            isSelected
                              ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-500 dark:border-amber-500/80 ring-1 ring-amber-400/50'
                              : 'bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-700 hover:border-amber-300 dark:hover:border-stone-600'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] font-mono font-bold text-amber-700 dark:text-amber-300">
                                  {formatCategoryDateSlash(cat.tripDate)}
                                </span>
                                <span className="text-[10px] font-mono text-stone-500 dark:text-stone-400 bg-stone-100 dark:bg-stone-800 px-1.5 py-0.5 rounded">
                                  코드 {cat.code}
                                </span>
                                <span className="text-[10px] text-stone-500 dark:text-stone-400">
                                  연결 일기 {linkedCount}건
                                </span>
                              </div>
                              <div className="text-sm font-bold text-stone-900 dark:text-stone-100 flex items-center gap-1.5">
                                {isSelected && (
                                  <Check className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                )}
                                <span className="truncate">{cat.title}</span>
                              </div>
                              {snippet && (
                                <p className="text-[11.5px] text-stone-500 dark:text-stone-400 line-clamp-2">
                                  {snippet}
                                </p>
                              )}
                            </div>

                            <div
                              className="flex items-center gap-1 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => setReadingCategory(cat)}
                                className="p-1.5 rounded-lg text-stone-500 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 transition cursor-pointer"
                                title="원문 읽기"
                                aria-label="원문 읽기"
                              >
                                <BookOpen className="w-3.5 h-3.5" />
                              </button>
                              {canManage && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => startEditForm(cat)}
                                    className="p-1.5 rounded-lg text-stone-500 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition cursor-pointer"
                                    title="수정"
                                    aria-label="수정"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  {confirmDeleteId === cat.id ? (
                                    <div className="flex items-center gap-1 bg-rose-50 dark:bg-rose-950/60 px-1.5 py-1 rounded-lg border border-rose-300 dark:border-rose-700">
                                      <button
                                        type="button"
                                        onClick={() => handleConfirmDelete(cat.id)}
                                        className="text-[10px] font-bold text-rose-700 dark:text-rose-300 cursor-pointer"
                                      >
                                        삭제 확인
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteId(null)}
                                        className="text-[10px] text-stone-500 dark:text-stone-400 cursor-pointer"
                                      >
                                        취소
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(cat.id)}
                                      className="p-1.5 rounded-lg text-stone-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                                      title="삭제"
                                      aria-label="삭제"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {formError && (
                <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-medium">
                  {formError}
                </div>
              )}
            </>
          ) : (
            /* Create / Edit Category Form (App users only) */
            <form id="blog-category-form" onSubmit={handleSaveForm} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-stone-700 dark:text-stone-300">
                    년/월/일 (시작일) *
                  </span>
                  <input
                    type="date"
                    required
                    value={tripDate}
                    onChange={(e) => handleTripDateChange(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-xs font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-stone-700 dark:text-stone-300">
                    분류 코드 (자동 생성)
                  </span>
                  <input
                    type="text"
                    value={code}
                    disabled
                    readOnly
                    placeholder="20260922-01"
                    className="w-full px-3 py-2 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-100 dark:bg-stone-800/70 text-xs font-mono font-bold text-stone-500 dark:text-stone-400 cursor-not-allowed select-none"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-bold text-stone-700 dark:text-stone-300">
                  분류 여행 내용 *
                </span>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="어떤 여행인지 간략하게 적어주세요."
                  className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-sm font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                />
              </label>

              <div className="space-y-1">
                <span className="text-[11px] font-bold text-stone-700 dark:text-stone-300 block">
                  분류 컨셉 문서 (HTML 편집 · 하이퍼링크 / 이미지 지원)
                </span>
                <HtmlConceptEditor value={conceptHtml} onChange={setConceptHtml} />
              </div>

              {formError && (
                <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-medium">
                  {formError}
                </div>
              )}
            </form>
          )}
        </div>

        {/* Footer Actions */}
        <div
          className={`flex items-center gap-2 px-4 sm:px-5 py-3 bg-stone-50 dark:bg-stone-900 border-t border-stone-200 dark:border-stone-800 shrink-0 ${
            activeTab === 'select' ? 'justify-end' : 'justify-between'
          }`}
        >
          {activeTab === 'select' ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-2 rounded-xl text-xs font-semibold text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200 cursor-pointer"
              >
                닫기
              </button>
              <button
                type="button"
                onClick={handleApply}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-sm transition cursor-pointer"
              >
                선택 적용
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setFormError(null);
                  setActiveTab('select');
                }}
                className="px-3 py-2 rounded-xl border border-stone-300 dark:border-stone-600 text-xs font-semibold text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-800 transition cursor-pointer"
              >
                목록으로
              </button>
              <button
                type="submit"
                form="blog-category-form"
                disabled={isSaving}
                className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-sm transition cursor-pointer disabled:opacity-50"
              >
                {isSaving ? '저장 중...' : editingId ? '변경 사항 저장' : '분류 등록'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Read-only Concept Original Viewer Modal */}
      {readingCategory && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-5"
          onClick={(e) => {
            e.stopPropagation();
            setReadingCategory(null);
          }}
        >
          <div
            className="w-full max-w-2xl max-h-[85dvh] rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 bg-stone-900 text-white border-b border-stone-800 shrink-0">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                  <span className="font-bold text-amber-400">
                    {formatCategoryDateSlash(readingCategory.tripDate)}
                  </span>
                  <span className="text-stone-400">·</span>
                  <span className="text-stone-300">코드 {readingCategory.code}</span>
                </div>
                <h3 className="text-sm sm:text-base font-bold truncate">
                  {readingCategory.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setReadingCategory(null)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-white hover:bg-stone-800 transition cursor-pointer shrink-0"
                aria-label="원문 닫기"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              {readingCategory.conceptHtml && stripHtmlToText(readingCategory.conceptHtml) ? (
                <div
                  className="text-sm text-stone-800 dark:text-stone-100 leading-relaxed [&_h2]:text-lg [&_h2]:font-bold [&_h2]:mt-3 [&_h2]:mb-1.5 [&_h3]:text-base [&_h3]:font-bold [&_h3]:mt-2 [&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-4 [&_blockquote]:border-amber-500 [&_blockquote]:pl-3 [&_blockquote]:italic [&_a]:text-amber-700 dark:[&_a]:text-amber-400 [&_a]:underline [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-xl [&_img]:my-3"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeConceptHtml(readingCategory.conceptHtml),
                  }}
                />
              ) : (
                <div className="py-10 text-center text-xs sm:text-sm text-stone-500 dark:text-stone-400">
                  등록된 블로그 원문(컨셉) 내용이 없습니다.
                </div>
              )}
            </div>
            <div className="flex justify-end px-4 sm:px-5 py-3 bg-stone-50 dark:bg-stone-900 border-t border-stone-200 dark:border-stone-800 shrink-0">
              <button
                type="button"
                onClick={() => setReadingCategory(null)}
                className="px-4 py-2 rounded-xl bg-stone-900 dark:bg-amber-600 hover:bg-stone-700 dark:hover:bg-amber-500 text-white text-xs font-bold transition cursor-pointer"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
