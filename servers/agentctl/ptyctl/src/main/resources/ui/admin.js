'use strict';

/*
 * ptyctl 控制台。
 *
 * 没有框架：每个视图从接口拿数据后重建自己的 DOM。项目名、prompt 和命令
 * 输出一律走 textContent，当纯文本处理。
 */

const ui = {
	shell: document.getElementById('shell'),
	scrim: document.getElementById('scrim'),
	side: document.getElementById('side'),
	nav: document.getElementById('nav'),
	apps: document.getElementById('apps'),
	who: document.getElementById('who'),
	role: document.getElementById('role'),
	avatar: document.getElementById('avatar'),
	logout: document.getElementById('logout'),
	newApp: document.getElementById('new-app'),
	menu: document.getElementById('menu'),
	navClose: document.getElementById('nav-close'),
	topbarTitle: document.getElementById('topbar-title'),
	view: document.getElementById('view'),
	login: document.getElementById('login'),
	loginForm: document.getElementById('login-form'),
	loginUser: document.getElementById('login-user'),
	loginPassword: document.getElementById('login-password'),
	loginError: document.getElementById('login-error'),
	loginSubmit: document.getElementById('login-submit'),
	loginHost: document.getElementById('login-host'),
	toasts: document.getElementById('toasts'),
};

const state = {
	me: null,
	apps: [],
	nodes: [],
	offline: [],
	current: null,
};

let seq = 0;
let uid = 0;

/* --------------------------------------------------------------- 小工具 */

function h(tag, props = {}, ...kids) {
	const node = document.createElement(tag);

	for (const [key, value] of Object.entries(props)) {
		if (value == null || value === false)
			continue;

		if (key === 'class')
			node.className = value;
		else if (key === 'text')
			node.textContent = value;
		else if (key === 'dataset')
			Object.assign(node.dataset, value);
		else if (key === 'value' || key === 'checked' || key === 'disabled' ||
			 key === 'hidden')
			continue;
		else if (key.startsWith('on') && typeof value === 'function')
			node.addEventListener(key.slice(2).toLowerCase(), value);
		else if (value === true)
			node.setAttribute(key, '');
		else
			node.setAttribute(key, String(value));
	}

	for (const kid of kids.flat(Infinity)) {
		if (kid == null || kid === false)
			continue;

		node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
	}

	if (props.value !== undefined && 'value' in node)
		node.value = props.value;

	if (props.checked !== undefined && 'checked' in node)
		node.checked = props.checked;

	if (props.disabled)
		node.disabled = true;

	if (props.hidden)
		node.hidden = true;

	return node;
}

function ensureId(control) {
	if (!control.id)
		control.id = 'f' + ++uid;

	return control;
}

function selectBox(control) {
	return h('span', { class: 'select-wrap' }, control);
}

function field(labelText, control, hint) {
	ensureId(control);

	return h('div', { class: 'field' },
		h('label', { class: 'label', for: control.id, text: labelText }),
		control,
		hint ? h('p', { class: 'field-hint', text: hint }) : null);
}

function selectField(labelText, control) {
	ensureId(control);

	return h('div', { class: 'field' },
		h('label', { class: 'label', for: control.id, text: labelText }),
		selectBox(control));
}

function groupField(labelText, control) {
	return h('div', { class: 'field' },
		h('span', { class: 'label', text: labelText }),
		control);
}

function setTitle(text) {
	document.title = text ? text + ' · ptyctl' : 'ptyctl';
	ui.topbarTitle.textContent = text || '';
}

function toast(message) {
	const node = h('div', { class: 'toast', text: message });

	ui.toasts.append(node);
	setTimeout(() => node.remove(), 3200);
}

function copyText(value) {
	const fallback = () => {
		const area = h('textarea', {
			class: 'clip',
			value,
			readonly: true,
			'aria-hidden': 'true',
		});

		document.body.append(area);
		area.select();

		const copied = document.execCommand('copy');

		area.remove();
		toast(copied ? '已复制' : '复制失败');
	};

	if (navigator.clipboard && window.isSecureContext)
		navigator.clipboard.writeText(value).then(() => toast('已复制'), fallback);
	else
		fallback();
}

async function api(path, options = {}) {
	const init = { method: options.method || 'GET', headers: {} };

	if (options.body !== undefined) {
		init.headers['Content-Type'] = 'application/json';
		init.body = JSON.stringify(options.body);
	}

	const res = await fetch(path, init);
	const raw = await res.text();
	let data = null;

	if (raw) {
		try {
			data = JSON.parse(raw);
		} catch {
			data = raw;
		}
	}

	if (res.status === 401 && state.me) {
		state.me = null;
		state.apps = [];
		state.current = null;
		showLogin();
		toast('登录已失效');

		const error = new Error('登录已失效');

		error.expired = true;
		throw error;
	}

	if (!res.ok)
		throw new Error((data && data.error) || res.status + ' ' + res.statusText);

	return data;
}

function formatTime(seconds) {
	if (!seconds)
		return '-';

	const date = new Date(seconds * 1000);
	const pad = (value) => String(value).padStart(2, '0');

	return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' +
		pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' +
		pad(date.getMinutes());
}

function emptyState(mark, message) {
	return h('div', { class: 'empty' },
		h('span', { class: 'empty-mark', text: mark }),
		h('p', { text: message }));
}

function sectionHead(kicker, title, ...tools) {
	return h('div', { class: 'section-head' },
		h('div', { class: 'section-title' },
			h('p', { class: 'sec-kicker', text: kicker }),
			h('h2', { text: title })),
		tools.length ? h('div', { class: 'section-tools' }, ...tools) : null);
}

function statStrip(items) {
	return h('div', { class: 'stat-grid' },
		...items.map(([label, value, hint, tone]) =>
			h('div', { class: 'stat-card' + (tone ? ' ' + tone : '') },
				h('span', { class: 'stat-label', text: label }),
				h('strong', { class: 'stat-value', text: String(value) }),
				hint ? h('span', { class: 'stat-hint', text: hint }) : null)));
}

/* --------------------------------------------------------------- 对话框 */

function openDialog({ kicker, title, description, body, footer, wide }) {
	let dlg;

	dlg = h('dialog', { class: 'dlg' + (wide ? ' wide' : '') },
		h('div', { class: 'dlg-head' },
			h('div', { class: 'dlg-heading' },
				kicker ? h('p', { class: 'kicker', text: kicker }) : null,
				h('h2', { class: 'dlg-title', text: title }),
				description ? h('p', { class: 'dlg-desc', text: description }) : null),
			h('button', {
				type: 'button',
				class: 'icon-btn',
				'aria-label': '关闭',
				onclick: () => dlg.close(),
			}, '×')),
		body ? h('div', { class: 'dlg-body' }, body) : null,
		footer ? h('div', { class: 'dlg-foot' }, footer) : null);

	document.body.append(dlg);
	dlg.addEventListener('close', () => dlg.remove());
	dlg.addEventListener('click', (event) => {
		if (event.target === dlg)
			dlg.close();
	});
	dlg.showModal();

	return dlg;
}

