import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runtimeEnv } from '#lib/server/cloudflare.ts';
import { getSharedDocs } from '#lib/server/shared-feed.ts';
import { sameSecret } from '#lib/server/blob-store.ts';

export const prerender = false;

/** Warm the shared-feed cache (collector cron / GitHub Action). */
export const POST: RequestHandler = async (event) => {
  const env = runtimeEnv(event.platform) as Record<string, string | undefined>;
  const expected = env.PE_SYNC_SECRET || env.CAVEBETTOR_SYNC_SECRET || '';
  const supplied = event.request.headers.get('x-pe-sync-secret') ?? '';
  if (!expected || !sameSecret(supplied, expected)) {
    return json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }
  const docs = await getSharedDocs(event.platform, { fresh: true });
  return json({ ok: docs.length > 0, sports: docs.map((d) => ({ sport: d.sport, count: d.count ?? d.fixtures.length })) });
};
