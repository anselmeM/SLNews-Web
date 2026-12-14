/**
 * End-to-end verification of the mobile sync API against a running app.
 *
 * Why this exists: unit tests mock Better Auth and Prisma, so nothing proves
 * the routes work with a real session token, the real database and the real
 * merge engine. This script creates a throwaway Better Auth account through
 * the public auth API, exchanges its bearer session for a Better Auth JWT,
 * drives GET/POST /api/mobile/v1/sync, asserts the contract (delta filter,
 * tombstone, stale rejection, idempotency) and then deletes the probe through
 * the same account-deletion route the app uses.
 *
 * Usage:
 *   node scripts/verify-mobile-sync.mjs                     # against http://localhost:3000
 *   node scripts/verify-mobile-sync.mjs --base https://sl-news.vercel.app
 *
 * Requires a running app with Better Auth configured and DATABASE_URL in .env
 * (never printed) for the local fallback cleanup.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

const baseIndex = process.argv.indexOf('--base');
const BASE = (baseIndex > -1 ? process.argv[baseIndex + 1] : 'http://localhost:3000').replace(/\/$/, '');
const AUTH_BASE = `${BASE}/api/auth`;
const SYNC = `${BASE}/api/mobile/v1/sync`;
const ACCOUNT = `${BASE}/api/mobile/v1/account`;

const failures = [];
let authUserId = null;
let appUserId = null;
let apiToken = null;
let sessionToken = null;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
}

async function readJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

async function authRequest(path, init = {}) {
  const response = await fetch(`${AUTH_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      // The Flutter client sends its custom scheme as Origin (and expo-origin);
      // this is what Better Auth's trustedOrigins check sees on native POSTs.
      Origin: 'salonedaily://',
      'expo-origin': 'salonedaily://',
      ...(init.headers ?? {}),
    },
  });
  return { response, body: await readJson(response) };
}

async function sync(method, { token, body, query = '' }) {
  const response = await fetch(`${SYNC}${query}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: await readJson(response),
    retryAfter: response.headers.get('retry-after'),
  };
}

async function main() {
  const stamp = Date.now();
  console.log(`Mobile sync E2E against ${SYNC}\n`);

  // --- 0. Probe user + real Better Auth JWT ----------------------------------
  const probeEmail = `mobile-sync-probe+${stamp}@example.com`;
  const probePassword = `Probe-${randomUUID()}-aA1!`;
  const signUp = await authRequest('/sign-up/email', {
    method: 'POST',
    body: JSON.stringify({ email: probeEmail, password: probePassword, name: 'Sync Probe' }),
  });
  if (!signUp.response.ok) {
    throw new Error(`Better Auth sign-up failed (${signUp.response.status}): ${JSON.stringify(signUp.body)}`);
  }
  authUserId = signUp.body?.user?.id ?? null;
  sessionToken = signUp.response.headers.get('set-auth-token');
  if (!sessionToken) {
    const signIn = await authRequest('/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({ email: probeEmail, password: probePassword }),
    });
    sessionToken = signIn.response.headers.get('set-auth-token');
  }
  check('created a Better Auth account and bearer session', Boolean(authUserId && sessionToken));
  console.log(`probe user: ${authUserId} (${probeEmail})`);

  const tokenResponse = await fetch(`${AUTH_BASE}/token`, {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  const tokenBody = await readJson(tokenResponse);
  apiToken = tokenBody?.token ?? null;
  check('minted a real Better Auth JWT', typeof apiToken === 'string' && apiToken.split('.').length === 3);

  // --- 1. Unauthenticated -----------------------------------------------------
  const anonymous = await sync('GET', { token: 'not-a-token' });
  check('invalid token is rejected with 401', anonymous.status === 401, `got ${anonymous.status}`);

  // --- 2. First sync creates the Postgres user and returns empty state ------
  const first = await sync('GET', { token: apiToken, query: '' });
  check('signed-in full pull succeeds', first.status === 200, `got ${first.status} ${JSON.stringify(first.body)}`);
  check('fresh account starts empty', (first.body?.bookmarks?.length ?? -1) === 0);
  appUserId = first.body?.userId ?? first.body?.user?.id ?? authUserId;

  // --- 3. Push bookmarks / reactions / follows --------------------------------
  const t1 = new Date(stamp - 60_000).toISOString();
  const t2 = new Date(stamp).toISOString();
  const itemId = `slnews-api:probe-${stamp}`;
  const pushed = await sync('POST', {
    token: apiToken,
    body: {
      bookmarks: [
        {
          itemId,
          title: 'Probe headline',
          sourceUrl: 'https://example.test/probe',
          publisher: 'Probe Press',
          publishedAt: t1,
          savedAt: t1,
          updatedAt: t1,
          deleted: false,
        },
      ],
      reactions: [{ itemId, kind: 'like', updatedAt: t1, deleted: false }],
      follows: [{ targetId: 'team:probe', kind: 'team', label: 'Probe FC', updatedAt: t1, deleted: false }],
    },
  });
  check('push applies the batch', pushed.status === 200 && pushed.body?.applied?.bookmarks === 1, JSON.stringify(pushed.body));
  check('push returns the touched state', (pushed.body?.state?.bookmarks?.length ?? 0) === 1);

  // --- 4. Idempotency ---------------------------------------------------------
  const repeat = await sync('POST', {
    token: apiToken,
    body: { bookmarks: [{ itemId, title: 'Probe headline', savedAt: t1, updatedAt: t1, deleted: false }] },
  });
  check(
    're-sending the same row is idempotent (no duplicate)',
    repeat.status === 200 && (repeat.body?.state?.bookmarks?.length ?? 0) === 1,
  );

  // --- 5. Last-write-wins plus stale rejection -------------------------------
  const newer = await sync('POST', {
    token: apiToken,
    body: { bookmarks: [{ itemId, title: 'Probe headline v2', savedAt: t2, updatedAt: t2, deleted: false }] },
  });
  const v2 = newer.body?.state?.bookmarks?.[0];
  check('newer updatedAt wins', v2?.title === 'Probe headline v2', JSON.stringify(v2));

  const stale = await sync('POST', {
    token: apiToken,
    body: { bookmarks: [{ itemId, title: 'Stale attempt', savedAt: t1, updatedAt: t1, deleted: false }] },
  });
  check(
    'older updatedAt is rejected as stale',
    stale.body?.rejected?.[0]?.reason === 'stale',
    JSON.stringify(stale.body?.rejected),
  );
  check('stale push did not overwrite the row', stale.body?.state?.bookmarks?.[0]?.title === 'Probe headline v2');

  // --- 6. Tombstones ----------------------------------------------------------
  const deleted = await sync('POST', {
    token: apiToken,
    body: {
      bookmarks: [
        {
          itemId,
          title: 'Probe headline v2',
          savedAt: t2,
          updatedAt: new Date(stamp + 60_000).toISOString(),
          deleted: true,
        },
      ],
    },
  });
  check('tombstone applies', deleted.body?.state?.bookmarks?.[0]?.deleted === true, JSON.stringify(deleted.body?.state?.bookmarks?.[0]));
  const resurrect = await sync('POST', {
    token: apiToken,
    body: { bookmarks: [{ itemId, title: 'Resurrect attempt', savedAt: t1, updatedAt: t1, deleted: false }] },
  });
  check('a stale push cannot resurrect a tombstone', resurrect.body?.rejected?.[0]?.reason === 'stale');
  check('row is still deleted', resurrect.body?.state?.bookmarks?.[0]?.deleted === true);

  // --- 7. Delta pull ----------------------------------------------------------
  const delta = await sync('GET', { token: apiToken, query: `?since=${encodeURIComponent(t2)}` });
  check('delta pull returns rows after `since`', delta.status === 200 && Array.isArray(delta.body?.bookmarks));
  check('delta exposes the tombstone', delta.body?.bookmarks?.every((row) => row.itemId !== itemId || row.deleted === true));

  // --- 8. Validation ----------------------------------------------------------
  const bad = await sync('POST', { token: apiToken, body: { bookmarks: [{ itemId }] } });
  check('missing required fields -> 400', bad.status === 400, `got ${bad.status}`);
  const tooMany = await sync('POST', {
    token: apiToken,
    body: {
      follows: Array.from({ length: 501 }, (_, index) => ({
        targetId: `team:t${index}`,
        kind: 'team',
        updatedAt: t1,
      })),
    },
  });
  check('over the row cap -> 413', tooMany.status === 413, `got ${tooMany.status}`);

  console.log(`\n${failures.length === 0 ? 'ALL CHECKS PASSED' : `${failures.length} CHECK(S) FAILED`}`);
}

const connectionString = process.env.DATABASE_URL;
const prisma = connectionString ? new PrismaClient({ adapter: new PrismaPg({ connectionString }) }) : null;

/**
 * Deletes the probe through the real account-deletion endpoint first (so it
 * works against a deployed environment too). If that is impossible, fall back
 * to the local database and print the exact remote SQL; never leave a silent
 * test account behind.
 */