function formDialog({
	title,
	kicker,
	description,
	fields,
	submitText,
	validate,
	onSubmit,
	aside,
	wide,
}) {
	const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
	const showError = (message) => {
		error.textContent = message;
		error.hidden = !message;
	};
	const cancel = h('button', { type: 'button', class: 'btn small' }, '取消');
	const submit = h('button', { type: 'submit', class: 'btn solid small' }, submitText);
	const form = h('form', { novalidate: true },
		h('div', { class: 'dlg-body' }, ...fields),
		h('div', { class: 'dlg-foot' },
			aside ? h('span', { class: 'dlg-aside' }, aside) : null,
			error,
			cancel,
			submit));
	let dlg;

	dlg = h('dialog', { class: 'dlg' + (wide ? ' wide' : '') },
		h('div', { class: 'dlg-head' },
			h('div', { class: 'dlg-heading' },
				kicker ? h('p', { class: 'kicker', text: kicker }) : null,
				h('h2', { class: 'dlg-title', text: title }),
				description ? h('p', { class: 'dlg-desc', text: description }) : null),
			h('button', {
				type: 'button',
				class: 'icon-btn',
				'aria-label': '关闭',
				onclick: () => dlg.close(),
			}, '×')),
		form);

	document.body.append(dlg);
	dlg.addEventListener('close', () => dlg.remove());
	dlg.addEventListener('click', (event) => {
		if (event.target === dlg)
			dlg.close();
	});

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		showError('');

		if (validate && !validate())
			return;

		submit.disabled = true;

		try {
			const message = await onSubmit();

			if (message) {
				showError(message);
				submit.disabled = false;
				return;
			}

			dlg.close();
		} catch (failure) {
			if (failure.expired)
				return;

			showError(failure.message);
			submit.disabled = false;
		}
	});

	cancel.addEventListener('click', () => dlg.close());
	dlg.showModal();

	const first = form.querySelector('input:not([type="checkbox"]), select, textarea');

	(first || cancel).focus();

	return dlg;
}

function confirmDialog({ title, description, confirmText, danger = true }) {
	return new Promise((resolve) => {
		let accepted = false;

		const cancel = h('button', { type: 'button', class: 'btn small' }, '取消');
		const ok = h('button', {
			type: 'button',
			class: 'btn small ' + (danger ? 'danger' : 'solid'),
		}, confirmText);
		const dlg = openDialog({
			kicker: '确认',
			title,
			description,
			footer: [cancel, ok],
		});

		cancel.addEventListener('click', () => dlg.close());
		ok.addEventListener('click', () => {
			accepted = true;
			dlg.close();
		});
		dlg.addEventListener('close', () => resolve(accepted));
		cancel.focus();
	});
}

function showToken(value) {
	const copy = h('button', { type: 'button', class: 'btn small' }, '复制令牌');
	const close = h('button', { type: 'button', class: 'btn solid small' }, '关闭');
	const dlg = openDialog({
		kicker: '令牌',
		title: '令牌已生成',
		description: '关闭后不再显示，请立即复制保存。',
		body: h('code', { class: 'token-value', text: value }),
		footer: [copy, close],
	});

	copy.addEventListener('click', () => copyText(value));
	close.addEventListener('click', () => dlg.close());
	copy.focus();
}

/* --------------------------------------------------------------- 登录 */

function showLogin() {
	seq++;
	state.me = null;
	state.apps = [];
	state.nodes = [];
	state.offline = [];
	state.current = null;
	closeNav();
	ui.shell.hidden = true;
	ui.login.hidden = false;
	setTitle('');
	ui.loginError.hidden = true;
	ui.loginError.textContent = '';
	ui.loginPassword.value = '';
	ui.loginHost.textContent = 'ptyctl.auchovy.com';

	if (location.hash)
		history.replaceState(null, '', location.pathname + location.search);

	for (const dlg of document.querySelectorAll('dialog[open]'))
		dlg.close();

	ui.loginUser.focus();
}

async function enter() {
	ui.shell.hidden = false;
	ui.login.hidden = true;
	ui.who.textContent = state.me.user;
	ui.role.textContent = state.me.admin ? '管理员' : '成员';
	ui.avatar.textContent = (state.me.user || '?').trim().charAt(0).toUpperCase() || '?';

	for (const link of ui.nav.querySelectorAll('[data-admin]'))
		link.hidden = !state.me.admin;

	ui.newApp.hidden = !state.me.admin;

	if (!location.hash.startsWith('#/'))
		history.replaceState(null, '', location.pathname + location.search + '#/overview');

	await loadApps();
	await render();
}

async function boot() {
	try {
		state.me = await api('/api/me');
	} catch {
		state.me = null;
	}

	if (!state.me) {
		showLogin();
		return;
	}

	try {
		await enter();
	} catch (failure) {
		if (failure.expired)
			return;

		ui.shell.hidden = false;
		ui.login.hidden = true;
		renderError(failure.message);
	}
}

/* --------------------------------------------------------------- 外壳 */

async function loadApps() {
	const { projects = [] } = await api('/api/projects');

	state.apps = projects;
}

function openNav() {
	ui.side.classList.add('open');
	ui.scrim.hidden = false;
}

function closeNav() {
	ui.side.classList.remove('open');
	ui.scrim.hidden = true;
}

function drawNav() {
	const current = state.current;

	if (!state.apps.length) {
		ui.apps.replaceChildren(h('p', { class: 'nav-empty', text: '还没有项目' }));
	} else {
		ui.apps.replaceChildren(...state.apps.map((app) => {
			const active = current && current.kind === 'app' && current.id === app.id;

			return h('a', {
				class: 'nav-app',
				href: '#/apps/' + app.id,
				'aria-current': active ? 'page' : null,
			},
				h('span', { class: 'nav-app-dot' }),
				h('span', { class: 'nav-app-name', text: app.name }),
				h('span', {
					class: 'nav-count',
					text: String((app.services || []).length),
				}));
		}));
	}

	for (const link of ui.nav.querySelectorAll('[data-nav]')) {
		const active = current && (current.kind === link.dataset.nav ||
			(link.dataset.nav === 'apps' && current.kind === 'app'));

		if (active)
			link.setAttribute('aria-current', 'page');
		else
			link.removeAttribute('aria-current');
	}
}

function renderError(message) {
	state.current = null;
	drawNav();
	setTitle('');
	ui.view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '错误' }),
				h('h1', { text: '出错了' }))),
		h('section', { class: 'section' },
			h('div', { class: 'panel' },
				emptyState('!', message))));
}

/* --------------------------------------------------------------- 路由 */

function currentHash() {
	return location.hash || '#/overview';
}

