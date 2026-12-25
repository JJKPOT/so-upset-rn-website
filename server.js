// server.js: the game's website. Public page + admin dashboard + the API the game talks to.
//
// The game (ServerScriptService.WebsiteSync) calls POST /api/game/sync every couple of seconds with:
//   server  = which server it is and who's in it (live player count)
//   data    = every data store save since the last call (copied the moment the game saves)
//   logs    = every log (the same ones that go to Discord)
// The answer tells it if a full backup is due (it then reads every data store and sends it all in batches)
// and if there's a restore to do into this game.
//
// Env: ADMIN_PASSWORD (required for the dashboard), PORT (Railway sets it), DATA_DIR (the volume, default /data),
//      GAME_KEY (optional: otherwise the site makes one; see Settings in the dashboard).

const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const multer = require('multer');
const store = require('./db');
const roblox = require('./roblox');

const { db, now } = store;
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').replace(/[\r\n]+$/, '');
const SESSION_DAYS = 14;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(compression());
app.use(cookieParser());
app.use((req, res, next) => {
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Referrer-Policy', 'same-origin');
	res.setHeader('X-Frame-Options', 'DENY');
	next();
});

// ---------------------------------------------------------------------------------------------------------
// live updates for the dashboard (Server-Sent Events)
// ---------------------------------------------------------------------------------------------------------
const streams = new Set();
function broadcast(type, data) {
	if (!streams.size) return;
	const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
	for (const res of streams) res.write(msg);
}
setInterval(() => {
	for (const res of streams) res.write(': ping\n\n');
}, 25000).unref();

// ---------------------------------------------------------------------------------------------------------
// the game's API
// ---------------------------------------------------------------------------------------------------------
function safeEqual(a, b) {
	const x = crypto.createHash('sha256').update(String(a)).digest();
	const y = crypto.createHash('sha256').update(String(b)).digest();
	return crypto.timingSafeEqual(x, y);
}

function gameAuth(req, res, next) {
	const key = req.get('x-game-key');
	if (!key || !safeEqual(key, store.gameKey())) return res.status(401).json({ error: 'wrong game key' });
	next();
}

const gameJson = express.json({ limit: '12mb', inflate: true });

