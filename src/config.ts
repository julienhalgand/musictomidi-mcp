export const DEFAULT_API_URL = 'https://api.musictomidi.com/v1';
export const DEVELOPERS_URL = 'https://musictomidi.com/developers';
export const SITE_URL = 'https://musictomidi.com';

export interface Config {
  /** Undefined when MUSICTOMIDI_API_KEY is unset or empty. */
  apiKey: string | undefined;
  /** Base URL of the API, without trailing slash. */
  apiUrl: string;
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const apiKey = env.MUSICTOMIDI_API_KEY ? env.MUSICTOMIDI_API_KEY : undefined;
  const apiUrl = (env.MUSICTOMIDI_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
  return { apiKey, apiUrl };
}