function hashAppId() {
	const match = currentHash().match(/^#\/apps\/(\d+)$/);

	return match ? Number(match[1]) : null;
}

async function render() {
	if (!state.me)
		return;

	const ticket = ++seq;
	const route = currentHash();
	const id = hashAppId();

	closeNav();
	window.scrollTo(0, 0);

	try {
		if (route === '#/overview' || route === '#/') {
			await renderOverview(ticket);
			return;
		}

		if (route === '#/nodes' && state.me.admin) {
			await renderNodes(ticket);
			return;
		}

		if (route === '#/users' && state.me.admin) {
			await renderUsers(ticket);
			return;
		}

		if (route === '#/tokens') {
			await renderTokens(ticket);
			return;
		}

		if (id != null) {
			await renderApp(id, ticket);
			return;
		}

		await renderAppsHome(ticket);
	} catch (failure) {
		if (failure.expired || ticket !== seq)
			return;

		if (failure.message === 'no such project' ||
		    failure.message === 'not authorized for this project') {
			await loadApps().catch(() => {});
			toast(failure.message);

			if (currentHash().startsWith('#/apps/'))
				location.hash = '#/apps';
			else
				await render();

			return;
		}

		renderError(failure.message);
	}
}

async function renderOverview(ticket) {
	const [projects, nodes] = await Promise.all([
		api('/api/projects'),
		state.me.admin ? api('/api/nodes') : Promise.resolve(null),
	]);

	if (ticket !== seq)
		return;

	state.apps = projects.projects || [];

	if (nodes) {
		state.nodes = nodes.nodes || [];
		state.offline = nodes.offline || [];
	}

	state.current = { kind: 'overview' };
	setTitle('概览');
	drawNav();

	const totalServices = state.apps.reduce(
		(sum, app) => sum + (app.services || []).length, 0);
	const stats = [
		['项目', state.apps.length, '已创建项目', 'blue'],
		['服务', totalServices, '已配置服务', 'purple'],
	];

	if (state.me.admin) {
		stats.unshift(
			['在线主机', state.nodes.length, '已接入主机', 'green'],
			['离线别名', state.offline.length, '未连接主机',
				state.offline.length ? 'amber' : 'green']);
	}

	const parts = [
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '控制台 / 概览' }),
				h('h1', { text: '概览' }),
				h('p', { class: 'page-meta', text: '主机节点与项目服务状态' })),
			state.me.admin
				? h('div', { class: 'page-actions' },
					h('button', {
						type: 'button',
						class: 'btn solid',
						onclick: newAppDialog,
					}, '新建项目'))
				: null),
		statStrip(stats),
	];

	if (state.me.admin) {
		parts.push(h('section', { class: 'section' },
			sectionHead('HOSTS', '主机列表',
				h('a', { class: 'btn small', href: '#/nodes' }, '查看全部')),
			h('div', { class: 'panel' },
				state.nodes.length
					? nodesTable(state.nodes)
					: emptyState('∅', '没有在线主机。'))));
	}

	parts.push(h('section', { class: 'section' },
		sectionHead('PROJECTS', '项目',
			h('a', { class: 'btn small', href: '#/apps' }, '查看全部')),
		state.apps.length
			? h('div', { class: 'project-grid' }, ...state.apps.map(projectCard))
			: h('div', { class: 'panel' },
				emptyState('∅', state.me.admin ? '还没有项目，先创建一个。' : '没有可用的项目。'))));

	ui.view.replaceChildren(...parts);
}

function projectCard(app) {
	const services = app.services || [];
	const keys = new Set(services.flatMap((service) => service.keys || []));
	const prompt = (app.prompt || '')
		.split('\n')
		.map((line) => line.trim())
		.find(Boolean);

	return h('a', { class: 'project-card', href: '#/apps/' + app.id },
		h('div', { class: 'card-top' },
			h('span', { class: 'card-no', text: '#' + app.id }),
			h('span', { class: 'card-arrow', text: '→' })),
		h('h2', { text: app.name }),
		h('p', {
			class: 'card-prompt',
			text: prompt || '未填写项目说明',
			title: app.prompt || undefined,
		}),
		h('div', { class: 'card-meta' },
			h('span', { class: 'meta-chip', text: services.length + ' 个服务' }),
			h('span', { class: 'meta-chip', text: keys.size + ' 台主机' })));
}

async function renderAppsHome(ticket) {
	if (ticket !== seq)
		return;

	state.current = { kind: 'apps' };
	setTitle('项目管理');
	drawNav();

	const totalServices = state.apps.reduce(
		(sum, app) => sum + (app.services || []).length, 0);
	const parts = [
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '资源 / 项目' }),
				h('h1', { text: '项目管理' }),
				h('p', {
					class: 'page-meta',
					text: state.apps.length + ' 个项目 · ' + totalServices + ' 个服务',
				})),
			state.me.admin
				? h('div', { class: 'page-actions' },
					h('button', {
						type: 'button',
						class: 'btn solid',
						onclick: newAppDialog,
					}, '新建项目'))
				: null),
	];

	if (!state.apps.length) {
		parts.push(h('section', { class: 'section' },
			h('div', { class: 'panel' },
				emptyState('∅', state.me.admin ? '还没有项目，先创建一个。' : '没有可用的项目。'))));
	} else {
		parts.push(h('section', { class: 'section' },
			h('div', { class: 'project-grid' }, ...state.apps.map(projectCard))));
	}

	ui.view.replaceChildren(...parts);
}

async function renderApp(id, ticket) {
	const [app, nodes] = await Promise.all([
		api('/api/projects/' + id),
		state.me.admin ? api('/api/nodes') : Promise.resolve(null),
	]);

	if (ticket !== seq)
		return;

	if (nodes) {
		state.nodes = nodes.nodes || [];
		state.offline = nodes.offline || [];
	}

	state.current = { kind: 'app', id };
	setTitle(app.name);
	drawNav();
	ui.view.replaceChildren(...appView(app));
}

/* --------------------------------------------------------------- 项目 */

function newAppDialog() {
	const name = h('input', {
		class: 'input',
		placeholder: '订单系统',
		autocomplete: 'off',
	});
	const prompt = h('textarea', {
		class: 'textarea code',
		rows: 5,
	});
	const error = h('p', { class: 'field-error', role: 'alert' });
	const nameField = field('名称', name);

	nameField.append(error);
	name.addEventListener('input', () => {
		error.textContent = '';
		name.removeAttribute('data-invalid');
	});

	formDialog({
		kicker: '项目',
		title: '新建项目',
		fields: [
			nameField,
			field('Prompt', prompt, 'agent 读取的项目说明，按 Markdown 编写。'),
		],
		submitText: '创建',
		validate: () => {
			if (name.value.trim()) {
				error.textContent = '';
				name.removeAttribute('data-invalid');
				return true;
			}

			error.textContent = '名称不能为空。';
			name.setAttribute('data-invalid', '');
			name.focus();

			return false;
		},
		onSubmit: async () => {
			const app = await api('/api/projects', {
				method: 'POST',
				body: { name: name.value.trim(), prompt: prompt.value },
			});

			state.apps = [...state.apps, app];
			toast('项目已创建');
			location.hash = '#/apps/' + app.id;

			return null;
		},
	});
}

function metaText(app, services) {
	const nodes = new Set(services.flatMap((service) => service.keys || [])).size;

	return '项目 #' + app.id + ' · ' + services.length + ' 个服务 · ' +
		nodes + ' 台主机';
}

