const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_NOW_PLAYING_URL = 'https://api.spotify.com/v1/me/player/currently-playing?additional_types=track,episode';

const VALID_RANGES = new Set(['short_term', 'medium_term', 'long_term']);
const NOW_PLAYING_CACHE_TTL_SECONDS = 30;
const TOP_ITEMS_CACHE_TTL_SECONDS = 3600;

let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;
let inFlightTokenPromise = null;

function getCorsHeaders(request, env) {
	const origin = request.headers.get('Origin') || '';
	const allowed = (env.ALLOWED_ORIGINS || 'https://hungchingliu.github.io')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);

	const allowOrigin = allowed.includes(origin) ? origin : allowed[0];

	return {
		'Access-Control-Allow-Origin': allowOrigin,
		'Access-Control-Allow-Methods': 'GET, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type',
		Vary: 'Origin',
	};
}

function jsonResponse(data, { status = 200, cacheSeconds = 0, corsHeaders = {} } = {}) {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}` : 'no-store',
			...corsHeaders,
		},
	});
}

function pickImage(images) {
	if (!Array.isArray(images) || images.length === 0) return null;
	return images[1]?.url || images[0]?.url || images[images.length - 1]?.url || null;
}

function formatNowPlaying(npData) {
	if (!npData || !npData.item) return null;

	const item = npData.item;
	const type = npData.currently_playing_type === 'episode' || item.type === 'episode' ? 'episode' : 'track';

	if (type === 'episode') {
		return {
			id: item.id || null,
			mediaType: 'episode',
			title: item.name || 'Unknown Episode',
			subtitle: item.show?.name || 'Podcast',
			publisher: item.show?.publisher || '',
			image: pickImage(item.images) || pickImage(item.show?.images),
			url: item.external_urls?.spotify || null,
			durationMs: item.duration_ms ?? null,
			progressMs: npData.progress_ms ?? null,
			isPlaying: Boolean(npData.is_playing),
		};
	}

	return {
		id: item.id || null,
		mediaType: 'track',
		title: item.name || 'Unknown Track',
		subtitle: Array.isArray(item.artists) ? item.artists.map((a) => a.name).join(', ') : '',
		album: item.album?.name || '',
		image: pickImage(item.album?.images),
		url: item.external_urls?.spotify || null,
		durationMs: item.duration_ms ?? null,
		progressMs: npData.progress_ms ?? null,
		isPlaying: Boolean(npData.is_playing),
	};
}

function formatTrack(track) {
	return {
		id: track.id || null,
		title: track.name || 'Unknown Track',
		artists: Array.isArray(track.artists) ? track.artists.map((a) => a.name).join(', ') : '',
		album: track.album?.name || '',
		albumArt: pickImage(track.album?.images),
		url: track.external_urls?.spotify || null,
		durationMs: track.duration_ms ?? null,
	};
}

function formatArtist(artist) {
	return {
		id: artist.id || null,
		name: artist.name || 'Unknown Artist',
		genres: Array.isArray(artist.genres) ? artist.genres.slice(0, 3) : [],
		image: pickImage(artist.images),
		url: artist.external_urls?.spotify || null,
	};
}

function aggregateTopGenres(artists) {
	const counts = new Map();
	for (const artist of artists) {
		for (const genre of artist.genres || []) {
			counts.set(genre, (counts.get(genre) || 0) + 1);
		}
	}
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, 8)
		.map(([name, count]) => ({ name, count }));
}

async function getSpotifyAccessToken(env) {
	if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET || !env.SPOTIFY_REFRESH_TOKEN) {
		throw new Error('Spotify credentials are not configured');
	}

	const now = Date.now();
	if (cachedAccessToken && now < cachedAccessTokenExpiresAt) {
		return cachedAccessToken;
	}

	if (inFlightTokenPromise) {
		return inFlightTokenPromise;
	}

	inFlightTokenPromise = (async () => {
		const basicAuth = btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`);
		const tokenRes = await fetch(SPOTIFY_TOKEN_URL, {
			method: 'POST',
			headers: {
				Authorization: `Basic ${basicAuth}`,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({
				grant_type: 'refresh_token',
				refresh_token: env.SPOTIFY_REFRESH_TOKEN,
			}),
		});

		if (!tokenRes.ok) {
			throw new Error(`Spotify token refresh failed (${tokenRes.status})`);
		}

		const data = await tokenRes.json();
		const expiresInSec = typeof data.expires_in === 'number' ? data.expires_in : 3600;
		cachedAccessToken = data.access_token;
		cachedAccessTokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 120) * 1000;
		return cachedAccessToken;
	})().finally(() => {
		inFlightTokenPromise = null;
	});

	return inFlightTokenPromise;
}

async function fetchNowPlaying(env) {
	const accessToken = await getSpotifyAccessToken(env);
	const res = await fetch(SPOTIFY_NOW_PLAYING_URL, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});

	if (res.status === 204) {
		return { ok: true, nowPlaying: null, fetchedAt: new Date().toISOString() };
	}

	if (!res.ok) {
		throw new Error(`Spotify currently-playing failed (${res.status})`);
	}

	const npData = await res.json();
	return {
		ok: true,
		nowPlaying: formatNowPlaying(npData),
		fetchedAt: new Date().toISOString(),
	};
}

