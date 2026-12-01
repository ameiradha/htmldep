import React, { useState, useEffect, useRef, useMemo } from 'react';
import { type User } from 'firebase/auth';
import {
  X,
  Upload,
  FolderUp,
  Eye,
  Code,
  Sparkles,
  Save,
  RefreshCw,
  Lock,
  FileCode2,
  CheckCircle2,
  AlertCircle,
  Columns,
  Plus,
  Trash2,
  Home,
  Image as ImageIcon,
  FileText,
  FolderOpen,
  File as FileIcon,
  HardDrive
} from 'lucide-react';
import {
  type DeployedSite,
  createSite,
  updateSite,
  getSiteFiles,
  getDriveAccessToken,
  connectGoogleDrive,
  subscribeDriveTokenChange,
  getAuthErrorMessage
} from '../firebase';
import { generateRandomSlug, formatBytes, getDisplayDomain, STARTER_TEMPLATES, type HtmlTemplate } from '../utils';
import {
  type ProjectFileItem,
  normalizeProjectPath,
  makeSafeFileId,
  isHtmlFile,
  detectIsBinaryFile,
  guessMimeType,
  findDefaultEntryPath
} from '../projectBundler';
import { PreviewPane } from './PreviewPane';
import { UniversalFileViewer } from './UniversalFileViewer';

interface SiteEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  siteToEdit: DeployedSite | null;
  currentUser: User;
  onSiteSaved: (site: DeployedSite) => void;
}

type TabMode = 'editor' | 'preview' | 'split';

const DEFAULT_HTML_BOILERPLATE = `<!DOCTYPE html>
<html lang="ms">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Halaman Baharu</title>
  <link rel="stylesheet" href="css/style.css">
</head>
<body>
  <h1>Halaman Baharu</h1>
  <p>Edit kandungan halaman ini.</p>
</body>
</html>`;

interface RawEntry {
  file: File;
  relativePath: string;
}

async function readAllDirectoryEntries(dirReader: any): Promise<any[]> {
  const entries: any[] = [];
  let readBatch: any[] = await new Promise((resolve) => dirReader.readEntries(resolve, () => resolve([])));
  while (readBatch.length > 0) {
    entries.push(...readBatch);
    readBatch = await new Promise((resolve) => dirReader.readEntries(resolve, () => resolve([])));
  }
  return entries;
}

async function traverseFileEntry(entry: any, prefix = ''): Promise<RawEntry[]> {
  if (entry.isFile) {
    const file: File = await new Promise((resolve, reject) => entry.file(resolve, reject));
    return [{ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name }];
  }
  if (entry.isDirectory) {
    const dirReader = entry.createReader();
    const children = await readAllDirectoryEntries(dirReader);
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const nested = await Promise.all(children.map((child) => traverseFileEntry(child, nextPrefix)));
    return nested.flat();
  }
  return [];
}

function readFileContent(file: File, binary: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => resolve((ev.target?.result as string) || '');
    reader.onerror = () => reject(new Error(`Gagal membaca fail ${file.name}`));
    if (binary) {
      reader.readAsDataURL(file);
    } else {
      reader.readAsText(file);
    }
  });
}

function createInitialBlankFiles(): ProjectFileItem[] {
  const blankTmpl = STARTER_TEMPLATES.find((t) => t.id === 'blank') || STARTER_TEMPLATES[0];
  const content = blankTmpl.html || DEFAULT_HTML_BOILERPLATE;
  return [
    {
      id: 'index_html',
      path: 'index.html',
      content,
      mimeType: 'text/html',
      isBinary: false,
      sizeBytes: new Blob([content]).size,
    },
  ];
}