function appView(app) {
	const services = app.services || [];
	const heading = h('h1', { text: app.name });
	const meta = h('p', { class: 'page-meta', text: metaText(app, services) });
	const updateMeta = (list) => {
		app.services = list;
		meta.textContent = metaText(app, list);
	};
	const terminal = terminalSection(app);
	const parts = [
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '项目 / #' + app.id }),
				heading,
				meta),
			state.me.admin
				? h('div', { class: 'page-actions' }, deleteAppButton(app))
				: null),
		terminal.section,
	];

	if (state.me.admin) {
		parts.push(servicesSection(app, terminal.refresh, updateMeta));
		parts.push(descriptionSection(app, heading));
	} else {
		parts.push(readonlyServices(services));
		parts.push(readonlyPrompt(app));
	}

	return parts;
}

function deleteAppButton(app) {
	return h('button', {
		type: 'button',
		class: 'btn small danger',
		onclick: async () => {
			const confirmed = await confirmDialog({
				title: '删除项目「' + app.name + '」？',
				description: '项目的服务和账号授权一并删除，不能撤销。',
				confirmText: '删除',
			});

			if (!confirmed)
				return;

			try {
				await api('/api/projects/' + app.id, { method: 'DELETE' });
			} catch (failure) {
				if (!failure.expired)
					toast(failure.message);

				return;
			}

			state.apps = state.apps.filter((item) => item.id !== app.id);
			toast('项目已删除');

			if (currentHash().startsWith('#/apps/'))
				location.hash = '#/apps';
			else
				await render();
		},
	}, '删除项目');
}

/* --------------------------------------------------------------- 执行 */

function terminalSection(app) {
	const pick = h('select', { class: 'select', 'aria-label': '服务' });
	const command = h('input', {
		class: 'console-input',
		placeholder: '输入命令，按 Enter 执行',
		'aria-label': '命令',
		spellcheck: 'false',
		autocomplete: 'off',
	});
	const run = h('button', { type: 'submit', class: 'console-run' }, '执行');
	const promptText = (state.me.user || 'user') + '@' + (app.name || 'project') + '>';
	const out = h('div', { class: 'console-out', 'aria-live': 'polite' });
	const welcome = () => h('div', { class: 'console-line console-welcome' },
		'ptyctl 命令终端已就绪。选择目标服务后输入命令，按 Enter 执行。');

	out.append(welcome());

	const clear = h('button', {
		type: 'button',
		class: 'console-clear',
		onclick: () => {
			out.replaceChildren(welcome());
			command.focus();
		},
	}, '清屏');
	const tools = h('div', { class: 'console-tools' },
		h('span', { class: 'console-target', text: '目标' }),
		h('span', { class: 'select-wrap console-select-wrap' }, pick),
		clear);
	const bar = h('form', { class: 'console-bar' },
		h('span', { class: 'console-prompt', 'aria-hidden': 'true', text: promptText }),
		command,
		run);
	const section = h('section', { class: 'section' },
		sectionHead('TERMINAL', '命令执行'),
		h('div', { class: 'console' },
			h('div', { class: 'console-head' },
				h('span', { class: 'console-icon', 'aria-hidden': 'true' }, '>_'),
				h('span', { class: 'console-title', text: '命令提示符 - pty / exec' }),
				h('span', { class: 'console-meta', text: app.name }),
				tools),
			out,
			bar));

	const refresh = () => {
		const keep = pick.value;

		pick.replaceChildren(
			h('option', { value: '', text: '全部服务' }),
			...(app.services || []).map((service) =>
				h('option', { value: service.name, text: service.name })));

		pick.value = (app.services || []).some((service) => service.name === keep)
			? keep
			: '';
	};

	refresh();

	const history = [];
	let cursor = 0;

	command.addEventListener('keydown', (event) => {
		if (event.key === 'ArrowUp') {
			if (!history.length)
				return;

			cursor = Math.max(0, cursor - 1);
			command.value = history[cursor] || '';
			event.preventDefault();
		} else if (event.key === 'ArrowDown') {
			if (!history.length)
				return;

			cursor = Math.min(history.length, cursor + 1);
			command.value = cursor < history.length ? history[cursor] : '';
			event.preventDefault();
		}
	});

	bar.addEventListener('submit', async (event) => {
		event.preventDefault();

		const value = command.value.trim();

		if (!value) {
			command.focus();
			return;
		}

		history.push(value);
		cursor = history.length;
		command.value = '';
		out.append(h('div', { class: 'console-line console-cmd' },
			h('span', { class: 'console-echo-prompt', text: promptText + ' ' }),
			h('span', { text: value })));
		const pending = h('div', { class: 'console-line console-pending', text: '正在执行…' });

		out.append(pending);
		out.scrollTop = out.scrollHeight;
		run.disabled = true;
		run.textContent = '执行中';

		try {
			const body = { project: app.id, command: value };

			if (pick.value)
				body.service = pick.value;

			const data = await api('/exec', { method: 'POST', body });
			const results = data.results || [];

			pending.remove();

			if (!results.length)
				out.append(h('div', { class: 'console-line console-note', text: '没有返回结果。' }));
			else
				for (const result of results)
					out.append(resultBlock(result));
		} catch (failure) {
			pending.remove();

			if (!failure.expired)
				out.append(h('div', {
					class: 'console-line console-note is-error',
					text: failure.message,
				}));
		} finally {
			run.disabled = false;
			run.textContent = '执行';
			out.scrollTop = out.scrollHeight;
			command.focus();
		}
	});

	return { section, refresh };
}

function resultBlock(result) {
	const failed = Boolean(result.error) || result.code !== 0;
	const status = result.error
		? h('span', { class: 'tag fail', text: result.error })
		: h('span', {
			class: 'tag ' + (result.code === 0 ? 'ok' : 'fail'),
			text: 'exit ' + result.code,
		});

	return h('div', { class: 'result' + (failed ? ' is-fail' : '') },
		h('div', { class: 'result-head' },
			h('span', { class: 'result-key' },
				h('span', { class: 'signal' + (failed ? ' fail' : '') }),
				h('code', { text: result.key })),
			h('span', { class: 'result-tags' },
				result.truncated ? h('span', { class: 'tag warn', text: '已截断' }) : null,
				status),
			h('button', {
				type: 'button',
				class: 'act',
				onclick: () => copyText(result.key),
			}, '复制 key')),
		result.output
			? h('pre', { class: 'result-output', text: result.output })
			: h('p', { class: 'result-empty', text: '（无输出）' }));
}

/* --------------------------------------------------------------- 服务编辑 */

