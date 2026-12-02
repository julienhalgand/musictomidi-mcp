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

/** Checks the audio file before any network call: absolute path, found, a file, not empty, readable. */
export async function checkInputFile(filePath: string): Promise<void> {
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
  try {
    const handle = await open(filePath, 'r');
    await handle.close();
  } catch (error) {
    throw notReadable(filePath, error);
  }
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
