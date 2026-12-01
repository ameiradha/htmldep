import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCredential,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  type User
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  collection,
  query,
  where,
  getDocs,
  getDoc,
  writeBatch,
  serverTimestamp,
  type WriteBatch
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  type ProjectFileItem,
  findDefaultEntryPath,
  isHtmlFile,
  makeSafeFileId,
  normalizeProjectPath
} from './projectBundler';
import {
  DRIVE_SCOPE,
  DRIVE_OAUTH_FIREBASE_CONFIG,
  ensureProjectDriveFolder,
  uploadOrUpdateDriveFile,
  deleteDriveFile,
  deleteDriveFolder,
  fetchDriveFileAsContent
} from './driveStorage';

const resolvedFirebaseConfig = {
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseConfig.projectId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || firebaseConfig.appId,
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || firebaseConfig.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || firebaseConfig.authDomain,
  firestoreDatabaseId: import.meta.env.VITE_FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || firebaseConfig.storageBucket,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || firebaseConfig.messagingSenderId,
};

export const firebaseProjectId = resolvedFirebaseConfig.projectId;
export const driveOAuthProjectId = DRIVE_OAUTH_FIREBASE_CONFIG.projectId;

const app = getApps().some((a) => a.name === '[DEFAULT]') ? getApp() : initializeApp(resolvedFirebaseConfig);
// CRITICAL: The app will break without specifying firestoreDatabaseId
export const db = getFirestore(app, resolvedFirebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Secondary Firebase app instance exclusively for Google Drive OAuth (drive.file scope)
const driveOAuthApp = getApps().some((a) => a.name === 'drive-oauth')
  ? getApp('drive-oauth')
  : initializeApp(DRIVE_OAUTH_FIREBASE_CONFIG, 'drive-oauth');
export const driveAuth = getAuth(driveOAuthApp);

function createDriveProvider(loginHint?: string | null, forceConsent = false): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_SCOPE);
  const params: Record<string, string> = {};
  if (loginHint) {
    params.login_hint = loginHint;
  } else {
    params.prompt = 'select_account';
  }
  if (forceConsent) {
    params.prompt = 'consent';
  }
  if (Object.keys(params).length > 0) {
    provider.setCustomParameters(params);
  }
  return provider;
}

// Strict in-memory OAuth access token cache (never persisted to localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;
const driveTokenListeners = new Set<(connected: boolean) => void>();

function setCachedDriveAccessToken(token: string | null): void {
  cachedDriveAccessToken = token;
  const connected = Boolean(token);
  driveTokenListeners.forEach((listener) => {
    try {
      listener(connected);
    } catch {
      // Ignore listener errors
    }
  });
}

export function getDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

export function subscribeDriveTokenChange(listener: (connected: boolean) => void): () => void {
  driveTokenListeners.add(listener);
  return () => {
    driveTokenListeners.delete(listener);
  };
}

// Clear in-memory Drive OAuth token automatically when user signs out
onAuthStateChanged(auth, (user) => {
  if (!user) {
    setCachedDriveAccessToken(null);
  }
});

