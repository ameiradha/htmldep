export interface ProjectFileItem {
  id: string;
  path: string; // e.g., "index.html", "pages/about.html", "docs/manual.pdf", "images/logo.png"
  content: string; // Raw text or base64 Data URL (may be empty for large binary or Drive-backed files)
  mimeType: string;
  isBinary: boolean;
  sizeBytes: number;
  rawBlob?: Blob; // Client-side binary Blob for zero-bloat Drive upload & preview
  storageProvider?: 'google-drive' | 'firestore';
  driveFileId?: string;
  driveFolderId?: string;
  driveWebViewLink?: string;
  driveWebContentLink?: string;
}

const KNOWN_TEXT_EXTENSIONS = new Set([
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'js', 'mjs', 'cjs',
  'ts', 'tsx', 'jsx', 'json', 'jsonc', 'svg', 'txt', 'md', 'markdown',
  'xml', 'csv', 'tsv', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'env', 'sql', 'py', 'rb', 'php', 'java', 'c', 'cpp', 'cc', 'h', 'hpp',
  'cs', 'go', 'rs', 'swift', 'kt', 'sh', 'bash', 'zsh', 'bat', 'ps1',
  'log', 'gitignore', 'vue', 'svelte', 'astro', 'graphql', 'gql', 'ics'
]);

const KNOWN_BINARY_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'tiff', 'tif',
  'woff', 'woff2', 'ttf', 'eot', 'otf',
  'mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac',
  'mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v',
  'pdf', 'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'apk', 'dmg', 'exe', 'msi', 'deb', 'rpm', 'iso', 'wasm', 'bin',
  'psd', 'ai', 'eps', 'sqlite', 'db'
]);

function getExtension(fileName: string): string {
  const base = fileName.split('/').pop() || fileName;
  const idx = base.lastIndexOf('.');
  if (idx <= 0) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function normalizeProjectPath(rawPath: string): string {
  const cleaned = rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/')
    .trim();
  const parts: string[] = [];
  for (const segment of cleaned.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join('/');
}

export function resolveRelativePath(baseHtmlPath: string, targetRef: string): string {
  const cleanRef = targetRef.split('#')[0].split('?')[0].trim();
  if (!cleanRef) return normalizeProjectPath(baseHtmlPath);
  if (cleanRef.startsWith('/')) {
    return normalizeProjectPath(cleanRef);
  }
  const baseParts = normalizeProjectPath(baseHtmlPath).split('/');
  baseParts.pop();
  const combined = [...baseParts, cleanRef].join('/');
  return normalizeProjectPath(combined);
}

export function makeSafeFileId(path: string, existingIds: Set<string>): string {
  let base = path
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96);
  if (!base) base = 'file';
  let candidate = base;
  let counter = 2;
  while (existingIds.has(candidate)) {
    candidate = `${base.slice(0, 88)}_${counter}`;
    counter++;
  }
  existingIds.add(candidate);
  return candidate;
}

export function isHtmlFile(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.html') || lower.endsWith('.htm');
}

export function isBinaryAsset(fileName: string, mimeType = ''): boolean {
  const ext = getExtension(fileName);
  if (ext === 'svg' || mimeType === 'image/svg+xml') return false;
  if (KNOWN_TEXT_EXTENSIONS.has(ext)) return false;
  if (KNOWN_BINARY_EXTENSIONS.has(ext)) return true;
  if (mimeType.startsWith('text/')) return false;
  if (
    mimeType === 'application/json' ||
    mimeType === 'application/javascript' ||
    mimeType === 'text/javascript' ||
    mimeType === 'application/xml'
  ) {
    return false;
  }
  if (
    mimeType.startsWith('image/') ||
    mimeType.startsWith('audio/') ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('font/') ||
    mimeType === 'application/pdf' ||
    mimeType.includes('zip') ||
    mimeType.includes('compressed') ||
    mimeType.includes('officedocument') ||
    mimeType === 'application/octet-stream'
  ) {
    return true;
  }
  return true;
}

export async function detectIsBinaryFile(file: File, path: string): Promise<boolean> {
  const ext = getExtension(path);
  const mime = (file.type || '').toLowerCase();

  if (ext === 'svg' || mime === 'image/svg+xml') return false;
  if (KNOWN_TEXT_EXTENSIONS.has(ext)) return false;
  if (KNOWN_BINARY_EXTENSIONS.has(ext)) return true;
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/javascript') {
    return false;
  }
  if (
    mime.startsWith('image/') ||
    mime.startsWith('audio/') ||
    mime.startsWith('video/') ||
    mime.startsWith('font/') ||
    mime === 'application/pdf'
  ) {
    return true;
  }

  try {
    const buffer = await file.slice(0, 4096).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0) return true;
    }
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