// should this server run a full backup now? (one server at a time; every scanHours, or when asked from the dashboard)
function scanFor(universe, jobId) {
	if (!universe || universe !== store.linkedUniverse()) return null;
	const running = db.prepare("SELECT * FROM scans WHERE status = 'running' ORDER BY id DESC LIMIT 1").get();
	if (running) {
		if (now() - running.seen_at < 3 * 60 * 1000) return running.job_id === jobId ? running.id : null;
		db.prepare("UPDATE scans SET status = 'stopped' WHERE id = ?").run(running.id); // (its server went away)
	}
	const asked = store.getMeta('scanAsked') === '1';
	const last = db.prepare("SELECT finished_at FROM scans WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
	const hours = Math.max(1, Number(store.settings().scanHours) || 12);
	const due = asked || !last || now() - last.finished_at > hours * 3600 * 1000;
	if (!due) return null;
	store.setMeta('scanAsked', '0');
	const id = db.prepare("INSERT INTO scans (universe, job_id, started_at, seen_at, status) VALUES (?, ?, ?, ?, 'running')")
		.run(universe, jobId, now(), now()).lastInsertRowid;
	broadcast('scan', { id, status: 'running' });
	return id;
}

function restoreFor(universe) {
	if (!universe) return null;
	const job = db.prepare("SELECT id, mode, total, cursor FROM restores WHERE universe = ? AND status IN ('pending', 'running') ORDER BY id LIMIT 1").get(universe);
	return job || null;
}

app.post('/api/game/sync', gameAuth, gameJson, (req, res) => {
	const body = req.body || {};
	const s = body.server || {};
	const universe = Number(s.universe) || null;
	const jobId = s.jobId ? String(s.jobId) : null;

	// the first game to connect is the one whose saves count
	let linked = store.linkedUniverse();
	if (!linked && universe && !s.studio) {
		store.linkUniverse(universe);
		linked = universe;
		store.saveSettings({ universeId: String(universe), placeId: s.place ? String(s.place) : '' });
	}
	store.heartbeat({ ...s, universe, jobId });
	if (s.closing && jobId) store.endServer(jobId);

	let changed = [];
	let held = 0;
	if (Array.isArray(body.data) && body.data.length) {
		if (universe && universe === linked) {
			changed = store.applyChanges(body.data, 'live', universe);
		} else {
			held = body.data.length; // (a game that isn't linked yet can't overwrite the backup)
		}
	}
	let logs = [];
	if (Array.isArray(body.logs) && body.logs.length) logs = store.addLogs(body.logs, jobId ? jobId.slice(0, 8) : null, universe);

	if (changed.length) broadcast('data', changed.slice(0, 50).map((c) => ({ kind: c.kind === 'o' ? 'o' : 's', store: c.store, scope: c.scope || 'global', key: String(c.key), del: !!c.del })));
	if (logs.length) broadcast('logs', logs);
	broadcast('servers', { at: now() });

	res.json({
		ok: true,
		linked: universe === linked,
		held,
		scan: s.studio ? null : scanFor(universe, jobId),
		restore: restoreFor(universe),
		interval: 2,
	});
});

// a full backup, in batches
app.post('/api/game/scan', gameAuth, gameJson, (req, res) => {
	const body = req.body || {};
	const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(Number(body.id));
	if (!scan || scan.status !== 'running') return res.status(409).json({ error: 'no such backup running' });
	let changed = 0;
	if (Array.isArray(body.data) && body.data.length) changed = store.applyChanges(body.data, 'scan', scan.universe, scan.started_at).length;
	const keys = scan.keys + (Array.isArray(body.data) ? body.data.length : 0);
	if (body.done) {
		db.prepare("UPDATE scans SET keys = ?, stores = ?, errors = ?, seen_at = ?, finished_at = ?, status = 'done' WHERE id = ?")
			.run(keys, Number(body.stores) || 0, Number(body.errors) || 0, now(), now(), scan.id);
		broadcast('scan', { id: scan.id, status: 'done', keys });
	} else {
		db.prepare('UPDATE scans SET keys = ?, stores = ?, errors = ?, seen_at = ? WHERE id = ?')
			.run(keys, Number(body.stores) || scan.stores, Number(body.errors) || scan.errors, now(), scan.id);
		if (changed) broadcast('scan', { id: scan.id, status: 'running', keys });
	}
	res.json({ ok: true });
});

// a restore: the game claims the job, takes it in batches, and says how far it got
function restoreFilter(job) {
	const stores = job.stores ? JSON.parse(job.stores) : null;
	if (!stores || !stores.length) return { sql: '', args: [] };
	return { sql: ` AND store IN (${stores.map(() => '?').join(',')})`, args: stores };
}

app.post('/api/game/restore', gameAuth, gameJson, (req, res) => {
	const body = req.body || {};
	const universe = Number(body.universe) || 0;
	const jobId = String(body.jobId || '');
	const job = db.prepare('SELECT * FROM restores WHERE id = ?').get(Number(body.id));
	if (!job || job.universe !== universe || !['pending', 'running'].includes(job.status)) return res.json({ ok: false, stop: true });
	if (job.job_id && job.job_id !== jobId && job.lease_until > now()) return res.json({ ok: false, busy: true }); // (another server has it)

	if (body.progress) {
		const p = body.progress;
		db.prepare('UPDATE restores SET cursor = MAX(cursor, ?), written = written + ?, skipped = skipped + ?, failed = failed + ? WHERE id = ?')
			.run(Number(p.cursor) || 0, Number(p.written) || 0, Number(p.skipped) || 0, Number(p.failed) || 0, job.id);
	}
	const current = db.prepare('SELECT * FROM restores WHERE id = ?').get(job.id);
	const f = restoreFilter(current);
	const rows = db.prepare(`SELECT rowid AS r, kind, store, scope, key, value, user_id FROM entries WHERE rowid > ?${f.sql} ORDER BY rowid LIMIT 100`)
		.all(current.cursor, ...f.args);
	if (!rows.length) {
		db.prepare("UPDATE restores SET status = 'done', finished_at = ?, job_id = ? WHERE id = ?").run(now(), jobId, job.id);
		store.linkUniverse(universe); // (from now on this game's saves are the ones the site keeps)
		store.saveSettings({ universeId: String(universe) });
		broadcast('restore', { id: job.id, status: 'done' });
		return res.json({ ok: true, done: true });
	}
	db.prepare("UPDATE restores SET status = 'running', job_id = ?, lease_until = ? WHERE id = ?").run(jobId, now() + 90 * 1000, job.id);
	broadcast('restore', { id: job.id, status: 'running', cursor: current.cursor, written: current.written });
	res.json({
		ok: true,
		mode: current.mode,
		entries: rows.map((r) => ({ r: r.r, kind: r.kind, store: r.store, scope: r.scope, key: r.key, value: JSON.parse(r.value), user: r.user_id })),
	});
});

// ---------------------------------------------------------------------------------------------------------
// only your devices: the site (dashboard and public page) opens only on devices you've signed in on.
// The first device to sign in becomes yours; more are added with a one-time link from Settings. Every other
// device gets a plain "Not found". The game's own requests (above) don't need a device.
// ---------------------------------------------------------------------------------------------------------
db.exec(`
	CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, last_seen INTEGER);
	CREATE TABLE IF NOT EXISTS device_links (id TEXT PRIMARY KEY, expires INTEGER);
`);
const DEVICE_COOKIE = 'device';
const DEVICE_DAYS = 400;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// a new DEVICE_RESET value in Railway forgets every device (for when you lose yours): the next sign-in becomes yours
if (process.env.DEVICE_RESET && process.env.DEVICE_RESET !== store.getMeta('deviceReset')) {
	db.exec('DELETE FROM devices; DELETE FROM device_links; DELETE FROM sessions;');
	store.setMeta('deviceReset', process.env.DEVICE_RESET);
	console.log('every device was forgotten (DEVICE_RESET)');
}

const deviceCount = () => db.prepare('SELECT COUNT(*) AS n FROM devices').get().n;

function deviceOf(req) {
	const token = req.cookies && req.cookies[DEVICE_COOKIE];
	if (!token) return null;
	const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(hashToken(token));
	if (row && now() - (row.last_seen || 0) > 60 * 1000) db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(now(), row.id);
	return row || null;
}

function deviceName(req) {
	const ua = String(req.get('user-agent') || '');
	const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
	const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
	return os + ', ' + browser;
}

function trustDevice(req, res) {
	const token = crypto.randomBytes(32).toString('base64url');
	const id = hashToken(token);
	db.prepare('INSERT INTO devices (id, name, created_at, last_seen) VALUES (?, ?, ?, ?)').run(id, deviceName(req), now(), now());
	res.cookie(DEVICE_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: DEVICE_DAYS * 86400 * 1000, path: '/' });
	req.device = { id };
}