function servicesSection(app, refreshTerminal, updateMeta) {
	const body = h('div');
	const add = h('button', {
		type: 'button',
		class: 'btn solid small',
	}, '新增服务');
	const section = h('section', { class: 'section' },
		sectionHead('SERVICES', '服务', add),
		h('div', { class: 'panel' }, body));

	const apply = (services) => {
		app.services = services;
		state.apps = state.apps.map((item) =>
			item.id === app.id ? { ...item, services } : item);
		refreshTerminal();
		updateMeta(services);
		drawNav();
		draw();
	};

	const draw = () => {
		const services = app.services || [];
		const online = new Set(state.nodes.map((node) => node.key));

		body.replaceChildren(services.length
			? h('div', { class: 'table-wrap' },
				h('table', { class: 'table wide' },
					h('thead', {},
						h('tr', {},
							h('th', { text: '服务名' }),
							h('th', { text: '主机' }),
							h('th', { class: 'cell-prompt', text: 'PROMPT' }),
							h('th', {},
								h('span', { class: 'sr-only', text: '操作' })))),
					h('tbody', {}, ...services.map((service, index) => {
						const preview = (service.prompt || '')
							.split('\n')
							.map((line) => line.trim())
							.find(Boolean);

						return h('tr', {},
							h('td', { class: 'cell-name', text: service.name }),
							h('td', {},
								service.keys.length
									? h('div', { class: 'key-chips' },
										...service.keys.map((key) =>
											h('span', {
												class: 'key-chip' + (online.has(key) ? '' : ' off'),
												title: online.has(key) ? '在线' : '不在线',
											},
												h('i'),
												h('span', { text: key }))))
									: h('span', { class: 'cell-muted', text: '未绑定' })),
							h('td', { class: 'cell-prompt' },
								h('div', {
									class: 'truncate',
									text: preview || '-',
									title: service.prompt || undefined,
								})),
							h('td', { class: 'cell-actions' },
								h('button', {
									type: 'button',
									class: 'act',
									onclick: () => serviceDialog(app, index, apply),
								}, '编辑'),
								h('button', {
									type: 'button',
									class: 'act danger',
									onclick: () => deleteService(app, index, apply),
								}, '删除')));
					}))))
			: emptyState('∅', '还没有服务。'));
	};

	add.addEventListener('click', () => serviceDialog(app, -1, apply));
	draw();

	return section;
}

async function deleteService(app, index, onSaved) {
	const service = app.services[index];
	const confirmed = await confirmDialog({
		title: '删除服务「' + service.name + '」？',
		description: '服务会从项目中移除。',
		confirmText: '删除',
	});

	if (!confirmed)
		return;

	const services = app.services
		.filter((_, i) => i !== index)
		.map((item) => ({
			name: item.name,
			prompt: item.prompt,
			keys: item.keys,
		}));

	try {
		const updated = await api('/api/projects/' + app.id, {
			method: 'PATCH',
			body: { services },
		});

		onSaved(updated.services);
		toast('服务已删除');
	} catch (failure) {
		if (!failure.expired)
			toast(failure.message);
	}
}

/*
 * 一个服务可以部署到多个节点。列表按节点键列出在线节点和已绑定但不在线
 * 的键，搜索只过滤列表，已选的项不会因为过滤而丢失。
 */
function serviceDialog(app, index, onSaved) {
	const current = index >= 0 ? app.services[index] : null;
	const name = h('input', {
		class: 'input',
		value: current ? current.name : '',
		placeholder: '服务名',
		autocomplete: 'off',
	});
	const prompt = h('textarea', {
		class: 'textarea code',
		rows: 6,
		value: current ? current.prompt : '',
	});
	const nameError = h('p', { class: 'field-error', role: 'alert' });
	const nameField = field('服务名', name);

	nameField.append(nameError);
	name.addEventListener('input', () => {
		nameError.textContent = '';
		name.removeAttribute('data-invalid');
	});

	const selected = new Set(current ? current.keys : []);
	const known = new Map();

	for (const node of state.nodes)
		known.set(node.key, {
			key: node.key,
			hint: node.hostname + ' ' + node.ip,
			meta: '',
		});

	for (const key of selected)
		if (!known.has(key))
			known.set(key, { key, hint: '', meta: '不在线' });

	const search = h('input', {
		class: 'input',
		type: 'search',
		placeholder: '搜索主机',
		'aria-label': '搜索主机',
	});
	const toggle = h('button', { type: 'button', class: 'act' }, '全选');
	const list = h('div', { class: 'pick-list' });
	const count = h('span', {});
	const manual = h('input', {
		class: 'input',
		placeholder: '主机键',
		'aria-label': '主机键',
		spellcheck: 'false',
		autocomplete: 'off',
	});
	const addManual = h('button', { type: 'button', class: 'btn small' }, '添加');
	const nodes = h('div', { class: 'field' },
		h('span', { class: 'label', text: '主机' }),
		h('div', { class: 'picker' },
			h('div', { class: 'picker-tools' }, search, toggle),
			list,
			h('div', { class: 'key-add' }, manual, addManual)));

	const visible = () => {
		const query = search.value.trim().toLowerCase();

		return [...known.values()].filter((node) =>
			!query ||
			(node.key + ' ' + node.hint).toLowerCase().includes(query));
	};

	const syncFooter = () => {
		const shown = visible();
		const allOn = shown.length > 0 && shown.every((node) => selected.has(node.key));

		toggle.textContent = allOn ? '清空' : '全选';
		toggle.disabled = shown.length === 0;
		count.textContent = '已选 ' + selected.size + ' 个';
	};

	const draw = () => {
		const shown = visible();

		list.replaceChildren(...(shown.length
			? shown.map((node) => {
				const box = h('input', {
					type: 'checkbox',
					checked: selected.has(node.key),
				});

				box.addEventListener('change', () => {
					if (box.checked)
						selected.add(node.key);
					else
						selected.delete(node.key);

					syncFooter();
				});

				return h('label', { class: 'pick-row' },
					box,
					h('span', { class: 'pick-main' },
						h('span', { class: 'pick-key', text: node.key }),
						node.hint ? h('span', { class: 'pick-hint', text: node.hint }) : null),
					node.meta ? h('span', { class: 'tag warn', text: node.meta }) : null);
			})
			: [h('p', {
				class: 'pick-empty',
				text: known.size ? '没有匹配的主机。' : '没有在线主机，可以直接输入主机键。',
			})]));

		syncFooter();
	};

	toggle.addEventListener('click', () => {
		const shown = visible();
		const allOn = shown.length > 0 && shown.every((node) => selected.has(node.key));

		for (const node of shown) {
			if (allOn)
				selected.delete(node.key);
			else
				selected.add(node.key);
		}

		draw();
	});

	const submitManual = () => {
		const value = manual.value.trim();

		if (!value) {
			manual.focus();
			return;
		}

		if (!known.has(value))
			known.set(value, { key: value, hint: '', meta: '不在线' });

		selected.add(value);
		manual.value = '';
		draw();
	};

	addManual.addEventListener('click', submitManual);
	manual.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter')
			return;

		event.preventDefault();
		submitManual();
	});
	search.addEventListener('input', draw);
	search.addEventListener('keydown', (event) => {
		if (event.key === 'Enter')
			event.preventDefault();
	});

	const dlg = formDialog({
		kicker: '服务',
		title: index >= 0 ? '编辑服务' : '新增服务',
		fields: [
			nameField,
			field('Prompt', prompt, '描述这个服务的职责，agent 执行时会读取。'),
			nodes,
		],
		aside: count,
		submitText: index >= 0 ? '保存' : '创建',
		wide: true,
		validate: () => {
			if (name.value.trim()) {
				nameError.textContent = '';
				name.removeAttribute('data-invalid');
				return true;
			}

			nameError.textContent = '服务名不能为空。';
			name.setAttribute('data-invalid', '');
			name.focus();

			return false;
		},
		onSubmit: async () => {
			const services = (app.services || []).map((item) => ({
				name: item.name,
				prompt: item.prompt,
				keys: item.keys,
			}));
			const entry = {
				name: name.value.trim(),
				prompt: prompt.value,
				keys: [...selected],
			};

			if (index >= 0)
				services[index] = entry;
			else
				services.push(entry);

			const updated = await api('/api/projects/' + app.id, {
				method: 'PATCH',
				body: { services },
			});

			onSaved(updated.services);
			toast('服务已保存');

			return undefined;
		},
	});

	draw();

	return dlg;
}