export function guessMimeType(fileName: string, reportedType = ''): string {
  const cleanReported = reportedType.trim().toLowerCase();
  if (cleanReported && cleanReported.length <= 100 && cleanReported !== 'application/octet-stream') {
    return cleanReported;
  }

  const ext = getExtension(fileName);
  const map: Record<string, string> = {
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    scss: 'text/x-scss',
    js: 'application/javascript',
    mjs: 'application/javascript',
    cjs: 'application/javascript',
    ts: 'text/typescript',
    tsx: 'text/typescript',
    jsx: 'text/javascript',
    json: 'application/json',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    ico: 'image/x-icon',
    bmp: 'image/bmp',
    avif: 'image/avif',
    txt: 'text/plain',
    md: 'text/markdown',
    markdown: 'text/markdown',
    xml: 'application/xml',
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    yaml: 'text/yaml',
    yml: 'text/yaml',
    sql: 'application/sql',
    py: 'text/x-python',
    pdf: 'application/pdf',
    zip: 'application/zip',
    rar: 'application/vnd.rar',
    '7z': 'application/x-7z-compressed',
    tar: 'application/x-tar',
    gz: 'application/gzip',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    wasm: 'application/wasm',
  };

  if (ext && map[ext]) return map[ext];
  if (cleanReported && cleanReported.length <= 100) return cleanReported;
  return KNOWN_TEXT_EXTENSIONS.has(ext) ? 'text/plain' : 'application/octet-stream';
}

export function getFileDataUrl(file: ProjectFileItem): string {
  if (file.isBinary) {
    if (file.content) return file.content;
    if (file.driveWebContentLink) return file.driveWebContentLink;
    if (file.driveFileId) return `https://drive.google.com/uc?id=${file.driveFileId}&export=download`;
    return '';
  }
  if (file.mimeType === 'image/svg+xml' || file.path.toLowerCase().endsWith('.svg')) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.content)}`;
  }
  return `data:${file.mimeType || 'text/plain'};charset=utf-8,${encodeURIComponent(file.content)}`;
}

export function fileToBlob(file: ProjectFileItem): Blob {
  if (file.rawBlob) {
    return file.rawBlob;
  }
  if (file.isBinary && file.content.startsWith('data:')) {
    const commaIdx = file.content.indexOf(',');
    if (commaIdx !== -1) {
      const header = file.content.slice(0, commaIdx);
      const base64Data = file.content.slice(commaIdx + 1);
      const mimeMatch = header.match(/^data:([^;]+)/i);
      const mime = mimeMatch ? mimeMatch[1] : (file.mimeType || 'application/octet-stream');
      const byteString = atob(base64Data);
      const bytes = new Uint8Array(byteString.length);
      for (let i = 0; i < byteString.length; i++) {
        bytes[i] = byteString.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    }
  }
  return new Blob([file.content || ''], { type: file.mimeType || 'text/plain;charset=utf-8' });
}

export function downloadProjectFile(file: ProjectFileItem, fallbackName?: string): void {
  if (!file.rawBlob && !file.content && (file.driveWebContentLink || file.driveFileId)) {
    const directUrl =
      file.driveWebContentLink || `https://drive.google.com/uc?id=${file.driveFileId}&export=download`;
    const a = document.createElement('a');
    a.href = directUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.download = file.path.split('/').pop() || fallbackName || 'file';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }

  const blob = fileToBlob(file);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.path.split('/').pop() || fallbackName || 'file';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isExternalOrSpecialUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    !trimmed ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('#')
  );
}

function findMatchingFile(
  fileMap: Map<string, ProjectFileItem>,
  baseHtmlPath: string,
  ref: string
): ProjectFileItem | undefined {
  const resolved = resolveRelativePath(baseHtmlPath, ref);
  if (fileMap.has(resolved)) return fileMap.get(resolved);
  const lowerResolved = resolved.toLowerCase();
  for (const [k, v] of fileMap.entries()) {
    if (k.toLowerCase() === lowerResolved) return v;
  }
  const normalizedRef = normalizeProjectPath(ref.split('#')[0].split('?')[0]);
  if (fileMap.has(normalizedRef)) return fileMap.get(normalizedRef);
  return undefined;
}

