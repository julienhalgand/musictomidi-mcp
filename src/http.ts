import { ToolError, apiErrorInfo, isObject, truncateBody } from './errors.js';

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type Json = Record<string, unknown>;

export interface ApiResponse {
  httpStatus: number;
  data: Json;
  text: string;
  /** Method and path, for error messages. */
  label: string;
}

export interface ApiOptions {
  apiUrl: string;
  apiKey: string;
  fetch: FetchFn;
  signal?: AbortSignal;
}

export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  const detail = isObject(cause) || cause instanceof Error
    ? ((cause as { code?: unknown }).code ?? (cause as { message?: unknown }).message)
    : undefined;
  return detail ? `${error.message} (${String(detail)})` : error.message;
}

export function unexpectedResponse(label: string, httpStatus: number, text: string): ToolError {
  return new ToolError({ message: `Unexpected HTTP response to ${label}.`, httpStatus, body: truncateBody(text) });
}

/** Sends a request without following redirects, and reads its body as text. */
async function send(
  fetchFn: FetchFn,
  url: URL,
  init: RequestInit,
  label: string,
  signal: AbortSignal | undefined,
): Promise<{ response: Response; text: string }> {
  try {
    const response = await fetchFn(url, { ...init, redirect: 'manual', signal });
    const text = await response.text();
    return { response, text };
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ToolError({ message: `Network error on ${label}: ${describeError(error)}` });
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** An upload or download URL returned by the API. */
export function returnedUrl(raw: string, what: string): URL {
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new ToolError({ message: `The API returned an invalid ${what} URL.` });
  }
  return url;
}

export class Api {
  constructor(private readonly options: ApiOptions) {}

  private url(path: string, query: Record<string, number | undefined> = {}): URL {
    let url: URL | undefined;
    try {
      url = new URL(this.options.apiUrl + path);
    } catch {
      url = undefined;
    }
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
      throw new ToolError({ message: `MUSICTOMIDI_API_URL is not a valid http(s) URL: ${this.options.apiUrl}` });
    }
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    return url;
  }

  /** Calls the API with the key. Throws a ToolError for any answer that is not a 2xx JSON object. */
  async request(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: Json; query?: Record<string, number | undefined>; headers?: Record<string, string> } = {},
  ): Promise<ApiResponse> {
    const url = this.url(path, options.query);
    const label = `${method} ${url.pathname}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.apiKey}`,
      Accept: 'application/json',
      ...options.headers,
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const { response, text } = await send(
      this.options.fetch,
      url,
      { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) },
      label,
      this.options.signal,
    );
    const data = parseJson(text);
    if (!response.ok) {
      if (isObject(data) && isObject(data.error) && typeof data.error.code === 'string') {
        throw new ToolError(apiErrorInfo(response.status, data.error));
      }
      throw unexpectedResponse(label, response.status, text);
    }
    if (!isObject(data)) throw unexpectedResponse(label, response.status, text);
    return { httpStatus: response.status, data, text, label };
  }

  /** PUT of the file to the uploadUrl returned by POST /v1/files, with the returned headers only. */
  async upload(uploadUrl: string, headers: Record<string, string>, body: Blob | Uint8Array): Promise<void> {
    const url = returnedUrl(uploadUrl, 'upload');
    const label = `PUT ${url.origin}`;
    const { response, text } = await send(this.options.fetch, url, { method: 'PUT', headers, body }, label, this.options.signal);
    if (!response.ok) throw unexpectedResponse(label, response.status, text);
  }
}