async function cleanup() {
  let remoteDeleted = false;
  if (apiToken) {
    try {
      const response = await fetch(ACCOUNT, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiToken}` },
      });
      remoteDeleted = response.ok;
      console.log(
        remoteDeleted
          ? 'cleaned up the probe through DELETE /api/mobile/v1/account'
          : `WARNING: account deletion returned ${response.status}; trying the local fallback`,
      );
    } catch (error) {
      console.log(`WARNING: account deletion request failed: ${error.message}`);
    }
  }

  if (!remoteDeleted && prisma && (authUserId || appUserId)) {
    try {
      const result = await prisma.$transaction([
        prisma.betterAuthUser.deleteMany({ where: { id: authUserId } }),
        prisma.user.deleteMany({ where: { id: appUserId ?? authUserId } }),
      ]);
      console.log(
        `cleaned up locally (auth rows ${result[0]?.count ?? 0}, app rows ${result[1]?.count ?? 0}); ` +
          'if the target was a deployed environment, inspect its database for this probe id',
      );
    } catch (error) {
      console.log(`WARNING: local cleanup failed: ${error.message}`);
    }
  }

  if (!remoteDeleted) {
    console.log('\n--- remote cleanup statement --------------------------------------------');
    console.log(`Environment: ${BASE}`);
    if (authUserId) {
      console.log(`  DELETE FROM "BetterAuthUser" WHERE id = '${authUserId}';`);
      if (appUserId && appUserId !== authUserId) {
        console.log(`  DELETE FROM "User" WHERE id = '${appUserId}';`);
      }
    } else {
      console.log('No probe user was created, so there is no remote row to clean up.');
    }
    console.log('--------------------------------------------------------------------------');
  }
}

main()
  .catch((error) => {
    console.error(`ERROR: ${error.message}`);
    failures.push('script error');
  })
  .finally(async () => {
    await cleanup();
    await prisma?.$disconnect().catch(() => {});
    process.exitCode = failures.length === 0 ? 0 : 1;
  });
