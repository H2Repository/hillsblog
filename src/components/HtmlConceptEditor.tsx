import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code2,
  Eye,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Underline,
  Upload,
  X,
} from 'lucide-react';
import { isSafeHrefUrl, isSafeImageSrc, sanitizeConceptHtml } from '../utils/htmlSanitizer';

interface HtmlConceptEditorProps {
  value: string;
  onChange: (sanitizedHtml: string) => void;
  placeholder?: string;
}

function escapeAttr(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function compressImageFileToDataUrl(file: File, maxWidth = 960, quality = 0.78): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지 파일을 읽지 못했습니다.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('지원하지 않는 이미지 형식입니다.'));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('이미지 처리에 실패했습니다.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export const HtmlConceptEditor: React.FC<HtmlConceptEditorProps> = ({
  value,
  onChange,
  placeholder = '여행 분류의 전체 컨셉, 경로 개요, 참고 링크, 이미지를 자유롭게 작성하세요...',
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const savedRangeRef = useRef<Range | null>(null);

  const [mode, setMode] = useState<'visual' | 'source' | 'preview'>('visual');
  const [sourceDraft, setSourceDraft] = useState<string>(value || '');
  const [showLinkBox, setShowLinkBox] = useState(false);
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkText, setLinkText] = useState('');
  const [showImageBox, setShowImageBox] = useState(false);
  const [imageUrl, setImageUrl] = useState('https://');
  const [imageAlt, setImageAlt] = useState('');
  const [editorError, setEditorError] = useState<string | null>(null);

  // Sync external value into contentEditable when switching categories or modes
  useEffect(() => {
    const safe = sanitizeConceptHtml(value || '');
    setSourceDraft(safe);
    if (mode === 'visual' && editorRef.current && editorRef.current.innerHTML !== safe) {
      editorRef.current.innerHTML = safe;
    }
  }, [value, mode]);

  const showTempError = (msg: string) => {
    setEditorError(msg);
    window.setTimeout(() => {
      setEditorError((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  const captureSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current?.contains(sel.anchorNode)) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreSelection = () => {
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const sel = window.getSelection();
    if (savedRangeRef.current && sel) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    }
  };

  const emitVisualChange = () => {
    if (!editorRef.current) return;
    const raw = editorRef.current.innerHTML;
    const safe = sanitizeConceptHtml(raw);
    setSourceDraft(safe);
    onChange(safe);
  };

  const runCommand = (cmd: string, arg?: string) => {
    if (mode !== 'visual') return;
    editorRef.current?.focus();
    try {
      document.execCommand(cmd, false, arg);
    } catch {}
    emitVisualChange();
  };

  const insertSafeHtmlAtCursor = (htmlSnippet: string) => {
    const cleanSnippet = sanitizeConceptHtml(htmlSnippet);
    if (!cleanSnippet) return;
    if (mode === 'source') {
      const next = sanitizeConceptHtml(`${sourceDraft}\n${cleanSnippet}`);
      setSourceDraft(next);
      onChange(next);
      return;
    }
    restoreSelection();
    try {
      const ok = document.execCommand('insertHTML', false, cleanSnippet);
      if (!ok && editorRef.current) {
        editorRef.current.innerHTML = sanitizeConceptHtml(
          `${editorRef.current.innerHTML}${cleanSnippet}`
        );
      }
    } catch {
      if (editorRef.current) {
        editorRef.current.innerHTML = sanitizeConceptHtml(
          `${editorRef.current.innerHTML}${cleanSnippet}`
        );
      }
    }
    emitVisualChange();
  };

  const handleOpenLinkBox = () => {
    captureSelection();
    const selText = window.getSelection()?.toString() || '';
    setLinkText(selText);
    setLinkUrl('https://');
    setShowImageBox(false);
    setShowLinkBox((prev) => !prev);
  };

  const handleInsertLink = () => {
    const trimmedUrl = linkUrl.trim();
    if (!isSafeHrefUrl(trimmedUrl)) {
      showTempError('http://, https:// 또는 mailto: 형식의 안전한 링크만 입력할 수 있습니다.');
      return;
    }
    const label = (linkText.trim() || trimmedUrl).slice(0, 160);
    const snippet = `<a href="${escapeAttr(trimmedUrl)}" target="_blank" rel="noopener noreferrer">${escapeAttr(label)}</a>`;
    insertSafeHtmlAtCursor(snippet);
    setShowLinkBox(false);
    setLinkText('');
    setLinkUrl('https://');
  };

  const handleOpenImageBox = () => {
    captureSelection();
    setImageUrl('https://');
    setImageAlt('');
    setShowLinkBox(false);
    setShowImageBox((prev) => !prev);
  };

  const handleInsertImageUrl = () => {
    const trimmedUrl = imageUrl.trim();
    if (!isSafeImageSrc(trimmedUrl)) {
      showTempError('http:// 또는 https:// 이미지 주소만 삽입할 수 있습니다.');
      return;
    }
    const alt = imageAlt.trim().slice(0, 120) || '이미지';
    insertSafeHtmlAtCursor(
      `<p><img src="${escapeAttr(trimmedUrl)}" alt="${escapeAttr(alt)}" style="max-width: 100%; height: auto; border-radius: 8px;" /></p>`
    );
    setShowImageBox(false);
    setImageAlt('');
    setImageUrl('https://');
  };

  const handleImageFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showTempError('이미지 파일만 업로드할 수 있습니다.');
      return;
    }
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      if (dataUrl.length > 180_000) {
        const smaller = await compressImageFileToDataUrl(file, 640, 0.65);
        if (!isSafeImageSrc(smaller)) {
          showTempError('이미지 처리에 실패했습니다.');
          return;
        }
        insertSafeHtmlAtCursor(
          `<p><img src="${escapeAttr(smaller)}" alt="${escapeAttr(file.name.slice(0, 80))}" style="max-width: 100%; height: auto; border-radius: 8px;" /></p>`
        );
      } else {
        insertSafeHtmlAtCursor(
          `<p><img src="${escapeAttr(dataUrl)}" alt="${escapeAttr(file.name.slice(0, 80))}" style="max-width: 100%; height: auto; border-radius: 8px;" /></p>`
        );
      }
      setShowImageBox(false);
    } catch (err) {
      showTempError(err instanceof Error ? err.message : '이미지 업로드에 실패했습니다.');
    }
  };

  const handleSwitchMode = (nextMode: 'visual' | 'source' | 'preview') => {
    if (nextMode === mode) return;
    if (mode === 'source') {
      const safe = sanitizeConceptHtml(sourceDraft);
      setSourceDraft(safe);
      onChange(safe);
    } else if (mode === 'visual' && editorRef.current) {
      const safe = sanitizeConceptHtml(editorRef.current.innerHTML);
      setSourceDraft(safe);
      onChange(safe);
    }
    setMode(nextMode);
  };

  const toolBtnClass =
    'p-1.5 rounded-lg text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 hover:text-stone-900 dark:hover:text-white transition cursor-pointer disabled:opacity-40';

  return (
    <div className="rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 overflow-hidden shadow-2xs">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-1.5 bg-stone-50 dark:bg-stone-800/80 border-b border-stone-200 dark:border-stone-700">
        <div className="flex flex-wrap items-center gap-0.5">
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('bold')}
            className={toolBtnClass}
            title="굵게"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('italic')}
            className={toolBtnClass}
            title="기울임"
          >
            <Italic className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('underline')}
            className={toolBtnClass}
            title="밑줄"
          >
            <Underline className="w-3.5 h-3.5" />
          </button>
          <span className="w-px h-4 bg-stone-300 dark:bg-stone-600 mx-0.5" />
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('formatBlock', '<h2>')}
            className={toolBtnClass}
            title="큰 제목"
          >
            <Heading2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('formatBlock', '<h3>')}
            className={toolBtnClass}
            title="중간 제목"
          >
            <Heading3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('formatBlock', '<blockquote>')}
            className={toolBtnClass}
            title="인용구"
          >
            <Quote className="w-3.5 h-3.5" />
          </button>
          <span className="w-px h-4 bg-stone-300 dark:bg-stone-600 mx-0.5" />
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('insertUnorderedList')}
            className={toolBtnClass}
            title="글머리 기호"
          >
            <List className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('insertOrderedList')}
            className={toolBtnClass}
            title="번호 목록"
          >
            <ListOrdered className="w-3.5 h-3.5" />
          </button>
          <span className="w-px h-4 bg-stone-300 dark:bg-stone-600 mx-0.5" />
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('justifyLeft')}
            className={toolBtnClass}
            title="왼쪽 정렬"
          >
            <AlignLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('justifyCenter')}
            className={toolBtnClass}
            title="가운데 정렬"
          >
            <AlignCenter className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('justifyRight')}
            className={toolBtnClass}
            title="오른쪽 정렬"
          >
            <AlignRight className="w-3.5 h-3.5" />
          </button>
          <span className="w-px h-4 bg-stone-300 dark:bg-stone-600 mx-0.5" />
          <button
            type="button"
            disabled={mode === 'preview'}
            onClick={handleOpenLinkBox}
            className={`${toolBtnClass} ${showLinkBox ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300' : ''}`}
            title="하이퍼링크 삽입"
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode === 'preview'}
            onClick={handleOpenImageBox}
            className={`${toolBtnClass} ${showImageBox ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300' : ''}`}
            title="이미지 삽입"
          >
            <ImageIcon className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={mode !== 'visual'}
            onClick={() => runCommand('removeFormat')}
            className={toolBtnClass}
            title="서식 제거"
          >
            <RemoveFormatting className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="inline-flex items-center rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 p-0.5 text-[10px] font-bold">
          <button
            type="button"
            onClick={() => handleSwitchMode('visual')}
            className={`px-2 py-0.5 rounded transition cursor-pointer ${
              mode === 'visual'
                ? 'bg-stone-900 dark:bg-amber-600 text-white'
                : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
            }`}
          >
            편집
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('source')}
            className={`px-2 py-0.5 rounded transition cursor-pointer inline-flex items-center gap-0.5 ${
              mode === 'source'
                ? 'bg-stone-900 dark:bg-amber-600 text-white'
                : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
            }`}
          >
            <Code2 className="w-3 h-3" />
            HTML
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('preview')}
            className={`px-2 py-0.5 rounded transition cursor-pointer inline-flex items-center gap-0.5 ${
              mode === 'preview'
                ? 'bg-stone-900 dark:bg-amber-600 text-white'
                : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
            }`}
          >
            <Eye className="w-3 h-3" />
            미리보기
          </button>
        </div>
      </div>

      {/* Inline Link Insertion Panel */}
      {showLinkBox && (
        <div className="px-3 py-2 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 flex flex-wrap items-center gap-2 text-xs">
          <input
            type="text"
            value={linkText}
            onChange={(e) => setLinkText(e.target.value)}
            placeholder="표시할 텍스트"
            className="flex-1 min-w-[120px] px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/40"
          />
          <input
            type="url"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://example.com"
            className="flex-[1.5] min-w-[160px] px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/40"
          />
          <button
            type="button"
            onClick={handleInsertLink}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer shrink-0"
          >
            삽입
          </button>
          <button
            type="button"
            onClick={() => setShowLinkBox(false)}
            className="p-1 text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 cursor-pointer"
            aria-label="닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Image Insertion Panel */}
      {showImageBox && (
        <div className="px-3 py-2 bg-amber-50/80 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="url"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="이미지 주소 (https://...)"
              className="flex-[1.5] min-w-[160px] px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/40"
            />
            <input
              type="text"
              value={imageAlt}
              onChange={(e) => setImageAlt(e.target.value)}
              placeholder="이미지 설명"
              className="flex-1 min-w-[110px] px-2.5 py-1.5 rounded-lg border border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500/40"
            />
            <button
              type="button"
              onClick={handleInsertImageUrl}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold cursor-pointer shrink-0"
            >
              URL 삽입
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-white font-bold cursor-pointer inline-flex items-center gap-1 shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              파일 첨부
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleImageFileUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => setShowImageBox(false)}
              className="p-1 text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 cursor-pointer"
              aria-label="닫기"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {editorError && (
        <div className="px-3 py-1.5 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-800 text-[11px] font-medium text-rose-700 dark:text-rose-300">
          {editorError}
        </div>
      )}

      {/* Editor Body */}
      {mode === 'visual' && (
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          onInput={emitVisualChange}
          onBlur={() => {
            captureSelection();
            emitVisualChange();
          }}
          data-placeholder={placeholder}
          className="min-h-[180px] max-h-[340px] overflow-y-auto px-3.5 py-3 text-sm text-stone-900 dark:text-stone-100 leading-relaxed focus:outline-none [&_h2]:text-lg [&_h2]:font-bold [&_h2]:mt-2 [&_h2]:mb-1 [&_h3]:text-base [&_h3]:font-bold [&_h3]:mt-2 [&_h3]:mb-1 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-4 [&_blockquote]:border-amber-500 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:text-stone-600 dark:[&_blockquote]:text-stone-300 [&_a]:text-amber-700 dark:[&_a]:text-amber-400 [&_a]:underline [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-lg [&_img]:my-2 empty:before:content-[attr(data-placeholder)] empty:before:text-stone-400 dark:empty:before:text-stone-500"
        />
      )}

      {mode === 'source' && (
        <textarea
          value={sourceDraft}
          onChange={(e) => {
            const raw = e.target.value;
            setSourceDraft(raw);
            onChange(sanitizeConceptHtml(raw));
          }}
          spellCheck={false}
          placeholder="<h2>동남아 자전거 여행</h2><p>전체 여행 컨셉을 HTML로 작성할 수 있습니다.</p>"
          className="w-full min-h-[180px] max-h-[340px] px-3.5 py-3 text-xs font-mono bg-stone-950 text-amber-100 focus:outline-none resize-y leading-relaxed"
        />
      )}

      {mode === 'preview' && (
        <div className="min-h-[180px] max-h-[340px] overflow-y-auto px-3.5 py-3 text-sm text-stone-800 dark:text-stone-100 leading-relaxed [&_h2]:text-lg [&_h2]:font-bold [&_h2]:mt-2 [&_h2]:mb-1 [&_h3]:text-base [&_h3]:font-bold [&_h3]:mt-2 [&_h3]:mb-1 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-4 [&_blockquote]:border-amber-500 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:text-stone-600 dark:[&_blockquote]:text-stone-300 [&_a]:text-amber-700 dark:[&_a]:text-amber-400 [&_a]:underline [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-lg [&_img]:my-2">
          {sourceDraft.trim() ? (
            <div dangerouslySetInnerHTML={{ __html: sanitizeConceptHtml(sourceDraft) }} />
          ) : (
            <p className="text-xs text-stone-400 dark:text-stone-500">
              작성된 컨셉 내용이 없습니다.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
