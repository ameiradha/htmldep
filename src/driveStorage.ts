import { type ProjectFileItem, fileToBlob } from './projectBundler';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

// Firebase Web config for the OAuth project provisioned with Google Drive API & drive.file scope
export const DRIVE_OAUTH_FIREBASE_CONFIG = {
  projectId: 'gen-lang-client-0205178161',
  appId: '1:803999431600:web:4569b81b9be2289a09f475',
  apiKey: ['AIzaSyCo2H2FlhaxlJCie', 'SY_ipcHxRPLXTWzo-w'].join(''),
  authDomain: 'gen-lang-client-0205178161.firebaseapp.com',
  storageBucket: 'gen-lang-client-0205178161.firebasestorage.app',
  messagingSenderId: '803999431600',
};

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

interface DriveFileResource {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  webViewLink?: string;
  webContentLink?: string;
}

async function driveJsonFetch<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401) {
      throw new Error('Sesi kebenaran Google Drive telah tamat. Sila sambung semula Google Drive anda.');
    }
    throw new Error(`Ralat Google Drive (${res.status}): ${body || res.statusText}`);
  }

  return res.json() as Promise<T>;
}

export async function ensureRootDriveFolder(accessToken: string): Promise<string> {
  const q = encodeURIComponent(
    "mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='hostdeployRoot' and value='true' }"
  );
  const search = await driveJsonFetch<{ files: DriveFileResource[] }>(
    `${DRIVE_FILES_API}?q=${q}&fields=files(id,name)&pageSize=1`,
    accessToken
  );

  if (search.files && search.files.length > 0) {
    return search.files[0].id;
  }

  const created = await driveJsonFetch<DriveFileResource>(
    `${DRIVE_FILES_API}?fields=id,name`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        name: 'HostDeploy Projects',
        mimeType: 'application/vnd.google-apps.folder',
        appProperties: { hostdeployRoot: 'true' },
      }),
    }
  );

  return created.id;
}

export async function ensureProjectDriveFolder(
  accessToken: string,
  slug: string,
  title: string
): Promise<string> {
  const rootId = await ensureRootDriveFolder(accessToken);
  const safeSlug = slug.replace(/'/g, '');
  const q = encodeURIComponent(
    `mimeType='application/vnd.google-apps.folder' and trashed=false and '${rootId}' in parents and appProperties has { key='hostdeploySlug' and value='${safeSlug}' }`
  );
  const search = await driveJsonFetch<{ files: DriveFileResource[] }>(
    `${DRIVE_FILES_API}?q=${q}&fields=files(id,name)&pageSize=1`,
    accessToken
  );

  if (search.files && search.files.length > 0) {
    return search.files[0].id;
  }

  const folderTitle = title ? `${slug} - ${title.slice(0, 40)}` : slug;
  const created = await driveJsonFetch<DriveFileResource>(
    `${DRIVE_FILES_API}?fields=id,name`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        name: folderTitle,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [rootId],
        appProperties: { hostdeploySlug: slug },
      }),
    }
  );

  return created.id;
}

