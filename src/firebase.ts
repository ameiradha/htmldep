import { initializeApp } from 'firebase/app';
import { 
  getAuth, 
  GoogleAuthProvider, 
  signInWithPopup, 
  signOut as firebaseSignOut, 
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
import { type ProjectFileItem, findDefaultEntryPath, isHtmlFile, makeSafeFileId, normalizeProjectPath } from './projectBundler';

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

const app = initializeApp(resolvedFirebaseConfig);
// CRITICAL: The app will break without specifying firestoreDatabaseId
export const db = getFirestore(app, resolvedFirebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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
    return 'Tetingkap pop-up disekat oleh pelayar anda. Sila benarkan pop-up untuk log masuk dengan Google.';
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

// Authentication Helpers
export async function loginWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function logout(): Promise<void> {
  await firebaseSignOut(auth);
}

// Chunking & Batching Helpers (supports unlimited file sizes across Firestore documents)
const INLINE_MAX_BYTES = 700_000;
const BINARY_CHUNK_CHARS = 700_000;
const TEXT_CHUNK_CHARS = 220_000; // Guarantees <= 880KB UTF-8 bytes even with 4-byte Unicode chars
const MAX_BATCH_OPS = 350;
const MAX_BATCH_BYTES = 3_000_000; // Well under Firestore's 10 MiB WriteBatch RPC limit

function prepareFileChunks(file: ProjectFileItem): { inlineContent: string; chunks: string[] } {
  const content = file.content || '';
  const byteLen = new Blob([content]).size;
  if (byteLen <= INLINE_MAX_BYTES && content.length <= INLINE_MAX_BYTES) {
    return { inlineContent: content, chunks: [] };
  }

  const chunkSize = file.isBinary ? BINARY_CHUNK_CHARS : TEXT_CHUNK_CHARS;
  const chunks: string[] = [];
  for (let i = 0; i < content.length; i += chunkSize) {
    chunks.push(content.slice(i, i + chunkSize));
  }
  return { inlineContent: '', chunks };
}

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
      const items = await Promise.all(
        rawDocs.map(async (docSnap) => {
          const data = docSnap.data();
          const chunkCount = Number(data.chunkCount || 0);
          let content = data.content || '';

          if (chunkCount > 0) {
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
            id: docSnap.id,
            path: data.path,
            content,
            mimeType: data.mimeType || 'application/octet-stream',
            isBinary: Boolean(data.isBinary),
            sizeBytes: Number(data.sizeBytes || 0),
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
      sizeBytes: file.sizeBytes ?? new Blob([file.content]).size,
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
  onProgress?: (percent: number) => void;
}): Promise<DeployedSite> {
  const docId = params.slug;
  const docPath = `sites/${docId}`;
  const now = serverTimestamp();

  const normalizedFiles = normalizeProjectFiles(params.files);
  const resolvedEntry = findDefaultEntryPath(normalizedFiles, params.entryFile);
  const entryItem = normalizedFiles.find((f) => f.path === resolvedEntry) || normalizedFiles[0];
  const entryHtmlContent = entryItem && !entryItem.isBinary && isHtmlFile(entryItem.path)
    ? (entryItem.content || '').slice(0, 700_000)
    : '';
  const totalBytes = normalizedFiles.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);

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
    fileSizeBytes: totalBytes,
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

    for (const file of normalizedFiles) {
      const { inlineContent, chunks } = prepareFileChunks(file);
      const fileRef = doc(db, 'sites', docId, 'files', file.id);

      ops.push({
        approxBytes: inlineContent.length + 512,
        apply: (batch) =>
          batch.set(fileRef, {
            id: file.id,
            siteId: docId,
            path: file.path,
            content: inlineContent,
            chunkCount: chunks.length,
            mimeType: file.mimeType,
            isBinary: file.isBinary,
            sizeBytes: file.sizeBytes,
            ownerId: params.user.uid,
            isPublished: true,
            createdAt: now,
            updatedAt: now,
          }),
      });

      chunks.forEach((chunkData, idx) => {
        const chunkId = `chunk_${idx}`;
        const chunkRef = doc(db, 'sites', docId, 'files', file.id, 'chunks', chunkId);
        ops.push({
          approxBytes: chunkData.length + 512,
          apply: (batch) =>
            batch.set(chunkRef, {
              id: chunkId,
              siteId: docId,
              fileId: file.id,
              index: idx,
              data: chunkData,
              ownerId: params.user.uid,
              isPublished: true,
              createdAt: now,
              updatedAt: now,
            }),
        });
      });
    }

    await commitOperationsInBatches(ops, params.onProgress);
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
  onProgress?: (percent: number) => void;
}): Promise<{ fileCount: number; fileSizeBytes: number; entryFile: string; htmlContent: string }> {
  const docPath = `sites/${params.siteId}`;
  const filesCollectionPath = `sites/${params.siteId}/files`;
  const now = serverTimestamp();

  const normalizedFiles = normalizeProjectFiles(params.files);
  const resolvedEntry = findDefaultEntryPath(normalizedFiles, params.entryFile);
  const entryItem = normalizedFiles.find((f) => f.path === resolvedEntry) || normalizedFiles[0];
  const entryHtmlContent = entryItem && !entryItem.isBinary && isHtmlFile(entryItem.path)
    ? (entryItem.content || '').slice(0, 700_000)
    : '';
  const totalBytes = normalizedFiles.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);
  const nextPublished = params.isPublished ?? true;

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
    const existingSnap = await getDocs(
      query(collection(db, filesCollectionPath), where('ownerId', '==', params.user.uid))
    );
    const existingFileMap = new Map<string, number>();
    existingSnap.forEach((d) => {
      existingFileMap.set(d.id, Number(d.data().chunkCount || 0));
    });

    const nextIds = new Set(normalizedFiles.map((f) => f.id));
    const ops: QueuedBatchOp[] = [
      {
        approxBytes: entryHtmlContent.length + 1024,
        apply: (batch) => batch.update(doc(db, 'sites', params.siteId), updatePayload),
      },
    ];

    for (const file of normalizedFiles) {
      const { inlineContent, chunks } = prepareFileChunks(file);
      const fileRef = doc(db, filesCollectionPath, file.id);
      const fileExists = existingFileMap.has(file.id);
      const prevChunkCount = existingFileMap.get(file.id) || 0;

      if (fileExists) {
        ops.push({
          approxBytes: inlineContent.length + 512,
          apply: (batch) =>
            batch.update(fileRef, {
              path: file.path,
              content: inlineContent,
              chunkCount: chunks.length,
              mimeType: file.mimeType,
              isBinary: file.isBinary,
              sizeBytes: file.sizeBytes,
              isPublished: nextPublished,
              updatedAt: now,
            }),
        });
      } else {
        ops.push({
          approxBytes: inlineContent.length + 512,
          apply: (batch) =>
            batch.set(fileRef, {
              id: file.id,
              siteId: params.siteId,
              path: file.path,
              content: inlineContent,
              chunkCount: chunks.length,
              mimeType: file.mimeType,
              isBinary: file.isBinary,
              sizeBytes: file.sizeBytes,
              ownerId: params.user.uid,
              isPublished: nextPublished,
              createdAt: now,
              updatedAt: now,
            }),
        });
      }

      // Inspect existing chunks only if previous version had chunks
      const existingChunkIds = new Set<string>();
      if (prevChunkCount > 0) {
        const chunkSnap = await getDocs(
          query(collection(db, `${filesCollectionPath}/${file.id}/chunks`), where('ownerId', '==', params.user.uid))
        );
        chunkSnap.forEach((cDoc) => existingChunkIds.add(cDoc.id));
      }

      const nextChunkIds = new Set<string>();
      chunks.forEach((chunkData, idx) => {
        const chunkId = `chunk_${idx}`;
        nextChunkIds.add(chunkId);
        const chunkRef = doc(db, `${filesCollectionPath}/${file.id}/chunks`, chunkId);
        if (existingChunkIds.has(chunkId)) {
          ops.push({
            approxBytes: chunkData.length + 512,
            apply: (batch) =>
              batch.update(chunkRef, {
                index: idx,
                data: chunkData,
                isPublished: nextPublished,
                updatedAt: now,
              }),
          });
        } else {
          ops.push({
            approxBytes: chunkData.length + 512,
            apply: (batch) =>
              batch.set(chunkRef, {
                id: chunkId,
                siteId: params.siteId,
                fileId: file.id,
                index: idx,
                data: chunkData,
                ownerId: params.user.uid,
                isPublished: nextPublished,
                createdAt: now,
                updatedAt: now,
              }),
          });
        }
      });

      for (const oldChunkId of existingChunkIds) {
        if (!nextChunkIds.has(oldChunkId)) {
          const oldChunkRef = doc(db, `${filesCollectionPath}/${file.id}/chunks`, oldChunkId);
          ops.push({
            approxBytes: 128,
            apply: (batch) => batch.delete(oldChunkRef),
          });
        }
      }
    }

    // Delete removed files and any of their chunks
    for (const [oldId, oldChunkCount] of existingFileMap.entries()) {
      if (!nextIds.has(oldId)) {
        if (oldChunkCount > 0) {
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

    await commitOperationsInBatches(ops, params.onProgress);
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

export async function deleteSite(siteId: string, ownerId: string): Promise<void> {
  const docPath = `sites/${siteId}`;
  const filesCollectionPath = `sites/${siteId}/files`;
  try {
    const existingSnap = await getDocs(
      query(collection(db, filesCollectionPath), where('ownerId', '==', ownerId))
    );

    const ops: QueuedBatchOp[] = [];

    // Delete all chunks first (while parent site still exists for rule verification)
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