export const SiteEditorModal: React.FC<SiteEditorModalProps> = ({
  isOpen,
  onClose,
  siteToEdit,
  currentUser,
  onSiteSaved
}) => {
  const isEditing = Boolean(siteToEdit);
  const [slug, setSlug] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [files, setFiles] = useState<ProjectFileItem[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string>('index.html');
  const [entryFile, setEntryFile] = useState<string>('index.html');
  const [loadingFiles, setLoadingFiles] = useState<boolean>(false);
  const [isStarterPristine, setIsStarterPristine] = useState<boolean>(true);

  const [activeTab, setActiveTab] = useState<TabMode>('editor');
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);

  const [addingFile, setAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [isDragActive, setIsDragActive] = useState(false);
  const [driveConnected, setDriveConnected] = useState<boolean>(() => Boolean(getDriveAccessToken()));
  const [connectingDrive, setConnectingDrive] = useState<boolean>(false);
  const [pendingDeleteFile, setPendingDeleteFile] = useState<ProjectFileItem | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDriveConnected(Boolean(getDriveAccessToken()));
    return subscribeDriveTokenChange((connected) => setDriveConnected(connected));
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    setActiveTab('editor');
    setErrorMsg(null);
    setShowTemplates(false);
    setAddingFile(false);
    setNewFileName('');
    setPendingDeleteFile(null);

    if (siteToEdit) {
      setIsStarterPristine(false);
      setSlug(siteToEdit.slug);
      setTitle(siteToEdit.title);
      setDescription(siteToEdit.description || '');
      const initialEntry = siteToEdit.entryFile || 'index.html';
      setEntryFile(initialEntry);
      setActiveFilePath(initialEntry);

      setLoadingFiles(true);
      getSiteFiles(siteToEdit, currentUser.uid)
        .then((loadedFiles) => {
          if (cancelled) return;
          const resolvedEntry = findDefaultEntryPath(loadedFiles, siteToEdit.entryFile);
          setFiles(loadedFiles);
          setEntryFile(resolvedEntry);
          setActiveFilePath(resolvedEntry);
        })
        .catch((err) => {
          if (cancelled) return;
          console.error('Failed to load project files:', err);
          setErrorMsg('Gagal memuatkan semua fail projek. Memaparkan fail utama sahaja.');
          setFiles([
            {
              id: 'index_html',
              path: initialEntry,
              content: siteToEdit.htmlContent || '',
              mimeType: 'text/html',
              isBinary: false,
              sizeBytes: siteToEdit.fileSizeBytes || 0,
            },
          ]);
        })
        .finally(() => {
          if (!cancelled) setLoadingFiles(false);
        });
    } else {
      setIsStarterPristine(true);
      setSlug(generateRandomSlug());
      setTitle('Projek Fail Baharu');
      setDescription('');
      const initialFiles = createInitialBlankFiles();
      setFiles(initialFiles);
      setEntryFile('index.html');
      setActiveFilePath('index.html');
      setLoadingFiles(false);
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, siteToEdit, currentUser.uid]);

  const sortedFiles = useMemo(() => {
    return [...files].sort((a, b) => {
      if (a.path === entryFile) return -1;
      if (b.path === entryFile) return 1;
      const aHtml = isHtmlFile(a.path);
      const bHtml = isHtmlFile(b.path);
      if (aHtml && !bHtml) return -1;
      if (!aHtml && bHtml) return 1;
      return a.path.localeCompare(b.path);
    });
  }, [files, entryFile]);

  const activeFile = useMemo(
    () => files.find((f) => f.path === activeFilePath) || files[0] || null,
    [files, activeFilePath]
  );

  const totalProjectBytes = useMemo(
    () => files.reduce((sum, f) => sum + (f.sizeBytes || 0), 0),
    [files]
  );

  if (!isOpen) return null;

  const handleRerollSlug = () => {
    if (!isEditing) {
      setSlug(generateRandomSlug());
    }
  };

  const processUploadedEntries = async (rawEntries: RawEntry[]) => {
    const filtered = rawEntries.filter(({ relativePath }) => {
      const norm = normalizeProjectPath(relativePath);
      if (!norm) return false;
      const segments = norm.split('/');
      if (segments.some((seg) => seg === '.DS_Store' || seg === 'Thumbs.db' || seg === 'node_modules' || seg === '__MACOSX')) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      setErrorMsg('Tiada fail yang sah ditemui untuk dimuat naik.');
      return;
    }

    const splitPaths = filtered.map((e) => normalizeProjectPath(e.relativePath).split('/'));
    const allHaveFolders = splitPaths.every((parts) => parts.length > 1);
    const firstRoot = splitPaths[0][0];
    const shareSameRoot = allHaveFolders && splitPaths.every((parts) => parts[0] === firstRoot);

    const preparedEntries = filtered.map((e, idx) => {
      const parts = splitPaths[idx];
      const cleanPath = shareSameRoot ? parts.slice(1).join('/') : parts.join('/');
      return { file: e.file, path: normalizeProjectPath(cleanPath) };
    }).filter((e) => Boolean(e.path));

    const failedReads: string[] = [];
    const incomingItems: ProjectFileItem[] = [];
    const baseFiles = isStarterPristine ? [] : files;
    const existingIds = new Set(baseFiles.map((f) => f.id));

    for (const item of preparedEntries) {
      try {
        const binary = await detectIsBinaryFile(item.file, item.path);
        // Only encode small binary files (<= 3MB) as base64 Data URL; large binaries stream via rawBlob directly to Google Drive
        const content = !binary || item.file.size <= 3_000_000
          ? await readFileContent(item.file, binary)
          : '';
        const mimeType = guessMimeType(item.path, item.file.type);
        const existingMatch = baseFiles.find((f) => f.path === item.path);
        incomingItems.push({
          id: existingMatch ? existingMatch.id : makeSafeFileId(item.path, existingIds),
          path: item.path,
          content,
          mimeType,
          isBinary: binary,
          sizeBytes: item.file.size || new Blob([content]).size,
          rawBlob: binary ? item.file : undefined,
          storageProvider: existingMatch?.storageProvider,
          driveFileId: existingMatch?.driveFileId,
          driveFolderId: existingMatch?.driveFolderId,
        });
      } catch {
        failedReads.push(item.path);
      }
    }

    if (incomingItems.length === 0) {
      setErrorMsg(
        failedReads.length > 0
          ? `Gagal membaca fail: ${failedReads.slice(0, 3).join(', ')}`
          : 'Gagal membaca fail yang dipilih.'
      );
      return;
    }

    const mergedMap = new Map<string, ProjectFileItem>();
    for (const f of baseFiles) {
      mergedMap.set(f.path, f);
    }
    for (const inc of incomingItems) {
      mergedMap.set(inc.path, inc);
    }

    const nextFiles = Array.from(mergedMap.values());

    setFiles(nextFiles);
    setIsStarterPristine(false);

    const nextEntry = findDefaultEntryPath(
      nextFiles,
      isStarterPristine ? undefined : (nextFiles.some((f) => f.path === entryFile) ? entryFile : undefined)
    );
    setEntryFile(nextEntry);

    const uploadedHtmls = incomingItems.filter((f) => isHtmlFile(f.path));
    if (uploadedHtmls.length > 0) {
      const preferredHtml =
        uploadedHtmls.find((f) => f.path.toLowerCase() === 'index.html') || uploadedHtmls[0];
      setActiveFilePath(preferredHtml.path);
      if (!isEditing && (title === 'Projek Fail Baharu' || title === 'Laman HTML Baharu' || !title.trim())) {
        const match = preferredHtml.content.match(/<title>(.*?)<\/title>/i);
        if (match && match[1]) {
          setTitle(match[1].trim());
        } else if (shareSameRoot && firstRoot) {
          setTitle(firstRoot);
        } else {
          setTitle(preferredHtml.path.replace(/\.[^/.]+$/, ''));
        }
      }
    } else if (incomingItems[0]) {
      setActiveFilePath(incomingItems[0].path);
      if (!isEditing && (title === 'Projek Fail Baharu' || title === 'Laman HTML Baharu' || !title.trim())) {
        if (shareSameRoot && firstRoot) {
          setTitle(firstRoot);
        } else {
          const baseName = incomingItems[0].path.split('/').pop() || incomingItems[0].path;
          setTitle(baseName);
        }
      }
    }

    if (failedReads.length > 0) {
      setErrorMsg(`Sebahagian fail gagal dibaca: ${failedReads.slice(0, 3).join(', ')}`);
    } else {
      setErrorMsg(null);
    }
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const entries: RawEntry[] = Array.from(fileList).map((file) => ({
      file,
      relativePath: (file as any).webkitRelativePath || file.name,
    }));

    await processUploadedEntries(entries);
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragActive(false);

    const items = e.dataTransfer.items;
    if (items && items.length > 0 && typeof (items[0] as any).webkitGetAsEntry === 'function') {
      const collected: RawEntry[] = [];
      const roots: any[] = [];
      for (let i = 0; i < items.length; i++) {
        const entry = (items[i] as any).webkitGetAsEntry();
        if (entry) roots.push(entry);
      }
      for (const root of roots) {
        const sub = await traverseFileEntry(root);
        collected.push(...sub);
      }
      if (collected.length > 0) {
        await processUploadedEntries(collected);
        return;
      }
    }

    const droppedFiles = e.dataTransfer.files;
    if (droppedFiles && droppedFiles.length > 0) {
      const entries: RawEntry[] = Array.from(droppedFiles).map((file) => ({
        file,
        relativePath: file.name,
      }));
      await processUploadedEntries(entries);
    }
  };

  const handleApplyTemplate = (tmpl: HtmlTemplate) => {
    const usedIds = new Set<string>();
    if (tmpl.files && tmpl.files.length > 0) {
      const templateFiles: ProjectFileItem[] = tmpl.files.map((tf) => ({
        id: makeSafeFileId(tf.path, usedIds),
        path: normalizeProjectPath(tf.path),
        content: tf.content,
        mimeType: tf.mimeType,
        isBinary: false,
        sizeBytes: new Blob([tf.content]).size,
      }));
      setFiles(templateFiles);
      const nextEntry = findDefaultEntryPath(templateFiles);
      setEntryFile(nextEntry);
      setActiveFilePath(nextEntry);
    } else {
      const singleContent = tmpl.html;
      setFiles([
        {
          id: 'index_html',
          path: 'index.html',
          content: singleContent,
          mimeType: 'text/html',
          isBinary: false,
          sizeBytes: new Blob([singleContent]).size,
        },
      ]);
      setEntryFile('index.html');
      setActiveFilePath('index.html');
    }
    setIsStarterPristine(false);
    setTitle(tmpl.name);
    setShowTemplates(false);
    setErrorMsg(null);
  };

  const handleCreateNewFile = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPath = normalizeProjectPath(newFileName);
    if (!cleanPath) {
      setErrorMsg('Sila masukkan nama fail yang sah (cth: about.html, data.json, catatan.txt).');
      return;
    }
    if (files.some((f) => f.path.toLowerCase() === cleanPath.toLowerCase())) {
      setErrorMsg(`Fail "${cleanPath}" sudah wujud dalam projek ini.`);
      return;
    }

    const usedIds = new Set(files.map((f) => f.id));
    const mime = guessMimeType(cleanPath);
    let starterContent = '';
    if (isHtmlFile(cleanPath)) {
      starterContent = DEFAULT_HTML_BOILERPLATE.replace('Halaman Baharu', cleanPath);
    } else if (cleanPath.endsWith('.css')) {
      starterContent = '/* Gaya CSS baharu */\n';
    } else if (cleanPath.endsWith('.js') || cleanPath.endsWith('.mjs')) {
      starterContent = '// Skrip JavaScript baharu\n';
    } else if (cleanPath.endsWith('.json')) {
      starterContent = '{\n  "name": "data"\n}\n';
    } else if (cleanPath.endsWith('.md')) {
      starterContent = '# Tajuk Dokumen\n\nTulis kandungan markdown di sini.\n';
    }

    const newItem: ProjectFileItem = {
      id: makeSafeFileId(cleanPath, usedIds),
      path: cleanPath,
      content: starterContent,
      mimeType: mime,
      isBinary: false,
      sizeBytes: new Blob([starterContent]).size,
    };

    setFiles((prev) => [...prev, newItem]);
    setActiveFilePath(cleanPath);
    setIsStarterPristine(false);
    setAddingFile(false);
    setNewFileName('');
    setErrorMsg(null);
  };

  const performDeleteFile = (pathToDelete: string) => {
    const remaining = files.filter((f) => f.path !== pathToDelete);
    setFiles(remaining);
    setIsStarterPristine(false);

    if (entryFile === pathToDelete) {
      const nextEntry = findDefaultEntryPath(remaining);
      setEntryFile(nextEntry);
    }
    if (activeFilePath === pathToDelete) {
      setActiveFilePath(remaining[0]?.path || '');
    }
    setPendingDeleteFile(null);
    setErrorMsg(null);
  };

  const handleDeleteFile = (pathToDelete: string) => {
    if (files.length <= 1) {
      setErrorMsg('Projek mesti mempunyai sekurang-kurangnya satu fail.');
      return;
    }

    const target = files.find((f) => f.path === pathToDelete);
    if (target?.driveFileId) {
      setPendingDeleteFile(target);
      return;
    }

    performDeleteFile(pathToDelete);
  };

  const handleActiveContentChange = (nextContent: string) => {
    if (!activeFile) return;
    setIsStarterPristine(false);
    const nextSize = new Blob([nextContent]).size;
    setFiles((prev) =>
      prev.map((f) =>
        f.path === activeFile.path
          ? { ...f, content: nextContent, sizeBytes: nextSize }
          : f
      )
    );
  };

  const handleConnectDriveClick = async () => {
    try {
      setConnectingDrive(true);
      setErrorMsg(null);
      await connectGoogleDrive();
    } catch (err) {
      setErrorMsg(getAuthErrorMessage(err));
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleSave = async () => {
    if (!title.trim()) {
      setErrorMsg('Sila masukkan tajuk projek.');
      return;
    }
    if (files.length === 0) {
      setErrorMsg('Sila tambah atau muat naik sekurang-kurangnya satu fail.');
      return;
    }

    try {
      setSaving(true);
      setSaveProgress(0);
      setErrorMsg(null);

      // Ensure Drive OAuth token exists right at user-click start so popup is never blocked
      let accessToken = getDriveAccessToken();
      if (!accessToken) {
        accessToken = await connectGoogleDrive();
      }

      if (isEditing && siteToEdit) {
        const result = await updateSite({
          siteId: siteToEdit.id,
          title,
          files,
          entryFile,
          currentVersion: siteToEdit.version,
          user: currentUser,
          description,
          driveAccessToken: accessToken,
          onProgress: (pct) => setSaveProgress(pct),
        });

        const updated: DeployedSite = {
          ...siteToEdit,
          title: title.trim(),
          description,
          htmlContent: result.htmlContent,
          entryFile: result.entryFile,
          fileCount: result.fileCount,
          fileSizeBytes: result.fileSizeBytes,
          version: siteToEdit.version + 1,
          updatedAt: new Date(),
        };
        onSiteSaved(updated);
      } else {
        const created = await createSite({
          slug,
          title,
          files,
          entryFile,
          description,
          user: currentUser,
          driveAccessToken: accessToken,
          onProgress: (pct) => setSaveProgress(pct),
        });
        onSiteSaved(created);
      }
      onClose();
    } catch (err: any) {
      console.error('Save error:', err);
      setErrorMsg(getAuthErrorMessage(err));
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  };

  const renderFileIcon = (file: ProjectFileItem) => {
    if (isHtmlFile(file.path)) return <FileCode2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
    if (file.mimeType.startsWith('image/')) return <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    if (file.path.endsWith('.css')) return <FileText className="w-3.5 h-3.5 text-cyan-400 shrink-0" />;
    if (file.path.endsWith('.js') || file.path.endsWith('.mjs')) return <FileCode2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
    if (!file.isBinary) return <FileText className="w-3.5 h-3.5 text-slate-300 shrink-0" />;
    return <FileIcon className="w-3.5 h-3.5 text-purple-400 shrink-0" />;
  };

  const renderFileExplorer = () => (
    <div className="w-full lg:w-64 shrink-0 bg-slate-950 border border-slate-800 rounded-2xl flex flex-col overflow-hidden max-h-52 lg:max-h-full">
      <div className="px-3.5 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <FolderOpen className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="text-xs font-bold text-slate-200 truncate">
            Fail Projek ({files.length})
          </span>
        </div>
        <button
          type="button"
          onClick={() => setAddingFile((v) => !v)}
          className="px-2 py-1 text-[11px] font-semibold bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 rounded-lg transition flex items-center gap-1 whitespace-nowrap shrink-0"
          title="Tambah fail teks baharu (HTML, CSS, JS, JSON, TXT, MD, dll)"
        >
          <Plus className="w-3 h-3" />
          Fail Baharu
        </button>
      </div>

      {addingFile && (
        <form onSubmit={handleCreateNewFile} className="p-2.5 bg-slate-900/70 border-b border-slate-800 space-y-2">
          <input
            type="text"
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            placeholder="cth: nota.txt, data.json, about.html"
            autoFocus
            className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500 font-mono"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => {
                setAddingFile(false);
                setNewFileName('');
              }}
              className="px-2 py-1 text-[11px] text-slate-400 hover:text-white"
            >
              Batal
            </button>
            <button
              type="submit"
              className="px-2.5 py-1 text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white rounded-md"
            >
              Tambah
            </button>
          </div>
        </form>
      )}

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loadingFiles ? (
          <div className="py-6 text-center text-xs text-slate-500">Memuatkan fail...</div>
        ) : (
          sortedFiles.map((file) => {
            const isSelected = activeFile?.path === file.path;
            const isEntry = file.path === entryFile;
            return (
              <div
                key={file.path}
                onClick={() => setActiveFilePath(file.path)}
                className={`group flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-xs ${
                  isSelected
                    ? 'bg-indigo-600/20 text-white border border-indigo-500/30'
                    : 'text-slate-300 hover:bg-slate-900 border border-transparent'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {renderFileIcon(file)}
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-[11px] truncate" title={file.path}>
                      {file.path}
                    </div>
                    <div className="text-[10px] text-slate-500 flex items-center gap-1.5">
                      <span>{formatBytes(file.sizeBytes)}</span>
                      {isEntry && (
                        <span className="text-emerald-400 font-sans font-semibold">· Utama</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  {!isEntry && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEntryFile(file.path);
                      }}
                      className="p-1 text-slate-500 hover:text-emerald-400 opacity-0 group-hover:opacity-100 transition"
                      title="Jadikan sebagai fail utama (dibuka dahulu)"
                    >
                      <Home className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteFile(file.path);
                    }}
                    className="p-1 text-slate-500 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition"
                    title="Padam fail ini"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="px-3 py-2 bg-slate-900/60 border-t border-slate-800 text-[10px] text-slate-500 flex items-center justify-between font-mono">
        <span>{files.length} fail</span>
        <span>{formatBytes(totalProjectBytes)}</span>
      </div>
    </div>
  );

  const renderActiveEditorArea = () => {
    if (!activeFile) {
      return (
        <div className="flex-1 flex items-center justify-center bg-slate-950 border border-slate-800 rounded-2xl text-xs text-slate-500">
          Pilih atau muat naik apa-apa jenis fail untuk mula.
        </div>
      );
    }

    if (activeFile.isBinary) {
      return (
        <div className="flex-1 flex flex-col bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden min-w-0">
          <UniversalFileViewer file={activeFile} />
        </div>
      );
    }

    return (
      <div className="flex-1 flex flex-col bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden shadow-inner min-w-0">
        <div className="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-400">
          <div className="flex items-center gap-2 min-w-0">
            {renderFileIcon(activeFile)}
            <span className="font-mono text-slate-200 truncate">{activeFile.path}</span>
            <span className="font-mono text-[11px] text-slate-500 shrink-0">
              ({formatBytes(activeFile.sizeBytes)})
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {activeFile.path !== entryFile && (
              <button
                type="button"
                onClick={() => setEntryFile(activeFile.path)}
                className="px-2 py-1 text-[11px] bg-slate-800 hover:bg-slate-700 text-emerald-400 rounded-md transition whitespace-nowrap"
              >
                Set Utama
              </button>
            )}
            <span className="hidden sm:inline text-slate-500 text-[11px]">
              Menyokong semua jenis fail · Tarik & lepas ke sini
            </span>
          </div>
        </div>

        <textarea
          value={activeFile.content}
          onChange={(e) => handleActiveContentChange(e.target.value)}
          placeholder="Tampal atau taip kandungan fail di sini..."
          className="flex-1 w-full p-4 font-mono text-xs sm:text-sm bg-transparent text-slate-100 resize-none focus:outline-none selection:bg-indigo-600 selection:text-white leading-relaxed"
          spellCheck={false}
        />
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/80 backdrop-blur-md overflow-hidden">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDragActive) setIsDragActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDragActive(false);
        }}
        onDrop={handleDrop}
        className={`relative w-full max-w-7xl h-[92vh] flex flex-col bg-slate-900 border rounded-2xl shadow-2xl overflow-hidden transition ${
          isDragActive ? 'border-indigo-500 ring-2 ring-indigo-500/40' : 'border-slate-800'
        }`}
      >
        {isDragActive && (
          <div className="absolute inset-0 z-30 bg-indigo-950/80 backdrop-blur-sm flex flex-col items-center justify-center border-2 border-dashed border-indigo-400 rounded-2xl pointer-events-none">
            <Upload className="w-12 h-12 text-indigo-300 mb-3" />
            <p className="text-base font-bold text-white">Lepaskan mana-mana fail atau folder di sini</p>
            <p className="text-xs text-indigo-200 mt-1">Semua jenis fail disokong (HTML, PDF, ZIP, Gambar, Video, Audio, Dokumen, Kod)</p>
          </div>
        )}

        {/* Header Bar */}
        <div className="px-6 py-4 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-indigo-600/20 text-indigo-400 flex items-center justify-center shrink-0">
              <FileCode2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-white flex items-center gap-2 flex-wrap">
                <span>{isEditing ? 'Kemaskini Projek & Fail' : 'Deploy Fail atau Projek Baharu'}</span>
                {isEditing && (
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    URL Dikekalkan
                  </span>
                )}
              </h2>
              <p className="text-xs text-slate-400 truncate">
                {isEditing
                  ? 'Kemaskini mana-mana fail tanpa mengubah pautan awam sedia ada.'
                  : 'Muat naik sebarang jenis fail (HTML, PDF, Gambar, Video, Audio, ZIP, Kod & lain-lain) dengan URL rawak.'}
              </p>
            </div>
          </div>

          {/* Mode Switchers: Editor | Pratinjau | Split */}
          <div className="hidden sm:flex items-center gap-1 p-1 bg-slate-950 rounded-xl border border-slate-800 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('editor')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                activeTab === 'editor'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Code className="w-3.5 h-3.5" />
              Fail & Kod
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                activeTab === 'preview'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Pratinjau Projek
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('split')}
              className={`hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                activeTab === 'split'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Columns className="w-3.5 h-3.5" />
              Belah Skrin
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Configuration Bar */}
        <div className="px-6 py-3 bg-slate-950/60 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
          {/* Domain Information */}
          <div className="flex items-center gap-2 max-w-full">
            <span className="text-slate-400 font-medium shrink-0">URL Awam:</span>
            <div className="flex items-center gap-2 bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-800 font-mono text-indigo-300 max-w-[240px] sm:max-w-sm">
              {isEditing ? <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" /> : null}
              <span className="truncate" title={getDisplayDomain(slug)}>{getDisplayDomain(slug)}</span>
              {!isEditing && (
                <button
                  type="button"
                  onClick={handleRerollSlug}
                  className="ml-1 p-0.5 text-slate-400 hover:text-indigo-400 transition shrink-0"
                  title="Jana Domain Rawak Lain"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Title input */}
          <div className="flex items-center gap-2 flex-1 min-w-[180px] max-w-xs">
            <span className="text-slate-400 font-medium shrink-0">Tajuk:</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="cth: Projek atau Fail Saya"
              className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-slate-200 text-xs focus:outline-none focus:border-indigo-500"
            />
          </div>

          {/* Universal multi-file, Folder upload & templates buttons */}
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFilesSelected}
              multiple
              className="hidden"
            />
            <input
              type="file"
              ref={folderInputRef}
              onChange={handleFilesSelected}
              multiple
              {...({ webkitdirectory: '', directory: '' } as any)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition whitespace-nowrap"
              title="Pilih satu atau banyak fail dari sebarang format"
            >
              <Upload className="w-3.5 h-3.5 text-cyan-400" />
              Muat Naik Fail (Semua Jenis)
            </button>
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition whitespace-nowrap"
              title="Muat naik keseluruhan folder projek"
            >
              <FolderUp className="w-3.5 h-3.5 text-emerald-400" />
              Muat Naik Folder
            </button>
            <button
              type="button"
              onClick={() => setShowTemplates(!showTemplates)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              Pilih Templat
            </button>
          </div>
        </div>

        {/* Template selector dropdown drawer */}
        {showTemplates && (
          <div className="px-6 py-4 bg-slate-900 border-b border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                Pilih Templat Siap Pasang (Termasuk Multi-Fail):
              </span>
              <button
                type="button"
                onClick={() => setShowTemplates(false)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Tutup
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {STARTER_TEMPLATES.map((tmpl) => (
                <div
                  key={tmpl.id}
                  onClick={() => handleApplyTemplate(tmpl)}
                  className="p-3 bg-slate-950 border border-slate-800 hover:border-indigo-500 rounded-xl cursor-pointer transition group"
                >
                  <div className="text-xs font-semibold text-slate-200 group-hover:text-indigo-400">
                    {tmpl.name}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">
                    {tmpl.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Error message notification */}
        {errorMsg && (
          <div className="mx-6 mt-3 px-4 py-2.5 bg-rose-500/10 border border-rose-500/20 text-rose-300 rounded-xl text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-rose-400 hover:text-white p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Main Workspace Canvas */}
        <div className="flex-1 overflow-hidden p-4 sm:p-6 flex flex-col">
          {activeTab === 'editor' && (
            <div className="flex-1 flex flex-col lg:flex-row gap-4 overflow-hidden">
              {renderFileExplorer()}
              {renderActiveEditorArea()}
            </div>
          )}

          {activeTab === 'preview' && (
            <div className="flex-1 flex flex-col overflow-hidden">
              <PreviewPane
                files={files}
                entryFile={entryFile}
                activePagePath={activeFile?.path || entryFile}
                onPageChange={(nextPath) => {
                  if (files.some((f) => f.path === nextPath)) {
                    setActiveFilePath(nextPath);
                  }
                }}
                title={title}
                domainSlug={slug}
                className="flex-1"
              />
            </div>
          )}

          {activeTab === 'split' && (
            <div className="flex-1 flex gap-4 h-full overflow-hidden">
              {renderFileExplorer()}
              <div className="flex-1 grid grid-cols-2 gap-4 min-w-0 overflow-hidden">
                {renderActiveEditorArea()}
                <div className="flex flex-col min-w-0 overflow-hidden">
                  <PreviewPane
                    files={files}
                    entryFile={entryFile}
                    activePagePath={activeFile?.path || entryFile}
                    onPageChange={(nextPath) => {
                      if (files.some((f) => f.path === nextPath)) {
                        setActiveFilePath(nextPath);
                      }
                    }}
                    title={title}
                    domainSlug={slug}
                    className="flex-1"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Actions Footer */}
        <div className="px-6 py-4 bg-slate-900 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-xs text-slate-400 flex items-center gap-2 flex-wrap">
            <CheckCircle2 className="w-4 h-4 text-indigo-400 shrink-0" />
            <span>
              {isEditing
                ? `${files.length} fail (${formatBytes(totalProjectBytes)}) · Perubahan akan aktif pada URL yang sama.`
                : `${files.length} fail (${formatBytes(totalProjectBytes)}) · Fail utama: ${entryFile}`}
            </span>
            {driveConnected ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 text-[11px]">
                <HardDrive className="w-3 h-3" />
                Google Drive Sedia
              </span>
            ) : (
              <button
                type="button"
                onClick={handleConnectDriveClick}
                disabled={connectingDrive}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/20 text-[11px] transition"
              >
                <HardDrive className="w-3 h-3" />
                {connectingDrive ? 'Menyambung...' : 'Sambung Google Drive'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={() => setActiveTab(activeTab === 'preview' ? 'editor' : 'preview')}
              className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-xl transition flex items-center gap-1.5 whitespace-nowrap"
            >
              <Eye className="w-4 h-4 text-cyan-400" />
              {activeTab === 'preview' ? 'Kembali ke Editor' : 'Pratinjau Dahulu'}
            </button>

            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-slate-400 hover:text-slate-200 transition whitespace-nowrap"
            >
              Batal
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loadingFiles}
              className="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-xl transition shadow-lg shadow-indigo-600/25 flex items-center gap-2 whitespace-nowrap"
            >
              {saving ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>
                    {isEditing ? 'Mengemaskini' : 'Mendeploy'}
                    {saveProgress !== null ? ` (${saveProgress}%)...` : '...'}
                  </span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{isEditing ? 'Simpan & Kemaskini' : 'Deploy Sekarang'}</span>
                </>
              )}
            </button>
          </div>
        </div>
        {pendingDeleteFile && (
          <div className="absolute inset-0 z-40 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-2xl">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-500/10 text-rose-400 flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Padam Fail dari Google Drive?</h3>
                  <p className="text-xs text-slate-400 font-mono break-all">{pendingDeleteFile.path}</p>
                </div>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Fail ini disimpan di dalam Google Drive anda. Apabila anda klik <strong>Simpan & Kemaskini</strong>, fail ini juga akan dipadam daripada Google Drive anda.
              </p>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPendingDeleteFile(null)}
                  className="px-3.5 py-2 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl transition"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => performDeleteFile(pendingDeleteFile.path)}
                  className="px-3.5 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-xl transition"
                >
                  Ya, Padam Fail
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
