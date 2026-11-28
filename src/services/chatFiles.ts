import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { FileAttachment } from '../types';
import { extractFileContent, formatFileSize, getExtension } from './fileParser';

/** Max document/file attachments per message — bounds prompt prefill & storage. */
export const MAX_FILES_PER_MESSAGE = 3;
/** Guard against reading massive binary blobs (videos/ISOs) into JS memory. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const CHAT_FILES_DIR = 'localllm-chat-files';

export interface PickedChatFile {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string;
  /** Web File object when running on web. */
  webFile?: globalThis.File;
  /** Base64 payload when provided on web. */
  base64?: string;
}

const RASTER_IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'gif', 'bmp',
]);

export function isRasterImageAsset(asset: Pick<PickedChatFile, 'name' | 'mimeType'>): boolean {
  const mime = (asset.mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
    return true;
  }
  const ext = getExtension(asset.name);
  return RASTER_IMAGE_EXTENSIONS.has(ext);
}

function makeId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function safeStorageFilename(id: string, originalName: string): string {
  const ext = getExtension(originalName);
  const safeExt = ext && /^[a-z0-9]{1,12}$/.test(ext) ? `.${ext}` : '';
  return `${id}${safeExt}`;
}

function ensureFilesDir(): Directory {
  const dir = new Directory(Paths.document, CHAT_FILES_DIR);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.split(',').pop() ?? '' : b64;
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(0);
}

async function persistAndReadBytes(
  picked: PickedChatFile,
  id: string,
): Promise<{ uri: string; bytes: Uint8Array | null; size?: number; errorNote?: string }> {
  if (Platform.OS === 'web') {
    if (picked.size && picked.size > MAX_FILE_BYTES) {
      return {
        uri: picked.uri,
        bytes: null,
        size: picked.size,
        errorNote: `File is ${formatFileSize(picked.size)} (max ${formatFileSize(MAX_FILE_BYTES)})`,
      };
    }
    if (picked.webFile) {
      const buf = await picked.webFile.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.length > MAX_FILE_BYTES) {
        return {
          uri: picked.uri,
          bytes: null,
          size: bytes.length,
          errorNote: `File is ${formatFileSize(bytes.length)} (max ${formatFileSize(MAX_FILE_BYTES)})`,
        };
      }
      return { uri: picked.uri, bytes, size: picked.size ?? bytes.length };
    }
    if (picked.base64) {
      const bytes = decodeBase64ToBytes(picked.base64);
      return { uri: picked.uri, bytes, size: picked.size ?? bytes.length };
    }
    const resp = await fetch(picked.uri);
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    return { uri: picked.uri, bytes, size: picked.size ?? bytes.length };
  }

  let targetFile = new File(picked.uri);
  let persistedUri = picked.uri;

  // Copy from picker cache into app document directory so the attachment
  // survives cache eviction and app restarts.
  try {
    const dir = ensureFilesDir();
    const dest = new File(dir, safeStorageFilename(id, picked.name));
    await targetFile.copy(dest);
    targetFile = dest;
    persistedUri = dest.uri;
  } catch {
    // Fall back to reading the original picker URI if copy fails.
  }

  const measuredSize = picked.size ?? (targetFile.exists ? targetFile.size : undefined);
  if (measuredSize && measuredSize > MAX_FILE_BYTES) {
    return {
      uri: persistedUri,
      bytes: null,
      size: measuredSize,
      errorNote: `File is ${formatFileSize(measuredSize)} (max ${formatFileSize(MAX_FILE_BYTES)})`,
    };
  }

  const bytes = await targetFile.bytes();
  if (bytes.length > MAX_FILE_BYTES) {
    return {
      uri: persistedUri,
      bytes: null,
      size: bytes.length,
      errorNote: `File is ${formatFileSize(bytes.length)} (max ${formatFileSize(MAX_FILE_BYTES)})`,
    };
  }

  return { uri: persistedUri, bytes, size: measuredSize ?? bytes.length };
}

/** Open the system document picker allowing PDF, TXT, and any other file type. */
export async function pickChatFiles(): Promise<PickedChatFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: true,
    multiple: true,
  });
  if (result.canceled || !result.assets?.length) return [];

  return result.assets.slice(0, MAX_FILES_PER_MESSAGE).map((a) => ({
    uri: a.uri,
    name: a.name || 'file',
    size: a.size,
    mimeType: a.mimeType,
    webFile: a.file,
    base64: a.base64,
  }));
}

/** Persist picked files and extract text offline on-device. */
export async function prepareFileAttachments(
  picked: PickedChatFile[],
): Promise<FileAttachment[]> {
  const out: FileAttachment[] = [];

  for (const item of picked) {
    const id = makeId();
    const ext = getExtension(item.name);

    try {
      const { uri, bytes, size, errorNote } = await persistAndReadBytes(item, id);
      if (!bytes) {
        out.push({
          id,
          name: item.name,
          uri,
          mimeType: item.mimeType,
          size,
          fileType: ext || 'file',
          extractState: 'error',
          extractNote: errorNote ?? 'Could not read file',
        });
        continue;
      }

      const parsed = extractFileContent(bytes, item.name, item.mimeType);
      out.push({
        id,
        name: item.name,
        uri,
        mimeType: item.mimeType,
        size,
        fileType: parsed.fileType,
        extractedText: parsed.extractedText || undefined,
        extractedChars: parsed.extractedChars,
        extractState: parsed.extractState,
        extractNote: parsed.extractNote,
      });
    } catch (e) {
      out.push({
        id,
        name: item.name,
        uri: item.uri,
        mimeType: item.mimeType,
        size: item.size,
        fileType: ext || 'file',
        extractState: 'error',
        extractNote: e instanceof Error ? e.message : 'Failed to read file',
      });
    }
  }

  return out;
}