function resolveCssUrls(
  cssContent: string,
  cssFilePath: string,
  fileMap: Map<string, ProjectFileItem>
): string {
  return cssContent.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, _quote, rawUrl) => {
    if (isExternalOrSpecialUrl(rawUrl)) return full;
    const matched = findMatchingFile(fileMap, cssFilePath, rawUrl);
    if (!matched) return full;
    const dataUrl = getFileDataUrl(matched);
    return dataUrl ? `url("${dataUrl}")` : full;
  });
}

export function findDefaultEntryPath(files: ProjectFileItem[], preferredEntry?: string): string {
  if (preferredEntry) {
    const exact = files.find((f) => f.path === preferredEntry);
    if (exact) return exact.path;
  }
  const indexRoot = files.find((f) => f.path.toLowerCase() === 'index.html' || f.path.toLowerCase() === 'index.htm');
  if (indexRoot) return indexRoot.path;
  const anyHtml = files.find((f) => isHtmlFile(f.path));
  return anyHtml ? anyHtml.path : (files[0]?.path || 'index.html');
}

export const findDefaultHtmlPath = findDefaultEntryPath;

export function bundleProjectHtml(
  files: ProjectFileItem[],
  activeHtmlPath?: string
): { bundledHtml: string; resolvedHtmlPath: string } {
  if (!files || files.length === 0) {
    return {
      bundledHtml: '<div style="font-family:sans-serif;padding:2rem;text-align:center;color:#64748b;">Tiada fail dalam projek ini.</div>',
      resolvedHtmlPath: 'index.html',
    };
  }

  const targetPath = findDefaultEntryPath(files, activeHtmlPath);
  const targetFile = files.find((f) => f.path === targetPath) || files[0];

  if (!isHtmlFile(targetFile.path)) {
    return {
      bundledHtml: '',
      resolvedHtmlPath: targetFile.path,
    };
  }

  const fileMap = new Map<string, ProjectFileItem>();
  for (const f of files) {
    fileMap.set(normalizeProjectPath(f.path), f);
  }

  let html = targetFile.content;

  html = html.replace(/<link\b([^>]*?)>/gi, (fullTag, attrs) => {
    const relMatch = attrs.match(/\brel\s*=\s*(['"])([^'"]*)\1/i);
    const hrefMatch = attrs.match(/\bhref\s*=\s*(['"])([^'"]*)\1/i);
    if (!hrefMatch) return fullTag;

    const href = hrefMatch[2];
    if (isExternalOrSpecialUrl(href)) return fullTag;

    const rel = relMatch ? relMatch[2].toLowerCase() : '';
    const matched = findMatchingFile(fileMap, targetFile.path, href);
    if (!matched) return fullTag;

    if (rel.includes('stylesheet') || matched.path.toLowerCase().endsWith('.css')) {
      const processedCss = resolveCssUrls(matched.content, matched.path, fileMap);
      return `<style data-hostdeploy-src="${matched.path}">\n${processedCss}\n</style>`;
    }

    const dataUrl = getFileDataUrl(matched);
    return dataUrl ? fullTag.replace(hrefMatch[0], `href="${dataUrl}"`) : fullTag;
  });

  html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*(['"])([^'"]+)\2([^>]*)>\s*<\/script>/gi, (fullTag, beforeAttrs, _quote, src, afterAttrs) => {
    if (isExternalOrSpecialUrl(src)) return fullTag;
    const matched = findMatchingFile(fileMap, targetFile.path, src);
    if (!matched || matched.isBinary) return fullTag;

    const safeScriptContent = matched.content.replace(/<\/script>/gi, '<\\/script>');
    const combinedAttrs = `${beforeAttrs} ${afterAttrs}`.trim();
    return `<script ${combinedAttrs} data-hostdeploy-src="${matched.path}">\n${safeScriptContent}\n</script>`;
  });

  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, attrs, cssBody) => {
    const updatedCss = resolveCssUrls(cssBody, targetFile.path, fileMap);
    return `<style${attrs}>${updatedCss}</style>`;
  });

  html = html.replace(/\b(src|poster)\s*=\s*(['"])([^'"]+)\2/gi, (fullAttr, attrName, _q, ref) => {
    if (isExternalOrSpecialUrl(ref)) return fullAttr;
    const matched = findMatchingFile(fileMap, targetFile.path, ref);
    if (!matched) return fullAttr;
    const dataUrl = getFileDataUrl(matched);
    return dataUrl ? `${attrName}="${dataUrl}"` : fullAttr;
  });

  const virtualTextFiles: Record<string, { content: string; mimeType: string; isBinary: boolean }> = {};
  const allPaths: string[] = [];
  for (const f of files) {
    const norm = normalizeProjectPath(f.path);
    allPaths.push(norm);
    virtualTextFiles[norm] = {
      content: f.isBinary ? '' : f.content,
      mimeType: f.mimeType,
      isBinary: f.isBinary,
    };
  }

  const serializedMap = JSON.stringify(virtualTextFiles).replace(/<\/script>/gi, '<\\/script>');
  const serializedCurrent = JSON.stringify(normalizeProjectPath(targetFile.path));
  const serializedAllPaths = JSON.stringify(allPaths);

  const runtimeShim = `
<script data-hostdeploy-runtime="true">
(function() {
  var VIRTUAL_FILES = ${serializedMap};
  var CURRENT_PATH = ${serializedCurrent};
  var ALL_FILES = ${serializedAllPaths};

  function normPath(raw) {
    var clean = String(raw || '').replace(/\\\\/g, '/').replace(/^\\/+/, '').replace(/^\\.\\//, '').trim();
    var parts = [];
    var segs = clean.split('/');
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (!s || s === '.') continue;
      if (s === '..') parts.pop();
      else parts.push(s);
    }
    return parts.join('/');
  }

  function resolveFromCurrent(ref) {
    var noHash = String(ref || '').split('#')[0].split('?')[0].trim();
    if (!noHash) return CURRENT_PATH;
    if (noHash.charAt(0) === '/') return normPath(noHash);
    var base = CURRENT_PATH.split('/');
    base.pop();
    return normPath(base.concat([noHash]).join('/'));
  }

  function findProjectTarget(ref) {
    var candidate = resolveFromCurrent(ref);
    if (ALL_FILES.indexOf(candidate) !== -1) return candidate;
    for (var i = 0; i < ALL_FILES.length; i++) {
      if (ALL_FILES[i].toLowerCase() === candidate.toLowerCase()) return ALL_FILES[i];
    }
    if (candidate && ALL_FILES.indexOf(candidate + '.html') !== -1) return candidate + '.html';
    if (candidate && ALL_FILES.indexOf(candidate + '/index.html') !== -1) return candidate + '/index.html';
    return null;
  }

  document.addEventListener('click', function(e) {
    var el = e.target;
    while (el && el.tagName !== 'A') {
      el = el.parentElement;
    }
    if (!el) return;
    var href = el.getAttribute('href');
    if (!href) return;
    var lower = href.trim().toLowerCase();
    if (
      lower.indexOf('http://') === 0 ||
      lower.indexOf('https://') === 0 ||
      lower.indexOf('//') === 0 ||
      lower.indexOf('mailto:') === 0 ||
      lower.indexOf('tel:') === 0 ||
      lower.indexOf('javascript:') === 0 ||
      lower.charAt(0) === '#'
    ) {
      return;
    }
    var targetFile = findProjectTarget(href);
    if (targetFile) {
      e.preventDefault();
      var hashPart = href.indexOf('#') !== -1 ? href.slice(href.indexOf('#')) : '';
      window.parent.postMessage({ type: 'HOSTDEPLOY_NAVIGATE', path: targetFile, hash: hashPart }, '*');
    }
  }, true);

  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      var urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      var lower = urlStr.trim().toLowerCase();
      if (
        urlStr &&
        lower.indexOf('http://') !== 0 &&
        lower.indexOf('https://') !== 0 &&
        lower.indexOf('//') !== 0 &&
        lower.indexOf('data:') !== 0 &&
        lower.indexOf('blob:') !== 0
      ) {
        var resolved = resolveFromCurrent(urlStr);
        var entry = VIRTUAL_FILES[resolved];
        if (!entry) {
          for (var key in VIRTUAL_FILES) {
            if (key.toLowerCase() === resolved.toLowerCase()) {
              entry = VIRTUAL_FILES[key];
              break;
            }
          }
        }
        if (entry && !entry.isBinary) {
          return Promise.resolve(new Response(entry.content, {
            status: 200,
            headers: { 'Content-Type': entry.mimeType || 'text/plain; charset=utf-8' }
          }));
        }
      }
      return origFetch(input, init);
    };
  }
})();
</script>`;

  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b([^>]*)>/i, `<head$1>\n${runtimeShim}`);
  } else if (/<body\b[^>]*>/i.test(html)) {
    html = html.replace(/<body\b([^>]*)>/i, `<body$1>\n${runtimeShim}`);
  } else {
    html = `${runtimeShim}\n${html}`;
  }

  return {
    bundledHtml: html,
    resolvedHtmlPath: targetFile.path,
  };
}
