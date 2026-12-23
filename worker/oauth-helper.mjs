#!/usr/bin/env node
/**
 * Local OAuth 2.0 helper to refresh SPOTIFY_REFRESH_TOKEN in the repository's
 * root .env with the exact scopes required by robin-life-api.
 *
 * Usage:
 *   node oauth-helper.mjs
 *   node oauth-helper.mjs --port 8888
 *   node oauth-helper.mjs --spotify-redirect http://127.0.0.1:8888/callback
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_ENV_PATH = path.resolve(__dirname, '..', '.env');

const args = process.argv.slice(2);
const portFlagIdx = args.indexOf('--port');
const PORT = portFlagIdx !== -1 && args[portFlagIdx + 1] ? Number(args[portFlagIdx + 1]) : 8888;

const spotifyRedirectFlagIdx = args.indexOf('--spotify-redirect');
const SPOTIFY_REDIRECT_URI =
	spotifyRedirectFlagIdx !== -1 && args[spotifyRedirectFlagIdx + 1]
		? args[spotifyRedirectFlagIdx + 1]
		: `http://127.0.0.1:${PORT}/callback`;

function parseEnvFile(filePath) {
	if (!fs.existsSync(filePath)) {
		throw new Error(`.env file not found at ${filePath}`);
	}
	const raw = fs.readFileSync(filePath, 'utf8');
	const env = {};
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		const cleaned = trimmed.replace(/^export\s+/, '');
		const eqIdx = cleaned.indexOf('=');
		if (eqIdx === -1) continue;
		const key = cleaned.slice(0, eqIdx).trim();
		let val = cleaned.slice(eqIdx + 1).trim();
		if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
			val = val.slice(1, -1);
		}
		env[key] = val;
	}
	return env;
}

function upsertEnvKey(filePath, key, newValue) {
	const raw = fs.readFileSync(filePath, 'utf8');
	const lines = raw.split(/\r?\n/);
	const pattern = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
	let replaced = false;

	const updated = lines.map((line) => {
		if (!replaced && pattern.test(line)) {
			replaced = true;
			const hasExport = /^\s*export\s+/.test(line);
			return `${hasExport ? 'export ' : ''}${key}=${newValue}`;
		}
		return line;
	});

	if (!replaced) {
		updated.push(`export ${key}=${newValue}`);
	}

	fs.writeFileSync(filePath, updated.join('\n'), 'utf8');
}

function openBrowser(url) {
	const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
	const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
	execFile(cmd, cmdArgs, () => {});
}

function waitForOAuthCallback(expectedPath) {
	return new Promise((resolve, reject) => {
		const server = http.createServer((req, res) => {
			const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
			if (reqUrl.pathname !== expectedPath) {
				res.writeHead(404, { 'Content-Type': 'text/plain' });
				res.end('Not found');
				return;
			}

			const error = reqUrl.searchParams.get('error');
			const code = reqUrl.searchParams.get('code');

			if (error) {
				res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
				res.end(`<h2>Spotify authorization failed</h2><p>${error}</p>`);
				server.close();
				reject(new Error(`Spotify OAuth error: ${error}`));
				return;
			}

			if (!code) {
				res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
				res.end(`<h2>Missing authorization code</h2>`);
				return;
			}

			res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
			res.end(
				`<div style="font-family:system-ui,sans-serif;padding:2rem;max-width:480px;margin:0 auto">` +
					`<h2>Spotify authorized!</h2>` +
					`<p>You can close this tab and return to your terminal.</p></div>`
			);
			server.close();
			resolve({ code });
		});

		server.on('error', (err) => reject(err));
		server.listen(PORT);
	});
}

async function authorizeSpotify(env) {
	if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
		throw new Error('Missing SPOTIFY_CLIENT_ID or SPOTIFY_CLIENT_SECRET in .env');
	}

	const callbackPath = new URL(SPOTIFY_REDIRECT_URI).pathname;
	const authUrl = new URL('https://accounts.spotify.com/authorize');
	authUrl.searchParams.set('client_id', env.SPOTIFY_CLIENT_ID);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('redirect_uri', SPOTIFY_REDIRECT_URI);
	authUrl.searchParams.set('scope', 'user-read-currently-playing user-top-read');
	authUrl.searchParams.set('show_dialog', 'true');

	console.log('\n=== Spotify OAuth ===');
	console.log('Make sure your Spotify Developer Dashboard app has this Redirect URI added:');
	console.log(`  ${SPOTIFY_REDIRECT_URI}`);
	console.log('Opening Spotify authorization URL in your browser:');
	console.log(`  ${authUrl.toString()}\n`);

	const callbackPromise = waitForOAuthCallback(callbackPath);
	openBrowser(authUrl.toString());
	const { code } = await callbackPromise;

	const basicAuth = Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString('base64');
	const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
		method: 'POST',
		headers: {
			Authorization: `Basic ${basicAuth}`,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			redirect_uri: SPOTIFY_REDIRECT_URI,
		}),
	});

	if (!tokenRes.ok) {
		throw new Error(`Spotify token exchange failed (${tokenRes.status}): ${await tokenRes.text()}`);
	}

	const data = await tokenRes.json();
	if (!data.refresh_token) {
		throw new Error('Spotify response did not include a refresh_token');
	}

	upsertEnvKey(ROOT_ENV_PATH, 'SPOTIFY_REFRESH_TOKEN', data.refresh_token);
	console.log(`Updated SPOTIFY_REFRESH_TOKEN in .env (granted scope: ${data.scope || 'unknown'}).`);
}

async function main() {
	const env = parseEnvFile(ROOT_ENV_PATH);
	await authorizeSpotify(env);
	console.log('\nAll done! Next, run ./push-secrets.sh to upload the new token to Cloudflare.');
}

main().catch((err) => {
	console.error(`\nError: ${err.message}`);
	process.exit(1);
});