const notFound = (res) => res.status(404).type('text/plain').send('Not found');

app.get('/health', (req, res) => res.json({ ok: true, version: (process.env.RAILWAY_GIT_COMMIT_SHA || 'upload').slice(0, 7) }));

// a one-time link made in Settings > Add a device: opening it lets that device in (then sign in as usual)
app.get('/d/:token', (req, res) => {
	const id = hashToken(req.params.token);
	const link = db.prepare('SELECT * FROM device_links WHERE id = ?').get(id);
	if (!link || link.expires < now()) return notFound(res);
	db.prepare('DELETE FROM device_links WHERE id = ?').run(id);
	if (!deviceOf(req)) trustDevice(req, res);
	res.redirect('/admin');
});

const FIRST_DEVICE = new Set(['/admin', '/admin.html', '/admin.js', '/admin.css', '/style.css', '/api/admin/login', '/api/admin/logout', '/api/admin/me']);
const PUBLIC_PAGE = new Set(['/', '/index.html', '/site.js', '/style.css', '/api/public/summary']);
function hasSession(req) {
	const token = req.cookies && req.cookies.session;
	if (!token) return false;
	const row = db.prepare('SELECT expires FROM sessions WHERE token = ?').get(token);
	return !!row && row.expires > now();
}

app.use((req, res, next) => {
	req.device = deviceOf(req);
	if (req.device) return next();
	if (deviceCount() === 0) {
		// no device yet: a browser that's already signed in (with your password, before the lock) becomes yours
		if (hasSession(req)) {
			trustDevice(req, res);
			return next();
		}
		if (FIRST_DEVICE.has(req.path)) return next(); // (or the first one to sign in)
	}
	if (store.settings().publicPage === '1' && PUBLIC_PAGE.has(req.path)) return next();
	notFound(res);
});

// ---------------------------------------------------------------------------------------------------------
// admin login
// ---------------------------------------------------------------------------------------------------------
const attempts = new Map(); // ip -> { count, since }
function tooMany(ip) {
	const a = attempts.get(ip);
	if (!a || now() - a.since > 15 * 60 * 1000) return false;
	return a.count >= 8;
}

function adminAuth(req, res, next) {
	const token = req.cookies && req.cookies.session;
	if (token) {
		const row = db.prepare('SELECT expires FROM sessions WHERE token = ?').get(token);
		if (row && row.expires > now()) return next();
	}
	res.status(401).json({ error: 'sign in first' });
}

app.post('/api/admin/login', express.json(), (req, res) => {
	const ip = req.ip;
	if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Set ADMIN_PASSWORD in Railway (Variables) first.' });
	if (tooMany(ip)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
	const password = String((req.body && req.body.password) || '');
	if (!safeEqual(password, ADMIN_PASSWORD)) {
		const a = attempts.get(ip);
		attempts.set(ip, a && now() - a.since < 15 * 60 * 1000 ? { count: a.count + 1, since: a.since } : { count: 1, since: now() });
		return res.status(401).json({ error: 'Wrong password.' });
	}
	attempts.delete(ip);
	if (!req.device) trustDevice(req, res); // (only reachable with no device yet: this one becomes yours)
	const token = crypto.randomBytes(32).toString('base64url');
	db.prepare('INSERT INTO sessions (token, expires) VALUES (?, ?)').run(token, now() + SESSION_DAYS * 86400 * 1000);
	res.cookie('session', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 86400 * 1000, path: '/' });
	res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
	const token = req.cookies && req.cookies.session;
	if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
	res.clearCookie('session', { path: '/' });
	res.json({ ok: true });
});

