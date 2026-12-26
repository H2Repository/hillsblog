const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'div',
  'span',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'ul',
  'ol',
  'li',
  'a',
  'img',
  'hr',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]);

const VOID_TAGS = new Set(['br', 'img', 'hr']);

const DROP_CONTENT_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'meta',
  'link',
  'base',
  'noscript',
  'template',
];

const SAFE_STYLE_PROPS = new Set([
  'color',
  'background-color',
  'text-align',
  'font-weight',
  'font-style',
  'text-decoration',
  'font-size',
  'max-width',
  'height',
  'width',
  'border-radius',
  'margin',
  'margin-top',
  'margin-bottom',
  'padding',
]);

function escapeHtmlAttr(val: string): string {
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeBasicEntities(val: string): string {
  return String(val)
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

export function isSafeHrefUrl(rawUrl: string): boolean {
  const decoded = decodeBasicEntities(rawUrl).replace(/[\u0000-\u001F\u007F\s]+/g, '').trim();
  if (!decoded) return false;
  if (decoded.startsWith('#') || decoded.startsWith('/')) return true;
  const lower = decoded.toLowerCase();
  return lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('mailto:');
}

export function isSafeImageSrc(rawUrl: string): boolean {
  const decoded = decodeBasicEntities(rawUrl).replace(/[\u0000-\u001F\u007F]+/g, '').trim();
  if (!decoded) return false;
  const compact = decoded.replace(/\s+/g, '').toLowerCase();
  if (compact.startsWith('https://') || compact.startsWith('http://')) {
    return true;
  }
  return /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(compact);
}

function sanitizeInlineStyle(rawStyle: string): string {
  const decoded = decodeBasicEntities(rawStyle);
  const lowerAll = decoded.toLowerCase();
  if (
    lowerAll.includes('url(') ||
    lowerAll.includes('expression(') ||
    lowerAll.includes('javascript:') ||
    lowerAll.includes('@import') ||
    lowerAll.includes('behavior:')
  ) {
    return '';
  }

  const safeParts: string[] = [];
  for (const decl of decoded.split(';')) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!SAFE_STYLE_PROPS.has(prop)) continue;
    if (!val || /[<>\\]/.test(val)) continue;
    if (val.length > 80) continue;
    safeParts.push(`${prop}: ${val}`);
  }
  return safeParts.join('; ');
}

function parseAttributes(attrText: string): Array<[string, string]> {
  const attrs: Array<[string, string]> = [];
  const regex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attrText)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.push([name, value]);
  }
  return attrs;
}

/**
 * Pure allowlist HTML sanitizer usable identically on both Node server and browser client.
 * Allows formatting tags, safe hyperlinks (http/https/mailto), and safe images (http/https/data:image/*).
 */
export function sanitizeConceptHtml(rawHtml: string): string {
  if (typeof rawHtml !== 'string' || !rawHtml.trim()) return '';
  let input = rawHtml.slice(0, 250_000);

  // Strip HTML comments
  input = input.replace(/<!--[\s\S]*?-->/g, '');

  // Completely strip dangerous elements and their contents
  for (const tag of DROP_CONTENT_TAGS) {
    const pairRegex = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    const selfRegex = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    input = input.replace(pairRegex, '').replace(selfRegex, '');
  }

  // Process remaining tags via strict allowlist
  return input.replace(/<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g, (fullMatch, rawTag, rawAttrs) => {
    const tag = String(rawTag).toLowerCase();
    const isClosing = fullMatch.startsWith('</');

    if (!ALLOWED_TAGS.has(tag)) {
      return '';
    }

    if (isClosing) {
      return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
    }

    const attrs = parseAttributes(String(rawAttrs || ''));
    const safeAttrs: string[] = [];
    let isExternalLink = false;

    for (const [name, value] of attrs) {
      if (name.startsWith('on')) continue;
      if (name === 'style') {
        const cleanedStyle = sanitizeInlineStyle(value);
        if (cleanedStyle) {
          safeAttrs.push(`style="${escapeHtmlAttr(cleanedStyle)}"`);
        }
        continue;
      }

      if (tag === 'a' && name === 'href') {
        if (isSafeHrefUrl(value)) {
          const cleanHref = decodeBasicEntities(value).trim();
          safeAttrs.push(`href="${escapeHtmlAttr(cleanHref)}"`);
          const lower = cleanHref.toLowerCase();
          if (lower.startsWith('http://') || lower.startsWith('https://')) {
            isExternalLink = true;
          }
        }
        continue;
      }

      if (tag === 'a' && name === 'title') {
        safeAttrs.push(`title="${escapeHtmlAttr(decodeBasicEntities(value).slice(0, 120))}"`);
        continue;
      }

      if (tag === 'img' && name === 'src') {
        if (isSafeImageSrc(value)) {
          safeAttrs.push(`src="${escapeHtmlAttr(decodeBasicEntities(value).trim())}"`);
        }
        continue;
      }

      if (tag === 'img' && (name === 'alt' || name === 'title')) {
        safeAttrs.push(`${name}="${escapeHtmlAttr(decodeBasicEntities(value).slice(0, 160))}"`);
        continue;
      }

      if (tag === 'img' && (name === 'width' || name === 'height')) {
        const cleanDim = value.replace(/[^0-9%]/g, '').slice(0, 8);
        if (cleanDim) {
          safeAttrs.push(`${name}="${escapeHtmlAttr(cleanDim)}"`);
        }
        continue;
      }

      if ((tag === 'td' || tag === 'th') && (name === 'colspan' || name === 'rowspan')) {
        const num = parseInt(value, 10);
        if (Number.isFinite(num) && num >= 1 && num <= 20) {
          safeAttrs.push(`${name}="${num}"`);
        }
      }
    }

    if (tag === 'a' && isExternalLink) {
      safeAttrs.push('target="_blank"');
      safeAttrs.push('rel="noopener noreferrer"');
    }

    if (tag === 'img' && !safeAttrs.some((a) => a.startsWith('src='))) {
      return '';
    }

    if (tag === 'img') {
      safeAttrs.push('loading="lazy"');
      safeAttrs.push('decoding="async"');
    }

    const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : '';
    return VOID_TAGS.has(tag) ? `<${tag}${attrStr} />` : `<${tag}${attrStr}>`;
  });
}

export function stripHtmlToText(html: string): string {
  if (!html) return '';
  return decodeBasicEntities(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(p|div|li|h[1-4]|blockquote|tr)>/gi, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCategoryDate(raw: string): string {
  const digits = String(raw || '').trim().replace(/[./\s]+/g, '-');
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(digits);
  if (!match) return '';
  const y = match[1];
  const m = match[2].padStart(2, '0');
  const d = match[3].padStart(2, '0');
  const mNum = Number(m);
  const dNum = Number(d);
  if (mNum < 1 || mNum > 12 || dNum < 1 || dNum > 31) return '';
  return `${y}-${m}-${d}`;
}

export function formatCategoryDateSlash(dateStr?: string | null): string {
  const normalized = normalizeCategoryDate(dateStr || '');
  return normalized ? normalized.replace(/-/g, '/') : String(dateStr || '');
}
