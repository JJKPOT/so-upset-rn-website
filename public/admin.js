// The staff dashboard: home, players, logs, every data store key, backups and restore, files, settings.
// Updates live from /api/admin/stream while it's open.
(() => {
	const $ = (id) => document.getElementById(id);
	const main = $('main');
	const whole = new Intl.NumberFormat('en');

	// ------------------------------------------------------------------------------------------------------
	// helpers
	// ------------------------------------------------------------------------------------------------------
	function h(tag, props, ...kids) {
		const node = document.createElement(tag);
		if (props) {
			for (const [k, v] of Object.entries(props)) {
				if (v == null || v === false) continue;
				if (k === 'text') node.textContent = v;
				else if (k === 'html') node.innerHTML = v;
				else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
				else if (k === 'class') node.className = v;
				else node.setAttribute(k, v === true ? '' : v);
			}
		}
		for (const kid of kids.flat(Infinity)) {
			if (kid == null || kid === false) continue;
			node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
		}
		return node;
	}

	async function api(path, opts = {}) {
		const res = await fetch(path, {
			credentials: 'same-origin',
			...opts,
			headers: opts.body && !(opts.body instanceof FormData) ? { 'content-type': 'application/json', ...(opts.headers || {}) } : opts.headers,
			body: opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
		});
		if (res.status === 401) {
			showLogin();
			throw new Error('signed out');
		}
		const data = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(data.error || 'Something went wrong (' + res.status + ').');
		return data;
	}

	let toastTimer;
	function toast(text) {
		document.querySelectorAll('.toast').forEach((t) => t.remove());
		const t = h('div', { class: 'toast', role: 'status', text });
		document.body.append(t);
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => t.remove(), 3800);
	}

	function ago(ms) {
		if (!ms) return 'never';
		const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
		if (s < 10) return 'just now';
		if (s < 60) return s + ' s ago';
		const m = Math.round(s / 60);
		if (m < 60) return m + ' min ago';
		const hr = Math.round(m / 60);
		if (hr < 48) return hr + ' h ago';
		return Math.round(hr / 24) + ' days ago';
	}

	function when(ms) {
		if (!ms) return '';
		const d = new Date(ms);
		const today = new Date().toDateString() === d.toDateString();
		return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
	}

	function bytes(n) {
		if (!n) return '0 KB';
		if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
		if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
		return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
	}

	function minutes(m) {
		m = Math.round(Number(m) || 0);
		if (m < 60) return m + 'm';
		const hrs = Math.floor(m / 60);
		return whole.format(hrs) + 'h' + (m % 60 && hrs < 100 ? ' ' + (m % 60) + 'm' : '');
	}

	const robux = (n) => 'R$ ' + whole.format(Math.round(Number(n) || 0));

	function esc(s) {
		return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
	}

	// JSON with colours (escaped first, so it's safe)
	function jsonBlock(value) {
		const text = esc(JSON.stringify(value, null, 2) ?? 'null');
		const html = text.replace(/(&quot;(?:[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, (m, str, colon, lit, num) => {
			if (str) return colon ? `<span class="k">${str}</span>${colon}` : `<span class="s">${str}</span>`;
			if (lit) return `<span class="b">${lit}</span>`;
			return `<span class="n">${num}</span>`;
		});
		return h('pre', { class: 'json', html });
	}

	function download(name, value) {
		const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
		const a = h('a', { href: URL.createObjectURL(blob), download: name });
		document.body.append(a);
		a.click();
		setTimeout(() => {
			URL.revokeObjectURL(a.href);
			a.remove();
		}, 500);
	}

	function face(url, size = 40) {
		return url
			? h('img', { class: 'face', src: url, alt: '', width: size, height: size, loading: 'lazy', style: `width:${size}px;height:${size}px` })
			: h('span', { class: 'face', style: `width:${size}px;height:${size}px` });
	}

	function initials(text) {
		const words = String(text || '?').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/);
		return ((words[0] || '?')[0] + (words[1] ? words[1][0] : (words[0] || '')[1] || '')).toUpperCase();
	}

	// names people use for the game's data stores
	const STORE_NAMES = {
		ShopData_v1: 'Shop', Recovered_ShopData_v1: 'Shop (recovered copy)', PlayerSettings_v1: 'Settings', TimebombStats_v1: 'Timebomb stats',
		PoolWins_v1: 'Pool wins', PurchaseHistory_v1: 'Purchases', DonatedRaised: 'Donated and raised', GamepassToolsData: 'Gamepass tool',
		GiftedPasses_v1: 'Gifted passes', LarpPack_v1: 'Larping Pack', LimitedOverride_v1: 'Limited values', RobuxTipTransfers_v1: 'Tip transfer',
		TopTimePlayed: 'Time played', DonationBoard_Donated_v1: 'Donated', DonationBoard_Raised_v1: 'Raised', DonationBoard_ToGame_v1: 'Donated to the game',
		DonationBoard_ToPlayers_v1: 'Donated to players', DonationBoard_Live_v1: 'Live donations', LiveDonationsBoard_v1: 'Live donations', TopSpenders_v1: 'Top spenders',
		ChessWins_AllTime_v1: 'Chess wins', ChessWins_Monthly_v1: 'Chess wins this month', ChessWins_Daily_v1: 'Chess wins today',
		TimebombWins_AllTime_v1: 'Timebomb wins', TimebombWins_Monthly_v1: 'Timebomb wins this month', TimebombWins_Daily_v1: 'Timebomb wins today',
		TimebombFFAKills_v1: 'Timebomb FFA kills', SmiteHammerCooldowns_V1: 'Smite hammer cooldown', Adonis_1: 'Adonis admin', RecoveryMarks_v1: 'Recovery marks',
		DonationBoardsData: 'Donation boards', HDAdmin_Bans: 'Bans',
	};
	const storeName = (s) => STORE_NAMES[s] || String(s).replace(/_v\d+$/i, '').replace(/_/g, ' ');
	const sourceName = (s) => ({ live: 'game save', scan: 'full backup', import: 'imported', restore: 'restored', history: 'earlier version' })[s] || s || '';

	// a leaderboard value in words
	function orderedValue(store, v) {
		if (store === 'TopTimePlayed') return minutes(v);
		if (/^DonationBoard_|TopSpenders/.test(store)) return robux(v);
		return whole.format(Number(v) || 0);
	}

	// any saved value, readable: names in words, yes/no, dates, lists as chips
	const KEY_NAMES = { Coins: 'Xol', Time: 'Time (minutes)', LegendaryPulls: 'Legendary pulls', HadTopDonator: 'Was top donator', FromName: 'From', ToName: 'To' };
	function human(k) {
		if (KEY_NAMES[k]) return KEY_NAMES[k];
		const s = String(k).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase();
		return s ? s[0].toUpperCase() + s.slice(1) : String(k);
	}
	const isSet = (o) => {
		const vals = Object.values(o);
		return vals.length > 0 && vals.every((v) => v === true);
	};
	function asDate(n, key) {
		if (n > 1.3e12 && n < 2.3e12) return when(n);
		if (n > 1.3e9 && n < 2.3e9 && /^(at|t|time|when|date|created|updated|last|expires|since|until|sent|received)/i.test(String(key || ''))) return when(n * 1000);
		return null;
	}
	function prim(v, key) {
		if (v === null || v === undefined) return h('span', { class: 'none', text: 'empty' });
		if (typeof v === 'boolean') return h('span', { class: v ? 'yes' : 'no', text: v ? 'Yes' : 'No' });
		if (typeof v === 'number') {
			const d = asDate(v, key);
			return d ? h('span', { title: String(v), text: d }) : h('span', { class: 'num', text: Number.isInteger(v) ? whole.format(v) : String(v) });
		}
		const s = String(v);
		return s === '' ? h('span', { class: 'none', text: 'empty' }) : h('span', { text: s });
	}
	function chipsOf(v) {
		let items = [];
		if (Array.isArray(v)) items = v.map(String);
		else if (v && typeof v === 'object') items = Object.entries(v).filter(([, x]) => x !== false && x !== 0).map(([k, x]) => (typeof x === 'number' && x !== 1 ? k + ' ×' + x : k));
		return items.length ? h('div', { class: 'chips' }, items.map((t) => h('span', { class: 'chip', text: t }))) : h('span', { class: 'none', text: 'none' });
	}
	function readable(v, depth = 0, key) {
		if (Array.isArray(v)) {
			if (!v.length) return h('span', { class: 'none', text: 'none' });
			if (v.every((x) => x === null || typeof x !== 'object')) return chipsOf(v);
			return h('ol', { class: 'list-num' }, v.map((x) => h('li', null, readable(x, depth + 1))));
		}
		if (v && typeof v === 'object') {
			const keys = Object.keys(v);
			if (!keys.length) return h('span', { class: 'none', text: 'none' });
			if (isSet(v)) return chipsOf(v);
			return h('dl', { class: 'kv' }, keys.map((k) => {
				const x = v[k];
				const nested = x && typeof x === 'object' && Object.keys(x).length && !isSet(x) && !(Array.isArray(x) && x.every((y) => y === null || typeof y !== 'object'));
				if (nested) {
					const n = Object.keys(x).length;
					return h('details', { open: (depth < 1 && n <= 8) || null }, h('summary', { text: human(k) + ' · ' + n + (n === 1 ? ' item' : ' items') }), readable(x, depth + 1, k));
				}
				return [h('dt', { text: human(k) }), h('dd', null, readable(x, depth + 1, k))];
			}));
		}
		return prim(v, key);
	}

	// readable / JSON switch for one value
	function valueView(value, startJson = false) {
		const box = h('div');
		let json = startJson;
		const tabs = h('div', { class: 'tabs' });
		const draw = () => {
			tabs.replaceChildren(
				h('button', { type: 'button', 'aria-pressed': String(!json), text: 'Readable', onclick: () => ((json = false), draw()) }),
				h('button', { type: 'button', 'aria-pressed': String(json), text: 'Raw', onclick: () => ((json = true), draw()) }),
			);
			box.replaceChildren(json ? jsonBlock(value) : typeof value === 'object' && value !== null ? readable(value) : h('p', { style: 'font-size:1.3rem;font-weight:700' }, prim(value)));
		};
		draw();
		return { tabs, box };
	}

	// ------------------------------------------------------------------------------------------------------
	// sign in
	// ------------------------------------------------------------------------------------------------------
	function showLogin() {
		$('app').hidden = true;
		$('login').hidden = false;
		stopStream();
		setTimeout(() => $('password').focus(), 50);
	}

	$('login-form').addEventListener('submit', async (e) => {
		e.preventDefault();
		$('login-error').textContent = '';
		try {
			await api('/api/admin/login', { method: 'POST', body: { password: $('password').value } });
			$('password').value = '';
			start();
		} catch (err) {
			$('login-error').textContent = err.message;
		}
	});

	$('logout').addEventListener('click', async () => {
		await fetch('/api/admin/logout', { method: 'POST' });
		showLogin();
	});

	// ------------------------------------------------------------------------------------------------------
	// live updates
	// ------------------------------------------------------------------------------------------------------
	let stream = null;
	const listeners = { logs: [], data: [], servers: [], scan: [], restore: [] };
	const on = (type, fn) => listeners[type].push(fn);
	const clearListeners = () => {
		for (const k of Object.keys(listeners)) listeners[k] = [];
	};
	let lastBeat = 0;
	function startStream() {
		stopStream();
		stream = new EventSource('/api/admin/stream');
		for (const type of Object.keys(listeners)) {
			stream.addEventListener(type, (e) => {
				const data = JSON.parse(e.data);
				if (type === 'servers' || type === 'logs' || type === 'data') {
					lastBeat = Date.now();
					setConnected();
				}
				for (const fn of listeners[type]) fn(data);
			});
		}
	}
	function stopStream() {
		if (stream) stream.close();
		stream = null;
	}
	function setConnected() {
		const live = Date.now() - lastBeat < 75 * 1000;
		$('conn-dot').classList.toggle('off', !live);
		$('conn-dot').classList.toggle('pulse', live);
		$('conn-text').textContent = live ? 'Game connected' : lastBeat ? 'Game last seen ' + ago(lastBeat) : 'No game servers right now';
	}
	setInterval(setConnected, 10000);

	// ------------------------------------------------------------------------------------------------------
	// find a player (top bar, on every page; "/" jumps to it)
	// ------------------------------------------------------------------------------------------------------
	(() => {
		const input = $('search-input');
		const box = $('search-results');
		let timer;
		let picked = 0;
		let found = [];
		const close = () => (box.hidden = true);
		const go = (p) => {
			close();
			input.value = '';
			input.blur();
			location.hash = '#players/' + p.user_id;
		};
		function draw() {
			box.replaceChildren(
				...found.map((p, i) => h('a', { href: '#players/' + p.user_id, class: i === picked ? 'on' : null, onclick: (e) => (e.preventDefault(), go(p)) },
					face(p.headshot, 32),
					h('span', null, h('b', { text: p.display || p.name || p.user_id }), h('small', { text: (p.name ? '@' + p.name + ' · ' : '') + 'id ' + p.user_id + (p.online ? ' · playing now' : '') })),
				)),
			);
			if (!found.length) box.append(h('p', { text: 'No players match.' }));
			box.hidden = false;
		}
		input.addEventListener('input', () => {
			clearTimeout(timer);
			const q = input.value.trim();
			if (!q) return close();
			timer = setTimeout(async () => {
				try {
					found = (await api('/api/admin/players?' + new URLSearchParams({ q, limit: 8 }))).slice(0, 8);
					picked = 0;
					if (input.value.trim() === q) draw();
				} catch {}
			}, 180);
		});
		input.addEventListener('keydown', (e) => {
			if (box.hidden) return;
			if (e.key === 'ArrowDown') picked = Math.min(found.length - 1, picked + 1);
			else if (e.key === 'ArrowUp') picked = Math.max(0, picked - 1);
			else if (e.key === 'Enter' && found[picked]) return go(found[picked]);
			else if (e.key === 'Escape') return close();
			else return;
			e.preventDefault();
			draw();
		});
		document.addEventListener('click', (e) => {
			if (!$('search').contains(e.target)) close();
		});
		document.addEventListener('keydown', (e) => {
			if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
				e.preventDefault();
				input.focus();
			}
		});
	})();

	$('backup-now').addEventListener('click', async (e) => {
		await api('/api/admin/scan', { method: 'POST' });
		e.target.disabled = true;
		e.target.textContent = 'Backup asked for';
		toast('The next game server starts a full backup within a few seconds.');
	});

	// ------------------------------------------------------------------------------------------------------
	// pages
	// ------------------------------------------------------------------------------------------------------
	const views = {};
	let renderToken = 0;

	async function route() {
		let [name, arg] = (location.hash.slice(1) || 'home').split('/');
		if (name === 'overview') name = 'home';
		if (name === 'restore') name = 'backups';
		const view = views[name] ? name : 'home';
		for (const a of $('nav').querySelectorAll('a')) {
			if (a.getAttribute('href') === '#' + view) a.setAttribute('aria-current', 'page');
			else a.removeAttribute('aria-current');
		}
		clearListeners();
		const token = ++renderToken;
		main.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
		try {
			const node = await views[view](arg);
			if (token === renderToken) {
				main.replaceChildren(node);
				window.scrollTo(0, 0);
			}
		} catch (err) {
			if (token === renderToken && err.message !== 'signed out') main.replaceChildren(h('p', { class: 'error', text: err.message }));
		}
	}
	window.addEventListener('hashchange', route);

	function pageHead(title, sub, ...right) {
		return h('div', { class: 'page-head' }, h('div', null, h('h1', { text: title }), sub ? h('p', { text: sub }) : ''), right.length ? h('div', { class: 'toolbar', style: 'margin:0' }, right) : '');
	}

	function panel(title, note, ...body) {
		return h('section', { class: 'panel' }, title ? h('div', { class: 'panel-head' }, h('h2', { text: title }), note ? (typeof note === 'string' ? h('small', { text: note }) : note) : '') : '', body);
	}

	function cell(value, label, extraClass) {
		return h('div', null, h('b', { class: extraClass || null }, value), h('span', { text: label }));
	}

	// home -----------------------------------------------------------------------------------------------
	views.home = async () => {
		const [o, live, activity] = await Promise.all([api('/api/admin/overview'), api('/api/admin/live'), api('/api/admin/activity?limit=40')]);
		document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = o.settings.gameName));
		if (live.length || (o.lastSave && Date.now() - o.lastSave < 120000)) {
			lastBeat = Math.max(lastBeat, ...live.map((s) => s.seen_at), o.lastSave || 0);
			setConnected();
		}
		$('backup-now').disabled = o.scanAsked;
		$('backup-now').textContent = o.scanAsked ? 'Backup asked for' : 'Back up now';

		const root = h('div');
		root.append(pageHead('Home', o.settings.gameName));

		if (!o.linked) root.append(h('div', { class: 'notice' }, h('p', null, 'No game is connected yet. ', h('a', { href: '#settings', text: 'Settings' }), ' shows how to connect it.')));
		for (const u of o.held) {
			root.append(h('div', { class: 'notice' },
				h('p', null, h('b', { text: 'A new game connected (universe ' + u.universe + '). ' }), "Its saves aren't kept yet, so it can't overwrite your backup."),
				h('a', { class: 'btn gold', href: '#backups/' + u.universe, text: 'Restore into it' }),
			));
		}

		// numbers
		const playing = live.reduce((n, s) => n + s.count, 0);
		const lastScan = o.scans.find((s) => s.status === 'done');
		const liveNow = live.length > 0;
		const nums = {
			game: h('span', { style: 'display:inline-flex;align-items:center;gap:0.55rem' }, h('i', { class: 'dot ' + (liveNow ? 'pulse' : 'off') }), liveNow ? 'Live' : 'Quiet'),
			playing: h('span', { class: 'gold-num', text: whole.format(playing) }),
			saves: h('span', { text: whole.format(o.savesToday) }),
			logs: h('span', { text: whole.format(o.logsToday) }),
		};
		root.append(h('div', { class: 'strip' },
			cell(nums.game, liveNow ? live.length + (live.length === 1 ? ' server running' : ' servers running') : 'No servers right now'),
			cell(nums.playing, 'Playing now'),
			cell(whole.format(o.players), 'Players with data'),
			cell(nums.saves, 'Saves today'),
			cell(nums.logs, 'Logs today'),
			cell(lastScan ? ago(lastScan.finished_at).replace(' ago', '') : '—', lastScan ? 'Since the last full backup' : 'No full backup yet'),
		));

		// who's playing
		const liveBox = h('div', { class: 'rows' });
		const drawLive = (list) => {
			liveBox.replaceChildren();
			if (!list.length) return liveBox.append(h('p', { class: 'empty', text: "Nobody's playing right now. Players show up here the moment they join." }));
			for (const s of list) {
				liveBox.append(h('div', { class: 'server-title', text: 'Server ' + s.job_id.slice(0, 8) + (s.private ? ' (private)' : '') + (s.studio ? ' (Studio)' : '') + ' · ' + s.count + (s.max ? ' of ' + s.max : '') + ' · up ' + ago(s.started_at).replace(' ago', '') }));
				for (const p of s.players) {
					liveBox.append(h('a', { class: 'row', href: '#players/' + p.id }, face(p.headshot, 34), h('div', { class: 'who' }, h('b', { text: p.display || p.name }), h('small', { text: '@' + p.name }))));
				}
			}
		};
		drawLive(live);
		const playingNote = h('small', { text: playing ? whole.format(playing) + ' in game' : '' });
		let liveTimer = 0;
		on('servers', () => {
			if (Date.now() - liveTimer < 8000) return;
			liveTimer = Date.now();
			api('/api/admin/live').then((list) => {
				drawLive(list);
				const n = list.reduce((x, s) => x + s.count, 0);
				nums.playing.textContent = whole.format(n);
				playingNote.textContent = n ? whole.format(n) + ' in game' : '';
			}).catch(() => {});
		});

		// what's happening
		const feed = h('div', { class: 'rows' });
		let topAt = 0;
		const drawFeed = (raw, markNew) => {
			const items = groupActivity(raw).slice(0, 25);
			feed.replaceChildren(...items.map((i) => {
				const row = activityRow(i);
				if (markNew && i.at > topAt) row.classList.add('new');
				return row;
			}));
			if (!items.length) feed.append(h('p', { class: 'empty', text: 'Nothing yet. Saves and logs show up here as they happen.' }));
			topAt = items.length ? items[0].at : topAt;
		};
		drawFeed(activity, false);
		let feedTimer;
		const refreshFeed = () => {
			clearTimeout(feedTimer);
			feedTimer = setTimeout(() => api('/api/admin/activity?limit=40').then((items) => drawFeed(items, true)).catch(() => {}), 1200);
		};
		on('data', (list) => {
			nums.saves.textContent = whole.format(Number(nums.saves.textContent.replace(/,/g, '')) + list.length);
			refreshFeed();
		});
		on('logs', (list) => {
			nums.logs.textContent = whole.format(Number(nums.logs.textContent.replace(/,/g, '')) + list.length);
			refreshFeed();
		});
		on('scan', () => route());

		root.append(h('div', { class: 'two' },
			panel('Playing now', playingNote, liveBox),
			panel('Activity', h('small', null, h('a', { href: '#logs', text: 'All logs' })), feed),
		));
		return root;
	};

	// saves from the same player (or the same store, with no player) within a minute of each other become one row
	function groupActivity(items) {
		const out = [];
		for (const i of items) {
			const last = out[out.length - 1];
			const same = last && last.type === 'save' && i.type === 'save' && Math.abs(last.at - i.at) < 60000
				&& (i.user_id ? last.user_id === i.user_id : !last.user_id && last.store === i.store);
			if (same) {
				if (!last.stores.includes(i.store)) last.stores.push(i.store);
				last.count += 1;
			} else out.push(i.type === 'save' ? { ...i, stores: [i.store], count: 1 } : i);
		}
		return out;
	}

	function activityRow(i) {
		const name = i.display || i.name || i.user_name;
		if (i.type === 'log') {
			return h(i.user_id ? 'a' : 'div', { class: 'row', href: i.user_id ? '#players/' + i.user_id : null },
				i.headshot ? face(i.headshot, 32) : h('span', { class: 'icon-dot', text: initials(i.channel) }),
				h('div', { class: 'who' }, h('b', { text: i.title || i.channel }), h('small', { text: [i.channel, i.title ? i.body : ''].filter(Boolean).join(' · ') })),
				h('time', { text: ago(i.at) }),
			);
		}
		const link = i.user_id ? '#players/' + i.user_id : i.count > 1 ? '#data' : '#data/' + encodeURIComponent([i.kind, i.store, i.scope, i.key].join('\u0001'));
		const stores = (i.stores || [i.store]).map(storeName);
		const what = stores.slice(0, 3).join(', ') + (stores.length > 3 ? ' and ' + (stores.length - 3) + ' more' : '');
		return h('a', { class: 'row', href: link },
			i.headshot ? face(i.headshot, 32) : h('span', { class: 'icon-dot', text: initials(storeName(i.store)) }),
			h('div', { class: 'who' },
				h('b', { text: name || (i.user_id ? 'Player ' + i.user_id : storeName(i.store)) }),
				h('small', { text: (i.user_id ? what + ' saved' : i.count > 1 ? whole.format(i.count) + ' keys saved' : 'Key ' + i.key) + ' · ' + sourceName(i.source) }),
			),
			h('time', { text: ago(i.at) }),
		);
	}

	// players --------------------------------------------------------------------------------------------
	views.players = async (arg) => {
		if (arg) return playerPage(Number(arg));
		let sort = sessionStorage.getItem('playerSort') || 'recent';
		const body = h('tbody');
		const count = h('small');
		const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter by name or id', 'aria-label': 'Filter players' });
		const sorts = h('div', { class: 'tabs' });
		const SORTS = [['recent', 'Last active'], ['xol', 'Most Xol'], ['time', 'Most time'], ['donated', 'Top donors']];
		const drawSorts = () => sorts.replaceChildren(...SORTS.map(([k, label]) => h('button', { type: 'button', 'aria-pressed': String(sort === k), text: label, onclick: () => {
			sort = k;
			try {
				sessionStorage.setItem('playerSort', k);
			} catch {}
			drawSorts();
			load();
		} })));
		async function load() {
			const rows = await api('/api/admin/players?' + new URLSearchParams({ q: search.value.trim(), sort }));
			body.replaceChildren(...rows.map((p) => h('tr', { onclick: () => (location.hash = '#players/' + p.user_id) },
				h('td', null, h('div', { class: 'person' },
					face(p.headshot, 36),
					h('div', null, h('b', { text: p.display || p.name || 'Player ' + p.user_id }), h('small', { text: p.name ? '@' + p.name : 'id ' + p.user_id })),
				)),
				h('td', { class: 'n', text: p.xol != null ? whole.format(p.xol) : '—' }),
				h('td', { class: 'n hide-sm', text: p.minutes != null ? minutes(p.minutes) : '—' }),
				h('td', { class: 'n hide-sm', text: p.donated ? robux(p.donated) : '—' }),
				h('td', { class: 'n' }, p.online ? h('span', { class: 'pill green' }, h('i', { class: 'dot' }), 'Playing') : h('span', { class: 'dim', text: p.last_seen ? ago(p.last_seen) : p.saved ? 'saved ' + ago(p.saved) : '—' })),
			)));
			count.textContent = rows.length >= 300 ? 'Showing 300' : whole.format(rows.length) + (rows.length === 1 ? ' player' : ' players');
			if (!rows.length) body.append(h('tr', null, h('td', { colspan: 5, class: 'empty', text: 'No players match.' })));
		}
		let timer;
		search.addEventListener('input', () => {
			clearTimeout(timer);
			timer = setTimeout(load, 250);
		});
		drawSorts();
		await load();
		return h('div', null,
			pageHead('Players', 'Everyone with saved data or seen in a server. Pick one to see everything about them.'),
			h('div', { class: 'toolbar' }, search, sorts),
			panel(null, null,
				h('div', { class: 'panel-head' }, h('h2', { text: 'All players' }), count),
				h('table', { class: 'player-table' },
					h('thead', null, h('tr', null, h('th', { text: 'Player' }), h('th', { class: 'n', text: 'Xol' }), h('th', { class: 'n hide-sm', text: 'Time played' }), h('th', { class: 'n hide-sm', text: 'Donated' }), h('th', { class: 'n', text: 'Last active' }))),
					body,
				),
			),
		);
	};

	async function playerPage(id) {
		const r = await api('/api/admin/player/' + id);
		const p = r.player;
		const name = p.display || p.name || 'Player ' + id;
		const by = (store) => r.entries.find((e) => e.store === store);
		const val = (store) => (by(store) ? by(store).value : undefined);
		const shop = val('ShopData_v1') || val('Recovered_ShopData_v1') || {};
		const tb = val('TimebombStats_v1');
		const dr = val('DonatedRaised') || {};

		// the numbers
		const num = (v) => (v == null ? '—' : whole.format(Number(v) || 0));
		const time = val('TopTimePlayed') ?? shop.Time;
		const chess = val('ChessWins_AllTime_v1') ?? shop.ChessWins;
		const donated = val('DonationBoard_Donated_v1') ?? dr.Donated;
		const raised = val('DonationBoard_Raised_v1') ?? dr.Raised;
		const strip = h('div', { class: 'strip' },
			cell(h('span', { class: 'gold-num', text: num(shop.Coins) }), 'Xol'),
			cell(time == null ? '—' : minutes(time), 'Time played'),
			cell(num(val('PoolWins_v1')), 'Pool wins'),
			cell(tb ? whole.format(tb.Wins || 0) + ' – ' + whole.format(tb.Losses || 0) : num(val('TimebombWins_AllTime_v1')), tb ? 'Timebomb W – L' : 'Timebomb wins'),
			cell(num(chess), 'Chess wins'),
			cell(donated == null ? '—' : robux(donated), 'Donated'),
			cell(raised == null ? '—' : robux(raised), 'Raised'),
		);

		// what they own
		const ownsRows = [];
		const own = (label, node) => ownsRows.push(h('div', null, h('h3', { text: label }), node));
		if (shop.Equipped) own('Wearing', h('div', { class: 'chips' }, h('span', { class: 'chip', text: String(shop.Equipped) })));
		own('Tags', chipsOf(shop.Tags));
		own('Emotes', chipsOf(shop.Emotes));
		own('Crates', chipsOf(shop.Crates));
		own('Tools', chipsOf(shop.Tools));
		const passTools = r.entries.filter((e) => e.store === 'GamepassToolsData' && e.value).map((e) => String(e.key).split('_')[1]).filter(Boolean);
		if (passTools.length) own('Gamepass tools (pass ids)', chipsOf(passTools));
		if (shop.Granted && Object.keys(shop.Granted).length) own('Given by staff', chipsOf(shop.Granted));
		if (val('LarpPack_v1') != null) own('Larping Pack', readable(val('LarpPack_v1')));
		if (shop.LegendaryPulls) own('Legendary pulls', h('span', { text: whole.format(shop.LegendaryPulls) }));

		// settings
		const settings = val('PlayerSettings_v1');

		// purchases
		const ph = val('PurchaseHistory_v1');
		const buys = ph ? (Array.isArray(ph.List) ? ph.List : Object.values(ph.List || {})).filter(Boolean).sort((a, b) => (b.t || 0) - (a.t || 0)) : [];
		const purchases = buys.length
			? h('table', { class: 'table' },
				h('thead', null, h('tr', null, h('th', { text: 'When' }), h('th', { text: 'What' }), h('th', { class: 'n', text: 'Robux' }))),
				h('tbody', null, buys.map((b) => h('tr', null,
					h('td', { class: 'dim', text: b.t ? when(b.t * 1000) : '' }),
					h('td', null, h('b', { text: b.k || 'Purchase' }), b.i ? ' ' + b.i : '', b.d ? h('div', { class: 'muted', text: '“' + b.d + '”' }) : ''),
					h('td', { class: 'n', text: b.r != null ? robux(b.r) : '' }),
				))),
			)
			: h('p', { class: 'empty', text: 'No purchases saved.' });

		// tips
		const tips = r.tips.length
			? h('div', { class: 'rows' }, r.tips.map((t) => {
				const sent = Number(t.From) === id;
				const other = sent ? { id: t.To, name: t.ToName } : { id: t.From, name: t.FromName };
				return h('a', { class: 'row', href: '#players/' + other.id },
					h('span', { class: 'icon-dot', text: sent ? '↑' : '↓' }),
					h('div', { class: 'who' }, h('b', { text: (sent ? 'Sent ' : 'Got ') + robux(t.Amount) + (sent ? ' to ' : ' from ') + (other.name || other.id) }), h('small', { text: t.Received ? 'Delivered' : t.Sent ? 'Sent, not delivered yet' : 'Pending' })),
					h('time', { text: t.At ? when(t.At * 1000) : '' }),
				);
			}))
			: h('p', { class: 'empty', text: 'No tips sent or received.' });

		// every saved key
		const saves = r.entries.length
			? h('div', { class: 'saves' }, r.entries.map((e) => {
				const inner = h('div', { class: 'inner' });
				const d = h('details', null,
					h('summary', null,
						h('b', { text: storeName(e.store) }),
						h('span', { class: 'mono dim', text: e.key }),
						h('span', { class: 'grow' }),
						h('small', { class: 'dim', text: (e.kind === 'o' ? orderedValue(e.store, e.value) + ' · ' : '') + 'saved ' + ago(e.updated_at) }),
					),
					inner,
				);
				d.addEventListener('toggle', () => {
					if (!d.open || inner.childElementCount) return;
					const v = valueView(e.value);
					inner.append(
						h('div', { class: 'viewer-head' }, v.tabs, h('div', { class: 'toolbar', style: 'margin:0' },
							h('a', { class: 'btn small quiet', href: '#data/' + encodeURIComponent([e.kind, e.store, e.scope, e.key].join('\u0001')), text: 'Earlier versions' }),
							h('button', { class: 'btn small quiet', type: 'button', text: 'Download', onclick: () => download(`${e.store}-${e.key}.json`, e.value) }),
						)),
						v.box,
					);
				});
				return d;
			}))
			: h('p', { class: 'empty', text: 'No saved data for this player.' });

		return h('div', null,
			h('a', { class: 'back', href: '#players', text: '← Players' }),
			h('div', { class: 'hero' },
				face(r.headshot, 104),
				h('div', null,
					h('h1', { text: name }),
					h('div', { class: 'sub' },
						p.name ? h('span', { text: '@' + p.name }) : '',
						h('span', { text: 'id ' + id }),
						r.online ? h('span', { class: 'pill green' }, h('i', { class: 'dot pulse' }), 'Playing now') : p.last_seen ? h('span', { text: 'last seen ' + ago(p.last_seen) }) : '',
						p.first_seen ? h('span', { text: 'first seen ' + when(p.first_seen) }) : '',
					),
					h('div', { class: 'actions' },
						h('a', { class: 'btn small', href: 'https://www.roblox.com/users/' + id + '/profile', target: '_blank', rel: 'noopener', text: 'Roblox profile' }),
						r.entries.length ? h('button', { class: 'btn small quiet', type: 'button', text: 'Download all their data', onclick: () => download('player-' + id + '.json', { player: p, entries: r.entries, tips: r.tips }) }) : '',
					),
				),
			),
			strip,
			h('div', { class: 'grid2' },
				panel('What they have', null, h('div', { class: 'panel-body owns' }, ownsRows)),
				panel('Their settings', null, h('div', { class: 'panel-body' }, settings ? readable(settings) : h('p', { class: 'none', text: 'No settings saved.' }))),
			),
			h('div', { class: 'grid2' },
				panel('Purchases', ph ? whole.format(ph.Count || buys.length) + ' · ' + robux(ph.Robux || buys.reduce((n, b) => n + (Number(b.r) || 0), 0)) : null, purchases),
				panel('Tips', r.tips.length ? whole.format(r.tips.length) : null, tips),
			),
			h('div', { class: 'section' }, panel('Logs', r.logs.length ? whole.format(r.logs.length) + (r.logs.length >= 80 ? '+ (newest first)' : '') : null,
				r.logs.length ? h('div', { class: 'rows' }, r.logs.map((l) => logRow(l, false))) : h('p', { class: 'empty', text: 'No logs for this player.' }))),
			h('div', { class: 'section' }, panel('Everything saved', whole.format(r.entries.length) + (r.entries.length === 1 ? ' key' : ' keys'), saves)),
		);
	}

	// logs -----------------------------------------------------------------------------------------------
	views.logs = async () => {
		const channels = await api('/api/admin/channels');
		let channel = '';
		let q = '';
		let oldest = null;
		const list = h('div', { class: 'rows' });
		const more = h('button', { class: 'btn quiet', type: 'button', text: 'Show older', onclick: () => load(false) });
		const search = h('input', { class: 'input', type: 'search', placeholder: 'Search logs, names, ids', 'aria-label': 'Search logs' });
		let searchTimer;
		search.addEventListener('input', () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => {
				q = search.value.trim();
				load(true);
			}, 250);
		});
		const chips = h('div', { class: 'filter-chips' });
		const drawChips = () => chips.replaceChildren(
			h('button', { type: 'button', 'aria-pressed': String(channel === ''), onclick: () => pick(''), text: 'All' }),
			...channels.map((c) => h('button', { type: 'button', 'aria-pressed': String(channel === c.channel), onclick: () => pick(c.channel) }, c.channel, h('small', { text: whole.format(c.n) }))),
		);
		const pick = (c) => {
			channel = c;
			drawChips();
			load(true);
		};
		async function load(fresh) {
			const params = new URLSearchParams({ channel, q });
			if (!fresh && oldest) params.set('before', oldest);
			const rows = await api('/api/admin/logs?' + params);
			if (fresh) list.replaceChildren();
			for (const r of rows) list.append(logRow(r));
			if (rows.length) oldest = rows[rows.length - 1].id;
			if (fresh && !rows.length) list.append(h('p', { class: 'empty', text: channel || q ? 'No logs match.' : 'No logs yet. They show up here the moment the game sends them.' }));
			more.hidden = rows.length < 150;
		}
		on('logs', (rows) => {
			for (const r of rows) {
				let c = channels.find((x) => x.channel === r.channel);
				if (!c) channels.unshift((c = { channel: r.channel, n: 0 }));
				c.n += 1;
				if (channel && r.channel !== channel) continue;
				if (q && !JSON.stringify(r).toLowerCase().includes(q.toLowerCase())) continue;
				const empty = list.querySelector('.empty');
				if (empty) empty.remove();
				const row = logRow(r);
				row.classList.add('new');
				list.prepend(row);
			}
			drawChips();
		});
		drawChips();
		await load(true);
		return h('div', null,
			pageHead('Logs', 'Everything the game logs, as it happens. Discord gets the same logs too.'),
			h('div', { class: 'toolbar' }, search),
			chips,
			panel(null, null, list),
			h('div', { style: 'margin-top:1rem' }, more),
		);
	};

	function logRow(r, showUser = true) {
		const fields = r.fields ? JSON.parse(r.fields) : [];
		return h('div', { class: 'log' },
			h('time', { datetime: new Date(r.at).toISOString(), title: new Date(r.at).toLocaleString(), text: when(r.at) }),
			h('span', { class: 'ch', text: r.channel }),
			h('div', { class: 'what' }, (() => {
				// the player's name as a link, without saying it twice when the title starts with it
				const name = r.user_name || String(r.user_id || '');
				const starts = r.title && name && r.title.toLowerCase().startsWith(name.toLowerCase());
				const user = showUser && r.user_id ? h('a', { class: 'user', href: '#players/' + r.user_id, text: starts ? r.title.slice(0, name.length) : name }) : '';
				const title = r.title ? (user && starts ? r.title.slice(name.length) : (user ? ' ' : '') + r.title) : '';
				return r.title ? h('b', null, user, title) : user;
			})(),
				r.body ? h('p', { text: r.body }) : '',
				fields.length ? h('div', { class: 'fields' }, fields.map((f) => h('span', null, f[0] + ': ', h('b', { text: f[1] })))) : '',
			),
		);
	}

	// data -----------------------------------------------------------------------------------------------
	views.data = async (arg) => {
		const stores = (await api('/api/admin/stores')).sort((a, b) => storeName(a.store).localeCompare(storeName(b.store)));
		let pickStore = null;
		let pickKey = null;
		if (arg) {
			const [kind, store, scope, key] = decodeURIComponent(arg).split('\u0001');
			pickStore = { kind, store, scope };
			pickKey = key;
		}
		const storeList = h('div', { class: 'pick' });
		const keyList = h('div', { class: 'pick' });
		const viewer = h('div', { class: 'viewer' }, h('p', { class: 'muted', text: 'Pick a store, then a key.' }));
		const keyHead = h('div', { class: 'pane-head', text: 'Keys' });
		const keySearch = h('input', { class: 'input', type: 'search', placeholder: 'Key or player name', 'aria-label': 'Search keys' });
		let current = null;
		let currentKey = null;
		let searchTimer;
		keySearch.addEventListener('input', () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => current && loadKeys(current), 250);
		});

		function drawStores() {
			storeList.replaceChildren(...stores.map((s) => h('button', {
				type: 'button',
				'aria-selected': String(!!current && current.kind === s.kind && current.store === s.store && current.scope === s.scope),
				onclick: () => openStore(s),
			}, h('span', { text: storeName(s.store) }), h('small', { text: (storeName(s.store) !== s.store ? s.store + ' · ' : '') + (s.kind === 'o' ? 'leaderboard · ' : '') + (s.scope !== 'global' ? s.scope + ' · ' : '') + whole.format(s.keys) + (s.keys === 1 ? ' key' : ' keys') }))));
			if (!stores.length) storeList.append(h('p', { class: 'empty', text: 'Nothing saved yet.' }));
		}

		async function openStore(s) {
			current = s;
			currentKey = null;
			drawStores();
			keyHead.textContent = storeName(s.store);
			await loadKeys(s);
		}

		async function loadKeys(s) {
			const rows = await api('/api/admin/keys?' + new URLSearchParams({ kind: s.kind, store: s.store, scope: s.scope, q: keySearch.value.trim() }));
			keyList.replaceChildren(...rows.map((r) => h('button', { type: 'button', 'data-key': r.key, 'aria-selected': String(r.key === currentKey), onclick: () => openKey(r.key) },
				h('span', { text: r.name ? r.name : r.key, class: r.name ? null : 'mono' }),
				h('small', { text: (r.name ? r.key + ' · ' : '') + ago(r.updated_at) }),
			)));
			if (!rows.length) keyList.append(h('p', { class: 'empty', text: 'No keys match.' }));
		}

		async function openKey(key) {
			currentKey = key;
			for (const b of keyList.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.key === key));
			const s = current;
			const r = await api('/api/admin/entry?' + new URLSearchParams({ kind: s.kind, store: s.store, scope: s.scope, key }));
			if (!r.entry) {
				viewer.replaceChildren(h('p', { class: 'muted', text: 'This key was deleted.' }), historyBlock(r.history, s, key));
				return;
			}
			const e = r.entry;
			const v = valueView(e.value);
			viewer.replaceChildren(
				h('div', { class: 'viewer-head' },
					h('div', null, h('h2', { text: storeName(s.store) }), h('span', { class: 'mono dim', text: key })),
					h('div', { class: 'toolbar', style: 'margin:0' },
						e.user_id ? h('a', { class: 'btn small', href: '#players/' + e.user_id, text: 'Open player' }) : '',
						h('button', { class: 'btn small quiet', type: 'button', text: 'Download', onclick: () => download(`${s.store}-${key}.json`, e.value) }),
					),
				),
				h('div', { class: 'meta' },
					h('span', { text: 'Saved ' + ago(e.updated_at) + ' (' + sourceName(e.source) + ')' }),
					h('span', { text: bytes(e.size) }),
					s.kind === 'o' ? h('span', { text: 'Leaderboard' }) : '',
				),
				v.tabs,
				v.box,
				historyBlock(r.history, s, key),
			);
		}

		function historyBlock(history, s, key) {
			if (!history.length) return h('p', { class: 'dim', text: 'No earlier versions.' });
			return h('div', null,
				h('h2', { text: 'Earlier versions', style: 'margin:0.6rem 0' }),
				h('table', { class: 'table' }, h('tbody', null, history.map((v) => h('tr', null,
					h('td', { text: when(v.saved_at) }),
					h('td', { class: 'dim', text: v.size == null ? 'deleted' : bytes(v.size) }),
					h('td', { class: 'n' }, v.size == null ? '' : [
						h('button', { class: 'linkish', type: 'button', text: 'View', onclick: () => viewVersion(v.id) }), '   ',
						h('button', { class: 'linkish', type: 'button', text: 'Use this version', onclick: () => useVersion(v.id, s, key) }),
					]),
				)))),
			);
		}

		async function viewVersion(id) {
			const ver = await api('/api/admin/history/' + id);
			const v = valueView(ver.value);
			viewer.replaceChildren(
				h('div', { class: 'viewer-head' }, h('h2', { text: 'Version from ' + when(ver.saved_at) }), h('button', { class: 'btn small quiet', type: 'button', text: 'Back to the current value', onclick: () => openKey(currentKey) })),
				v.tabs,
				v.box,
			);
		}

		async function useVersion(id, s, key) {
			if (!confirm('Make this earlier version the current one on the site? The game gets it the next time you restore.')) return;
			await api('/api/admin/history/' + id + '/use', { method: 'POST' });
			toast('That version is the current one on the site now.');
			openKey(key);
		}

		on('data', (list) => {
			if (current && currentKey && list.some((c) => c.store === current.store && c.scope === current.scope && String(c.key) === currentKey && c.kind === current.kind)) openKey(currentKey);
		});

		drawStores();
		if (pickStore) {
			const s = stores.find((x) => x.kind === pickStore.kind && x.store === pickStore.store && x.scope === pickStore.scope);
			if (s) {
				await openStore(s);
				if (pickKey != null) openKey(pickKey);
			}
		}
		return h('div', null,
			pageHead('Data', 'Every data store and leaderboard key, with earlier versions.'),
			h('div', { class: 'browser' },
				h('section', null, h('div', { class: 'pane-head', text: 'Stores' }), storeList),
				h('section', null, keyHead, h('div', { class: 'pane-search' }, keySearch), keyList),
				h('section', null, viewer),
			),
		);
	};

	// backups and restore --------------------------------------------------------------------------------
	views.backups = async (arg) => {
		const [o, r] = await Promise.all([api('/api/admin/overview'), api('/api/admin/restores')]);

		const scans = o.scans.length
			? h('table', { class: 'table' },
				h('thead', null, h('tr', null, h('th', { text: 'Started' }), h('th', { class: 'n', text: 'Keys read' }), h('th', { class: 'n', text: 'Stores' }), h('th', { text: 'Status' }))),
				h('tbody', null, o.scans.map((s) => h('tr', null,
					h('td', { text: when(s.started_at) }),
					h('td', { class: 'n', text: whole.format(s.keys) }),
					h('td', { class: 'n', text: s.stores || '' }),
					h('td', null, h('span', { class: 'pill ' + (s.status === 'done' ? 'green' : s.status === 'running' ? 'gold' : ''), text: s.status === 'done' ? 'Done ' + ago(s.finished_at) : s.status === 'running' ? 'Running' : 'Stopped' }), s.errors ? h('span', { class: 'dim', text: '  ' + s.errors + ' errors' }) : ''),
				))),
			)
			: h('p', { class: 'empty', text: 'No full backup yet. The first one starts as soon as a game server connects.' });
		on('scan', () => route());

		const target = h('select', { class: 'input' },
			h('option', { value: '', text: 'Pick a game' }),
			r.universes.map((u) => h('option', { value: u.universe, selected: String(u.universe) === arg || null, text: 'Universe ' + u.universe + (u.universe === r.linked ? ' (linked now)' : u.held ? ' (new, held)' : '') + ' · seen ' + ago(u.last_seen) })),
		);
		const custom = h('input', { class: 'input', type: 'number', placeholder: 'or type a universe id', min: '1' });
		const picks = h('div', { class: 'store-picks' }, r.stores.map((s) => h('label', null, h('input', { type: 'checkbox', value: s, checked: true }), storeName(s))));
		const startBtn = h('button', { class: 'btn gold', type: 'submit', text: 'Start restore' });
		const err = h('p', { class: 'error' });
		const form = h('form', { class: 'stack', onsubmit: async (e) => {
			e.preventDefault();
			err.textContent = '';
			const universe = Number(custom.value) || Number(target.value);
			const mode = form.querySelector('input[name=mode]:checked').value;
			const chosen = [...picks.querySelectorAll('input:checked')].map((i) => i.value);
			const stores = chosen.length === r.stores.length ? null : chosen;
			if (!universe) return (err.textContent = 'Pick the game to restore into.');
			if (stores && !stores.length) return (err.textContent = 'Pick at least one store.');
			const words = mode === 'overwrite' ? 'This writes the backup over whatever that game has now.' : "Only keys the game doesn't have yet are written.";
			if (!confirm('Restore into universe ' + universe + '? ' + words)) return;
			startBtn.disabled = true;
			try {
				const res = await api('/api/admin/restores', { method: 'POST', body: { universe, mode, stores } });
				toast('Restore queued: ' + whole.format(res.total) + ' keys. A server in that game picks it up within 20 seconds.');
				route();
			} catch (e2) {
				err.textContent = e2.message;
				startBtn.disabled = false;
			}
		} },
			h('div', { class: 'form-grid' }, h('label', { class: 'field' }, h('span', { text: 'Game to restore into' }), target), h('label', { class: 'field' }, h('span', { text: 'Universe id' }), custom)),
			h('div', { class: 'stack', style: 'gap:0.5rem' },
				h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'mode', value: 'overwrite', checked: true }), h('span', null, h('b', { text: 'Write the whole backup' }), h('span', { text: 'For a re-uploaded game. Everything from the backup goes in, over what that game has.' }))),
				h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'mode', value: 'missing' }), h('span', null, h('b', { text: "Only fill in what's missing" }), h('span', { text: "Keeps anything the game already has and writes only keys it doesn't." }))),
			),
			h('div', null, h('h2', { text: 'Stores to restore', style: 'margin-bottom:0.6rem' }), picks),
			h('div', { class: 'toolbar', style: 'margin:0' }, startBtn, h('button', { class: 'btn quiet', type: 'button', text: 'Link this game without restoring', onclick: linkOnly })),
			err,
		);
		async function linkOnly() {
			const universe = Number(custom.value) || Number(target.value);
			if (!universe) return (err.textContent = 'Pick a game.');
			if (!confirm('Link universe ' + universe + '? From now on its saves are the ones the site keeps.')) return;
			await api('/api/admin/link', { method: 'POST', body: { universe } });
			toast('Linked.');
			route();
		}

		const jobs = r.restores.length
			? h('table', { class: 'table' },
				h('thead', null, h('tr', null, h('th', { text: 'Into' }), h('th', { text: 'How' }), h('th', { text: 'Progress' }), h('th', { text: 'Status' }), h('th'))),
				h('tbody', null, r.restores.map((j) => {
					const done = j.written + j.skipped + j.failed;
					const pct = j.total ? Math.min(100, Math.round((100 * done) / j.total)) : j.status === 'done' ? 100 : 0;
					return h('tr', null,
						h('td', { class: 'mono', text: j.universe }),
						h('td', { class: 'dim', text: j.mode === 'overwrite' ? 'Whole backup' : 'Missing only' }),
						h('td', { style: 'min-width:180px' }, whole.format(j.written) + ' written' + (j.skipped ? ', ' + whole.format(j.skipped) + ' kept' : '') + (j.failed ? ', ' + whole.format(j.failed) + ' failed' : '') + ' of ' + whole.format(j.total), h('div', { class: 'bar' }, h('i', { style: 'width:' + pct + '%' }))),
						h('td', null, h('span', { class: 'pill ' + (j.status === 'done' ? 'green' : j.status === 'running' ? 'gold' : j.status === 'cancelled' ? 'red' : ''), text: j.status === 'pending' ? 'Waiting for that game' : j.status[0].toUpperCase() + j.status.slice(1) })),
						h('td', { class: 'n' }, ['pending', 'running'].includes(j.status) ? h('button', { class: 'btn small danger', type: 'button', text: 'Cancel', onclick: async () => {
							await api('/api/admin/restores/' + j.id + '/cancel', { method: 'POST' });
							route();
						} }) : ''),
					);
				})),
			)
			: h('p', { class: 'empty', text: 'No restores yet.' });
		let t = 0;
		on('restore', () => {
			if (Date.now() - t < 1500) return;
			t = Date.now();
			if (location.hash.startsWith('#backups') || location.hash.startsWith('#restore')) route();
		});

		return h('div', null,
			pageHead('Backups', 'Every save is copied the moment it happens. A full backup also reads every data store from start to finish, every ' + o.settings.scanHours + ' hours.'),
			panel('Full backups', o.linked ? 'Game: universe ' + o.linked : null, scans),
			h('div', { class: 'section' }, panel('Restores', null, jobs)),
			h('div', { class: 'section' }, panel('Restore into a game', null, h('div', { class: 'panel-body stack' },
				h('p', { class: 'muted', style: 'max-width:75ch' }, 'If the game gets taken down: publish the place to a new experience (keep WebsiteSync, WebsiteData and WebsiteConfig in it) and join it once. It shows up here as a new game. Restore into it and a running server writes everything back.'),
				form,
			))),
		);
	};

	// files ----------------------------------------------------------------------------------------------
	views.files = async () => {
		const files = await api('/api/admin/files');
		const input = h('input', { type: 'file', hidden: true, multiple: true });
		const note = h('input', { class: 'input', placeholder: 'Note (optional), like "Christmas update"', style: 'max-width:420px' });
		const drop = h('label', { class: 'drop' }, h('b', { text: 'Drop place files here' }), h('span', { text: 'or click to pick them. .rbxl, models, anything up to 500 MB.' }), input);
		async function send(list) {
			for (const file of list) {
				const fd = new FormData();
				fd.append('file', file);
				fd.append('note', note.value);
				toast('Uploading ' + file.name + '…');
				try {
					await api('/api/admin/files', { method: 'POST', body: fd });
				} catch (e) {
					toast(e.message);
					return;
				}
			}
			toast('Uploaded.');
			route();
		}
		input.addEventListener('change', () => send([...input.files]));
		drop.addEventListener('dragover', (e) => {
			e.preventDefault();
			drop.classList.add('over');
		});
		drop.addEventListener('dragleave', () => drop.classList.remove('over'));
		drop.addEventListener('drop', (e) => {
			e.preventDefault();
			drop.classList.remove('over');
			send([...e.dataTransfer.files]);
		});
		return h('div', null,
			pageHead('Files', 'Keep copies of the place file here, so a deleted game is never the end.'),
			h('div', { class: 'stack' },
				note,
				drop,
				panel('Saved files', files.length ? whole.format(files.length) : null, files.length
					? h('table', { class: 'table' },
						h('thead', null, h('tr', null, h('th', { text: 'File' }), h('th', { class: 'n', text: 'Size' }), h('th', { text: 'Uploaded' }), h('th'))),
						h('tbody', null, files.map((f) => h('tr', null,
							h('td', null, h('b', { text: f.name }), f.note ? h('div', { class: 'muted', text: f.note }) : ''),
							h('td', { class: 'n', text: bytes(f.size) }),
							h('td', { class: 'dim', text: when(f.uploaded_at) }),
							h('td', { class: 'n' },
								h('a', { class: 'btn small', href: '/api/admin/files/' + f.id, text: 'Download' }), ' ',
								h('button', { class: 'btn small danger', type: 'button', text: 'Delete', onclick: async () => {
									if (!confirm('Delete ' + f.name + "? It can't be brought back.")) return;
									await api('/api/admin/files/' + f.id, { method: 'DELETE' });
									route();
								} }),
							),
						))),
					)
					: h('p', { class: 'empty', text: 'No files yet.' })),
			),
		);
	};

	// settings -------------------------------------------------------------------------------------------
	views.settings = async () => {
		const [r, devices] = await Promise.all([api('/api/admin/settings'), api('/api/admin/devices')]);
		const s = r.settings;
		let shown = false;
		const keyCode = h('code', { text: '•'.repeat(24) });
		const field = (label, name, extra = {}) => h('label', { class: 'field' }, h('span', { text: label }), h(extra.tag || 'input', { name, value: extra.tag ? null : s[name], text: extra.tag ? s[name] : null, ...extra.attrs }));
		const publicBox = h('input', { type: 'checkbox', checked: s.publicPage === '1' });
		const form = h('form', { class: 'panel-body stack', onsubmit: async (e) => {
			e.preventDefault();
			const body = Object.fromEntries(new FormData(form).entries());
			body.publicPage = publicBox.checked ? '1' : '0';
			await api('/api/admin/settings', { method: 'POST', body });
			document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = body.gameName || 'so upset rn'));
			toast('Saved.');
		} },
			h('div', { class: 'form-grid' },
				field('Game name', 'gameName'),
				field('Discord invite link', 'discordUrl', { attrs: { placeholder: 'https://discord.gg/…' } }),
				field('Place id (the Play button)', 'placeId', { attrs: { inputmode: 'numeric' } }),
				field('Universe id (stats and thumbnail)', 'universeId', { attrs: { inputmode: 'numeric' } }),
			),
			field('Line under the name', 'tagline', { tag: 'textarea', attrs: { rows: 2 } }),
			h('div', { class: 'form-grid' },
				field('Full backup every (hours)', 'scanHours', { attrs: { type: 'number', min: 1, max: 168 } }),
				field('Keep logs for (days)', 'logDays', { attrs: { type: 'number', min: 1, max: 3650 } }),
			),
			h('label', { class: 'choice' }, publicBox, h('span', null, h('b', { text: 'Let players see the public page' }), h('span', { text: "The leaderboards and Play button at the site's address. Off: only your devices see anything. The dashboard is always only yours." }))),
			h('div', null, h('button', { class: 'btn gold', type: 'submit', text: 'Save settings' })),
		);

		const linkBox = h('div', { class: 'key-box', hidden: true });
		const deviceRows = devices.map((d) => h('tr', null,
			h('td', null, h('b', { text: d.name }), d.current ? h('span', { class: 'pill gold', text: 'this device', style: 'margin-left:0.6rem' }) : ''),
			h('td', { class: 'dim', text: when(d.created_at) }),
			h('td', { class: 'dim', text: d.current ? 'now' : ago(d.last_seen) }),
			h('td', { class: 'n' }, devices.length > 1 ? h('button', { class: 'btn small danger', type: 'button', text: 'Remove', onclick: async () => {
				if (!confirm('Remove ' + d.name + "? It won't be able to open the site any more.")) return;
				await api('/api/admin/devices/' + encodeURIComponent(d.id), { method: 'DELETE' });
				if (d.current) location.reload();
				else route();
			} }) : ''),
		));

		const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
		importInput.addEventListener('change', async () => {
			const file = importInput.files[0];
			if (!file) return;
			if (!confirm('Add everything in ' + file.name + " to the site? Keys in the file replace the site's copy.")) return;
			const fd = new FormData();
			fd.append('file', file);
			toast('Importing…');
			try {
				const res = await api('/api/admin/import', { method: 'POST', body: fd });
				toast('Imported ' + whole.format(res.entries) + ' keys (' + whole.format(res.changed) + ' changed).');
			} catch (e) {
				toast(e.message);
			}
		});

		return h('div', null,
			pageHead('Settings'),
			h('div', { class: 'stack' },
				panel('Your devices', 'Only these can open the site', h('table', { class: 'table' },
					h('thead', null, h('tr', null, h('th', { text: 'Device' }), h('th', { text: 'Added' }), h('th', { text: 'Last used' }), h('th'))),
					h('tbody', null, deviceRows),
				), h('div', { class: 'panel-body stack', style: 'border-top:1px solid var(--line-soft)' },
					h('div', null, h('button', { class: 'btn', type: 'button', text: 'Add a device', onclick: async () => {
						const r2 = await api('/api/admin/devices/link', { method: 'POST' });
						linkBox.replaceChildren(h('code', { text: r2.url }), h('button', { class: 'btn small', type: 'button', text: 'Copy', onclick: async () => {
							await navigator.clipboard.writeText(r2.url);
							toast('Link copied.');
						} }));
						linkBox.hidden = false;
						toast('Open the link on your other device within ' + r2.minutes + ' minutes. It works once.');
					} })),
					linkBox,
				)),
				panel('Public page and backups', null, form),
				panel('Game connection', null, h('div', { class: 'panel-body stack' },
					h('ol', { class: 'steps' },
						h('li', null, 'In Roblox Studio, open ServerStorage > WebsiteConfig.'),
						h('li', null, 'Url is ', h('span', { class: 'mono', text: location.origin }), ' and Key is the game key below.'),
						h('li', null, 'Publish. Every server connects by itself.'),
					),
					h('div', { class: 'key-box' },
						keyCode,
						h('button', { class: 'btn small', type: 'button', text: 'Show', onclick: (e) => {
							shown = !shown;
							keyCode.textContent = shown ? r.gameKey : '•'.repeat(24);
							e.target.textContent = shown ? 'Hide' : 'Show';
						} }),
						h('button', { class: 'btn small', type: 'button', text: 'Copy', onclick: async () => {
							await navigator.clipboard.writeText(r.gameKey);
							toast('Game key copied.');
						} }),
						r.keyFromEnv ? '' : h('button', { class: 'btn small danger', type: 'button', text: 'Make a new key', onclick: async () => {
							if (!confirm('Make a new game key? The game stops connecting until you put the new one in WebsiteConfig.')) return;
							const res = await api('/api/admin/gamekey', { method: 'POST' });
							r.gameKey = res.gameKey;
							keyCode.textContent = shown ? r.gameKey : '•'.repeat(24);
							toast('New key made. Put it in WebsiteConfig and publish.');
						} }),
					),
					h('p', { class: 'dim' }, 'Keep the key secret: anyone with it could send data to the site.'),
				)),
				panel('Copy of everything', null, h('div', { class: 'panel-body stack' },
					h('p', { class: 'muted' }, 'Download all the data the site holds, to keep somewhere else too. Import puts a downloaded copy back, here or on a new site.'),
					h('div', { class: 'toolbar', style: 'margin:0' },
						h('a', { class: 'btn', href: '/api/admin/export', text: 'Download all data' }),
						h('a', { class: 'btn quiet', href: '/api/admin/export?logs=1', text: 'Download with logs' }),
						h('button', { class: 'btn quiet', type: 'button', text: 'Import a copy', onclick: () => importInput.click() }),
						importInput,
					),
				)),
			),
		);
	};

	// ------------------------------------------------------------------------------------------------------
	async function start() {
		try {
			await api('/api/admin/me');
		} catch {
			return;
		}
		$('login').hidden = true;
		$('app').hidden = false;
		startStream();
		api('/api/admin/settings').then((r) => document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = r.settings.gameName))).catch(() => {});
		route();
	}

	start().then(() => {
		if ($('app').hidden && $('login').hidden) showLogin();
	});
})();
