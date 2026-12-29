import { parseSetCookie, RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies';
import redis from './redis';

const SIGNIN_URL = 'https://wandrer.earth/signin';
const TOKENS_URL = 'https://wandrer.earth/dashboard/my_places_iframe';
const SESSION_COOKIE_NAME = '_percent_session';
const REMEMBER_TOKEN_COOKIE_NAME = 'remember_athlete_token';

const SESSION_REDIS_KEY = 'wandrer_session';
const REMEMBER_TOKEN_REDIS_KEY = 'wandrer_remember_token';
const API_TOKEN_REDIS_KEY = 'wandrer_api_token';
const TILE_TOKEN_REDIS_KEY = 'wandrer_tile_token';

if (!process.env.WANDRER_USERNAME || !process.env.WANDRER_PASSWORD) {
  throw new Error('WANDRER_USERNAME and WANDRER_PASSWORD must be set');
}
const { WANDRER_USERNAME, WANDRER_PASSWORD } = process.env;


// HELPERS

/** Extract relevant cookies from a Response from wandrer, and update redis */
async function handleResponseCookies(response: Response) {
  const responseCookies = response.headers.getSetCookie().map(parseSetCookie).filter((c) => !!c);
  // Unpack + store session cookie
  const sessionCookie = responseCookies.find((c) => c.name === SESSION_COOKIE_NAME);
  if (sessionCookie?.value) {
    await redis.set(SESSION_REDIS_KEY, sessionCookie.value, { ex: 24 * 60 * 60 });
  }
  // Unpack + store remember token cookie
  const rememberTokenCookie = responseCookies.find((c) => c.name === REMEMBER_TOKEN_COOKIE_NAME);
  if (rememberTokenCookie?.value) {
    const expiresAt = rememberTokenCookie.expires && new Date(rememberTokenCookie.expires);
    const options = expiresAt
      ? { pxat: expiresAt.getTime() }
      : { ex: 7 * 24 * 60 * 60 }; // fallback
    await redis.set(REMEMBER_TOKEN_REDIS_KEY, rememberTokenCookie.value, options);
  } else {
    console.warn('Warning: Got no remember token');
  }
  // Return the session we extracted
  return { session: sessionCookie?.value };
}


// SESSION RETRIEVAL

/** Get a signed-in session ID that we’ve stored in redis */
async function getStoredSession() {
  const storedSession = await redis.get(SESSION_REDIS_KEY);
  if (typeof storedSession !== 'string' || !storedSession.length) return undefined;
  console.log('[session] using stored session');
  return storedSession;
}

/** Get a signed-in session ID by using a stored “remember token” */
async function getRememberedSession() {
  const rememberToken = await redis.get(REMEMBER_TOKEN_REDIS_KEY);
  if (typeof rememberToken !== 'string' || !rememberToken.length) return undefined;
  console.log('[session] using remembered session');
  // Hit wandrer with our remember token to get an authenticated session
  const request = new Request(SIGNIN_URL, {
    method: 'GET',
    redirect: 'manual',
  });
  const requestCookies = new RequestCookies(request.headers);
  requestCookies.set(REMEMBER_TOKEN_COOKIE_NAME, rememberToken);
  const response = await fetch(request);
  if (response.status !== 302) {
    console.warn('[session] Remember token did not result in redirect');
    await redis.del(REMEMBER_TOKEN_REDIS_KEY);
    return undefined;
  }
  // Extract the session from the response
  const { session } = await handleResponseCookies(response);
  if (!session) throw new Error('No session cookie found in response');
  return session;
}

/** Sign in to Wandrer using username/password to establish a session */
async function establishNewSession() {
  console.log('[session] establishing new session');
  const signinPageRes = await fetch(SIGNIN_URL);
  // extract session cookies
  const initialCookies = signinPageRes.headers.getSetCookie()
    .map(parseSetCookie).filter((c) => !!c);
  // extract csrf token
  const signinPageText = await signinPageRes.text();
  const csrfParam = /<meta name="csrf-param" content="([^"]+)"/.exec(signinPageText)?.[1];
  const csrfToken = /<meta name="csrf-token" content="([^"]+)"/.exec(signinPageText)?.[1];
  if (!csrfParam || !csrfToken) { throw new Error('No CSRF token found'); }

  // construct login request with our credentials, plus csrf token + session cookies
  const signinRequest = new Request(SIGNIN_URL, {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({
      [csrfParam]: csrfToken,
      'athlete[email]': WANDRER_USERNAME,
      'athlete[password]': WANDRER_PASSWORD,
      'athlete[remember_me]': '1',
    }),
  });
  const signinRequestCookies = new RequestCookies(signinRequest.headers);
  initialCookies.forEach((c) => signinRequestCookies.set(c));
  // Make login request
  const signinResponse = await fetch(signinRequest);
  if (signinResponse.status < 200 || signinResponse.status >= 400) { throw new Error('Failed to sign in'); }

  // extract session from response cookies
  const { session } = await handleResponseCookies(signinResponse);
  if (!session) { throw new Error('Failed to sign in: no new session cookie found'); }
  return session;
}


