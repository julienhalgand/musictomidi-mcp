import * as fs from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { ToolError } from './errors.js';

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

function notReadable(filePath: string, error: unknown): ToolError {
  return new ToolError({ message: `File not readable: ${filePath} (${errorCode(error) ?? String(error)})` });
}

/** Size and date of last change of a file: the same two values mean the same unchanged file. */
export interface InputFile {
  size: number;
  mtimeMs: number;
}

/** Largest file sent: 4 GB, the limit of the API for a file sent in a request (413 file_too_large). */
export const MAX_FILE_BYTES = 4 * 1024 ** 3;

/** Checks the file before any network call: absolute path, found, a file, not empty, not too large, readable. */
export async function checkInputFile(filePath: string, maxBytes = MAX_FILE_BYTES): Promise<InputFile> {
  if (!isAbsolute(filePath)) {
    throw new ToolError({ message: `file_path must be an absolute path: ${filePath}` });
  }
  let info: fs.Stats;
  try {
    info = await stat(filePath);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ToolError({ message: `File not found: ${filePath}` });
    throw notReadable(filePath, error);
  }
  if (!info.isFile()) throw new ToolError({ message: `Not a file: ${filePath}` });
  if (info.size === 0) throw new ToolError({ message: `File is empty: ${filePath}` });
  if (info.size > maxBytes) throw new ToolError({ message: `File is larger than 4 GB: ${filePath}` });
  try {
    const handle = await open(filePath, 'r');
    await handle.close();
  } catch (error) {
    throw notReadable(filePath, error);
  }
  return { size: info.size, mtimeMs: info.mtimeMs };
}

/** Body of the upload: read from disk as it is sent (Node 19.8+), or read whole on Node 18. */
export async function fileBody(filePath: string): Promise<Blob | Uint8Array> {
  const openAsBlob = (fs as { openAsBlob?: (path: string) => Promise<Blob> }).openAsBlob;
  try {
    return openAsBlob ? await openAsBlob(filePath) : await readFile(filePath);
  } catch (error) {
    throw notReadable(filePath, error);
  }
}
