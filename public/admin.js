// The staff dashboard: overview, live logs, every data store key, players, restore, files, settings.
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
		toastTimer = setTimeout(() => t.remove(), 3500);
	}

	function ago(ms) {
		if (!ms) return 'never';
		const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
		if (s < 5) return 'just now';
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
		return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	}

	function bytes(n) {
		if (!n) return '0 KB';
		if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
		if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
		return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
	}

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

	function face(url, size = 48) {
		return url ? h('img', { src: url, alt: '', width: size, height: size, loading: 'lazy' }) : h('span', { class: 'noface' });
	}

	const storeLabel = (kind) => (kind === 'o' ? 'Leaderboard' : 'Data store');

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
	function on(type, fn) {
		listeners[type].push(fn);
	}
	function clearListeners() {
		for (const k of Object.keys(listeners)) listeners[k] = [];
	}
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
		$('conn-text').textContent = live ? 'Game connected' : lastBeat ? 'Game last seen ' + ago(lastBeat) : 'Waiting for the game';
	}
	setInterval(setConnected, 10000);

	// ------------------------------------------------------------------------------------------------------
	// pages
	// ------------------------------------------------------------------------------------------------------
	const views = {};
	let renderToken = 0;

	async function route() {
		const [name, arg] = (location.hash.slice(1) || 'overview').split('/');
		const view = views[name] ? name : 'overview';
		for (const a of $('nav').children) a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + view);
		if (document.querySelector('#nav [aria-current]')) document.querySelector('#nav [aria-current]').setAttribute('aria-current', 'page');
		clearListeners();
		const token = ++renderToken;
		main.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
		try {
			const node = await views[view](arg);
			if (token === renderToken) main.replaceChildren(node);
		} catch (err) {
			if (token === renderToken && err.message !== 'signed out') main.replaceChildren(h('p', { class: 'error', text: err.message }));
		}
	}
	window.addEventListener('hashchange', route);

	// overview -------------------------------------------------------------------------------------------
	views.overview = async () => {
		const o = await api('/api/admin/overview');
		document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = o.settings.gameName));
		const livePlayers = o.servers.reduce((n, s) => n + s.count, 0);
		if (o.servers.length || (o.lastSave && Date.now() - o.lastSave < 120000)) {
			lastBeat = Math.max(lastBeat, ...o.servers.map((s) => s.seen_at), o.lastSave || 0);
			setConnected();
		}
		const root = h('div', null);
		root.append(
			h('div', { class: 'head-row' }, h('h1', { text: 'overview' }), h('button', { class: 'btn', type: 'button', onclick: askScan, disabled: o.scanAsked || null, text: o.scanAsked ? 'Backup asked for' : 'Back up everything now' })),
		);
		if (!o.linked) {
			root.append(h('div', { class: 'notice' }, h('p', null, 'No game is connected yet. Put the game key in the game (', h('a', { href: '#settings', text: 'Settings' }), ' shows how), publish, and join once.')));
		}
		for (const u of o.held) {
			root.append(
				h('div', { class: 'notice' },
					h('p', null, h('b', { text: 'A new game is connected (universe ' + u.universe + '). ' }), "Its saves aren't kept yet, so it can't overwrite your backup. Restore your data into it, or link it if it's your game now."),
					h('a', { class: 'btn gold', href: '#restore/' + u.universe, text: 'Restore into this game' }),
				),
			);
		}
		const stats = h('div', { class: 'stats' },
			stat(whole.format(livePlayers), 'playing now', 'live-players'),
			stat(whole.format(o.servers.length), 'servers up', 'live-servers'),
			stat(whole.format(o.keys), 'keys saved', 'keys'),
			stat(whole.format(o.players), 'players known'),
			stat(whole.format(o.savesToday), 'saves today', 'saves-today'),
			stat(whole.format(o.logsToday), 'logs today', 'logs-today'),
			stat(bytes(o.dbBytes), 'stored'),
		);
		root.append(stats);

		// live servers
		root.append(h('h2', { text: 'Servers' }));
		const serverBox = h('div', null);
		const drawServers = (list) => {
			serverBox.replaceChildren(
				list.length
					? h('table', { class: 'table' },
						h('thead', null, h('tr', null, h('th', { text: 'Server' }), h('th', { text: 'Players' }), h('th', { text: 'Who' }), h('th', { text: 'Up since' }))),
						h('tbody', null, list.map((s) => h('tr', null,
							h('td', { class: 'mono', text: s.job_id.slice(0, 8) + (s.private ? ' (private)' : '') }),
							h('td', { class: 'num', text: s.count + (s.max ? ' / ' + s.max : '') }),
							h('td', null, s.players.slice(0, 8).map((p, i) => [i ? ', ' : '', h('a', { href: '#players/' + p[0], text: p[2] || p[1] })]), s.players.length > 8 ? ' +' + (s.players.length - 8) : ''),
							h('td', { class: 'muted', text: ago(s.started_at) }),
						))))
					: h('p', { class: 'muted', text: 'No servers running right now.' }),
			);
		};
		drawServers(o.servers);
		root.append(serverBox);
		let serverTimer = 0;
		on('servers', () => {
			if (Date.now() - serverTimer < 5000) return;
			serverTimer = Date.now();
			api('/api/admin/servers').then((list) => {
				drawServers(list);
				const el = $('live-players');
				if (el) el.textContent = whole.format(list.reduce((n, s) => n + s.count, 0));
				const el2 = $('live-servers');
				if (el2) el2.textContent = whole.format(list.length);
			}).catch(() => {});
		});

		// recent saves
		root.append(h('h2', { text: 'Latest saves' }));
		const recentBody = h('tbody', null, o.recent.map(recentRow));
		root.append(
			o.recent.length
				? h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', { text: 'Store' }), h('th', { text: 'Key' }), h('th', { text: 'Saved' }), h('th', { text: 'From' }))), recentBody)
				: h('p', { class: 'muted', text: 'Nothing saved yet. Saves show up here the moment the game makes them.' }),
		);
		on('data', (list) => {
			for (const c of list) {
				recentBody.prepend(recentRow({ ...c, updated_at: Date.now(), source: 'live' }));
				while (recentBody.children.length > 12) recentBody.lastChild.remove();
			}
			const el = $('saves-today');
			if (el) el.textContent = whole.format(Number(el.textContent.replace(/,/g, '')) + list.length);
		});
		on('logs', (list) => {
			const el = $('logs-today');
			if (el) el.textContent = whole.format(Number(el.textContent.replace(/,/g, '')) + list.length);
		});

		// full backups
		root.append(h('h2', { text: 'Full backups' }));
		root.append(
			h('p', { class: 'muted', style: 'margin-top:-0.4rem;max-width:70ch' }, 'Every save is copied the moment it happens. A full backup also reads every data store from start to end, every ' + o.settings.scanHours + ' hours, to catch anything else.'),
			o.scans.length
				? h('table', { class: 'table' },
					h('thead', null, h('tr', null, h('th', { text: 'Started' }), h('th', { text: 'Keys read' }), h('th', { text: 'Stores' }), h('th', { text: 'Status' }))),
					h('tbody', null, o.scans.map((s) => h('tr', null,
						h('td', { text: when(s.started_at) }),
						h('td', { class: 'num', text: whole.format(s.keys) }),
						h('td', { class: 'num', text: s.stores || '' }),
						h('td', null, h('span', { class: 'pill ' + (s.status === 'done' ? 'green' : s.status === 'running' ? 'gold' : ''), text: s.status === 'done' ? 'Done ' + ago(s.finished_at) : s.status === 'running' ? 'Running' : 'Stopped' }), s.errors ? h('span', { class: 'muted', text: '  ' + s.errors + ' errors' }) : ''),
					))))
				: h('p', { class: 'muted', text: 'No full backup yet. The first one starts as soon as the game connects.' }),
		);
		on('scan', () => {
			if (location.hash.slice(1) === 'overview' || !location.hash) route();
		});
		return root;
	};

	function stat(value, label, id) {
		return h('div', null, h('b', { id: id || null, text: value }), h('span', { text: label }));
	}

	function recentRow(e) {
		const link = '#data/' + encodeURIComponent([e.kind, e.store, e.scope, e.key].join('\u0001'));
		return h('tr', { class: 'click', onclick: () => (location.hash = link) },
			h('td', null, e.store, ' ', e.kind === 'o' ? h('span', { class: 'pill', text: 'leaderboard' }) : ''),
			h('td', { class: 'mono', text: e.key + (e.del ? ' (deleted)' : '') }),
			h('td', { class: 'muted', text: ago(e.updated_at) }),
			h('td', { class: 'muted', text: e.source === 'live' ? 'Game save' : e.source === 'scan' ? 'Full backup' : e.source }),
		);
	}

	async function askScan(e) {
		await api('/api/admin/scan', { method: 'POST' });
		e.target.disabled = true;
		e.target.textContent = 'Backup asked for';
		toast('A server will start the backup within a few seconds.');
	}

	// logs -----------------------------------------------------------------------------------------------
	views.logs = async () => {
		const channels = await api('/api/admin/channels');
		let channel = '';
		let q = '';
		let oldest = null;
		const list = h('div', null);
		const more = h('button', { class: 'btn quiet', type: 'button', text: 'Show older', onclick: () => load(false) });
		const search = h('input', { class: 'input', type: 'search', placeholder: 'Search logs, names, ids…', 'aria-label': 'Search logs' });
		let searchTimer;
		search.addEventListener('input', () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => {
				q = search.value.trim();
				load(true);
			}, 250);
		});
		const chips = h('div', { class: 'chips' });
		const drawChips = () => {
			chips.replaceChildren(
				h('button', { type: 'button', 'aria-pressed': String(channel === ''), onclick: () => pick(''), text: 'All' }),
				...channels.map((c) => h('button', { type: 'button', 'aria-pressed': String(channel === c.channel), onclick: () => pick(c.channel) }, c.channel, h('small', { text: whole.format(c.n) }))),
			);
		};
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
			if (fresh && !rows.length) list.append(h('p', { class: 'muted', text: channel || q ? 'No logs match.' : 'No logs yet. They show up here the moment the game sends them.' }));
			more.hidden = rows.length < 150;
		}
		on('logs', (rows) => {
			for (const r of rows) {
				if (!channels.some((c) => c.channel === r.channel)) {
					channels.unshift({ channel: r.channel, n: 0 });
				}
				const c = channels.find((x) => x.channel === r.channel);
				c.n += 1;
				if (channel && r.channel !== channel) continue;
				if (q && !JSON.stringify(r).toLowerCase().includes(q.toLowerCase())) continue;
				const empty = list.querySelector('p.muted');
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
			h('div', { class: 'head-row' }, h('h1', { text: 'logs' }), h('span', { class: 'muted', text: 'Everything the game logs, as it happens.' })),
			h('div', { class: 'toolbar' }, search),
			chips,
			list,
			h('div', { style: 'margin-top:1rem' }, more),
		);
	};

	function logRow(r) {
		const fields = r.fields ? JSON.parse(r.fields) : [];
		return h('div', { class: 'log' },
			h('time', { datetime: new Date(r.at).toISOString(), title: new Date(r.at).toLocaleString(), text: when(r.at) }),
			h('span', { class: 'ch', text: r.channel }),
			h('div', { class: 'what' },
				r.user_id ? h('a', { class: 'user', href: '#players/' + r.user_id, text: r.user_name || r.user_id }) : '',
				r.user_id && r.title ? ' ' : '',
				r.title ? h('b', { text: r.title }) : '',
				r.body ? h('p', { text: r.body }) : '',
				fields.length ? h('div', { class: 'fields' }, fields.map((f) => h('span', null, f[0] + ': ', h('b', { text: f[1] })))) : '',
			),
		);
	}

	// data -----------------------------------------------------------------------------------------------
	views.data = async (arg) => {
		const stores = await api('/api/admin/stores');
		let pickStore = null;
		let pickKey = null;
		if (arg) {
			const [kind, store, scope, key] = decodeURIComponent(arg).split('\u0001');
			pickStore = { kind, store, scope };
			pickKey = key;
		}
		const storeList = h('div', { class: 'list' });
		const keyList = h('div', { class: 'list' });
		const viewer = h('div', { class: 'viewer' }, h('p', { class: 'muted', text: 'Pick a store, then a key.' }));
		const keyHead = h('span', { text: 'Keys' });
		const keySearch = h('input', { class: 'input', type: 'search', placeholder: 'Key or player name', 'aria-label': 'Search keys' });
		let current = null;
		let currentKey = null;
		let searchTimer;
		keySearch.addEventListener('input', () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(() => current && loadKeys(current), 250);
		});

		function drawStores() {
			storeList.replaceChildren(
				...stores.map((s) => h('button', {
					type: 'button',
					'aria-selected': String(!!current && current.kind === s.kind && current.store === s.store && current.scope === s.scope),
					onclick: () => openStore(s),
				}, s.store, h('small', { text: storeLabel(s.kind) + (s.scope !== 'global' ? ' · ' + s.scope : '') + ' · ' + whole.format(s.keys) + (s.keys === 1 ? ' key' : ' keys') }))),
			);
			if (!stores.length) storeList.append(h('p', { class: 'muted', style: 'padding:0.9rem', text: 'Nothing saved yet.' }));
		}

		async function openStore(s) {
			current = s;
			currentKey = null;
			drawStores();
			keyHead.textContent = s.store;
			await loadKeys(s);
		}

		async function loadKeys(s) {
			const rows = await api('/api/admin/keys?' + new URLSearchParams({ kind: s.kind, store: s.store, scope: s.scope, q: keySearch.value.trim() }));
			keyList.replaceChildren(
				...rows.map((r) => h('button', { type: 'button', 'aria-selected': String(r.key === currentKey), onclick: () => openKey(r.key) },
					h('span', { class: 'mono', text: r.key }),
					h('small', { text: (r.name ? r.name + ' · ' : '') + bytes(r.size) + ' · ' + ago(r.updated_at) }),
				)),
			);
			if (!rows.length) keyList.append(h('p', { class: 'muted', style: 'padding:0.9rem', text: 'No keys match.' }));
		}

		async function openKey(key) {
			currentKey = key;
			for (const b of keyList.children) b.setAttribute && b.setAttribute('aria-selected', String(b.querySelector('.mono') && b.querySelector('.mono').textContent === key));
			const s = current;
			const r = await api('/api/admin/entry?' + new URLSearchParams({ kind: s.kind, store: s.store, scope: s.scope, key }));
			if (!r.entry) {
				viewer.replaceChildren(h('p', { class: 'muted', text: 'This key was deleted.' }), historyBlock(r.history, s, key));
				return;
			}
			const e = r.entry;
			viewer.replaceChildren(
				h('div', { class: 'head-row', style: 'margin-bottom:0.6rem' },
					h('b', { class: 'mono', text: key }),
					h('button', { class: 'btn quiet', type: 'button', text: 'Download', onclick: () => download(`${s.store}-${key}.json`, e.value) }),
				),
				h('div', { class: 'meta' },
					h('span', { text: storeLabel(s.kind) + ' ' + s.store }),
					e.user_id ? h('a', { href: '#players/' + e.user_id, text: 'Player ' + e.user_id }) : '',
					h('span', { text: bytes(e.size) }),
					h('span', { text: 'Saved ' + ago(e.updated_at) + ' (' + (e.source === 'live' ? 'game save' : e.source === 'scan' ? 'full backup' : e.source) + ')' }),
				),
				jsonBlock(e.value),
				historyBlock(r.history, s, key),
			);
		}

		function historyBlock(history, s, key) {
			if (!history.length) return h('p', { class: 'muted history', text: 'No earlier versions.' });
			return h('div', { class: 'history' },
				h('h2', { text: 'Earlier versions', style: 'margin-top:1.4rem' }),
				h('table', { class: 'table' },
					h('tbody', null, history.map((v) => h('tr', null,
						h('td', { text: when(v.saved_at) }),
						h('td', { class: 'muted', text: v.size == null ? 'deleted' : bytes(v.size) }),
						h('td', null, v.size == null ? '' : h('button', { type: 'button', text: 'View', onclick: () => viewVersion(v.id) })),
						h('td', null, v.size == null ? '' : h('button', { type: 'button', text: 'Use this version', onclick: () => useVersion(v.id, s, key) })),
					))),
				),
			);
		}

		async function viewVersion(id) {
			const v = await api('/api/admin/history/' + id);
			const back = h('button', { class: 'btn quiet', type: 'button', text: 'Back to the current value', onclick: () => openKey(currentKey) });
			viewer.replaceChildren(h('div', { class: 'head-row', style: 'margin-bottom:0.6rem' }, h('b', { text: 'Version from ' + when(v.saved_at) }), back), jsonBlock(v.value));
		}

		async function useVersion(id, s, key) {
			if (!confirm('Put this earlier version back on the site? The game gets it the next time you restore.')) return;
			await api('/api/admin/history/' + id + '/use', { method: 'POST' });
			toast('Earlier version is the current one on the site now.');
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
			h('div', { class: 'head-row' }, h('h1', { text: 'data' }), h('span', { class: 'muted', text: 'Every data store and leaderboard key, with its earlier versions.' })),
			h('div', { class: 'browser' },
				h('section', null, h('div', { class: 'pane-head', text: 'Stores' }), storeList),
				h('section', null, h('div', { class: 'pane-head' }, keyHead), h('div', { class: 'search' }, keySearch), keyList),
				h('section', null, viewer),
			),
		);
	};

	// players --------------------------------------------------------------------------------------------
	views.players = async (arg) => {
		if (arg) return playerPage(Number(arg));
		const box = h('div', { class: 'people' });
		const search = h('input', { class: 'input', type: 'search', placeholder: 'Username, display name or user id', 'aria-label': 'Find a player' });
		async function load() {
			const rows = await api('/api/admin/players?' + new URLSearchParams({ q: search.value.trim() }));
			box.replaceChildren(
				...rows.map((p) => h('a', { class: 'person', href: '#players/' + p.user_id },
					face(p.headshot),
					h('span', null, h('b', { text: p.display || p.name || p.user_id }), h('span', { text: (p.name ? '@' + p.name : 'id ' + p.user_id) + (p.last_seen ? ' · ' + ago(p.last_seen) : p.keys ? ' · ' + p.keys + (p.keys === 1 ? ' save' : ' saves') : '') })),
				)),
			);
			if (!rows.length) box.append(h('p', { class: 'muted', style: 'padding:1rem 0', text: 'No players match.' }));
		}
		let timer;
		search.addEventListener('input', () => {
			clearTimeout(timer);
			timer = setTimeout(load, 300);
		});
		await load();
		return h('div', null,
			h('div', { class: 'head-row' }, h('h1', { text: 'players' }), h('span', { class: 'muted', text: 'Everyone with saved data or seen in a server. Pick one to see all their data.' })),
			h('div', { class: 'toolbar' }, search),
			box,
		);
	};

	async function playerPage(id) {
		const r = await api('/api/admin/player/' + id);
		const p = r.player;
		const blocks = h('div', { class: 'data-block' },
			r.entries.length
				? r.entries.map((e) => h('details', null,
					h('summary', null, h('b', null, e.store, ' ', h('span', { class: 'mono', text: e.key })), h('span', { text: bytes(e.size) + ' · saved ' + ago(e.updated_at) })),
					jsonBlock(e.value),
				))
				: h('p', { class: 'muted', style: 'padding:1rem 0', text: 'No saved data for this player.' }),
		);
		return h('div', null,
			h('p', null, h('a', { href: '#players', class: 'muted', text: 'Players' })),
			h('div', { class: 'profile' },
				face(r.headshot, 96),
				h('div', null,
					h('h1', { text: (p.display || p.name || String(id)).toLowerCase() }),
					h('p', { class: 'muted', style: 'margin:0.3rem 0 0' }, p.name ? '@' + p.name + ' · ' : '', 'id ' + id, p.first_seen ? ' · first seen ' + when(p.first_seen) : '', p.last_seen ? ' · last seen ' + ago(p.last_seen) : ''),
					h('p', { style: 'margin:0.6rem 0 0' }, h('a', { href: 'https://www.roblox.com/users/' + id + '/profile', target: '_blank', rel: 'noopener', text: 'Roblox profile' }), '   ',
						r.entries.length ? h('button', { class: 'btn quiet', type: 'button', style: 'margin-left:0.8rem;padding:0.45em 0.9em', text: 'Download all their data', onclick: () => download('player-' + id + '.json', r.entries) }) : ''),
				),
			),
			h('h2', { text: 'Their data' }),
			blocks,
			h('h2', { text: 'Their logs' }),
			r.logs.length ? h('div', null, r.logs.map(logRow)) : h('p', { class: 'muted', text: 'No logs for this player.' }),
		);
	}

	// restore --------------------------------------------------------------------------------------------
	views.restore = async (arg) => {
		const r = await api('/api/admin/restores');
		const target = h('select', { id: 'restore-target' },
			h('option', { value: '', text: 'Pick a game' }),
			r.universes.map((u) => h('option', { value: u.universe, selected: String(u.universe) === arg || null, text: 'Universe ' + u.universe + (u.universe === r.linked ? ' (linked now)' : u.held ? ' (new, held)' : '') + ' · seen ' + ago(u.last_seen) })),
		);
		const custom = h('input', { type: 'number', placeholder: 'or type a universe id', min: '1' });
		const picks = h('div', { class: 'store-picks' }, r.stores.map((s) => h('label', null, h('input', { type: 'checkbox', value: s, checked: true }), s)));
		const startBtn = h('button', { class: 'btn gold', type: 'submit', text: 'Start restore' });
		const err = h('p', { class: 'error' });

		const form = h('form', { onsubmit: async (e) => {
			e.preventDefault();
			err.textContent = '';
			const universe = Number(custom.value) || Number(target.value);
			const mode = form.querySelector('input[name=mode]:checked').value;
			const chosen = [...picks.querySelectorAll('input:checked')].map((i) => i.value);
			const stores = chosen.length === r.stores.length ? null : chosen;
			if (!universe) return (err.textContent = 'Pick the game to restore into.');
			if (stores && !stores.length) return (err.textContent = 'Pick at least one store.');
			const words = mode === 'overwrite' ? 'This writes the backup over whatever that game has now.' : 'Only keys the game doesn\'t have yet are written.';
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
			h('div', { class: 'form-grid' },
				h('label', { class: 'field' }, h('span', { text: 'Game to restore into' }), target),
				h('label', { class: 'field' }, h('span', { text: 'Universe id' }), custom),
			),
			h('div', { style: 'max-width:900px' },
				h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'mode', value: 'overwrite', checked: true }), h('span', null, h('b', { text: 'Write the whole backup' }), h('span', { text: 'For a re-uploaded game. Everything from the backup goes in, over what the new game has.' }))),
				h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'mode', value: 'missing' }), h('span', null, h('b', { text: 'Only fill in what\'s missing' }), h('span', { text: 'Keeps anything the game already has; writes only keys it doesn\'t.' }))),
			),
			h('h2', { text: 'Stores to restore' }),
			picks,
			h('div', { class: 'toolbar' }, startBtn, h('button', { class: 'btn quiet', type: 'button', text: 'Link this game without restoring', onclick: linkOnly })),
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

		const jobs = h('div', null, r.restores.length
			? h('table', { class: 'table' },
				h('thead', null, h('tr', null, h('th', { text: 'Into' }), h('th', { text: 'How' }), h('th', { text: 'Progress' }), h('th', { text: 'Status' }), h('th', null))),
				h('tbody', null, r.restores.map((j) => {
					const done = j.written + j.skipped + j.failed;
					const pct = j.total ? Math.min(100, Math.round((100 * done) / j.total)) : j.status === 'done' ? 100 : 0;
					return h('tr', null,
						h('td', { class: 'mono', text: j.universe }),
						h('td', { class: 'muted', text: j.mode === 'overwrite' ? 'Whole backup' : 'Missing only' }),
						h('td', { style: 'min-width:180px' }, whole.format(j.written) + ' written' + (j.skipped ? ', ' + whole.format(j.skipped) + ' kept' : '') + (j.failed ? ', ' + whole.format(j.failed) + ' failed' : '') + ' of ' + whole.format(j.total), h('div', { class: 'bar' }, h('i', { style: 'width:' + pct + '%' }))),
						h('td', null, h('span', { class: 'pill ' + (j.status === 'done' ? 'green' : j.status === 'running' ? 'gold' : j.status === 'cancelled' ? 'red' : ''), text: j.status === 'pending' ? 'Waiting for that game' : j.status[0].toUpperCase() + j.status.slice(1) })),
						h('td', null, ['pending', 'running'].includes(j.status) ? h('button', { class: 'btn danger', type: 'button', style: 'padding:0.35em 0.8em', text: 'Cancel', onclick: async () => { await api('/api/admin/restores/' + j.id + '/cancel', { method: 'POST' }); route(); } }) : ''),
					);
				})))
			: h('p', { class: 'muted', text: 'No restores yet.' }));
		let t = 0;
		on('restore', () => {
			if (Date.now() - t < 1500) return;
			t = Date.now();
			api('/api/admin/restores').then((fresh) => {
				r.restores = fresh.restores;
				if (location.hash.startsWith('#restore')) route();
			}).catch(() => {});
		});

		return h('div', null,
			h('div', { class: 'head-row' }, h('h1', { text: 'restore' })),
			h('p', { style: 'max-width:72ch;margin-top:-0.6rem' }, 'If the game gets taken down: re-upload the place to a new experience (keep WebsiteSync and WebsiteConfig in it), publish and join it once. It shows up below as a new game. Restore into it and the game writes all of it back while a server is running.'),
			r.linked ? h('p', { class: 'muted' }, 'The game whose saves the site keeps now: universe ', h('span', { class: 'mono', text: r.linked }), '.') : '',
			h('h2', { text: 'Restores' }),
			jobs,
			h('h2', { text: 'New restore' }),
			form,
		);
	};

	// files ----------------------------------------------------------------------------------------------
	views.files = async () => {
		const files = await api('/api/admin/files');
		const input = h('input', { type: 'file', hidden: true, multiple: true });
		const note = h('input', { class: 'input', placeholder: 'Note (optional), e.g. "Christmas update"', style: 'max-width:420px' });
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
			h('div', { class: 'head-row' }, h('h1', { text: 'files' }), h('span', { class: 'muted', text: 'Keep copies of the place file here, so a deleted game is never the end.' })),
			h('div', { class: 'toolbar' }, note),
			drop,
			files.length
				? h('table', { class: 'table' },
					h('thead', null, h('tr', null, h('th', { text: 'File' }), h('th', { text: 'Size' }), h('th', { text: 'Uploaded' }), h('th', null), h('th', null))),
					h('tbody', null, files.map((f) => h('tr', null,
						h('td', null, h('b', { text: f.name }), f.note ? h('div', { class: 'muted', text: f.note }) : ''),
						h('td', { class: 'num', text: bytes(f.size) }),
						h('td', { class: 'muted', text: when(f.uploaded_at) }),
						h('td', null, h('a', { href: '/api/admin/files/' + f.id, text: 'Download' })),
						h('td', null, h('button', { class: 'btn danger', type: 'button', style: 'padding:0.35em 0.8em', text: 'Delete', onclick: async () => {
							if (!confirm('Delete ' + f.name + '? It can\'t be brought back.')) return;
							await api('/api/admin/files/' + f.id, { method: 'DELETE' });
							route();
						} })),
					))))
				: h('p', { class: 'muted', text: 'No files yet.' }),
		);
	};

	// settings -------------------------------------------------------------------------------------------
	views.settings = async () => {
		const r = await api('/api/admin/settings');
		const s = r.settings;
		let shown = false;
		const keyCode = h('code', { text: '•'.repeat(24) });
		const origin = location.origin;
		const field = (label, name, extra = {}) => h('label', { class: 'field' }, h('span', { text: label }), h(extra.tag || 'input', { name, value: extra.tag ? null : s[name], text: extra.tag ? s[name] : null, ...extra.attrs }));
		const publicBox = h('input', { type: 'checkbox', checked: s.publicPage === '1' });
		const form = h('form', { onsubmit: async (e) => {
			e.preventDefault();
			const body = Object.fromEntries(new FormData(form).entries());
			body.publicPage = publicBox.checked ? '1' : '0';
			await api('/api/admin/settings', { method: 'POST', body });
			toast('Saved.');
		} },
			h('div', { class: 'form-grid' },
				field('Game name', 'gameName'),
				field('Discord invite link', 'discordUrl', { attrs: { placeholder: 'https://discord.gg/…' } }),
				field('Place id (the Play button)', 'placeId', { attrs: { inputmode: 'numeric' } }),
				field('Universe id (stats and thumbnail)', 'universeId', { attrs: { inputmode: 'numeric' } }),
			),
			h('div', { style: 'max-width:900px' }, field('Line under the name', 'tagline', { tag: 'textarea', attrs: { rows: 2 } })),
			h('div', { class: 'form-grid' },
				field('Full backup every (hours)', 'scanHours', { attrs: { type: 'number', min: 1, max: 168 } }),
				field('Keep logs for (days)', 'logDays', { attrs: { type: 'number', min: 1, max: 3650 } }),
			),
			h('label', { class: 'choice', style: 'max-width:900px' }, publicBox,
				h('div', null, h('b', { text: 'Let players see the public page' }), h('span', { text: 'The leaderboards and Play button at the site\'s address. Off: only your devices see anything. The dashboard is always only yours.' }))),
			h('button', { class: 'btn gold', type: 'submit', text: 'Save settings' }),
		);
		const importInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
		importInput.addEventListener('change', async () => {
			const file = importInput.files[0];
			if (!file) return;
			if (!confirm('Add everything in ' + file.name + ' to the site? Keys in the file replace the site\'s copy.')) return;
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
		const devices = await api('/api/admin/devices');
		const linkBox = h('div', { class: 'key-box', hidden: true });
		const deviceRows = devices.map((d) => h('tr', null,
			h('td', null, d.name, d.current ? h('span', { class: 'pill', text: 'this device', style: 'margin-left:0.6rem' }) : ''),
			h('td', { text: when(d.created_at) }),
			h('td', { text: d.current ? 'now' : ago(d.last_seen) }),
			h('td', null, devices.length > 1 ? h('button', { type: 'button', text: 'Remove', onclick: async () => {
				if (!confirm('Remove ' + d.name + '? It won\'t be able to open the site any more.')) return;
				await api('/api/admin/devices/' + encodeURIComponent(d.id), { method: 'DELETE' });
				if (d.current) location.reload();
				else route();
			} }) : ''),
		));
		const devicesBlock = h('div', null,
			h('h2', { text: 'Your devices', style: 'margin-top:0' }),
			h('p', { class: 'muted', style: 'max-width:70ch;margin-top:-0.3rem' }, 'The site only opens on these. Any other device just sees "Not found", even with the password.'),
			h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', { text: 'Device' }), h('th', { text: 'Added' }), h('th', { text: 'Last used' }), h('th'))), h('tbody', null, deviceRows)),
			h('div', { class: 'toolbar', style: 'margin-top:1rem' },
				h('button', { class: 'btn', type: 'button', text: 'Add a device', onclick: async () => {
					const r2 = await api('/api/admin/devices/link', { method: 'POST' });
					linkBox.replaceChildren(
						h('code', { text: r2.url }),
						h('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async () => {
							await navigator.clipboard.writeText(r2.url);
							toast('Link copied.');
						} }),
					);
					linkBox.hidden = false;
					toast('Open the link on your other device within ' + r2.minutes + ' minutes. It works once.');
				} }),
			),
			linkBox,
		);
		return h('div', null,
			h('h1', { text: 'settings' }),
			devicesBlock,
			h('h2', { text: 'Connect the game' }),
			h('ol', { class: 'steps' },
				h('li', null, 'In Roblox Studio, open ServerStorage > WebsiteConfig.'),
				h('li', null, 'Set Url to ', h('span', { class: 'mono', text: origin }), ' and Key to the game key below.'),
				h('li', null, 'Publish. Every server connects by itself; the dot at the bottom left turns green.'),
			),
			h('div', { class: 'key-box' },
				keyCode,
				h('button', { class: 'btn', type: 'button', text: 'Show', onclick: (e) => {
					shown = !shown;
					keyCode.textContent = shown ? r.gameKey : '•'.repeat(24);
					e.target.textContent = shown ? 'Hide' : 'Show';
				} }),
				h('button', { class: 'btn', type: 'button', text: 'Copy', onclick: async () => {
					await navigator.clipboard.writeText(r.gameKey);
					toast('Game key copied. Paste it into WebsiteConfig.');
				} }),
				r.keyFromEnv ? '' : h('button', { class: 'btn danger', type: 'button', text: 'Make a new key', onclick: async () => {
					if (!confirm('Make a new game key? The game stops connecting until you paste the new one into WebsiteConfig.')) return;
					const res = await api('/api/admin/gamekey', { method: 'POST' });
					r.gameKey = res.gameKey;
					keyCode.textContent = shown ? r.gameKey : '•'.repeat(24);
					toast('New key made. Paste it into WebsiteConfig and publish.');
				} }),
			),
			h('p', { class: 'muted', style: 'max-width:70ch' }, 'Keep the key secret: anyone with it could send data to the site. If it ever leaks, make a new one.'),
			h('h2', { text: 'Public page and backups' }),
			form,
			h('h2', { text: 'Copy of everything' }),
			h('p', { style: 'max-width:72ch;margin-top:-0.3rem' }, 'Download all the data the site holds, to keep somewhere else too. Import puts a downloaded copy back (on this site or a new one).'),
			h('div', { class: 'toolbar' },
				h('a', { class: 'btn', href: '/api/admin/export', text: 'Download all data' }),
				h('a', { class: 'btn quiet', href: '/api/admin/export?logs=1', text: 'Download with logs' }),
				h('button', { class: 'btn quiet', type: 'button', text: 'Import a copy', onclick: () => importInput.click() }),
				importInput,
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
		route();
	}

	start().then(() => {
		if ($('app').hidden && $('login').hidden) showLogin();
	});
})();
