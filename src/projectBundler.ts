export interface ProjectFileItem {
  id: string;
  path: string; // e.g., "index.html", "pages/about.html", "css/style.css", "images/logo.png"
  content: string; // Raw text or base64 Data URL for binary assets
  mimeType: string;
  isBinary: boolean;
  sizeBytes: number;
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
  baseParts.pop(); // remove filename to get directory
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
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.svg')) return false; // store SVG as text so it's editable & easy to inline
  if (mimeType.startsWith('image/') || mimeType.startsWith('audio/') || mimeType.startsWith('video/') || mimeType.startsWith('font/')) {
    return true;
  }
  return /\.(png|jpe?g|gif|webp|ico|bmp|avif|woff2?|ttf|eot|otf|mp3|wav|mp4|webm|pdf)$/i.test(lower);
}

export function guessMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html';
  if (lower.endsWith('.css')) return 'text/css';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.ico')) return 'image/x-icon';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.xml')) return 'application/xml';
  return 'text/plain';
}

export function getFileDataUrl(file: ProjectFileItem): string {
  if (file.isBinary) {
    return file.content;
  }
  if (file.mimeType === 'image/svg+xml' || file.path.toLowerCase().endsWith('.svg')) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.content)}`;
  }
  return `data:${file.mimeType || 'text/plain'};charset=utf-8,${encodeURIComponent(file.content)}`;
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
  // Try case-insensitive fallback
  const lowerResolved = resolved.toLowerCase();
  for (const [k, v] of fileMap.entries()) {
    if (k.toLowerCase() === lowerResolved) return v;
  }
  // Try direct path without base folder if user wrote root-like relative ref
  const normalizedRef = normalizeProjectPath(ref.split('#')[0].split('?')[0]);
  if (fileMap.has(normalizedRef)) return fileMap.get(normalizedRef);
  return undefined;
}

function resolveCssUrls(
  cssContent: string,
  cssFilePath: string,
  fileMap: Map<string, ProjectFileItem>
): string {
  return cssContent.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawUrl) => {
    if (isExternalOrSpecialUrl(rawUrl)) return full;
    const matched = findMatchingFile(fileMap, cssFilePath, rawUrl);
    if (!matched) return full;
    return `url("${getFileDataUrl(matched)}")`;
  });
}

export function findDefaultHtmlPath(files: ProjectFileItem[], preferredEntry?: string): string {
  if (preferredEntry) {
    const exact = files.find((f) => f.path === preferredEntry && isHtmlFile(f.path));
    if (exact) return exact.path;
  }
  const indexRoot = files.find((f) => f.path.toLowerCase() === 'index.html' || f.path.toLowerCase() === 'index.htm');
  if (indexRoot) return indexRoot.path;
  const anyHtml = files.find((f) => isHtmlFile(f.path));
  return anyHtml ? anyHtml.path : (files[0]?.path || 'index.html');
}

/**
 * Bundles an HTML page together with all referenced CSS, JS, images, and local fetch targets
 * so multi-file and multi-HTML projects render seamlessly inside sandboxed iframes.
 */
export function bundleProjectHtml(
  files: ProjectFileItem[],
  activeHtmlPath?: string
): { bundledHtml: string; resolvedHtmlPath: string } {
  if (!files || files.length === 0) {
    return {
      bundledHtml: '<div style="font-family:sans-serif;padding:2rem;text-align:center;color:#64748b;">Tiada fail HTML dalam projek ini.</div>',
      resolvedHtmlPath: 'index.html',
    };
  }

  const targetPath = findDefaultHtmlPath(files, activeHtmlPath);
  const targetFile = files.find((f) => f.path === targetPath) || files[0];
  const fileMap = new Map<string, ProjectFileItem>();
  for (const f of files) {
    fileMap.set(normalizeProjectPath(f.path), f);
  }

  let html = targetFile.content;

  // 1. Inline <link rel="stylesheet" href="...">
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

    // e.g. favicon
    const dataUrl = getFileDataUrl(matched);
    return fullTag.replace(hrefMatch[0], `href="${dataUrl}"`);
  });

  // 2. Inline <script src="..."></script>
  html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*(['"])([^'"]+)\2([^>]*)>\s*<\/script>/gi, (fullTag, beforeAttrs, _quote, src, afterAttrs) => {
    if (isExternalOrSpecialUrl(src)) return fullTag;
    const matched = findMatchingFile(fileMap, targetFile.path, src);
    if (!matched || matched.isBinary) return fullTag;

    const safeScriptContent = matched.content.replace(/<\/script>/gi, '<\\/script>');
    const combinedAttrs = `${beforeAttrs} ${afterAttrs}`.trim();
    return `<script ${combinedAttrs} data-hostdeploy-src="${matched.path}">\n${safeScriptContent}\n</script>`;
  });

  // 3. Inline inline <style> url(...) references
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, attrs, cssBody) => {
    const updatedCss = resolveCssUrls(cssBody, targetFile.path, fileMap);
    return `<style${attrs}>${updatedCss}</style>`;
  });

  // 4. Replace local src="..." (img, video, audio, source, iframe) & poster="..."
  html = html.replace(/\b(src|poster)\s*=\s*(['"])([^'"]+)\2/gi, (fullAttr, attrName, _q, ref) => {
    if (isExternalOrSpecialUrl(ref)) return fullAttr;
    const matched = findMatchingFile(fileMap, targetFile.path, ref);
    if (!matched) return fullAttr;
    return `${attrName}="${getFileDataUrl(matched)}"`;
  });

  // 5. Build lightweight virtual file lookup & multi-page navigation shim
  const virtualTextFiles: Record<string, { content: string; mimeType: string; isBinary: boolean }> = {};
  const htmlPaths: string[] = [];
  for (const f of files) {
    const norm = normalizeProjectPath(f.path);
    if (isHtmlFile(norm)) htmlPaths.push(norm);
    virtualTextFiles[norm] = {
      content: f.content,
      mimeType: f.mimeType,
      isBinary: f.isBinary,
    };
  }

  const serializedMap = JSON.stringify(virtualTextFiles).replace(/<\/script>/gi, '<\\/script>');
  const serializedCurrent = JSON.stringify(normalizeProjectPath(targetFile.path));
  const serializedHtmlList = JSON.stringify(htmlPaths);

  const runtimeShim = `