app.get('/api/admin/me', adminAuth, (req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------------------------------------------------
// admin: overview, live stream
// ---------------------------------------------------------------------------------------------------------
app.get('/api/admin/stream', adminAuth, (req, res) => {
	res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
	res.flushHeaders();
	res.write('retry: 3000\n\n');
	streams.add(res);
	req.on('close', () => streams.delete(res));
});

app.get('/api/admin/overview', adminAuth, (req, res) => {
	const counts = db.prepare('SELECT COUNT(*) AS keys, COUNT(DISTINCT kind || store || scope) AS stores, COALESCE(SUM(size), 0) AS bytes FROM entries').get();
	const lastSave = db.prepare("SELECT MAX(updated_at) AS at FROM entries WHERE source = 'live'").get().at;
	const lastLog = db.prepare('SELECT MAX(at) AS at FROM logs').get().at;
	const dayAgo = now() - 86400 * 1000;
	const logsToday = db.prepare('SELECT COUNT(*) AS n FROM logs WHERE at > ?').get(dayAgo).n;
	const savesToday = db.prepare('SELECT COUNT(*) AS n FROM entries WHERE updated_at > ?').get(dayAgo).n;
	const players = db.prepare('SELECT COUNT(*) AS n FROM (SELECT user_id FROM entries WHERE user_id IS NOT NULL UNION SELECT user_id FROM players)').get().n;
	const scans = db.prepare('SELECT * FROM scans ORDER BY id DESC LIMIT 8').all();
	const recent = db.prepare('SELECT kind, store, scope, key, user_id, updated_at, size, source FROM entries ORDER BY updated_at DESC LIMIT 12').all();
	const servers = store.liveServers();
	const linked = store.linkedUniverse();
	const held = db.prepare('SELECT * FROM universes WHERE held = 1 AND last_seen > ? ORDER BY last_seen DESC').all(now() - 7 * 86400 * 1000);
	res.json({
		keys: counts.keys, stores: counts.stores, bytes: counts.bytes, dbBytes: store.dbSize(), lastSave, lastLog, logsToday, savesToday,
		players, scans, recent, servers, linked, held, scanAsked: store.getMeta('scanAsked') === '1', settings: store.settings(),
	});
});

app.get('/api/admin/activity', adminAuth, async (req, res) => {
	const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 40));
	const saves = db.prepare(`SELECT e.kind, e.store, e.scope, e.key, e.user_id, e.updated_at AS at, e.source, p.name, p.display
		FROM entries e LEFT JOIN players p ON p.user_id = e.user_id ORDER BY e.updated_at DESC LIMIT ?`).all(limit)
		.map((r) => ({ type: 'save', ...r }));
	const logs = db.prepare('SELECT id, channel, at, title, body, user_id, user_name FROM logs ORDER BY id DESC LIMIT ?').all(limit)
		.map((r) => ({ type: 'log', ...r }));
	const items = saves.concat(logs).sort((a, b) => b.at - a.at).slice(0, limit);
	const heads = await roblox.headshots([...new Set(items.map((i) => i.user_id).filter(Boolean))]);
	res.json(items.map((i) => ({ ...i, headshot: (i.user_id && heads[i.user_id]) || null })));
});

app.get('/api/admin/live', adminAuth, async (req, res) => {
	const servers = store.liveServers();
	const ids = [...new Set(servers.flatMap((s) => s.players.map((p) => Number(p[0]))))];
	const heads = await roblox.headshots(ids);
	res.json(servers.map((s) => ({ ...s, players: s.players.map((p) => ({ id: p[0], name: p[1], display: p[2], headshot: heads[p[0]] || null })) })));
});