async function fetchTopItems(env, range) {
	const accessToken = await getSpotifyAccessToken(env);
	const headers = { Authorization: `Bearer ${accessToken}` };

	const [tracksRes, artistsRes] = await Promise.all([
		fetch(`https://api.spotify.com/v1/me/top/tracks?time_range=${range}&limit=8`, { headers }),
		fetch(`https://api.spotify.com/v1/me/top/artists?time_range=${range}&limit=6`, { headers }),
	]);

	if (tracksRes.status === 403 || artistsRes.status === 403) {
		return {
			ok: false,
			needsScope: true,
			error: 'Missing user-top-read scope. Re-run oauth-helper.mjs and push-secrets.sh.',
			range,
			topTracks: [],
			topArtists: [],
			topGenres: [],
		};
	}

	if (!tracksRes.ok || !artistsRes.ok) {
		throw new Error(`Spotify top items failed (tracks=${tracksRes.status}, artists=${artistsRes.status})`);
	}

	const [tracksData, artistsData] = await Promise.all([tracksRes.json(), artistsRes.json()]);
	const rawArtists = Array.isArray(artistsData.items) ? artistsData.items : [];
	const topTracks = (Array.isArray(tracksData.items) ? tracksData.items : []).map(formatTrack);
	const topArtists = rawArtists.map(formatArtist);
	const topGenres = aggregateTopGenres(rawArtists);

	return {
		ok: true,
		range,
		topTracks,
		topArtists,
		topGenres,
		fetchedAt: new Date().toISOString(),
	};
}

async function fetchCachedData(ctx, cacheKeyUrl, ttlSeconds, loader) {
	const cache = caches.default;
	const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });
	const cached = await cache.match(cacheKey);

	if (cached) {
		return { data: await cached.json(), cacheStatus: 'HIT' };
	}

	const data = await loader();
	if (data.ok !== false) {
		const cacheRes = jsonResponse(data, { status: 200, cacheSeconds: ttlSeconds });
		ctx.waitUntil(cache.put(cacheKey, cacheRes));
	}
	return { data, cacheStatus: 'MISS' };
}

export default {
	async fetch(request, env, ctx) {
		const corsHeaders = getCorsHeaders(request, env);

		if (request.method === 'OPTIONS') {
			return new Response(null, { status: 204, headers: corsHeaders });
		}

		if (request.method !== 'GET') {
			return jsonResponse({ ok: false, error: 'Method not allowed' }, { status: 405, corsHeaders });
		}

		const url = new URL(request.url);
		const path = url.pathname.replace(/\/+$/, '') || '/';
		const requestedRange = url.searchParams.get('range') || 'short_term';
		const range = VALID_RANGES.has(requestedRange) ? requestedRange : 'short_term';

		try {
			if (path === '/api/spotify/now-playing') {
				const { data, cacheStatus } = await fetchCachedData(
					ctx,
					`${url.origin}/cache/v2/spotify/now-playing`,
					NOW_PLAYING_CACHE_TTL_SECONDS,
					() => fetchNowPlaying(env)
				);
				const res = jsonResponse(data, { cacheSeconds: NOW_PLAYING_CACHE_TTL_SECONDS, corsHeaders });
				res.headers.set('X-Cache', cacheStatus);
				return res;
			}

			if (path === '/api/spotify/top') {
				const { data, cacheStatus } = await fetchCachedData(
					ctx,
					`${url.origin}/cache/v2/spotify/top/${range}`,
					TOP_ITEMS_CACHE_TTL_SECONDS,
					() => fetchTopItems(env, range)
				);
				const res = jsonResponse(data, { cacheSeconds: TOP_ITEMS_CACHE_TTL_SECONDS, corsHeaders });
				res.headers.set('X-Cache', cacheStatus);
				return res;
			}

			if (path === '/api/spotify' || path === '/api/life') {
				const [npRes, topRes] = await Promise.allSettled([
					fetchCachedData(
						ctx,
						`${url.origin}/cache/v2/spotify/now-playing`,
						NOW_PLAYING_CACHE_TTL_SECONDS,
						() => fetchNowPlaying(env)
					),
					fetchCachedData(
						ctx,
						`${url.origin}/cache/v2/spotify/top/${range}`,
						TOP_ITEMS_CACHE_TTL_SECONDS,
						() => fetchTopItems(env, range)
					),
				]);

				const np = npRes.status === 'fulfilled' ? npRes.value.data : { ok: false, nowPlaying: null };
				const top =
					topRes.status === 'fulfilled'
						? topRes.value.data
						: { ok: false, range, topTracks: [], topArtists: [], topGenres: [] };

				return jsonResponse(
					{
						ok: np.ok || top.ok,
						nowPlaying: np.nowPlaying ?? null,
						nowPlayingOk: Boolean(np.ok),
						range,
						topOk: Boolean(top.ok),
						needsTopScope: Boolean(top.needsScope),
						topTracks: top.topTracks || [],
						topArtists: top.topArtists || [],
						topGenres: top.topGenres || [],
						fetchedAt: new Date().toISOString(),
					},
					{ cacheSeconds: NOW_PLAYING_CACHE_TTL_SECONDS, corsHeaders }
				);
			}

			if (path === '/' || path === '/health') {
				return jsonResponse({ ok: true, service: 'robin-life-api' }, { corsHeaders });
			}

			return jsonResponse({ ok: false, error: 'Not found' }, { status: 404, corsHeaders });
		} catch (err) {
			return jsonResponse(
				{ ok: false, error: err instanceof Error ? err.message : 'Internal error' },
				{ status: 500, corsHeaders }
			);
		}
	},
};
