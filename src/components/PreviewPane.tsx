import React, { useState, useEffect, useMemo } from 'react';
import { Smartphone, Tablet, Monitor, RotateCw, Files } from 'lucide-react';
import { getDisplayDomain } from '../utils';
import { type ProjectFileItem, bundleProjectHtml, isHtmlFile, findDefaultEntryPath } from '../projectBundler';
import { UniversalFileViewer } from './UniversalFileViewer';

interface PreviewPaneProps {
  htmlContent?: string;
  files?: ProjectFileItem[];
  entryFile?: string;
  activePagePath?: string;
  onPageChange?: (path: string) => void;
  title: string;
  domainSlug?: string;
  className?: string;
}

type DeviceMode = 'desktop' | 'tablet' | 'mobile';

export const PreviewPane: React.FC<PreviewPaneProps> = ({
  htmlContent = '',
  files,
  entryFile,
  activePagePath,
  onPageChange,
  title,
  domainSlug,
  className = ''
}) => {
  const [device, setDevice] = useState<DeviceMode>('desktop');
  const [reloadKey, setReloadKey] = useState<number>(0);
  const [internalPage, setInternalPage] = useState<string>(entryFile || 'index.html');

  const effectiveFiles: ProjectFileItem[] = useMemo(() => {
    if (files && files.length > 0) return files;
    return [
      {
        id: 'index_html',
        path: entryFile || 'index.html',
        content: htmlContent,
        mimeType: 'text/html',
        isBinary: false,
        sizeBytes: new Blob([htmlContent]).size,
      },
    ];
  }, [files, htmlContent, entryFile]);

  const currentPath = useMemo(() => {
    const candidate = activePagePath || internalPage;
    return findDefaultEntryPath(effectiveFiles, candidate);
  }, [activePagePath, internalPage, effectiveFiles]);

  const activeFile = useMemo(
    () => effectiveFiles.find((f) => f.path === currentPath) || effectiveFiles[0],
    [effectiveFiles, currentPath]
  );

  const isCurrentHtml = activeFile ? isHtmlFile(activeFile.path) : true;

  const { bundledHtml, resolvedHtmlPath } = useMemo(
    () => bundleProjectHtml(effectiveFiles, currentPath),
    [effectiveFiles, currentPath]
  );

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'HOSTDEPLOY_NAVIGATE' && typeof event.data.path === 'string') {
        const nextPath = event.data.path;
        setInternalPage(nextPath);
        onPageChange?.(nextPath);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onPageChange]);

  const handleSelectPage = (nextPath: string) => {
    setInternalPage(nextPath);
    onPageChange?.(nextPath);
  };

  const getContainerWidth = () => {
    switch (device) {
      case 'mobile':
        return 'max-w-[375px] h-[640px]';
      case 'tablet':
        return 'max-w-[768px] h-[640px]';
      case 'desktop':
      default:
        return 'w-full h-full min-h-[500px]';
    }
  };

  return (
    <div className={`flex flex-col bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden ${className}`}>
      {/* Top Preview Bar */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-slate-900 border-b border-slate-800 gap-3 text-xs">
        {/* Device Mode Switchers */}
        <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 shrink-0">
          <button
            type="button"
            onClick={() => setDevice('desktop')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition font-medium ${
              device === 'desktop'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Paparan Desktop (100%)"
          >
            <Monitor className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Desktop</span>
          </button>
          <button
            type="button"
            onClick={() => setDevice('tablet')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition font-medium ${
              device === 'tablet'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Paparan Tablet (768px)"
          >
            <Tablet className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Tablet</span>
          </button>
          <button
            type="button"
            onClick={() => setDevice('mobile')}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition font-medium ${
              device === 'mobile'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Paparan Telefon Pintar (375px)"
          >
            <Smartphone className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Mobile</span>
          </button>
        </div>

        {/* Browser Mock Address Bar + Universal File Switcher */}
        <div className="hidden md:flex flex-1 max-w-lg items-center gap-2 justify-center min-w-0">
          <div className="flex-1 min-w-0 flex items-center justify-between px-3 py-1 bg-slate-950 border border-slate-800 rounded-lg text-slate-400 font-mono text-[11px] truncate">
            <span className="truncate">
              https://{domainSlug ? getDisplayDomain(domainSlug) : 'preview.instant.run'}
              {effectiveFiles.length > 1 ? ` · ${resolvedHtmlPath}` : ''}
            </span>
            <span className="text-emerald-400 ml-2 text-[10px] shrink-0 font-sans">
              Pratinjau Langsung
            </span>
          </div>
          {effectiveFiles.length > 1 && (
            <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 shrink-0">
              <Files className="w-3.5 h-3.5 text-indigo-400" />
              <select
                value={resolvedHtmlPath}
                onChange={(e) => handleSelectPage(e.target.value)}
                className="bg-transparent text-slate-200 text-[11px] font-mono focus:outline-none cursor-pointer max-w-[140px]"
                title="Tukar Fail Pratinjau"
              >
                {effectiveFiles.map((ef) => (
                  <option key={ef.path} value={ef.path} className="bg-slate-900 text-slate-200">
                    {ef.path}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Reload button */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setReloadKey((prev) => prev + 1)}
            className="p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg transition"
            title="Muat semula pratinjau"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Frame Container */}
      <div className="flex-1 bg-slate-900/50 p-4 flex items-center justify-center overflow-auto">
        <div
          className={`transition-all duration-200 shadow-2xl rounded-xl overflow-hidden border border-slate-800 ${
            isCurrentHtml ? 'bg-white' : 'bg-slate-950'
          } ${getContainerWidth()}`}
        >
          {isCurrentHtml ? (
            <iframe
              key={`${reloadKey}-${resolvedHtmlPath}`}
              title={title || 'Pratinjau HTML'}
              srcDoc={bundledHtml}
              allow="web-share"
              sandbox="allow-scripts allow-modals allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
              className="w-full h-full min-h-[500px] border-0 bg-white"
            />
          ) : activeFile ? (
            <UniversalFileViewer key={`${reloadKey}-${activeFile.path}`} file={activeFile} />
          ) : null}
        </div>
      </div>
    </div>
  );
};