<script data-hostdeploy-runtime="true">
(function() {
  var VIRTUAL_FILES = ${serializedMap};
  var CURRENT_HTML = ${serializedCurrent};
  var HTML_FILES = ${serializedHtmlList};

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
    if (!noHash) return CURRENT_HTML;
    if (noHash.charAt(0) === '/') return normPath(noHash);
    var base = CURRENT_HTML.split('/');
    base.pop();
    return normPath(base.concat([noHash]).join('/'));
  }

  function findHtmlTarget(ref) {
    var candidate = resolveFromCurrent(ref);
    if (HTML_FILES.indexOf(candidate) !== -1) return candidate;
    for (var i = 0; i < HTML_FILES.length; i++) {
      if (HTML_FILES[i].toLowerCase() === candidate.toLowerCase()) return HTML_FILES[i];
    }
    if (candidate && HTML_FILES.indexOf(candidate + '.html') !== -1) return candidate + '.html';
    if (candidate && HTML_FILES.indexOf(candidate + '/index.html') !== -1) return candidate + '/index.html';
    return null;
  }

  // Intercept relative <a href="..."> navigation between HTML files in this project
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
    var targetHtml = findHtmlTarget(href);
    if (targetHtml) {
      e.preventDefault();
      var hashPart = href.indexOf('#') !== -1 ? href.slice(href.indexOf('#')) : '';
      window.parent.postMessage({ type: 'HOSTDEPLOY_NAVIGATE', path: targetHtml, hash: hashPart }, '*');
    }
  }, true);

  // Intercept local fetch() calls to project files (e.g. fetch('data.json'))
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
