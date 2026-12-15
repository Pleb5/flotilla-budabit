import { sha256 } from '@noble/hashes/sha2.js';
import { HEX_KEY } from './context.js';

export const MAX_BINARY_BYTES = 512 * 1024 * 1024;
export function safeAssetUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Incremental hashing keeps memory bounded. Never executes or uploads the file. */
export async function hashBlob(file: Blob): Promise<{ sha256: string; size: number }> {
  if (file.size > MAX_BINARY_BYTES) throw new Error('File exceeds the 512 MiB hashing limit');
  const hash = sha256.create();
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    hash.update(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
  }
  return { sha256: hex(hash.digest()), size: file.size };
}

/**
 * SHA-256 of the bytes served at an HTTPS URL, streamed and bounded. This is
 * the only download the widget performs itself; the forge must allow
 * cross-origin reads, which GitHub release assets do.
 */
export async function hashRemote(
  url: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {}
): Promise<{ sha256: string; size: number }> {
  const safe = safeAssetUrl(url);
  if (!safe) throw new Error('Asset URL must be HTTPS');
  const response = await (options.fetch ?? globalThis.fetch)(safe, {
    method: 'GET',
    credentials: 'omit',
    signal: options.signal,
  });
  if (!response.ok) throw new Error(`Download answered ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_BINARY_BYTES) throw new Error('Download exceeds the 512 MiB hashing limit');
  const hash = sha256.create();
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_BINARY_BYTES) throw new Error('Download exceeds the 512 MiB hashing limit');
    hash.update(bytes);
    return { sha256: hex(hash.digest()), size: bytes.length };
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BINARY_BYTES) {
      await reader.cancel();
      throw new Error('Download exceeds the 512 MiB hashing limit');
    }
    hash.update(value);
  }
  return { sha256: hex(hash.digest()), size };
}

export async function verifyBinary(
  file: Blob,
  expectedHash: string,
  expectedSize?: number
): Promise<void> {
  if (!HEX_KEY.test(expectedHash)) throw new Error('Invalid SHA-256');
  if (file.size > MAX_BINARY_BYTES) throw new Error('File exceeds the 512 MiB verification limit');
  if (expectedSize !== undefined && file.size !== expectedSize)
    throw new Error('File size does not match signed metadata');
  const { sha256: actual } = await hashBlob(file);
  if (actual !== expectedHash) throw new Error('SHA-256 mismatch: do not use this file');
}

/**
 * Strip path segments, control characters, and leading dots so a browser
 * `download` attribute always saves a safe basename.
 */
export function sanitizeDownloadFilename(name: string | undefined, fallback = 'download'): string {
  const base = (name ?? '')
    .split(/[/\\]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  const cleaned = base?.replace(/^\.+/, '').trim();
  return cleaned && cleaned.length > 0 ? cleaned.slice(0, 180) : fallback;
}

export class AssetVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssetVerificationError';
  }
}

export interface DownloadAssetOptions {
  url: string;
  filename: string;
  expectedHash?: string;
  expectedSize?: number;
  mimeType?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * Fetch an HTTPS release asset cross-origin (such as Blossom, which serves
 * content-addressed hash paths without `Content-Disposition`), verify its
 * SHA-256 and size while streaming, and save it under `filename` via a
 * temporary object URL. Throws `AssetVerificationError` on hash/size mismatch
 * so callers never fall back to saving tampered bytes.
 */
export async function downloadVerifiedAsset(options: DownloadAssetOptions): Promise<{
  filename: string;
  sha256: string;
  size: number;
}> {
  const safe = safeAssetUrl(options.url);
  if (!safe) throw new Error('Asset URL must be HTTPS');
  if (options.expectedHash && !HEX_KEY.test(options.expectedHash)) {
    throw new AssetVerificationError('Invalid signed SHA-256 metadata');
  }
  const response = await (options.fetch ?? globalThis.fetch)(safe, {
    method: 'GET',
    credentials: 'omit',
    signal: options.signal,
  });
  if (!response.ok) throw new Error(`Download answered ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BINARY_BYTES) {
    throw new Error('Download exceeds the 512 MiB limit');
  }
  if (
    options.expectedSize !== undefined &&
    Number.isFinite(declared) &&
    declared > 0 &&
    declared !== options.expectedSize
  ) {
    throw new AssetVerificationError('Download size does not match signed metadata');
  }

  const hash = sha256.create();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > MAX_BINARY_BYTES) throw new Error('Download exceeds the 512 MiB limit');
    const bytes = new Uint8Array(buf);
    hash.update(bytes);
    chunks.push(bytes);
    size = bytes.byteLength;
  } else {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BINARY_BYTES) {
        await reader.cancel();
        throw new Error('Download exceeds the 512 MiB limit');
      }
      hash.update(value);
      const copy = new Uint8Array(new ArrayBuffer(value.byteLength));
      copy.set(value);
      chunks.push(copy);
    }
  }

  if (options.expectedSize !== undefined && size !== options.expectedSize) {
    throw new AssetVerificationError('File size does not match signed metadata');
  }
  const actualHash = hex(hash.digest());
  if (options.expectedHash && actualHash !== options.expectedHash) {
    throw new AssetVerificationError('SHA-256 mismatch: do not use this file');
  }

  const filename = sanitizeDownloadFilename(options.filename);
  const blob = new Blob(chunks, {
    type: options.mimeType || 'application/octet-stream',
  });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
  return { filename, sha256: actualHash, size };
}