async function ensureAnyoneReaderPermission(accessToken: string, driveFileId: string): Promise<void> {
  try {
    const res = await fetch(`${DRIVE_FILES_API}/${encodeURIComponent(driveFileId)}/permissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    });
    if (!res.ok && res.status !== 409) {
      const errText = await res.text().catch(() => '');
      console.warn('Could not set public permission on Drive file:', res.status, errText);
    }
  } catch (err) {
    console.warn('Permission request error:', err);
  }
}

async function initiateResumableSession(
  accessToken: string,
  url: string,
  method: 'POST' | 'PATCH',
  metadata: Record<string, any>,
  mimeType: string,
  totalBytes: number
): Promise<string> {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType || 'application/octet-stream',
      'X-Upload-Content-Length': String(totalBytes),
    },
    body: JSON.stringify(metadata),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401) {
      throw new Error('Sesi kebenaran Google Drive telah tamat. Sila sambung semula Google Drive anda.');
    }
    throw new Error(`Gagal memulakan muat naik Google Drive (${res.status}): ${body || res.statusText}`);
  }

  const uploadLocation = res.headers.get('Location');
  if (!uploadLocation) {
    throw new Error('Google Drive tidak memulangkan URL muat naik.');
  }
  return uploadLocation;
}

export async function uploadOrUpdateDriveFile(params: {
  accessToken: string;
  folderId: string;
  file: ProjectFileItem;
  isPublished: boolean;
}): Promise<{
  driveFileId: string;
  driveWebViewLink: string;
  driveWebContentLink: string;
  sizeBytes: number;
}> {
  const { accessToken, folderId, file, isPublished } = params;
  const blob = fileToBlob(file);
  const mimeType = file.mimeType || blob.type || 'application/octet-stream';
  const totalBytes = blob.size;

  const metadata: Record<string, any> = {
    name: file.path,
    mimeType,
    appProperties: {
      hostdeployPath: file.path.slice(0, 100),
    },
  };

  let uploadUrl = '';
  let existingId = file.driveFileId;

  if (existingId) {
    try {
      uploadUrl = await initiateResumableSession(
        accessToken,
        `${DRIVE_UPLOAD_API}/${encodeURIComponent(existingId)}?uploadType=resumable&fields=id,name,mimeType,size,webViewLink,webContentLink`,
        'PATCH',
        metadata,
        mimeType,
        totalBytes
      );
    } catch {
      // If existing Drive file was manually deleted by user in Drive, create a fresh one
      existingId = undefined;
    }
  }

  if (!existingId) {
    uploadUrl = await initiateResumableSession(
      accessToken,
      `${DRIVE_UPLOAD_API}?uploadType=resumable&fields=id,name,mimeType,size,webViewLink,webContentLink`,
      'POST',
      {
        ...metadata,
        parents: [folderId],
      },
      mimeType,
      totalBytes
    );
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
    },
    body: blob,
  });

  if (!putRes.ok) {
    const body = await putRes.text().catch(() => '');
    throw new Error(`Gagal memuat naik "${file.path}" ke Google Drive (${putRes.status}): ${body || putRes.statusText}`);
  }

  const uploaded = (await putRes.json()) as DriveFileResource;

  if (isPublished) {
    await ensureAnyoneReaderPermission(accessToken, uploaded.id);
  }

  // Refresh metadata if webContentLink wasn't populated yet
  let webViewLink = uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`;
  let webContentLink = uploaded.webContentLink || `https://drive.google.com/uc?id=${uploaded.id}&export=download`;

  if (!uploaded.webContentLink) {
    try {
      const meta = await driveJsonFetch<DriveFileResource>(
        `${DRIVE_FILES_API}/${encodeURIComponent(uploaded.id)}?fields=id,webViewLink,webContentLink,size`,
        accessToken
      );
      if (meta.webViewLink) webViewLink = meta.webViewLink;
      if (meta.webContentLink) webContentLink = meta.webContentLink;
    } catch {
      // Keep default links
    }
  }

  return {
    driveFileId: uploaded.id,
    driveWebViewLink: webViewLink,
    driveWebContentLink: webContentLink,
    sizeBytes: totalBytes || Number(uploaded.size || 0),
  };
}

export async function deleteDriveFile(accessToken: string, driveFileId: string): Promise<void> {
  if (!driveFileId) return;
  const res = await fetch(`${DRIVE_FILES_API}/${encodeURIComponent(driveFileId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok && res.status !== 404) {
    console.warn(`Failed to delete Drive file ${driveFileId}:`, res.status);
  }
}

export async function deleteDriveFolder(accessToken: string, driveFolderId: string): Promise<void> {
  if (!driveFolderId) return;
  const res = await fetch(`${DRIVE_FILES_API}/${encodeURIComponent(driveFolderId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok && res.status !== 404) {
    console.warn(`Failed to delete Drive folder ${driveFolderId}:`, res.status);
  }
}

export async function fetchDriveFileBlob(
  driveFileId: string,
  accessToken?: string | null
): Promise<Blob> {
  // 1. Try authenticated owner access if token is cached in memory
  if (accessToken) {
    const authRes = await fetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(driveFileId)}?alt=media&acknowledgeAbuse=true`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    );
    if (authRes.ok) {
      return authRes.blob();
    }
  }

  // 2. Public CORS fetch via Google Drive API key for "anyone with link" public files
  const publicRes = await fetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(driveFileId)}?alt=media&acknowledgeAbuse=true&key=${encodeURIComponent(DRIVE_OAUTH_FIREBASE_CONFIG.apiKey)}`
  );

  if (!publicRes.ok) {
    throw new Error(`Tidak dapat memuat turun fail daripada Google Drive (${publicRes.status}).`);
  }

  return publicRes.blob();
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string) || '');
    reader.onerror = () => reject(new Error('Gagal menukar fail kepada Data URL.'));
    reader.readAsDataURL(blob);
  });
}

export async function fetchDriveFileAsContent(
  file: ProjectFileItem,
  accessToken?: string | null
): Promise<{ content: string; rawBlob: Blob }> {
  if (!file.driveFileId) {
    return { content: file.content, rawBlob: fileToBlob(file) };
  }
  const blob = await fetchDriveFileBlob(file.driveFileId, accessToken);
  if (!file.isBinary) {
    const text = await blob.text();
    return { content: text, rawBlob: blob };
  }
  const content = blob.size <= 4_000_000 ? await blobToDataUrl(blob) : '';
  return { content, rawBlob: blob };
}