export function getAuthErrorMessage(error: unknown): string {
  const code = (error as { code?: string })?.code || '';
  if (code === 'auth/unauthorized-domain') {
    const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
    return `Domain "${currentHost}" belum dibenarkan dalam Firebase Authentication. Sila tambah domain ini di Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Tetingkap log masuk Google ditutup sebelum selesai.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Tetingkap pop-up disekat oleh pelayar anda. Sila benarkan pop-up untuk log masuk & menyambung Google Drive.';
  }
  return error instanceof Error ? error.message : 'Gagal log masuk dengan Google. Sila cuba lagi.';
}

export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface DeployedSite {
  id: string;
  slug: string;
  title: string;
  htmlContent: string;
  entryFile?: string;
  fileCount?: number;
  ownerId: string;
  ownerEmail: string;
  isPublished: boolean;
  fileSizeBytes: number;
  version: number;
  description?: string;
  createdAt: any;
  updatedAt: any;
}

// Single-popup Google Sign-In that authenticates both Drive OAuth and primary Firestore Auth
export async function loginWithGoogle(): Promise<User> {
  const provider = createDriveProvider(null, false);
  const result = await signInWithPopup(driveAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);

  if (credential?.accessToken) {
    setCachedDriveAccessToken(credential.accessToken);
  }

  if (credential?.idToken) {
    const primaryCredential = GoogleAuthProvider.credential(
      credential.idToken,
      credential.accessToken || undefined
    );
    const primaryResult = await signInWithCredential(auth, primaryCredential);
    return primaryResult.user;
  }

  // Fallback if idToken is unavailable
  const fallbackResult = await signInWithPopup(auth, googleProvider);
  return fallbackResult.user;
}

export async function connectGoogleDrive(forceConsent = false): Promise<string> {
  const hint = auth.currentUser?.email || null;
  const provider = createDriveProvider(hint, forceConsent);
  const result = await signInWithPopup(driveAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);

  if (!credential?.accessToken) {
    throw new Error('Kebenaran akses Google Drive tidak diterima. Sila cuba lagi dan benarkan akses Google Drive.');
  }

  setCachedDriveAccessToken(credential.accessToken);
  return credential.accessToken;
}

export async function logout(): Promise<void> {
  setCachedDriveAccessToken(null);
  await Promise.allSettled([firebaseSignOut(auth), firebaseSignOut(driveAuth)]);
}

// Batch helper for Firestore metadata writes
const MAX_BATCH_OPS = 350;
const MAX_BATCH_BYTES = 3_000_000;
const EAGER_BINARY_PREVIEW_BYTES = 5_000_000;

interface QueuedBatchOp {
  approxBytes: number;
  apply: (batch: WriteBatch) => void;
}

async function commitOperationsInBatches(
  ops: QueuedBatchOp[],
  onProgress?: (percent: number) => void
): Promise<void> {
  if (ops.length === 0) {
    onProgress?.(100);
    return;
  }

  let currentBatch = writeBatch(db);
  let opCount = 0;
  let byteCount = 0;
  let committedOps = 0;

  for (const op of ops) {
    if (opCount > 0 && (opCount >= MAX_BATCH_OPS || byteCount + op.approxBytes > MAX_BATCH_BYTES)) {
      await currentBatch.commit();
      committedOps += opCount;
      onProgress?.(Math.min(99, Math.round((committedOps / ops.length) * 100)));
      currentBatch = writeBatch(db);
      opCount = 0;
      byteCount = 0;
    }

    op.apply(currentBatch);
    opCount += 1;
    byteCount += op.approxBytes;
  }

  if (opCount > 0) {
    await currentBatch.commit();
  }
  onProgress?.(100);
}

// Data operations
export async function getUserSites(userId: string): Promise<DeployedSite[]> {
  const sitesPath = 'sites';
  try {
    const q = query(collection(db, sitesPath), where('ownerId', '==', userId));
    const snapshot = await getDocs(q);
    const sites: DeployedSite[] = [];
    snapshot.forEach(docSnap => {
      sites.push({ id: docSnap.id, ...docSnap.data() } as DeployedSite);
    });
    return sites.sort((a, b) => {
      const timeA = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : (new Date(a.updatedAt || 0).getTime());
      const timeB = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : (new Date(b.updatedAt || 0).getTime());
      return timeB - timeA;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, sitesPath);
  }
}

export async function getSiteBySlugOrId(identifier: string): Promise<DeployedSite | null> {
  const docPath = `sites/${identifier}`;
  try {
    const docRef = doc(db, 'sites', identifier);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      return { id: snap.id, ...snap.data() } as DeployedSite;
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }
}

export async function getSiteFiles(site: DeployedSite, ownerId?: string): Promise<ProjectFileItem[]> {
  const filesPath = `sites/${site.id}/files`;
  try {
    const q = ownerId
      ? query(collection(db, filesPath), where('ownerId', '==', ownerId))
      : query(collection(db, filesPath), where('isPublished', '==', true));
    const snapshot = await getDocs(q);

    const rawDocs = snapshot.docs;
    if (rawDocs.length > 0) {
      const token = getDriveAccessToken();
      const items = await Promise.all(
        rawDocs.map(async (docSnap) => {
          const data = docSnap.data();
          const chunkCount = Number(data.chunkCount || 0);
          let content = data.content || '';
          let rawBlob: Blob | undefined;

          const baseItem: ProjectFileItem = {
            id: docSnap.id,
            path: data.path,
            content,
            mimeType: data.mimeType || 'application/octet-stream',
            isBinary: Boolean(data.isBinary),
            sizeBytes: Number(data.sizeBytes || 0),
            storageProvider: data.storageProvider || (data.driveFileId ? 'google-drive' : 'firestore'),
            driveFileId: data.driveFileId,
            driveFolderId: data.driveFolderId,
            driveWebViewLink: data.driveWebViewLink,
            driveWebContentLink: data.driveWebContentLink,
          };

          if (baseItem.driveFileId) {
            // Eagerly fetch text files and <= 5MB binaries; leave large binaries for lazy-loading in UniversalFileViewer
            const shouldEagerFetch = !baseItem.isBinary || baseItem.sizeBytes <= EAGER_BINARY_PREVIEW_BYTES;
            if (shouldEagerFetch) {
              try {
                const fetched = await fetchDriveFileAsContent(baseItem, token);
                content = fetched.content;
                rawBlob = fetched.rawBlob;
              } catch (err) {
                console.warn(`Could not eagerly fetch Drive file "${baseItem.path}":`, err);
              }
            }
          } else if (chunkCount > 0) {
            // Legacy Firestore chunked files fallback
            const chunksPath = `${filesPath}/${docSnap.id}/chunks`;
            const cq = ownerId
              ? query(collection(db, chunksPath), where('ownerId', '==', ownerId))
              : query(collection(db, chunksPath), where('isPublished', '==', true));
            const chunkSnap = await getDocs(cq);
            const parts: { index: number; data: string }[] = [];
            chunkSnap.forEach((cDoc) => {
              const cData = cDoc.data();
              parts.push({ index: Number(cData.index || 0), data: cData.data || '' });
            });
            parts.sort((a, b) => a.index - b.index);
            content = parts.map((p) => p.data).join('');
          }

          return {
            ...baseItem,
            content,
            rawBlob,
          } as ProjectFileItem;
        })
      );

      return items.sort((a, b) => {
        if (a.path === (site.entryFile || 'index.html')) return -1;
        if (b.path === (site.entryFile || 'index.html')) return 1;
        return a.path.localeCompare(b.path);
      });
    }

    const fallbackPath = site.entryFile || 'index.html';
    return [
      {
        id: 'index_html',
        path: fallbackPath,
        content: site.htmlContent || '',
        mimeType: 'text/html',
        isBinary: false,
        sizeBytes: site.fileSizeBytes || new Blob([site.htmlContent || '']).size,
      },
    ];
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, filesPath);
  }
}

function normalizeProjectFiles(rawFiles: ProjectFileItem[]): ProjectFileItem[] {
  const usedIds = new Set<string>();
  const usedPaths = new Set<string>();
  const normalized: ProjectFileItem[] = [];

  for (const file of rawFiles) {
    const cleanPath = normalizeProjectPath(file.path);
    if (!cleanPath || usedPaths.has(cleanPath)) continue;
    usedPaths.add(cleanPath);
    const safeId = file.id && /^[a-zA-Z0-9_-]+$/.test(file.id) && !usedIds.has(file.id)
      ? (usedIds.add(file.id), file.id)
      : makeSafeFileId(cleanPath, usedIds);
    normalized.push({
      ...file,
      id: safeId,
      path: cleanPath,
      mimeType: (file.mimeType || 'application/octet-stream').slice(0, 100),
      sizeBytes: file.sizeBytes ?? (file.rawBlob ? file.rawBlob.size : new Blob([file.content || '']).size),
    });
  }
  return normalized;
}

export async function createSite(params: {
  slug: string;
  title: string;
  files: ProjectFileItem[];
  entryFile?: string;
  description?: string;
  user: User;
  driveAccessToken?: string;
  onProgress?: (percent: number) => void;
}): Promise<DeployedSite> {
  const accessToken = params.driveAccessToken || getDriveAccessToken();
  if (!accessToken) {
    throw new Error('Sila sambungkan akaun Google Drive anda terlebih dahulu sebelum mendeploy fail.');
  }

  const docId = params.slug;
  const docPath = `sites/${docId}`;
  const now = serverTimestamp();

  const normalizedFiles = normalizeProjectFiles(params.files);
  const resolvedEntry = findDefaultEntryPath(normalizedFiles, params.entryFile);
  const entryItem = normalizedFiles.find((f) => f.path === resolvedEntry) || normalizedFiles[0];
  const rawEntryHtml =
    entryItem && !entryItem.isBinary && isHtmlFile(entryItem.path) ? (entryItem.content || '') : '';
  // Store lightweight fallback snippet only if <= 200KB so Firestore stays ultra-lean
  const entryHtmlContent = rawEntryHtml.length <= 200_000 ? rawEntryHtml : '';
  const totalBytes = normalizedFiles.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);

  params.onProgress?.(5);

  let folderId = '';
  const uploadedMeta: Array<{
    file: ProjectFileItem;
    driveFileId: string;
    driveWebViewLink: string;
    driveWebContentLink: string;
    sizeBytes: number;
  }> = [];

  try {
    folderId = await ensureProjectDriveFolder(accessToken, params.slug, params.title);

    for (let i = 0; i < normalizedFiles.length; i++) {
      const file = normalizedFiles[i];
      const uploaded = await uploadOrUpdateDriveFile({
        accessToken,
        folderId,
        file,
        isPublished: true,
      });
      uploadedMeta.push({
        file,
        driveFileId: uploaded.driveFileId,
        driveWebViewLink: uploaded.driveWebViewLink,
        driveWebContentLink: uploaded.driveWebContentLink,
        sizeBytes: uploaded.sizeBytes || file.sizeBytes,
      });
      const pct = 10 + Math.round(((i + 1) / normalizedFiles.length) * 75);
      params.onProgress?.(Math.min(85, pct));
    }
  } catch (driveErr: any) {
    if (driveErr instanceof Error && driveErr.message.includes('Sesi kebenaran Google Drive telah tamat')) {
      setCachedDriveAccessToken(null);
    }
    throw driveErr;
  }

  const verifiedTotalBytes = uploadedMeta.reduce((sum, m) => sum + (m.sizeBytes || 0), 0) || totalBytes;

  const siteData: Record<string, any> = {
    id: docId,
    slug: params.slug,
    title: params.title.trim() || 'Untitled Project',
    htmlContent: entryHtmlContent,
    entryFile: resolvedEntry,
    fileCount: normalizedFiles.length,
    ownerId: params.user.uid,
    ownerEmail: params.user.email || '',
    isPublished: true,
    fileSizeBytes: verifiedTotalBytes,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };

  if (params.description?.trim()) {
    siteData.description = params.description.trim().slice(0, 300);
  }

  try {
    const ops: QueuedBatchOp[] = [
      {
        approxBytes: entryHtmlContent.length + 1024,
        apply: (batch) => batch.set(doc(db, 'sites', docId), siteData),
      },
    ];

    for (const meta of uploadedMeta) {
      const file = meta.file;
      const fileRef = doc(db, 'sites', docId, 'files', file.id);

      ops.push({
        approxBytes: 1024,
        apply: (batch) =>
          batch.set(fileRef, {
            id: file.id,
            siteId: docId,
            path: file.path,
            content: '',
            chunkCount: 0,
            storageProvider: 'google-drive',
            driveFileId: meta.driveFileId.slice(0, 128),
            driveFolderId: folderId.slice(0, 128),
            driveWebViewLink: meta.driveWebViewLink.slice(0, 500),
            driveWebContentLink: meta.driveWebContentLink.slice(0, 500),
            mimeType: file.mimeType,
            isBinary: file.isBinary,
            sizeBytes: meta.sizeBytes,
            ownerId: params.user.uid,
            isPublished: true,
            createdAt: now,
            updatedAt: now,
          }),
      });
    }

    await commitOperationsInBatches(ops, (batchPct) => {
      params.onProgress?.(Math.min(100, 85 + Math.round(batchPct * 0.15)));
    });

    return {
      ...siteData,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as DeployedSite;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function updateSite(params: {
  siteId: string;
  title: string;
  files: ProjectFileItem[];
  entryFile?: string;
  currentVersion: number;
  user: User;
  description?: string;
  isPublished?: boolean;
  driveAccessToken?: string;
  onProgress?: (percent: number) => void;
}): Promise<{ fileCount: number; fileSizeBytes: number; entryFile: string; htmlContent: string }> {
  const accessToken = params.driveAccessToken || getDriveAccessToken();
  if (!accessToken) {
    throw new Error('Sila sambungkan akaun Google Drive anda terlebih dahulu sebelum mengemaskini fail.');
  }

  const docPath = `sites/${params.siteId}`;
  const filesCollectionPath = `sites/${params.siteId}/files`;
  const now = serverTimestamp();

  const normalizedFiles = normalizeProjectFiles(params.files);
  const resolvedEntry = findDefaultEntryPath(normalizedFiles, params.entryFile);
  const entryItem = normalizedFiles.find((f) => f.path === resolvedEntry) || normalizedFiles[0];
  const rawEntryHtml =
    entryItem && !entryItem.isBinary && isHtmlFile(entryItem.path) ? (entryItem.content || '') : '';
  const entryHtmlContent = rawEntryHtml.length <= 200_000 ? rawEntryHtml : '';
  const nextPublished = params.isPublished ?? true;

  let existingSnap;
  try {
    existingSnap = await getDocs(
      query(collection(db, filesCollectionPath), where('ownerId', '==', params.user.uid))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, filesCollectionPath);
  }

  const existingFileMap = new Map<
    string,
    {
      chunkCount: number;
      driveFileId?: string;
      driveFolderId?: string;
      driveWebViewLink?: string;
      driveWebContentLink?: string;
      sizeBytes?: number;
    }
  >();
  let existingFolderId = '';

  existingSnap.forEach((d) => {
    const data = d.data();
    if (data.driveFolderId && !existingFolderId) {
      existingFolderId = data.driveFolderId;
    }
    existingFileMap.set(d.id, {
      chunkCount: Number(data.chunkCount || 0),
      driveFileId: data.driveFileId,
      driveFolderId: data.driveFolderId,
      driveWebViewLink: data.driveWebViewLink,
      driveWebContentLink: data.driveWebContentLink,
      sizeBytes: Number(data.sizeBytes || 0),
    });
  });

  params.onProgress?.(5);

  let folderId = existingFolderId;
  const processedFiles: Array<{
    file: ProjectFileItem;
    driveFileId: string;
    driveWebViewLink: string;
    driveWebContentLink: string;
    sizeBytes: number;
  }> = [];

  try {
    if (!folderId) {
      folderId = await ensureProjectDriveFolder(accessToken, params.siteId, params.title);
    }

    for (let i = 0; i < normalizedFiles.length; i++) {
      const file = normalizedFiles[i];
      const prevInfo = existingFileMap.get(file.id);
      const effectiveDriveId = file.driveFileId || prevInfo?.driveFileId;

      // Skip re-uploading untouched large binary files already stored in Drive
      const isUntouchedLargeDriveBinary =
        Boolean(effectiveDriveId) && file.isBinary && !file.rawBlob && !file.content;

      if (isUntouchedLargeDriveBinary && effectiveDriveId) {
        processedFiles.push({
          file,
          driveFileId: effectiveDriveId,
          driveWebViewLink:
            file.driveWebViewLink ||
            prevInfo?.driveWebViewLink ||
            `https://drive.google.com/file/d/${effectiveDriveId}/view`,
          driveWebContentLink:
            file.driveWebContentLink ||
            prevInfo?.driveWebContentLink ||
            `https://drive.google.com/uc?id=${effectiveDriveId}&export=download`,
          sizeBytes: file.sizeBytes || prevInfo?.sizeBytes || 0,
        });
      } else {
        const uploaded = await uploadOrUpdateDriveFile({
          accessToken,
          folderId,
          file: { ...file, driveFileId: effectiveDriveId },
          isPublished: nextPublished,
        });
        processedFiles.push({
          file,
          driveFileId: uploaded.driveFileId,
          driveWebViewLink: uploaded.driveWebViewLink,
          driveWebContentLink: uploaded.driveWebContentLink,
          sizeBytes: uploaded.sizeBytes || file.sizeBytes,
        });
      }

      const pct = 10 + Math.round(((i + 1) / normalizedFiles.length) * 70);
      params.onProgress?.(Math.min(80, pct));
    }

    // Delete removed files from Google Drive
    const nextIds = new Set(normalizedFiles.map((f) => f.id));
    for (const [oldId, oldInfo] of existingFileMap.entries()) {
      if (!nextIds.has(oldId) && oldInfo.driveFileId) {
        await deleteDriveFile(accessToken, oldInfo.driveFileId);
      }
    }
  } catch (driveErr: any) {
    if (driveErr instanceof Error && driveErr.message.includes('Sesi kebenaran Google Drive telah tamat')) {
      setCachedDriveAccessToken(null);
    }
    throw driveErr;
  }

  const totalBytes = processedFiles.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);

  const updatePayload: Record<string, any> = {
    title: params.title.trim() || 'Untitled Project',
    htmlContent: entryHtmlContent,
    entryFile: resolvedEntry,
    fileCount: normalizedFiles.length,
    fileSizeBytes: totalBytes,
    version: params.currentVersion + 1,
    updatedAt: now,
  };

  if (params.isPublished !== undefined) {
    updatePayload.isPublished = params.isPublished;
  }
  if (params.description !== undefined) {
    updatePayload.description = params.description.trim().slice(0, 300);
  }

  try {
    const nextIds = new Set(normalizedFiles.map((f) => f.id));
    const ops: QueuedBatchOp[] = [
      {
        approxBytes: entryHtmlContent.length + 1024,
        apply: (batch) => batch.update(doc(db, 'sites', params.siteId), updatePayload),
      },
    ];

    for (const meta of processedFiles) {
      const file = meta.file;
      const fileRef = doc(db, filesCollectionPath, file.id);
      const prevInfo = existingFileMap.get(file.id);
      const fileExists = Boolean(prevInfo);

      if (fileExists) {
        ops.push({
          approxBytes: 1024,
          apply: (batch) =>
            batch.update(fileRef, {
              path: file.path,
              content: '',
              chunkCount: 0,
              storageProvider: 'google-drive',
              driveFileId: meta.driveFileId.slice(0, 128),
              driveFolderId: folderId.slice(0, 128),
              driveWebViewLink: meta.driveWebViewLink.slice(0, 500),
              driveWebContentLink: meta.driveWebContentLink.slice(0, 500),
              mimeType: file.mimeType,
              isBinary: file.isBinary,
              sizeBytes: meta.sizeBytes,
              isPublished: nextPublished,
              updatedAt: now,
            }),
        });

        // Clean up any legacy Firestore chunks when migrating an older site to Google Drive
        if (prevInfo && prevInfo.chunkCount > 0) {
          const chunkSnap = await getDocs(
            query(collection(db, `${filesCollectionPath}/${file.id}/chunks`), where('ownerId', '==', params.user.uid))
          );
          chunkSnap.forEach((cDoc) => {
            ops.push({
              approxBytes: 128,
              apply: (batch) => batch.delete(cDoc.ref),
            });
          });
        }
      } else {
        ops.push({
          approxBytes: 1024,
          apply: (batch) =>
            batch.set(fileRef, {
              id: file.id,
              siteId: params.siteId,
              path: file.path,
              content: '',
              chunkCount: 0,
              storageProvider: 'google-drive',
              driveFileId: meta.driveFileId.slice(0, 128),
              driveFolderId: folderId.slice(0, 128),
              driveWebViewLink: meta.driveWebViewLink.slice(0, 500),
              driveWebContentLink: meta.driveWebContentLink.slice(0, 500),
              mimeType: file.mimeType,
              isBinary: file.isBinary,
              sizeBytes: meta.sizeBytes,
              ownerId: params.user.uid,
              isPublished: nextPublished,
              createdAt: now,
              updatedAt: now,
            }),
        });
      }
    }

    // Delete removed files and any of their legacy Firestore chunks
    for (const [oldId, oldInfo] of existingFileMap.entries()) {
      if (!nextIds.has(oldId)) {
        if (oldInfo.chunkCount > 0) {
          const oldChunkSnap = await getDocs(
            query(collection(db, `${filesCollectionPath}/${oldId}/chunks`), where('ownerId', '==', params.user.uid))
          );
          oldChunkSnap.forEach((cDoc) => {
            ops.push({
              approxBytes: 128,
              apply: (batch) => batch.delete(cDoc.ref),
            });
          });
        }
        ops.push({
          approxBytes: 128,
          apply: (batch) => batch.delete(doc(db, filesCollectionPath, oldId)),
        });
      }
    }

    await commitOperationsInBatches(ops, (batchPct) => {
      params.onProgress?.(Math.min(100, 80 + Math.round(batchPct * 0.2)));
    });

    return {
      fileCount: normalizedFiles.length,
      fileSizeBytes: totalBytes,
      entryFile: resolvedEntry,
      htmlContent: entryHtmlContent,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function siteUsesGoogleDrive(siteId: string, ownerId: string): Promise<boolean> {
  const filesCollectionPath = `sites/${siteId}/files`;
  const snap = await getDocs(
    query(collection(db, filesCollectionPath), where('ownerId', '==', ownerId))
  );
  return snap.docs.some((d) => {
    const data = d.data();
    return Boolean(data.driveFileId || data.driveFolderId || data.storageProvider === 'google-drive');
  });
}

export async function deleteSite(
  siteId: string,
  ownerId: string,
  driveAccessToken?: string | null
): Promise<void> {
  const docPath = `sites/${siteId}`;
  const filesCollectionPath = `sites/${siteId}/files`;
  try {
    const existingSnap = await getDocs(
      query(collection(db, filesCollectionPath), where('ownerId', '==', ownerId))
    );

    const token = driveAccessToken ?? getDriveAccessToken();
    if (token) {
      const folderIds = new Set<string>();
      const orphanFileIds = new Set<string>();

      existingSnap.forEach((fileDoc) => {
        const data = fileDoc.data();
        if (data.driveFolderId) {
          folderIds.add(data.driveFolderId);
        } else if (data.driveFileId) {
          orphanFileIds.add(data.driveFileId);
        }
      });

      for (const folderId of folderIds) {
        await deleteDriveFolder(token, folderId);
      }
      for (const fileId of orphanFileIds) {
        await deleteDriveFile(token, fileId);
      }
    }

    const ops: QueuedBatchOp[] = [];

    // Delete all legacy chunks first (while parent site still exists for rule verification)
    for (const fileDoc of existingSnap.docs) {
      const chunkCount = Number(fileDoc.data().chunkCount || 0);
      if (chunkCount > 0) {
        const chunkSnap = await getDocs(
          query(collection(db, `${filesCollectionPath}/${fileDoc.id}/chunks`), where('ownerId', '==', ownerId))
        );
        chunkSnap.forEach((cDoc) => {
          ops.push({
            approxBytes: 128,
            apply: (batch) => batch.delete(cDoc.ref),
          });
        });
      }
    }

    // Delete file metadata docs next
    existingSnap.forEach((fileDoc) => {
      ops.push({
        approxBytes: 128,
        apply: (batch) => batch.delete(fileDoc.ref),
      });
    });

    // Delete parent site doc last
    ops.push({
      approxBytes: 128,
      apply: (batch) => batch.delete(doc(db, 'sites', siteId)),
    });

    await commitOperationsInBatches(ops);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