app.post('/api/admin/scan', adminAuth, (req, res) => {
	store.setMeta('scanAsked', '1');
	res.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------------------
// admin: the data
// ---------------------------------------------------------------------------------------------------------
app.get('/api/admin/stores', adminAuth, (req, res) => {
	res.json(db.prepare(`SELECT kind, store, scope, COUNT(*) AS keys, SUM(size) AS bytes, MAX(updated_at) AS updated
		FROM entries GROUP BY kind, store, scope ORDER BY kind DESC, store`).all());
});

app.get('/api/admin/keys', adminAuth, (req, res) => {
	const { kind = 's', store: name = '', scope = 'global', q = '' } = req.query;
	const offset = Math.max(0, Number(req.query.offset) || 0);
	const like = '%' + String(q).replace(/[%_]/g, '') + '%';
	const rows = db.prepare(`SELECT e.key, e.size, e.updated_at, e.user_id, e.source, p.name FROM entries e LEFT JOIN players p ON p.user_id = e.user_id
		WHERE e.kind = ? AND e.store = ? AND e.scope = ? AND (e.key LIKE ? OR p.name LIKE ?)
		ORDER BY e.updated_at DESC LIMIT 100 OFFSET ?`).all(kind, name, scope, like, like, offset);
	res.json(rows);
});

app.get('/api/admin/entry', adminAuth, (req, res) => {
	const { kind = 's', store: name = '', scope = 'global', key = '' } = req.query;
	const entry = db.prepare('SELECT * FROM entries WHERE kind = ? AND store = ? AND scope = ? AND key = ?').get(kind, name, scope, key);
	const history = db.prepare('SELECT id, saved_at, source, LENGTH(value) AS size FROM history WHERE kind = ? AND store = ? AND scope = ? AND key = ? ORDER BY id DESC LIMIT 30')
		.all(kind, name, scope, key);
	res.json({ entry: entry ? { ...entry, value: JSON.parse(entry.value) } : null, history });
});

app.get('/api/admin/history/:id', adminAuth, (req, res) => {
	const row = db.prepare('SELECT * FROM history WHERE id = ?').get(Number(req.params.id));
	if (!row) return res.status(404).json({ error: 'not found' });
	res.json({ ...row, value: row.value == null ? null : JSON.parse(row.value) });
});

// put an earlier value back (the site's copy; the game gets it with the next restore)
app.post('/api/admin/history/:id/use', adminAuth, (req, res) => {
	const row = db.prepare('SELECT * FROM history WHERE id = ?').get(Number(req.params.id));
	if (!row || row.value == null) return res.status(404).json({ error: 'not found' });
	store.applyChanges([{ kind: row.kind, store: row.store, scope: row.scope, key: row.key, value: JSON.parse(row.value) }], 'restored', store.linkedUniverse());
	res.json({ ok: true });
});

// players
async function nameUnknownPlayers() {
	const ids = db.prepare(`SELECT DISTINCT e.user_id AS id FROM entries e LEFT JOIN players p ON p.user_id = e.user_id
		WHERE e.user_id IS NOT NULL AND p.name IS NULL LIMIT 500`).all().map((r) => r.id);
	if (!ids.length) return;
	const names = await roblox.usernames(ids);
	for (const id of ids) if (names[id]) store.namePlayerStmt.run(id, names[id].name, names[id].display);
}
setTimeout(() => nameUnknownPlayers().catch(() => {}), 15 * 1000).unref();
setInterval(() => nameUnknownPlayers().catch(() => {}), 2 * 60 * 1000).unref();

const PLAYER_STATS = `
	(SELECT json_extract(value, '$.Coins') FROM entries WHERE kind = 's' AND store = 'ShopData_v1' AND key = 'u' || ids.user_id LIMIT 1) AS xol,
	(SELECT CAST(value AS INTEGER) FROM entries WHERE kind = 'o' AND store = 'TopTimePlayed' AND key = 'TimePlayed' || ids.user_id LIMIT 1) AS minutes,
	(SELECT CAST(value AS INTEGER) FROM entries WHERE kind = 'o' AND store = 'DonationBoard_Donated_v1' AND key = CAST(ids.user_id AS TEXT) LIMIT 1) AS donated,
	(SELECT COUNT(*) FROM entries e WHERE e.user_id = ids.user_id) AS keys,
	(SELECT MAX(updated_at) FROM entries e WHERE e.user_id = ids.user_id) AS saved`;
const PLAYER_SORTS = {
	recent: 'COALESCE(p.last_seen, 0) DESC, COALESCE(saved, 0) DESC',
	xol: 'COALESCE(xol, 0) DESC',
	time: 'COALESCE(minutes, 0) DESC',
	donated: 'COALESCE(donated, 0) DESC',
};

function onlineIds() {
	const out = new Map();
	for (const s of store.liveServers()) for (const p of s.players) out.set(Number(p[0]), s.job_id);
	return out;
}

app.get('/api/admin/players', adminAuth, async (req, res) => {
	const q = String(req.query.q || '').trim();
	const sort = PLAYER_SORTS[req.query.sort] || PLAYER_SORTS.recent;
	const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 300));
	let rows;
	if (!q) {
		// everyone the site knows: seen in a server, or with saved data
		rows = db.prepare(`
			WITH ids AS (SELECT user_id FROM entries WHERE user_id IS NOT NULL UNION SELECT user_id FROM players)
			SELECT ids.user_id, p.name, p.display, p.first_seen, p.last_seen, ${PLAYER_STATS}
			FROM ids LEFT JOIN players p ON p.user_id = ids.user_id
			ORDER BY ${sort} LIMIT ${limit}`).all();
	} else {
		const like = '%' + q.replace(/[%_]/g, '') + '%';
		rows = db.prepare(`
			WITH ids AS (SELECT user_id FROM players WHERE name LIKE ? OR display LIKE ? OR CAST(user_id AS TEXT) = ?
				UNION SELECT user_id FROM entries WHERE CAST(user_id AS TEXT) = ?)
			SELECT ids.user_id, p.name, p.display, p.first_seen, p.last_seen, ${PLAYER_STATS}
			FROM ids LEFT JOIN players p ON p.user_id = ids.user_id
			ORDER BY ${sort} LIMIT ${limit}`).all(like, like, q, q);
		if (!rows.length && !/^\d+$/.test(q)) {
			const found = await roblox.idOf(q);
			if (found) rows = [{ user_id: found.id, name: found.name, display: found.display }];
		}
	}
	const online = onlineIds();
	const heads = await roblox.headshots(rows.map((r) => r.user_id));
	res.json(rows.map((r) => ({ ...r, online: online.has(r.user_id), headshot: heads[r.user_id] || null })));
});

