import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSharedDocs, sharedPreviewRows } from '#lib/server/shared-feed.ts';

export const prerender = false;

/**
 * Shared CaveBettor slate in the preview-compatible shape PulseOdds'
 * peer translator already speaks. Costs one cached blob read on the hot
 * path; the CaveBettor fetch happens at most every ten minutes.
 */
export const GET: RequestHandler = async (event) => {
  const headers = {
    'cache-control': 'public, max-age=300, s-maxage=600, stale-while-revalidate=900',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS'
  };
  const docs = await getSharedDocs(event.platform).catch(() => []);
  const generatedAt = docs[0]?.generatedAt ?? new Date().toISOString();
  return json(
    {
      v: 1,
      access: 'preview',
      source: 'cavebettor-shared',
      generatedAt,
      previewFixtures: sharedPreviewRows(docs),
      sports: docs.map((d) => ({ sport: d.sport, count: d.count ?? d.fixtures.length }))
    },
    { headers }
  );
};

export const OPTIONS: RequestHandler = async () =>
  new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-pe-sync-secret'
    }
  });
