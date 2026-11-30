import React, { useEffect, useState } from 'react';
import {
  Download,
  Copy,
  Check,
  FileText,
  FileArchive,
  Music,
  Film,
  Image as ImageIcon,
  File as FileIcon
} from 'lucide-react';
import { type ProjectFileItem, fileToBlob, downloadProjectFile } from '../projectBundler';
import { formatBytes } from '../utils';

interface UniversalFileViewerProps {
  file: ProjectFileItem;
  fullPage?: boolean;
}

export const UniversalFileViewer: React.FC<UniversalFileViewerProps> = ({ file, fullPage = false }) => {
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const blob = fileToBlob(file);
    const url = URL.createObjectURL(blob);
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const lowerPath = file.path.toLowerCase();
  const mime = (file.mimeType || '').toLowerCase();

  const isImage =
    mime.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i.test(lowerPath);
  const isPdf = mime === 'application/pdf' || lowerPath.endsWith('.pdf');
  const isVideo = mime.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(lowerPath);
  const isAudio = mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(lowerPath);

  const handleCopyText = () => {
    if (file.isBinary) return;
    navigator.clipboard.writeText(file.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const fileName = file.path.split('/').pop() || file.path;
  const extBadge = (fileName.includes('.') ? fileName.split('.').pop() : 'FILE')?.toUpperCase();

  return (
    <div className={`w-full h-full flex flex-col bg-slate-950 text-slate-100 ${fullPage ? 'pt-16' : ''}`}>
      {/* File Info & Action Header */}
      <div className="px-4 py-3 bg-slate-900/80 border-b border-slate-800 flex items-center justify-between gap-3 text-xs shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0">
            {isImage ? (
              <ImageIcon className="w-4 h-4" />
            ) : isVideo ? (
              <Film className="w-4 h-4" />
            ) : isAudio ? (
              <Music className="w-4 h-4" />
            ) : !file.isBinary ? (
              <FileText className="w-4 h-4" />
            ) : (
              <FileArchive className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="font-mono font-semibold text-slate-100 truncate">{file.path}</div>
            <div className="text-[11px] text-slate-400">
              {file.mimeType} · {formatBytes(file.sizeBytes)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!file.isBinary && (
            <button
              type="button"
              onClick={handleCopyText}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition flex items-center gap-1.5 whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Disalin' : 'Salin Teks'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => downloadProjectFile(file)}
            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-lg transition flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Muat Turun</span>
          </button>
        </div>
      </div>

      {/* Viewer Stage */}
      <div className="flex-1 overflow-auto p-4 sm:p-6 flex items-center justify-center">
        {isImage && blobUrl && (
          <img
            src={blobUrl}
            alt={file.path}
            className="max-w-full max-h-[75vh] rounded-xl border border-slate-800 bg-slate-900/60 object-contain shadow-2xl"
          />
        )}

        {isPdf && blobUrl && (
          <iframe
            src={blobUrl}
            title={file.path}
            allow="web-share"
            className="w-full h-full min-h-[520px] rounded-xl border border-slate-800 bg-white"
          />
        )}

        {isVideo && blobUrl && (
          <video
            src={blobUrl}
            controls
            className="max-w-full max-h-[75vh] rounded-xl border border-slate-800 bg-black shadow-2xl"
          />
        )}

        {isAudio && blobUrl && (
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center space-y-4 shadow-xl">
            <div className="w-14 h-14 rounded-2xl bg-indigo-500/15 text-indigo-400 mx-auto flex items-center justify-center">
              <Music className="w-7 h-7" />
            </div>
            <div>
              <p className="text-sm font-bold text-white font-mono truncate">{fileName}</p>
              <p className="text-xs text-slate-400 mt-1">{formatBytes(file.sizeBytes)}</p>
            </div>
            <audio src={blobUrl} controls className="w-full" />
          </div>
        )}

        {!isImage && !isPdf && !isVideo && !isAudio && !file.isBinary && (
          <div className="w-full h-full bg-slate-900/70 border border-slate-800 rounded-xl overflow-auto">
            <pre className="p-4 sm:p-5 text-xs sm:text-sm font-mono text-slate-200 leading-relaxed whitespace-pre-wrap break-words selection:bg-indigo-600 selection:text-white">
              {file.content}
            </pre>
          </div>
        )}

        {!isImage && !isPdf && !isVideo && !isAudio && file.isBinary && (
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center space-y-5 shadow-2xl">
            <div className="w-16 h-16 rounded-2xl bg-indigo-500/15 text-indigo-400 mx-auto flex flex-col items-center justify-center border border-indigo-500/20">
              <FileIcon className="w-6 h-6" />
              <span className="text-[10px] font-mono font-bold mt-0.5">{extBadge?.slice(0, 6)}</span>
            </div>
            <div className="space-y-1.5">
              <h3 className="text-sm font-bold text-white font-mono break-all">{file.path}</h3>
              <p className="text-xs text-slate-400">
                {file.mimeType} · {formatBytes(file.sizeBytes)}
              </p>
              <p className="text-xs text-slate-500 pt-1">
                Fail jenis ini sedia dihoskan untuk dimuat turun secara langsung oleh pelawat.
              </p>
            </div>
            <button
              type="button"
              onClick={() => downloadProjectFile(file)}
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-xl transition flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/25"
            >
              <Download className="w-4 h-4" />
              Muat Turun {fileName}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
