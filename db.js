// db.js: everything the site keeps, in one SQLite file (DATA_DIR/site.db) on the Railway volume.
//  entries  = the game's data: the latest value of every data store key (standard 's' and ordered 'o')
//  history  = earlier values of each key (the last HISTORY_KEEP changes), so a bad save can be undone
//  logs     = every log the game sends (the same ones that go to Discord)
//  players, servers, universes, scans (full backups), restores, files, sessions, meta (settings)

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, 'data'));
fs.mkdirSync(path.join(DATA_DIR, 'files'), { recursive: true });

const db = new Database(path.join(DATA_DIR, 'site.db'));
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('cache_size = -32000');

const HISTORY_KEEP = 30;

db.exec(`
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS entries (
	kind TEXT NOT NULL,
	store TEXT NOT NULL,
	scope TEXT NOT NULL DEFAULT 'global',
	key TEXT NOT NULL,
	value TEXT,
	size INTEGER NOT NULL DEFAULT 0,
	user_id INTEGER,
	universe INTEGER,
	source TEXT,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (kind, store, scope, key)
);
CREATE INDEX IF NOT EXISTS entries_user ON entries(user_id);
CREATE INDEX IF NOT EXISTS entries_updated ON entries(updated_at);
CREATE TABLE IF NOT EXISTS history (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	kind TEXT NOT NULL, store TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL,
	value TEXT, saved_at INTEGER NOT NULL, source TEXT
);
CREATE INDEX IF NOT EXISTS history_key ON history(kind, store, scope, key, id);
CREATE TABLE IF NOT EXISTS logs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	at INTEGER NOT NULL, channel TEXT, title TEXT, body TEXT, fields TEXT,
	user_id INTEGER, user_name TEXT, server TEXT, universe INTEGER
);
CREATE INDEX IF NOT EXISTS logs_at ON logs(at);
CREATE INDEX IF NOT EXISTS logs_channel ON logs(channel, id);
CREATE INDEX IF NOT EXISTS logs_user ON logs(user_id, id);
CREATE TABLE IF NOT EXISTS players (
	user_id INTEGER PRIMARY KEY, name TEXT, display TEXT, first_seen INTEGER, last_seen INTEGER
);
CREATE INDEX IF NOT EXISTS players_name ON players(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS players_display ON players(display COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS servers (
	job_id TEXT PRIMARY KEY, universe INTEGER, place INTEGER, players TEXT, count INTEGER, max INTEGER,
	started_at INTEGER, seen_at INTEGER, private INTEGER DEFAULT 0, studio INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS universes (
	universe INTEGER PRIMARY KEY, place INTEGER, first_seen INTEGER, last_seen INTEGER, held INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS scans (
	id INTEGER PRIMARY KEY AUTOINCREMENT, universe INTEGER, job_id TEXT, started_at INTEGER, seen_at INTEGER,
	finished_at INTEGER, stores INTEGER DEFAULT 0, keys INTEGER DEFAULT 0, errors INTEGER DEFAULT 0, status TEXT
);
CREATE TABLE IF NOT EXISTS restores (
	id INTEGER PRIMARY KEY AUTOINCREMENT, universe INTEGER NOT NULL, mode TEXT NOT NULL, stores TEXT,
	created_at INTEGER NOT NULL, status TEXT NOT NULL, cursor INTEGER DEFAULT 0, total INTEGER DEFAULT 0,
	written INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
	job_id TEXT, lease_until INTEGER DEFAULT 0, finished_at INTEGER
);
CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT, size INTEGER, note TEXT, uploaded_at INTEGER);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER);
`);

const now = () => Date.now();

// ---------------------------------------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------------------------------------
const getMetaStmt = db.prepare('SELECT v FROM meta WHERE k = ?');
const setMetaStmt = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
function getMeta(k, fallback = null) {
	const row = getMetaStmt.get(k);
	return row ? row.v : fallback;
}
function setMeta(k, v) {
	setMetaStmt.run(k, v == null ? null : String(v));
}

const SETTING_DEFAULTS = {
	gameName: 'so upset rn',
	tagline: 'A late-night hangout on Roblox. Play pool, duel in Timebomb, beat your friends at chess.',
	placeId: '79624949707619',
	universeId: '10791953700',
	discordUrl: '',
	scanHours: '12',
	logDays: '60',
	publicPage: '0', // '1' = anyone can see the public page (leaderboards, Play button); '0' = only your devices
};
function settings() {
	const out = {};
	for (const k of Object.keys(SETTING_DEFAULTS)) out[k] = getMeta('setting:' + k, SETTING_DEFAULTS[k]);
	return out;
}
function saveSettings(input) {
	for (const k of Object.keys(SETTING_DEFAULTS)) {
		if (input[k] !== undefined) setMeta('setting:' + k, String(input[k]).slice(0, 500));
	}
}

