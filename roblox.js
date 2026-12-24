// roblox.js: public Roblox web APIs (no key needed), cached so the site stays fast and polite.
const cache = new Map(); // key -> { at, ttl, value }

async function cached(key, ttlMs, fn) {
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
	try {
		const value = await fn();
		cache.set(key, { at: Date.now(), ttl: ttlMs, value });
		return value;
	} catch (err) {
		if (hit) return hit.value; // (Roblox down: the last good answer)
		return null;
	}
}

async function getJson(url, options = {}) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), 6000);
	try {
		const res = await fetch(url, { ...options, signal: ctrl.signal, headers: { accept: 'application/json', ...(options.headers || {}) } });
		if (!res.ok) throw new Error(url + ' -> ' + res.status);
		return await res.json();
	} finally {
		clearTimeout(timer);
	}
}

// name, visits, favourites, playing ... + likes
function gameInfo(universeId) {
	if (!universeId) return Promise.resolve(null);
	return cached('game:' + universeId, 120 * 1000, async () => {
		const [games, votes] = await Promise.all([
			getJson(`https://games.roblox.com/v1/games?universeIds=${universeId}`),
			getJson(`https://games.roblox.com/v1/games/votes?universeIds=${universeId}`).catch(() => null),
		]);
		const g = games && games.data && games.data[0];
		if (!g) return null;
		const v = votes && votes.data && votes.data[0];
		return {
			name: g.name,
			description: g.description,
			visits: g.visits,
			favorites: g.favoritedCount,
			playing: g.playing,
			maxPlayers: g.maxPlayers,
			created: g.created,
			updated: g.updated,
			rootPlaceId: g.rootPlaceId,
			upVotes: v ? v.upVotes : null,
			downVotes: v ? v.downVotes : null,
		};
	});
}

function gameImages(universeId) {
	if (!universeId) return Promise.resolve(null);
	return cached('img:' + universeId, 3600 * 1000, async () => {
		const [thumbs, icons] = await Promise.all([
			getJson(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${universeId}&countPerUniverse=3&size=768x432&format=Png&isCircular=false`).catch(() => null),
			getJson(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&size=512x512&format=Png&isCircular=false`).catch(() => null),
		]);
		const shots = (thumbs && thumbs.data && thumbs.data[0] && thumbs.data[0].thumbnails) || [];
		const icon = icons && icons.data && icons.data[0];
		return {
			thumbnails: shots.filter((t) => t.state === 'Completed').map((t) => t.imageUrl),
			icon: icon && icon.state === 'Completed' ? icon.imageUrl : null,
		};
	});
}

// universe of a place (when only the place id is known)
function universeOf(placeId) {
	if (!placeId) return Promise.resolve(null);
	return cached('uni:' + placeId, 24 * 3600 * 1000, async () => {
		const r = await getJson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
		return r && r.universeId ? r.universeId : null;
	});
}

// headshots for many players at once (cached per player)
const headCache = new Map();
async function headshots(userIds) {
	const out = {};
	const missing = [];
	for (const id of userIds) {
		const hit = headCache.get(id);
		if (hit && Date.now() - hit.at < 6 * 3600 * 1000) out[id] = hit.url;
		else missing.push(id);
	}
	for (let i = 0; i < missing.length; i += 100) {
		const chunk = missing.slice(i, i + 100);
		try {
			const r = await getJson(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${chunk.join(',')}&size=150x150&format=Png&isCircular=false`);
			for (const t of (r && r.data) || []) {
				if (t.state === 'Completed') {
					headCache.set(t.targetId, { at: Date.now(), url: t.imageUrl });
					out[t.targetId] = t.imageUrl;
				}
			}
		} catch {
			// (no pictures this time)
		}
	}
	return out;
}

// usernames for player ids the site only knows from data
async function usernames(userIds) {
	const out = {};
	for (let i = 0; i < userIds.length; i += 100) {
		const chunk = userIds.slice(i, i + 100);
		try {
			const r = await getJson('https://users.roblox.com/v1/users', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ userIds: chunk, excludeBannedUsers: false }),
			});
			for (const u of (r && r.data) || []) out[u.id] = { name: u.name, display: u.displayName };
		} catch {
			// (try again later)
		}
	}
	return out;
}

// a username -> id (for searching players the site hasn't seen yet)
async function idOf(username) {
	try {
		const r = await getJson('https://users.roblox.com/v1/usernames/users', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
		});
		const u = r && r.data && r.data[0];
		return u ? { id: u.id, name: u.name, display: u.displayName } : null;
	} catch {
		return null;
	}
}

module.exports = { gameInfo, gameImages, universeOf, headshots, usernames, idOf };
