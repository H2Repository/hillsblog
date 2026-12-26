import React, { useEffect, useRef, useState } from 'react';
import { SiteSettings } from '../types';
import { Image as ImageIcon, RotateCcw, Upload, X, AlertCircle } from 'lucide-react';
import { readAndResizePngLogo } from '../services/siteSettingsService';

interface SiteSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: SiteSettings;
  defaultTitle: string;
  defaultDescription: string;
  onSave: (next: SiteSettings) => Promise<void> | void;
}

export const SiteSettingsModal: React.FC<SiteSettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  defaultTitle,
  defaultDescription,
  onSave,
}) => {
  const [blogTitle, setBlogTitle] = useState(settings.blogTitle);
  const [blogDescription, setBlogDescription] = useState(settings.blogDescription);
  const [logoDataUrl, setLogoDataUrl] = useState<string | null>(settings.logoDataUrl);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isProcessingPng, setIsProcessingPng] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setBlogTitle(settings.blogTitle || '');
    setBlogDescription(settings.blogDescription || '');
    setLogoDataUrl(settings.logoDataUrl || null);
    setErrorMsg(null);
    setIsProcessingPng(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [isOpen, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const previewLogo = logoDataUrl || '/icon.png';
  const previewTitle = blogTitle.trim() || defaultTitle;
  const previewDescription = blogDescription.trim() || defaultDescription;

  const handlePngChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setIsProcessingPng(true);
    try {
      const dataUrl = await readAndResizePngLogo(file);
      setLogoDataUrl(dataUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PNG 파일 처리에 실패했습니다.');
    } finally {
      setIsProcessingPng(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleResetAll = () => {
    setBlogTitle('');
    setBlogDescription('');
    setLogoDataUrl(null);
    setErrorMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setErrorMsg(null);
    try {
      await onSave({
        blogTitle: blogTitle.trim().slice(0, 80),
        blogDescription: blogDescription.trim().slice(0, 240),
        logoDataUrl,
        updatedAt: Date.now(),
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '설정을 저장하지 못했습니다.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/55 backdrop-blur-md p-2.5 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 bg-stone-900 text-white border-b border-stone-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center shrink-0">
              <ImageIcon className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate">화면 로고 · 블로그 설정</h2>
              <p className="text-[11px] text-stone-400 truncate">
                화면 로고(PNG)와 블로그 제목·설명을 변경합니다.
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

        <form id="site-settings-form" onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Live Header Preview */}
          <div className="rounded-xl bg-stone-900 border border-stone-700 p-3 flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl overflow-hidden border border-amber-500/40 bg-stone-800 shrink-0 flex items-center justify-center">
              <img
                src={previewLogo}
                alt="로고 미리보기"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm sm:text-base font-bold text-white truncate">
                {previewTitle}
              </div>
              <div className="text-[11px] text-stone-400 line-clamp-1">
                {previewDescription}
              </div>
            </div>
          </div>

          {/* PNG Logo Upload */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-stone-800 dark:text-stone-200">
                화면 로고 이미지 (PNG 파일)
              </span>
              {logoDataUrl && (
                <button
                  type="button"
                  onClick={() => setLogoDataUrl(null)}
                  className="text-[11px] font-semibold text-stone-500 hover:text-amber-700 dark:text-stone-400 dark:hover:text-amber-300 cursor-pointer"
                >
                  기본 로고로 되돌리기
                </button>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,.png"
                onChange={handlePngChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isProcessingPng}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-stone-100 dark:bg-stone-800 hover:bg-amber-50 dark:hover:bg-amber-950/40 border border-stone-300 dark:border-stone-600 text-xs font-bold text-stone-800 dark:text-stone-100 transition cursor-pointer disabled:opacity-60"
              >
                <Upload className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>{isProcessingPng ? '처리 중...' : 'PNG 파일 선택'}</span>
              </button>
              <span className="text-[11px] text-stone-500 dark:text-stone-400">
                투명 배경 지원 · 자동 최적화
              </span>
            </div>
          </div>

          {/* Blog Title */}
          <label className="block space-y-1">
            <span className="text-xs font-bold text-stone-800 dark:text-stone-200">
              블로그 제목
            </span>
            <input
              type="text"
              value={blogTitle}
              maxLength={80}
              onChange={(e) => setBlogTitle(e.target.value)}
              placeholder={defaultTitle}
              className="w-full px-3 py-2 rounded-xl border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-800 text-sm font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
            />
          </label>

          {/* Blog Description */}
          <label className="block space-y-1">
            <span className="text-xs font-bold text-stone-800 dark:text-stone-200">
              블로그 설명
            </span>
            <textarea
              rows={3}
              value={blogDescription}
              maxLength={240}
              onChange={(e) => setBlogDescription(e.target.value)}
              placeholder={defaultDescription}
              className="w-full px-3 py-2 rounded-xl border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-800 text-xs sm:text-sm text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-500/40 resize-none"
            />
          </label>

          <p className="text-[11px] text-stone-600 dark:text-stone-300 bg-stone-100 dark:bg-stone-800/80 border border-stone-200 dark:border-stone-700 px-3 py-2 rounded-xl">
            화면 로고, 블로그 제목, 블로그 설명은 서버와 동기화하지 않고 현재 기기(로컬)별로 따로 저장·관리됩니다.
          </p>

          {errorMsg && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
        </form>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-3 bg-stone-50 dark:bg-stone-900 border-t border-stone-200 dark:border-stone-800 shrink-0">
          <button
            type="button"
            onClick={handleResetAll}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-stone-300 dark:border-stone-600 text-xs font-semibold text-stone-700 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-800 transition cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>기본값 복원</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 rounded-xl text-xs font-semibold text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200 cursor-pointer"
            >
              닫기
            </button>
            <button
              type="submit"
              form="site-settings-form"
              disabled={isSaving || isProcessingPng}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-sm transition cursor-pointer disabled:opacity-50"
            >
              {isSaving ? '저장 중...' : '저장 적용'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