function descriptionSection(app, heading) {
	const name = h('input', { class: 'input', value: app.name });
	const prompt = h('textarea', {
		class: 'textarea code',
		rows: 7,
		value: app.prompt,
	});
	const error = h('p', { class: 'form-error', hidden: true, role: 'alert' });
	const status = h('span', { class: 'save-state', role: 'status' });
	const save = h('button', {
		type: 'submit',
		class: 'btn solid small',
		disabled: true,
	}, '保存');
	const form = h('form', { class: 'section' },
		sectionHead('CONFIG', '项目设置', status, save),
		h('div', { class: 'panel pad form-panel' },
			field('名称', name),
			field('Prompt', prompt, 'agent 读取的项目说明，按 Markdown 编写。'),
			error));

	let saved = JSON.stringify([app.name, app.prompt]);

	const sync = () => {
		const dirty = JSON.stringify([name.value, prompt.value]) !== saved;

		save.disabled = !dirty;

		if (dirty) {
			status.textContent = '未保存';
			status.dataset.tone = 'dirty';
			error.hidden = true;
			name.removeAttribute('data-invalid');
		} else if (status.textContent === '未保存') {
			status.textContent = '';
			delete status.dataset.tone;
		}
	};

	name.addEventListener('input', sync);
	prompt.addEventListener('input', sync);

	form.addEventListener('submit', async (event) => {
		event.preventDefault();

		if (!name.value.trim()) {
			error.hidden = false;
			error.textContent = '名称不能为空。';
			name.setAttribute('data-invalid', '');
			name.focus();
			return;
		}

		save.disabled = true;
		status.textContent = '保存中';
		status.dataset.tone = 'dirty';

		try {
			const updated = await api('/api/projects/' + app.id, {
				method: 'PATCH',
				body: { name: name.value.trim(), prompt: prompt.value },
			});

			app.name = updated.name;
			app.prompt = updated.prompt;
			name.value = updated.name;
			prompt.value = updated.prompt;
			saved = JSON.stringify([updated.name, updated.prompt]);
			heading.textContent = updated.name;
			state.apps = state.apps.map((item) =>
				item.id === app.id ? { ...item, name: updated.name } : item);
			setTitle(updated.name);
			drawNav();
			sync();
			status.textContent = '已保存';
			status.dataset.tone = 'ok';

			setTimeout(() => {
				if (status.isConnected && status.textContent === '已保存') {
					status.textContent = '';
					delete status.dataset.tone;
				}
			}, 2400);
		} catch (failure) {
			if (failure.expired)
				return;

			sync();
			error.hidden = false;
			error.textContent = failure.message;
		}
	});

	return form;
}

function readonlyServices(services) {
	return h('section', { class: 'section' },
		sectionHead('SERVICES', '服务'),
		h('div', { class: 'panel' },
			services.length
				? h('div', { class: 'table-wrap' },
					h('table', { class: 'table wide' },
						h('thead', {},
							h('tr', {},
								h('th', { text: '服务名' }),
								h('th', { text: '主机' }),
								h('th', { class: 'cell-prompt', text: 'PROMPT' }))),
						h('tbody', {}, ...services.map((service) => {
							const preview = (service.prompt || '')
								.split('\n')
								.map((line) => line.trim())
								.find(Boolean);

							return h('tr', {},
								h('td', { class: 'cell-name', text: service.name }),
								h('td', {},
									service.keys.length
										? h('div', { class: 'key-chips' },
											...service.keys.map((key) =>
												h('span', { class: 'key-chip' },
													h('span', { text: key }))))
										: h('span', { class: 'cell-muted', text: '未绑定' })),
								h('td', { class: 'cell-prompt' },
									h('div', {
										class: 'truncate',
										text: preview || '-',
										title: service.prompt || undefined,
									})));
						}))))
				: emptyState('∅', '还没有服务。')));
}

function readonlyPrompt(app) {
	return h('section', { class: 'section' },
		sectionHead('PROMPT', '项目说明'),
		h('div', { class: 'panel pad' },
			app.prompt
				? h('pre', { class: 'prompt-view', text: app.prompt })
				: h('p', { class: 'cell-muted', text: '没有填写项目 Prompt。' })));
}

/* --------------------------------------------------------------- 主机 */

async function renderNodes(ticket) {
	const data = await api('/api/nodes');

	if (ticket !== seq)
		return;

	state.nodes = data.nodes || [];
	state.offline = data.offline || [];
	state.current = { kind: 'nodes' };
	setTitle('主机');
	drawNav();

	const covered = new Set();

	for (const node of state.nodes)
		for (const id of node.projects || [])
			covered.add(id);

	const filter = h('input', {
		class: 'input',
		type: 'search',
		placeholder: '过滤主机',
		'aria-label': '过滤主机',
	});
	const tableHost = h('div', { class: 'panel' });
	const offlineBody = h('div');
	const offlineSection = h('section', { class: 'section' },
		sectionHead('OFFLINE', '离线别名'),
		h('div', { class: 'panel' }, offlineBody));

	const draw = () => {
		const query = filter.value.trim().toLowerCase();
		const matches = (...parts) =>
			!query || parts.join(' ').toLowerCase().includes(query);
		const nodes = state.nodes.filter((node) =>
			matches(node.key, node.hostname, node.ip, ...(node.aliases || [])));
		const offline = state.offline.filter((item) =>
			matches(item.alias, item.key));

		tableHost.replaceChildren(nodes.length
			? nodesTable(nodes)
			: emptyState('∅', query ? '没有匹配的在线主机。' : '没有在线主机。'));
		offlineBody.replaceChildren(offlineTable(offline));
		offlineSection.hidden = !offline.length;
	};

	filter.addEventListener('input', draw);
	draw();

	ui.view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '资源 / 主机' }),
				h('h1', { text: '主机' }),
				h('p', {
					class: 'page-meta',
					text: state.nodes.length + ' 台在线主机 / ' + state.offline.length + ' 个离线别名',
				})),
			h('div', { class: 'page-actions' }, filter)),
		statStrip([
			['在线主机', state.nodes.length],
			['离线别名', state.offline.length],
			['覆盖项目', covered.size],
		]),
		h('section', { class: 'section' }, tableHost),
		offlineSection);
}

function nodesTable(nodes) {
	return h('div', { class: 'table-wrap' },
		h('table', { class: 'table wide' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '主机键' }),
					h('th', { text: '主机名' }),
					h('th', { text: 'IP 地址' }),
					h('th', { text: '别名' }),
					h('th', { text: '归属项目' }))),
			h('tbody', {}, ...nodes.map(nodeRow))));
}