// AUTHENTICATED FETCHES


async function fetchWithSession(url: string, init: RequestInit, session: string, retry = true) {
  // Construct the request using the given session cookie
  const request = new Request(url, init);
  const requestCookies = new RequestCookies(request.headers);
  requestCookies.set(SESSION_COOKIE_NAME, session);
  // Send the request
  const response = await fetch(request);
  // Handle a first rejection by retrying with a new session
  const isSigninRedirect = (response.redirected && response.url.endsWith('/signin'))
    || (response.status === 302 && response.headers.get('location')?.endsWith('/signin'));
  if (isSigninRedirect) {
    console.warn('[session] Wandrer session was rejected');
    await redis.del(SESSION_REDIS_KEY);
    if (!retry) throw new Error('Session was rejected');
    return fetchWithSession(url, init, await establishNewSession(), false);
  }
  return response;
}

/** Get tokens from a session */
async function fetchTokens(session: string) {
  console.log('[session] extracting tokens');
  const tokenPageResponse = await fetchWithSession(TOKENS_URL, {}, session, false);
  if (!tokenPageResponse.ok) { throw new Error('Failed to retrive token-bearing page'); }
  const pageText = await tokenPageResponse.text();
  const apiToken = /^\s*apiToken:\s?['"](.*)['"],$/m.exec(pageText)?.[1];
  const tileToken = /^\s*tileToken:\s?['"](.*)['"],$/m.exec(pageText)?.[1];

  return {
    apiToken,
    tileToken,
  };
}


// PUBLIC API

/** Get an authenticated session cookie for wandrer, by any of several mechanisms */
export async function getWandrerSession() {
  const session = await getStoredSession()
    ?? await getRememberedSession()
    ?? await establishNewSession();
  return session;
}

/** Make a fetch request to an auth-protected resource on wandrer */
export async function wandrerAuthedFetch(
  url: string,
  init: RequestInit = {},
) {
  // Make the request
  const response = await fetchWithSession(url, init, await getWandrerSession());

  // Update stored session from the response
  await handleResponseCookies(response);

  return response;
}

/** Get tokens fresh OR from the redis cache */
export async function getTokens() {
  const storedApiToken = await redis.get(API_TOKEN_REDIS_KEY);
  const storedTileToken = await redis.get(TILE_TOKEN_REDIS_KEY);
  if (typeof storedApiToken === 'string' && typeof storedTileToken === 'string') {
    console.log('[session] using stored tokens');
    return { apiToken: storedApiToken, tileToken: storedTileToken };
  }
  const { apiToken, tileToken } = await fetchTokens(await getWandrerSession());
  // record in redis
  await Promise.all([
    apiToken && redis.set(API_TOKEN_REDIS_KEY, apiToken, { ex: 24 * 60 * 60 }),
    tileToken && redis.set(TILE_TOKEN_REDIS_KEY, tileToken, { ex: 24 * 60 * 60 }),
  ]);
  return { apiToken, tileToken };
}