app.get('/api/admin/player/:id', adminAuth, async (req, res) => {
	const id = Number(req.params.id);
	let player = db.prepare('SELECT * FROM players WHERE user_id = ?').get(id);
	if (!player || !player.name) {
		const names = await roblox.usernames([id]);
		if (names[id]) {
			store.namePlayerStmt.run(id, names[id].name, names[id].display);
			player = db.prepare('SELECT * FROM players WHERE user_id = ?').get(id);
		}
	}
	const entries = db.prepare('SELECT kind, store, scope, key, value, size, updated_at, source FROM entries WHERE user_id = ? ORDER BY store').all(id)
		.map((e) => ({ ...e, value: JSON.parse(e.value) }));
	const logs = db.prepare('SELECT * FROM logs WHERE user_id = ? ORDER BY id DESC LIMIT 80').all(id);
	// tips they sent or got (those keys are transfer ids, not player ids)
	const tips = db.prepare(`SELECT value FROM entries WHERE store = 'RobuxTipTransfers_v1'
		AND (json_extract(value, '$.From') = ? OR json_extract(value, '$.To') = ?)
		ORDER BY json_extract(value, '$.At') DESC LIMIT 100`).all(id, id).map((r) => JSON.parse(r.value));
	const heads = await roblox.headshots([id]);
	const server = onlineIds().get(id) || null;
	res.json({ player: player || { user_id: id }, headshot: heads[id] || null, entries, logs, tips, online: !!server, server });
});

// logs
app.get('/api/admin/logs', adminAuth, (req, res) => {
	const channel = String(req.query.channel || '');
	const q = String(req.query.q || '').trim();
	const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
	const where = ['id < ?'];
	const args = [before];
	if (channel) {
		where.push('channel = ?');
		args.push(channel);
	}
	if (q) {
		const like = '%' + q.replace(/[%_]/g, '') + '%';
		where.push('(title LIKE ? OR body LIKE ? OR user_name LIKE ? OR fields LIKE ?)');
		args.push(like, like, like, like);
	}
	res.json(db.prepare(`SELECT * FROM logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 150`).all(...args));
});

app.get('/api/admin/channels', adminAuth, (req, res) => {
	res.json(db.prepare('SELECT channel, COUNT(*) AS n, MAX(at) AS last FROM logs GROUP BY channel ORDER BY last DESC').all());
});

app.get('/api/admin/servers', adminAuth, (req, res) => res.json(store.liveServers()));

// ---------------------------------------------------------------------------------------------------------
// admin: restores (into a re-uploaded game)
// ---------------------------------------------------------------------------------------------------------
app.get('/api/admin/restores', adminAuth, (req, res) => {
	res.json({
		restores: db.prepare('SELECT * FROM restores ORDER BY id DESC LIMIT 20').all(),
		universes: db.prepare('SELECT * FROM universes ORDER BY last_seen DESC LIMIT 20').all(),
		linked: store.linkedUniverse(),
		stores: db.prepare('SELECT DISTINCT store FROM entries ORDER BY store').all().map((r) => r.store),
	});
});