function nodeRow(node) {
	const names = (node.projects || []).map((id) => {
		const app = state.apps.find((item) => item.id === id);

		return app ? app.name : '#' + id;
	});

	return h('tr', {},
		h('td', {},
			h('div', { class: 'key-cell' },
				h('span', { class: 'signal' }),
				h('code', { text: node.key }),
				h('button', {
					type: 'button',
					class: 'act',
					onclick: () => copyText(node.key),
				}, '复制'))),
		h('td', { class: 'cell-mono', text: node.hostname }),
		h('td', { class: 'cell-mono cell-muted', text: node.ip }),
		h('td', { class: 'cell-list', text: (node.aliases || []).join('、') || '-' }),
		h('td', { class: 'cell-list', text: names.join('、') || '未引用' }));
}

function offlineTable(offline) {
	return h('div', { class: 'table-wrap' },
		h('table', { class: 'table' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '别名' }),
					h('th', { text: '主机键' }))),
			h('tbody', {}, ...offline.map((item) => h('tr', {},
				h('td', { class: 'cell-mono', text: item.alias }),
				h('td', { class: 'cell-mono cell-muted', text: item.key }))))));
}

/* --------------------------------------------------------------- 账号 */

async function renderUsers(ticket) {
	const { users = [] } = await api('/api/users');

	if (ticket !== seq)
		return;

	state.current = { kind: 'users' };
	setTitle('账号');
	drawNav();

	const admins = users.filter((user) => user.role === 'admin').length;

	ui.view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '系统 / 账号' }),
				h('h1', { text: '账号' }),
				h('p', {
					class: 'page-meta',
					text: users.length + ' 个账号 · ' + admins + ' 个管理员',
				})),
			h('div', { class: 'page-actions' },
				h('button', {
					type: 'button',
					class: 'btn solid',
					onclick: newUserDialog,
				}, '新建账号'))),
		h('section', { class: 'section' },
			h('div', { class: 'panel' },
				users.length
					? usersTable(users)
					: emptyState('∅', '没有账号。'))));
}

function usersTable(users) {
	return h('div', { class: 'table-wrap' },
		h('table', { class: 'table wide' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '账号' }),
					h('th', { text: '角色' }),
					h('th', { text: '授权项目' }),
					h('th', {},
						h('span', { class: 'sr-only', text: '操作' })))),
			h('tbody', {}, ...users.map(userRow))));
}

function userRow(user) {
	const grants = user.role === 'admin'
		? '全部项目'
		: (user.projects || []).map((id) => {
			const app = state.apps.find((item) => item.id === id);

			return app ? app.name : '#' + id;
		}).join('、') || '无';
	const change = h('button', {
		type: 'button',
		class: 'act',
		onclick: () => editUserDialog(user),
	}, '编辑授权');
	const password = h('button', {
		type: 'button',
		class: 'act',
		onclick: () => changePasswordDialog(user),
	}, '改口令');
	const remove = user.name === state.me.user
		? null
		: h('button', {
			type: 'button',
			class: 'act danger',
			onclick: () => deleteUser(user),
		}, '删除');

	return h('tr', {},
		h('td', {},
			h('div', { class: 'user-cell' },
				h('span', {
					class: 'avatar small',
					'aria-hidden': 'true',
					text: user.name.trim().charAt(0).toUpperCase() || '?',
				}),
				h('span', { class: 'cell-name', text: user.name }))),
		h('td', {},
			h('span', {
				class: 'badge' + (user.role === 'admin' ? ' admin' : ''),
				text: user.role === 'admin' ? '管理员' : '普通',
			})),
		h('td', { class: 'cell-list', text: grants }),
		h('td', { class: 'cell-actions' }, change, password, remove));
}

function roleAndGrants(roleValue, granted) {
	const role = h('select', { class: 'select', value: roleValue },
		h('option', { value: 'user', text: '普通' }),
		h('option', { value: 'admin', text: '管理员' }));
	const boxes = new Map();
	const checks = state.apps.length
		? h('div', { class: 'check-list' }, ...state.apps.map((app) => {
			const box = h('input', {
				type: 'checkbox',
				checked: granted.has(app.id),
			});

			boxes.set(app.id, box);

			return h('label', { class: 'check' },
				box,
				h('span', { text: app.name }));
		}))
		: h('p', { class: 'field-hint', text: '没有项目。' });
	const note = h('p', {
		class: 'field-hint',
		hidden: true,
		text: '管理员可使用全部项目。',
	});
	const grants = groupField('授权项目', checks);

	grants.append(note);

	const syncRole = () => {
		const admin = role.value === 'admin';

		note.hidden = !admin;

		for (const box of boxes.values()) {
			box.disabled = admin;
			box.closest('.check')?.toggleAttribute('data-disabled', admin);
		}
	};

	role.addEventListener('change', syncRole);
	syncRole();

	return {
		roleField: selectField('角色', role),
		grantsField: grants,
		role,
		grants: () => [...boxes.entries()]
			.filter(([, box]) => box.checked)
			.map(([id]) => id),
	};
}

function newUserDialog() {
	const name = h('input', {
		class: 'input',
		placeholder: 'alice',
		autocomplete: 'off',
	});
	const password = h('input', {
		class: 'input',
		type: 'password',
		autocomplete: 'new-password',
	});
	const nameError = h('p', { class: 'field-error', role: 'alert' });
	const passwordError = h('p', { class: 'field-error', role: 'alert' });
	const access = roleAndGrants('user', new Set());
	const nameField = field('账号', name);
	const passwordField = field('口令', password);

	nameField.append(nameError);
	passwordField.append(passwordError);
	name.addEventListener('input', () => {
		nameError.textContent = '';
		name.removeAttribute('data-invalid');
	});
	password.addEventListener('input', () => {
		passwordError.textContent = '';
		password.removeAttribute('data-invalid');
	});

	formDialog({
		kicker: '账号',
		title: '新建账号',
		fields: [
			nameField,
			passwordField,
			access.roleField,
			access.grantsField,
		],
		submitText: '创建',
		validate: () => {
			let ok = true;

			if (!name.value.trim()) {
				nameError.textContent = '账号不能为空。';
				name.setAttribute('data-invalid', '');
				ok = false;
			}

			if (password.value.length < 8) {
				passwordError.textContent = '口令至少 8 位。';
				password.setAttribute('data-invalid', '');
				ok = false;
			}

			return ok;
		},
		onSubmit: async () => {
			await api('/api/users', {
				method: 'POST',
				body: {
					name: name.value.trim(),
					password: password.value,
					role: access.role.value,
					projects: access.grants(),
				},
			});

			await render();
			toast('账号已创建');

			return null;
		},
	});
}

function editUserDialog(user) {
	const access = roleAndGrants(user.role, new Set(user.projects || []));

	formDialog({
		kicker: '账号',
		title: '编辑授权',
		description: '账号 ' + user.name,
		fields: [access.roleField, access.grantsField],
		submitText: '保存',
		onSubmit: async () => {
			await api('/api/users/' + encodeURIComponent(user.name), {
				method: 'PATCH',
				body: {
					role: access.role.value,
					projects: access.grants(),
				},
			});

			await render();
			toast('授权已保存');

			return null;
		},
	});
}

