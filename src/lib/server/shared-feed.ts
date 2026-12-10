/**
 * Shared fixture distribution from CaveBettor.
 *
 * CaveBettor's CI bundle publishes one document per sport
 * (`GET https://cavebettor.ewinproject.org/api/shared/fixtures?sport=…`):
 * slim real fixtures + exact team/league dictionaries + slim frozen
 * predictions. PuntersEdge consumes the same slate instead of projecting a
 * stale local universe: its own engine still prices every match, but the
 * fixture list, names, kickoffs and scores are the shared real ones, and
 * CaveBettor's frozen call is carried as the headline for blending.
 *
 * Documents are cached in the blob bucket (`feed/shared-cavebettor.json`)
 * for ten minutes; a sync-secret POST refreshes them on demand.
 */
import { dataBucket } from './blob-store.ts';
import { runtimeEnv } from './cloudflare.ts';

export interface SharedPrediction {
  probabilities?: { home?: number; draw?: number; away?: number } | null;
  confidence?: number | null;
  edge?: number | null;
  recommended?: { selection?: string; market?: string; odds?: number; modelProbability?: number; edge?: number } | null;
  valueBets?: { selection?: string; market?: string; odds?: number; modelProbability?: number; edge?: number }[];
  [key: string]: unknown;
}

export interface SharedFixture {
  id: string;
  sport: string;
  leagueId: string;
  homeId: string;
  awayId: string;
  kickoff: string;
  status: string;
  score?: { home: number; away: number };
  minute?: number | null;
  period?: string;
  venue?: string;
  round?: string;
}

export interface SharedSportDoc {
  generatedAt?: string;
  sport: string;
  count?: number;
  fixtures: SharedFixture[];
  predictions?: Record<string, SharedPrediction>;
  teams?: Record<string, { name?: string; shortName?: string }>;
  leagues?: Record<string, { name?: string; shortName?: string }>;
}

const SHARED_SPORTS = ['football', 'basketball', 'icehockey', 'baseball'] as const;
const CACHE_KEY = 'feed/shared-cavebettor.json';
const CACHE_TTL_MS = 10 * 60_000;

let memo: { at: number; docs: SharedSportDoc[] } | null = null;

function sharedBase(platform: App.Platform | undefined): string {
  const env = runtimeEnv(platform) as Record<string, string | undefined>;
  return (env.SHARED_FEED_BASE_URL || 'https://cavebettor.ewinproject.org').replace(/\/$/, '');
}

async function fetchSportDoc(base: string, sport: string): Promise<SharedSportDoc | null> {
  try {
    const res = await fetch(`${base}/api/shared/fixtures?sport=${sport}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15_000)
    });
    if (!res.ok) return null;
    const doc = (await res.json()) as SharedSportDoc;
    if (!Array.isArray(doc.fixtures)) return null;
    return doc;
  } catch {
    return null;
  }
}

/** Fetch every sport doc from CaveBettor (None for sports it cannot serve). */
export async function fetchSharedDocs(platform: App.Platform | undefined): Promise<SharedSportDoc[]> {
  const base = sharedBase(platform);
  const docs = await Promise.all(SHARED_SPORTS.map((sport) => fetchSportDoc(base, sport)));
  return docs.filter((d): d is SharedSportDoc => d !== null);
}

async function readBlobCache(platform: App.Platform | undefined): Promise<SharedSportDoc[] | null> {
  const bucket = dataBucket(platform);
  if (!bucket) return null;
  try {
    const object = await bucket.get(CACHE_KEY);
    if (!object) return null;
    const text = await new Response(object.body).text();
    const parsed = JSON.parse(text) as { cachedAt?: number; docs?: SharedSportDoc[] };
    if (!parsed.cachedAt || Date.now() - parsed.cachedAt > CACHE_TTL_MS) return null;
    return parsed.docs ?? null;
  } catch {
    return null;
  }
}

async function writeBlobCache(platform: App.Platform | undefined, docs: SharedSportDoc[]): Promise<void> {
  const bucket = dataBucket(platform);
  if (!bucket) return;
  try {
    const body = new TextEncoder().encode(JSON.stringify({ cachedAt: Date.now(), docs }));
    await bucket.put(CACHE_KEY, body.buffer as ArrayBuffer, { httpMetadata: { contentType: 'application/json' } });
  } catch {
    /* cache is an optimisation, never a blocker */
  }
}

/** Shared docs from memo → blob cache → CaveBettor, in that order. */
export async function getSharedDocs(
  platform: App.Platform | undefined,
  opts: { fresh?: boolean } = {}
): Promise<SharedSportDoc[]> {
  if (!opts.fresh && memo && Date.now() - memo.at < CACHE_TTL_MS) return memo.docs;
  if (!opts.fresh) {
    const cached = await readBlobCache(platform);
    if (cached?.length) {
      memo = { at: Date.now(), docs: cached };
      return cached;
    }
  }
  const docs = await fetchSharedDocs(platform);
  if (docs.length) {
    memo = { at: Date.now(), docs };
    await writeBlobCache(platform, docs);
  }
  return docs;
}

const PE_SPORT: Record<string, string> = {
  football: 'football',
  basketball: 'basketball',
  icehockey: 'hockey',
  baseball: 'baseball'
};

/**
 * Preview-compatible rows (`previewFixtures` shape, the contract PulseOdds'
 * peer translator already speaks): both platforms' own previews plus the
 * shared CaveBettor slate, deduplicated by fixture id.
 */
export function sharedPreviewRows(docs: SharedSportDoc[], limitPerSport = 40) {
  const rows: Record<string, unknown>[] = [];
  for (const doc of docs) {
    const sport = PE_SPORT[doc.sport] ?? doc.sport;
    for (const fixture of doc.fixtures.slice(0, limitPerSport)) {
      const home = doc.teams?.[fixture.homeId]?.name ?? fixture.homeId;
      const away = doc.teams?.[fixture.awayId]?.name ?? fixture.awayId;
      const league = doc.leagues?.[fixture.leagueId]?.name ?? fixture.leagueId;
      const prediction = doc.predictions?.[fixture.id];
      const headlineCall = prediction?.recommended ?? prediction?.valueBets?.[0];
      rows.push({
        id: fixture.id,
        sport,
        league,
        home,
        away,
        kickoff: fixture.kickoff,
        status: fixture.status,
        score: fixture.score ?? null,
        source: 'cavebettor-shared',
        headline: headlineCall
          ? {
              selection: headlineCall.selection,
              odds: headlineCall.odds,
              modelProb: headlineCall.modelProbability
            }
          : null,
        probabilities: prediction?.probabilities ?? null,
        confidence: prediction?.confidence ?? null
      });
    }
  }
  return rows;
}