app.post('/api/admin/restores', adminAuth, express.json(), (req, res) => {
	const universe = Number(req.body && req.body.universe);
	const mode = req.body && req.body.mode === 'overwrite' ? 'overwrite' : 'missing';
	const stores = Array.isArray(req.body && req.body.stores) ? req.body.stores.map(String).slice(0, 500) : null;
	if (!universe) return res.status(400).json({ error: 'Pick the game to restore into.' });
	const f = restoreFilter({ stores: stores && stores.length ? JSON.stringify(stores) : null });
	const total = db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE 1 = 1${f.sql}`).get(...f.args).n;
	db.prepare("UPDATE restores SET status = 'cancelled' WHERE universe = ? AND status IN ('pending', 'running')").run(universe);
	const id = db.prepare("INSERT INTO restores (universe, mode, stores, created_at, status, total) VALUES (?, ?, ?, ?, 'pending', ?)")
		.run(universe, mode, stores && stores.length ? JSON.stringify(stores) : null, now(), total).lastInsertRowid;
	broadcast('restore', { id, status: 'pending' });
	res.json({ ok: true, id, total });
});

app.post('/api/admin/restores/:id/cancel', adminAuth, (req, res) => {
	db.prepare("UPDATE restores SET status = 'cancelled' WHERE id = ? AND status IN ('pending', 'running')").run(Number(req.params.id));
	broadcast('restore', { id: Number(req.params.id), status: 'cancelled' });
	res.json({ ok: true });
});

app.post('/api/admin/link', adminAuth, express.json(), (req, res) => {
	const universe = Number(req.body && req.body.universe);
	if (!universe) return res.status(400).json({ error: 'Pick a game.' });
	store.linkUniverse(universe);
	store.saveSettings({ universeId: String(universe) });
	res.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------------------
// admin: files (place files, anything worth keeping)
// ---------------------------------------------------------------------------------------------------------
const upload = multer({ dest: path.join(store.DATA_DIR, 'files'), limits: { fileSize: 500 * 1024 * 1024 } });

app.get('/api/admin/files', adminAuth, (req, res) => res.json(db.prepare('SELECT * FROM files ORDER BY uploaded_at DESC').all()));

app.post('/api/admin/files', adminAuth, upload.single('file'), (req, res) => {
	if (!req.file) return res.status(400).json({ error: 'No file.' });
	const id = path.basename(req.file.path);
	db.prepare('INSERT INTO files (id, name, size, note, uploaded_at) VALUES (?, ?, ?, ?, ?)')
		.run(id, String(req.file.originalname).slice(0, 200), req.file.size, String((req.body && req.body.note) || '').slice(0, 300), now());
	res.json({ ok: true, id });
});

app.get('/api/admin/files/:id', adminAuth, (req, res) => {
	const row = db.prepare('SELECT * FROM files WHERE id = ?').get(String(req.params.id));
	if (!row) return res.status(404).end();
	res.download(path.join(store.DATA_DIR, 'files', path.basename(row.id)), row.name);
});

app.delete('/api/admin/files/:id', adminAuth, (req, res) => {
	const row = db.prepare('SELECT * FROM files WHERE id = ?').get(String(req.params.id));
	if (!row) return res.status(404).end();
	fs.rm(path.join(store.DATA_DIR, 'files', path.basename(row.id)), { force: true }, () => {});
	db.prepare('DELETE FROM files WHERE id = ?').run(row.id);
	res.json({ ok: true });
});

// ---------------------------------------------------------------------------------------------------------
// admin: export / import (a copy of everything, to keep somewhere else or move hosts)
// ---------------------------------------------------------------------------------------------------------
app.get('/api/admin/export', adminAuth, (req, res) => {
	const withLogs = req.query.logs === '1';
	const stamp = new Date().toISOString().slice(0, 10);
	res.setHeader('Content-Type', 'application/json');
	res.setHeader('Content-Disposition', `attachment; filename="game-backup-${stamp}.json"`);
	res.write(`{"version":1,"exportedAt":${now()},"linkedUniverse":${JSON.stringify(store.linkedUniverse())},"settings":${JSON.stringify(store.settings())},"entries":[`);
	let first = true;
	for (const e of db.prepare('SELECT kind, store, scope, key, value, user_id, updated_at FROM entries').iterate()) {
		res.write((first ? '' : ',') + `{"kind":${JSON.stringify(e.kind)},"store":${JSON.stringify(e.store)},"scope":${JSON.stringify(e.scope)},"key":${JSON.stringify(e.key)},"user":${e.user_id || 'null'},"at":${e.updated_at},"value":${e.value}}`);
		first = false;
	}
	res.write('],"players":[');
	first = true;
	for (const p of db.prepare('SELECT * FROM players').iterate()) {
		res.write((first ? '' : ',') + JSON.stringify(p));
		first = false;
	}
	res.write(']');
	if (withLogs) {
		res.write(',"logs":[');
		first = true;
		for (const l of db.prepare('SELECT * FROM logs ORDER BY id').iterate()) {
			res.write((first ? '' : ',') + JSON.stringify(l));
			first = false;
		}
		res.write(']');
	}
	res.end('}');
});

const importUpload = multer({ dest: path.join(store.DATA_DIR, 'tmp'), limits: { fileSize: 1024 * 1024 * 1024 } });
app.post('/api/admin/import', adminAuth, importUpload.single('file'), (req, res) => {
	if (!req.file) return res.status(400).json({ error: 'No file.' });
	try {
		const data = JSON.parse(fs.readFileSync(req.file.path, 'utf8'));
		const entries = Array.isArray(data.entries) ? data.entries : [];
		const changed = store.applyChanges(entries.map((e) => ({ kind: e.kind, store: e.store, scope: e.scope, key: e.key, value: e.value, userIds: e.user ? [e.user] : null })), 'import', store.linkedUniverse());
		const addPlayers = db.transaction((list) => {
			for (const p of list) {
				if (p.user_id) db.prepare(`INSERT INTO players (user_id, name, display, first_seen, last_seen) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO NOTHING`)
					.run(p.user_id, p.name || null, p.display || null, p.first_seen || null, p.last_seen || null);
			}
		});
		addPlayers(Array.isArray(data.players) ? data.players : []);
		res.json({ ok: true, entries: entries.length, changed: changed.length });
	} catch (err) {
		res.status(400).json({ error: "That file isn't a backup from this site." });
	} finally {
		fs.rm(req.file.path, { force: true }, () => {});
	}
});

// ---------------------------------------------------------------------------------------------------------
// admin: your devices
// ---------------------------------------------------------------------------------------------------------
app.get('/api/admin/devices', adminAuth, (req, res) => {
	const rows = db.prepare('SELECT id, name, created_at, last_seen FROM devices ORDER BY created_at').all();
	res.json(rows.map((d) => ({ ...d, current: !!req.device && d.id === req.device.id })));
});

app.delete('/api/admin/devices/:id', adminAuth, (req, res) => {
	if (deviceCount() <= 1) return res.status(400).json({ error: "This is your only device. Add another one first." });
	db.prepare('DELETE FROM devices WHERE id = ?').run(req.params.id);
	if (req.device && req.device.id === req.params.id) res.clearCookie(DEVICE_COOKIE, { path: '/' });
	res.json({ ok: true });
});

app.post('/api/admin/devices/link', adminAuth, (req, res) => {
	db.prepare('DELETE FROM device_links WHERE expires < ?').run(now());
	const token = crypto.randomBytes(24).toString('base64url');
	const minutes = 15;
	db.prepare('INSERT INTO device_links (id, expires) VALUES (?, ?)').run(hashToken(token), now() + minutes * 60 * 1000);
	res.json({ url: req.protocol + '://' + req.get('host') + '/d/' + token, minutes });
});

// ---------------------------------------------------------------------------------------------------------
// admin: settings
// ---------------------------------------------------------------------------------------------------------
app.get('/api/admin/settings', adminAuth, (req, res) => {
	res.json({ settings: store.settings(), gameKey: store.gameKey(), keyFromEnv: !!process.env.GAME_KEY, linked: store.linkedUniverse() });
});

app.post('/api/admin/settings', adminAuth, express.json(), (req, res) => {
	store.saveSettings(req.body || {});
	publicCache = null;
	res.json({ ok: true, settings: store.settings() });
});

app.post('/api/admin/gamekey', adminAuth, (req, res) => {
	if (process.env.GAME_KEY) return res.status(400).json({ error: 'The game key comes from the GAME_KEY variable in Railway: change it there.' });
	res.json({ ok: true, gameKey: store.newGameKey() });
});

// ---------------------------------------------------------------------------------------------------------
// the public page's data
// ---------------------------------------------------------------------------------------------------------
const BOARDS = [
	{ id: 'donated', label: 'Donated', store: 'DonationBoard_Donated_v1', kind: 'o', format: 'robux' },
	{ id: 'raised', label: 'Raised', store: 'DonationBoard_Raised_v1', kind: 'o', format: 'robux' },
	{ id: 'time', label: 'Time played', store: 'TopTimePlayed', kind: 'o', format: 'minutes' },
	{ id: 'pool', label: 'Pool wins', store: 'PoolWins_v1', kind: 's', format: 'number' },
	{ id: 'timebomb', label: 'Timebomb wins', store: 'TimebombWins_AllTime_v1', kind: 'o', format: 'number' },
	{ id: 'chess', label: 'Chess wins', store: 'ChessWins_AllTime_v1', kind: 'o', format: 'number' },
];

let publicCache = null;
async function publicSummary() {
	if (publicCache && now() - publicCache.at < 20 * 1000) return publicCache.value;
	const st = store.settings();
	let universeId = Number(st.universeId) || store.linkedUniverse();
	if (!universeId && st.placeId) universeId = await roblox.universeOf(st.placeId);
	const [game, images] = await Promise.all([roblox.gameInfo(universeId), roblox.gameImages(universeId)]);
	const linkedNow = store.linkedUniverse();
	const servers = store.liveServers().filter((s) => !s.private && (!linkedNow || s.universe === linkedNow));

	const boards = [];
	const ids = new Set();
	for (const b of BOARDS) {
		const rows = db.prepare(`SELECT user_id, CAST(value AS REAL) AS v FROM entries WHERE kind = ? AND store = ? AND user_id IS NOT NULL
			AND json_valid(value) AND json_type(value) IN ('integer', 'real') ORDER BY v DESC LIMIT 10`).all(b.kind, b.store);
		if (rows.length) {
			boards.push({ id: b.id, label: b.label, format: b.format, rows: rows.map((r) => ({ id: r.user_id, value: r.v })) });
			rows.forEach((r) => ids.add(r.user_id));
		}
	}
	// names for everyone on a board
	const idList = [...ids];
	const known = new Map();
	for (const r of idList.length ? db.prepare(`SELECT user_id, name, display FROM players WHERE user_id IN (${idList.map(() => '?').join(',')})`).all(...idList) : []) {
		if (r.name) known.set(r.user_id, r);
	}
	const unknown = idList.filter((id) => !known.has(id));
	if (unknown.length) {
		const names = await roblox.usernames(unknown);
		for (const [id, n] of Object.entries(names)) {
			store.namePlayerStmt.run(Number(id), n.name, n.display);
			known.set(Number(id), { user_id: Number(id), name: n.name, display: n.display });
		}
	}
	const heads = await roblox.headshots(idList);
	for (const b of boards) {
		for (const r of b.rows) {
			const p = known.get(r.id);
			r.name = p ? p.name : String(r.id);
			r.display = p ? p.display || p.name : String(r.id);
			r.headshot = heads[r.id] || null;
		}
	}

	const value = {
		gameName: st.gameName,
		tagline: st.tagline,
		placeId: Number(st.placeId) || (game && game.rootPlaceId) || null,
		discordUrl: st.discordUrl || null,
		live: { players: servers.reduce((n, s) => n + s.count, 0), servers: servers.length },
		game,
		images,
		boards,
	};
	publicCache = { at: now(), value };
	return value;
}

app.get('/api/public/summary', async (req, res) => {
	try {
		res.set('Cache-Control', 'public, max-age=15');
		res.json(await publicSummary());
	} catch (err) {
		res.status(500).json({ error: 'try again' });
	}
});

// ---------------------------------------------------------------------------------------------------------
// pages
// ---------------------------------------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, extensions: ['html'] })); // (no caching: every visit goes past the device check)
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', 'index.html')));

// housekeeping
setInterval(store.prune, 3600 * 1000).unref();
store.prune();
store.gameKey(); // (makes one on first start)

app.listen(PORT, () => {
	console.log(`site on :${PORT}  data in ${store.DATA_DIR}${ADMIN_PASSWORD ? '' : '  (set ADMIN_PASSWORD to use the dashboard)'}`);
});