function changePasswordDialog(user) {
	const password = h('input', {
		class: 'input',
		type: 'password',
		autocomplete: 'new-password',
	});
	const error = h('p', { class: 'field-error', role: 'alert' });
	const passwordField = field('新口令', password);

	passwordField.append(error);
	password.addEventListener('input', () => {
		error.textContent = '';
		password.removeAttribute('data-invalid');
	});

	formDialog({
		kicker: '账号',
		title: '改口令',
		description: '账号 ' + user.name,
		fields: [passwordField],
		submitText: '保存',
		validate: () => {
			if (password.value.length >= 8) {
				error.textContent = '';
				password.removeAttribute('data-invalid');
				return true;
			}

			error.textContent = '口令至少 8 位。';
			password.setAttribute('data-invalid', '');

			return false;
		},
		onSubmit: async () => {
			await api('/api/users/' + encodeURIComponent(user.name), {
				method: 'PATCH',
				body: { password: password.value },
			});

			await render();
			toast('口令已保存');

			return null;
		},
	});
}

async function deleteUser(user) {
	const confirmed = await confirmDialog({
		title: '删除账号「' + user.name + '」？',
		description: '账号的令牌会同时失效，项目授权一并删除。',
		confirmText: '删除',
	});

	if (!confirmed)
		return;

	try {
		await api('/api/users/' + encodeURIComponent(user.name), {
			method: 'DELETE',
		});
	} catch (failure) {
		if (!failure.expired)
			toast(failure.message);

		return;
	}

	await render();
	toast('账号已删除');
}

/* --------------------------------------------------------------- 令牌 */

async function renderTokens(ticket) {
	const { tokens = [] } = await api('/api/tokens');

	if (ticket !== seq)
		return;

	state.current = { kind: 'tokens' };
	setTitle('令牌');
	drawNav();

	ui.view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', { class: 'page-copy' },
				h('p', { class: 'kicker', text: '系统 / 令牌' }),
				h('h1', { text: '令牌' }),
				h('p', {
					class: 'page-meta',
					text: tokens.length + ' 个令牌 · 仅哈希存储',
				})),
			h('div', { class: 'page-actions' },
				h('button', {
					type: 'button',
					class: 'btn solid',
					onclick: newTokenDialog,
				}, '生成令牌'))),
		h('section', { class: 'section' },
			h('div', { class: 'panel' },
				tokens.length
					? tokensTable(tokens)
					: emptyState('∅', '还没有令牌。'))));
}

function tokensTable(tokens) {
	return h('div', { class: 'table-wrap' },
		h('table', { class: 'table wide' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '标签' }),
					h('th', { text: '账号' }),
					h('th', { text: '创建时间' }),
					h('th', {},
						h('span', { class: 'sr-only', text: '操作' })))),
			h('tbody', {}, ...tokens.map(tokenRow))));
}

function tokenRow(token) {
	const revoke = h('button', {
		type: 'button',
		class: 'act danger',
		onclick: async () => {
			const confirmed = await confirmDialog({
				title: '吊销令牌「' + token.label + '」？',
				description: '使用这个令牌的调用方会立即失去访问。',
				confirmText: '吊销',
			});

			if (!confirmed)
				return;

			try {
				await api('/api/tokens/' + token.id, { method: 'DELETE' });
			} catch (failure) {
				if (!failure.expired)
					toast(failure.message);

				return;
			}

			await render();
			toast('令牌已吊销');
		},
	}, '吊销');

	return h('tr', {},
		h('td', { class: 'cell-name', text: token.label }),
		h('td', { class: 'cell-list', text: token.user }),
		h('td', { class: 'cell-mono cell-muted', text: formatTime(token.created) }),
		h('td', { class: 'cell-actions' }, revoke));
}

async function newTokenDialog() {
	const label = h('input', {
		class: 'input',
		placeholder: 'ci-runner',
		autocomplete: 'off',
	});
	const error = h('p', { class: 'field-error', role: 'alert' });
	const labelField = field('标签', label);
	const fields = [labelField];
	let owner = null;

	labelField.append(error);
	label.addEventListener('input', () => {
		error.textContent = '';
		label.removeAttribute('data-invalid');
	});

	if (state.me.admin) {
		try {
			const { users = [] } = await api('/api/users');

			if (users.length) {
				owner = h('select', { class: 'select' },
					...users.map((user) =>
						h('option', { value: user.name, text: user.name })));
				owner.value = users.some((user) => user.name === state.me.user)
					? state.me.user
					: users[0].name;
				fields.push(selectField('所属账号', owner));
			}
		} catch (failure) {
			if (!failure.expired)
				toast(failure.message);

			return;
		}
	}

	let dialog;

	dialog = formDialog({
		kicker: '令牌',
		title: '生成令牌',
		description: '令牌只显示一次。',
		fields,
		submitText: '生成',
		validate: () => {
			if (label.value.trim()) {
				error.textContent = '';
				label.removeAttribute('data-invalid');
				return true;
			}

			error.textContent = '标签不能为空。';
			label.setAttribute('data-invalid', '');

			return false;
		},
		onSubmit: async () => {
			const body = { label: label.value.trim() };

			if (owner)
				body.user = owner.value;

			const result = await api('/api/tokens', { method: 'POST', body });

			dialog.close();
			showToken(result.token);
			await render();

			return null;
		},
	});
}

/* --------------------------------------------------------------- 启动 */

ui.loginForm.addEventListener('submit', async (event) => {
	event.preventDefault();
	ui.loginError.hidden = true;
	ui.loginError.textContent = '';

	const user = ui.loginUser.value.trim();
	const password = ui.loginPassword.value;

	if (!user || !password) {
		ui.loginError.textContent = '账号和口令都不能为空。';
		ui.loginError.hidden = false;
		(!user ? ui.loginUser : ui.loginPassword).focus();
		return;
	}

	ui.loginSubmit.disabled = true;
	ui.loginSubmit.textContent = '登录中…';

	try {
		state.me = await api('/api/login', {
			method: 'POST',
			body: { user, password },
		});
	} catch (failure) {
		if (!failure.expired) {
			ui.loginError.textContent = failure.message;
			ui.loginError.hidden = false;
		}

		ui.loginSubmit.disabled = false;
		ui.loginSubmit.textContent = '登录';
		return;
	}

	ui.loginSubmit.disabled = false;
	ui.loginSubmit.textContent = '登录';
	ui.loginPassword.value = '';
	ui.login.hidden = true;

	try {
		await enter();
	} catch (failure) {
		if (failure.expired)
			return;

		ui.shell.hidden = false;
		ui.login.hidden = true;
		renderError(failure.message);
	}
});

ui.newApp.addEventListener('click', newAppDialog);

ui.logout.addEventListener('click', async () => {
	try {
		await api('/api/logout', { method: 'POST', body: {} });
	} catch {
		// 会话可能已经失效
	}

	showLogin();
});

ui.menu.addEventListener('click', openNav);
ui.navClose.addEventListener('click', closeNav);
ui.scrim.addEventListener('click', closeNav);
window.addEventListener('keydown', (event) => {
	if (event.key === 'Escape')
		closeNav();
});

window.addEventListener('hashchange', () => {
	if (state.me)
		render();
});

boot();