// the key the game sends with every request (made here, shown in the admin page, pasted into the game)
function gameKey() {
	let key = process.env.GAME_KEY || getMeta('gameKey');
	if (!key) {
		// first start: the key that came with the code (.gamekey, the same one put in the game), else a new one
		let fromFile = '';
		try {
			fromFile = fs.readFileSync(path.join(__dirname, '.gamekey'), 'utf8').trim();
		} catch {}
		key = fromFile.length >= 24 ? fromFile : crypto.randomBytes(24).toString('base64url');
		setMeta('gameKey', key);
	}
	return key;
}
function newGameKey() {
	const key = crypto.randomBytes(24).toString('base64url');
	setMeta('gameKey', key);
	return key;
}

// the game whose saves count (a re-uploaded game is "held" until it's restored / linked)
function linkedUniverse() {
	const v = getMeta('linkedUniverse');
	return v ? Number(v) : null;
}
function linkUniverse(universe) {
	setMeta('linkedUniverse', universe);
	db.prepare('UPDATE universes SET held = 0 WHERE universe = ?').run(universe);
}

// ---------------------------------------------------------------------------------------------------------
// the game's data
// ---------------------------------------------------------------------------------------------------------
function guessUser(key, userIds) {
	if (Array.isArray(userIds) && userIds.length && Number(userIds[0]) > 0) return Number(userIds[0]);
	// a 4-12 digit number in the key (u123, u_123, TimePlayed123, 123_456...), not part of a longer one (transfer ids)
	const m = /(?<!\d)(\d{4,12})(?!\d)/.exec(String(key));
	return m ? Number(m[1]) : null;
}

db.prepare('UPDATE entries SET user_id = NULL WHERE user_id > 999999999999').run(); // (ids from long transfer numbers)

const getEntryStmt = db.prepare('SELECT value, updated_at, source FROM entries WHERE kind = ? AND store = ? AND scope = ? AND key = ?');
const upsertEntryStmt = db.prepare(`
INSERT INTO entries (kind, store, scope, key, value, size, user_id, universe, source, updated_at)
VALUES (@kind, @store, @scope, @key, @value, @size, @user_id, @universe, @source, @at)
ON CONFLICT(kind, store, scope, key) DO UPDATE SET
	value = excluded.value, size = excluded.size, user_id = COALESCE(excluded.user_id, entries.user_id),
	universe = excluded.universe, source = excluded.source, updated_at = excluded.updated_at`);
const deleteEntryStmt = db.prepare('DELETE FROM entries WHERE kind = ? AND store = ? AND scope = ? AND key = ?');
const addHistoryStmt = db.prepare('INSERT INTO history (kind, store, scope, key, value, saved_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)');
const trimHistoryStmt = db.prepare(`
DELETE FROM history WHERE kind = ? AND store = ? AND scope = ? AND key = ? AND id NOT IN (
	SELECT id FROM history WHERE kind = ? AND store = ? AND scope = ? AND key = ? ORDER BY id DESC LIMIT ${HISTORY_KEEP})`);

// one change: { kind: 's'|'o', store, scope, key, value (any JSON) | del: true, userIds }
// returns true if it changed anything. A scan never overwrites a newer live save.
function applyChange(item, source, universe, scanStartedAt) {
	const kind = item.kind === 'o' ? 'o' : 's';
	const store = String(item.store || '').slice(0, 200);
	const scope = String(item.scope || 'global').slice(0, 200);
	const key = String(item.key == null ? '' : item.key).slice(0, 200);
	if (!store || key === '') return false;
	const old = getEntryStmt.get(kind, store, scope, key);
	if (scanStartedAt && old && old.source === 'live' && old.updated_at > scanStartedAt) return false;
	const at = now();
	if (item.del) {
		if (!old) return false;
		deleteEntryStmt.run(kind, store, scope, key);
		addHistoryStmt.run(kind, store, scope, key, old.value, at, source);
		addHistoryStmt.run(kind, store, scope, key, null, at, source + ':deleted');
		trimHistoryStmt.run(kind, store, scope, key, kind, store, scope, key);
		return true;
	}
	const value = JSON.stringify(item.value === undefined ? null : item.value);
	if (old && old.value === value) {
		return false;
	}
	upsertEntryStmt.run({
		kind, store, scope, key, value, size: Buffer.byteLength(value), user_id: guessUser(key, item.userIds),
		universe: universe || null, source, at,
	});
	if (old) {
		addHistoryStmt.run(kind, store, scope, key, old.value, old.updated_at, old.source);
		trimHistoryStmt.run(kind, store, scope, key, kind, store, scope, key);
	}
	return true;
}

const applyChanges = db.transaction((items, source, universe, scanStartedAt) => {
	const changed = [];
	for (const item of items) {
		if (applyChange(item, source, universe, scanStartedAt)) changed.push(item);
	}
	return changed;
});

