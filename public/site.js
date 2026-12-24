// The public page: fills in the game's live numbers and leaderboards from /api/public/summary.
(() => {
	const $ = (id) => document.getElementById(id);
	const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
	const whole = new Intl.NumberFormat('en');
	let boards = [];
	let current = null;

	function format(value, kind) {
		if (kind === 'robux') return 'R$ ' + whole.format(Math.round(value));
		if (kind === 'minutes') {
			const h = Math.floor(value / 60);
			return h >= 1 ? whole.format(h) + ' h' : Math.round(value) + ' min';
		}
		return whole.format(Math.round(value));
	}

	function el(tag, props = {}, kids = []) {
		const node = document.createElement(tag);
		for (const [k, v] of Object.entries(props)) {
			if (k === 'text') node.textContent = v;
			else node.setAttribute(k, v);
		}
		for (const kid of kids) node.append(kid);
		return node;
	}

	function showBoard(id) {
		current = id;
		for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.dataset.id === id));
		const board = boards.find((b) => b.id === id);
		const list = $('board');
		list.replaceChildren();
		if (!board || !board.rows.length) {
			list.append(el('li', { class: 'empty', style: 'display:block', text: 'Nobody on this board yet.' }));
			return;
		}
		board.rows.forEach((r, i) => {
			const face = r.headshot ? el('img', { src: r.headshot, alt: '', loading: 'lazy', width: 44, height: 44 }) : el('span', { class: 'noface' });
			list.append(
				el('li', {}, [
					el('span', { class: 'rank', text: String(i + 1) }),
					face,
					el('span', { class: 'who' }, [el('b', { text: r.display }), el('span', { text: '@' + r.name })]),
					el('span', { class: 'val', text: format(r.value, board.format) }),
				]),
			);
		});
	}

	function fill(data) {
		if (data.gameName) {
			document.querySelectorAll('[data-name]').forEach((n) => (n.textContent = data.gameName));
			document.title = data.gameName;
		}
		if (data.tagline) $('tagline').textContent = data.tagline;
		if (data.placeId) {
			const url = 'https://www.roblox.com/games/' + data.placeId;
			$('play').href = url;
			$('foot-play').href = url;
		}
		document.querySelectorAll('[data-discord]').forEach((a) => {
			a.hidden = !data.discordUrl;
			if (data.discordUrl) {
				a.href = data.discordUrl;
				a.target = '_blank';
				a.rel = 'noopener';
			}
		});

		const live = Math.max(data.live ? data.live.players : 0, (data.game && data.game.playing) || 0);
		$('live').textContent = whole.format(live);
		$('live-dot').classList.toggle('off', live === 0);
		const up = data.live ? data.live.servers : 0;
		$('servers').textContent = whole.format(up);
		$('servers').nextElementSibling.textContent = up === 1 ? 'server up right now' : 'servers up right now';
		if (data.game) {
			$('visits').textContent = compact.format(data.game.visits || 0);
			$('favorites').textContent = compact.format(data.game.favorites || 0);
			const votes = (data.game.upVotes || 0) + (data.game.downVotes || 0);
			$('liked').textContent = votes ? Math.round((100 * data.game.upVotes) / votes) + '%' : '–';
		}

		const img = $('shot');
		const shot = data.images && data.images.thumbnails && data.images.thumbnails[0];
		if (shot && img.src !== shot) {
			img.onload = () => img.classList.add('ready');
			img.src = shot;
		}

		boards = data.boards || [];
		const tabs = $('tabs');
		if (tabs.children.length !== boards.length) {
			tabs.replaceChildren(
				...boards.map((b) => {
					const t = el('button', { role: 'tab', class: 'brackets', 'data-id': b.id, text: b.label });
					t.addEventListener('click', () => showBoard(b.id));
					return t;
				}),
			);
		}
		if (!boards.length) {
			$('board').replaceChildren(el('li', { class: 'empty', style: 'display:block', text: 'The boards fill in once the game has sent its first backup.' }));
		} else {
			showBoard(boards.some((b) => b.id === current) ? current : boards[0].id);
		}
	}

	async function load() {
		try {
			const res = await fetch('/api/public/summary');
			if (res.ok) fill(await res.json());
		} catch {
			// (keep what's on the page)
		}
	}

	load();
	setInterval(load, 30000);
})();
