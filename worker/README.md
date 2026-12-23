# Robin Life API (Cloudflare Worker)

Lightweight edge proxy for `/life` on `hungchingliu.github.io` that fetches live Spotify activity (music + podcasts), top tracks, and top artists & genres while keeping OAuth credentials server-side.

## Endpoints
- `GET /api/spotify/now-playing` — Currently playing track or podcast episode (cached 30s)
- `GET /api/spotify/top?range=short_term|medium_term|long_term` — Top tracks, top artists, and aggregated genres (cached 10m)
- `GET /api/spotify?range=...` — Combined payload reusing the independent edge caches
- `GET /health` — Health check

## Deploy Steps

1. **Install Wrangler & log in to Cloudflare**
   ```bash
   cd worker
   npm install
   npx wrangler login
   ```

2. **Refresh your Spotify OAuth token (scopes: `user-read-currently-playing user-top-read`)**
   ```bash
   node oauth-helper.mjs
   ```

3. **Upload secrets from your root `.env`**
   ```bash
   ./push-secrets.sh
   ```

4. **Deploy the Worker**
   ```bash
   npm run deploy
   ```