// ---------------------------------------------------------------------------------------------------------
// logs, players, servers
// ---------------------------------------------------------------------------------------------------------
const addLogStmt = db.prepare(`INSERT INTO logs (at, channel, title, body, fields, user_id, user_name, server, universe)
VALUES (@at, @channel, @title, @body, @fields, @user_id, @user_name, @server, @universe)`);
const addLogs = db.transaction((logs, server, universe) => {
	const out = [];
	for (const l of logs) {
		const row = {
			at: Number(l.at) > 0 ? Math.round(Number(l.at) * 1000) : now(),
			channel: String(l.ch || 'Other').slice(0, 60),
			title: l.t != null ? String(l.t).slice(0, 300) : null,
			body: l.d != null ? String(l.d).slice(0, 4000) : l.line != null ? String(l.line).slice(0, 1000) : null,
			fields: Array.isArray(l.f) && l.f.length ? JSON.stringify(l.f.slice(0, 25).map((f) => [String(f[0]).slice(0, 200), String(f[1]).slice(0, 1000)])) : null,
			user_id: Number(l.uid) > 0 ? Number(l.uid) : null,
			user_name: l.un ? String(l.un).slice(0, 60) : null,
			server: server || null,
			universe: universe || null,
		};
		row.id = addLogStmt.run(row).lastInsertRowid;
		out.push(row);
	}
	return out;
});

const seePlayerStmt = db.prepare(`INSERT INTO players (user_id, name, display, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(user_id) DO UPDATE SET name = COALESCE(excluded.name, players.name), display = COALESCE(excluded.display, players.display),
last_seen = MAX(COALESCE(players.last_seen, 0), excluded.last_seen), first_seen = COALESCE(players.first_seen, excluded.first_seen)`);
const namePlayerStmt = db.prepare(`INSERT INTO players (user_id, name, display) VALUES (?, ?, ?)
ON CONFLICT(user_id) DO UPDATE SET name = COALESCE(players.name, excluded.name), display = COALESCE(players.display, excluded.display)`);

const upsertServerStmt = db.prepare(`INSERT INTO servers (job_id, universe, place, players, count, max, started_at, seen_at, private, studio)
VALUES (@job_id, @universe, @place, @players, @count, @max, @started_at, @seen_at, @private, @studio)
ON CONFLICT(job_id) DO UPDATE SET players = excluded.players, count = excluded.count, max = excluded.max, seen_at = excluded.seen_at`);
const seeUniverseStmt = db.prepare(`INSERT INTO universes (universe, place, first_seen, last_seen, held) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(universe) DO UPDATE SET last_seen = excluded.last_seen, place = excluded.place`);

const heartbeat = db.transaction((s) => {
	const at = now();
	const players = Array.isArray(s.players) ? s.players.slice(0, 200) : [];
	for (const p of players) {
		if (Number(p[0]) > 0) seePlayerStmt.run(Number(p[0]), String(p[1] || '').slice(0, 40) || null, String(p[2] || '').slice(0, 40) || null, at, at);
	}
	if (s.universe) {
		const linked = linkedUniverse();
		seeUniverseStmt.run(s.universe, s.place || null, at, at, linked && linked !== s.universe ? 1 : 0);
	}
	if (s.jobId && !s.studio) {
		upsertServerStmt.run({
			job_id: String(s.jobId).slice(0, 80), universe: s.universe || null, place: s.place || null,
			players: JSON.stringify(players.map((p) => [Number(p[0]), String(p[1] || ''), String(p[2] || '')])),
			count: players.length, max: Number(s.maxPlayers) || null, started_at: Math.round(Number(s.startedAt) * 1000) || at,
			seen_at: at, private: s.privateServer ? 1 : 0, studio: 0,
		});
	}
});

function liveServers() {
	const cutoff = now() - 75 * 1000;
	db.prepare('DELETE FROM servers WHERE seen_at < ?').run(now() - 24 * 3600 * 1000);
	return db.prepare('SELECT * FROM servers WHERE seen_at > ? ORDER BY count DESC').all(cutoff).map((s) => ({ ...s, players: JSON.parse(s.players || '[]') }));
}

function endServer(jobId) {
	db.prepare('DELETE FROM servers WHERE job_id = ?').run(String(jobId));
}

// ---------------------------------------------------------------------------------------------------------
// housekeeping
// ---------------------------------------------------------------------------------------------------------
function prune() {
	const days = Math.max(1, Number(settings().logDays) || 60);
	db.prepare('DELETE FROM logs WHERE at < ?').run(now() - days * 86400 * 1000);
	db.prepare('DELETE FROM sessions WHERE expires < ?').run(now());
}

function dbSize() {
	try {
		let total = fs.statSync(path.join(DATA_DIR, 'site.db')).size;
		for (const extra of ['site.db-wal']) {
			if (fs.existsSync(path.join(DATA_DIR, extra))) total += fs.statSync(path.join(DATA_DIR, extra)).size;
		}
		return total;
	} catch {
		return 0;
	}
}

module.exports = {
	db, DATA_DIR, now, getMeta, setMeta, settings, saveSettings, gameKey, newGameKey, linkedUniverse, linkUniverse,
	applyChanges, guessUser, addLogs, heartbeat, liveServers, endServer, namePlayerStmt, prune, dbSize,
};
