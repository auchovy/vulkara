'use strict';

/*
 * ptyctl 控制台。
 *
 * 没有框架：每个视图从接口拿数据后重建自己的 DOM。项目名、prompt 和命令
 * 输出一律走 textContent，当纯文本处理。
 */

const shell = document.getElementById('shell');
const login = document.getElementById('login');
const view = document.getElementById('view');
const nav = document.getElementById('nav');
const appsNav = document.getElementById('apps');
const who = document.getElementById('who');
const logout = document.getElementById('logout');
const newApp = document.getElementById('new-app');
const toasts = document.getElementById('toasts');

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
		else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'hidden')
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

function field(labelText, control) {
	ensureId(control);

	return h('div', { class: 'field' },
		h('label', { class: 'label', for: control.id, text: labelText }),
		control);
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

function toast(message) {
	const node = h('div', { class: 'toast', text: message });

	toasts.append(node);
	setTimeout(() => node.remove(), 3200);
}

function copyText(value) {
	const fallback = () => {
		const area = h('textarea', { class: 'clip', value, readonly: true, 'aria-hidden': 'true' });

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

/* --------------------------------------------------------------- 对话框 */

function openDialog({ title, description, body, footer }) {
	const dlg = h('dialog', { class: 'dlg' },
		h('div', { class: 'dlg-head' },
			h('h2', { class: 'dlg-title', text: title }),
			description ? h('p', { class: 'dlg-desc', text: description }) : null),
		body ? h('div', { class: 'dlg-body' }, body) : null,
		footer ? h('div', { class: 'dlg-foot' }, footer) : null);

	document.body.append(dlg);
	dlg.addEventListener('close', () => dlg.remove());
	dlg.showModal();

	return dlg;
}

function formDialog({ title, description, fields, submitText, validate, onSubmit, aside }) {
	const error = h('p', { class: 'form-error', role: 'alert' });
	const cancel = h('button', { type: 'button', class: 'btn' }, '取消');
	const submit = h('button', { type: 'submit', class: 'btn', dataset: { solid: '' } }, submitText);
	const form = h('form', {},
		h('div', { class: 'dlg-body' }, ...fields),
		h('div', { class: 'dlg-foot' }, aside || null, error, cancel, submit));
	const dlg = h('dialog', { class: 'dlg' },
		h('div', { class: 'dlg-head' },
			h('h2', { class: 'dlg-title', text: title }),
			description ? h('p', { class: 'dlg-desc', text: description }) : null),
		form);

	document.body.append(dlg);
	dlg.addEventListener('close', () => dlg.remove());

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		error.textContent = '';

		if (validate && !validate())
			return;

		submit.disabled = true;

		try {
			const message = await onSubmit();

			if (message) {
				error.textContent = message;
				submit.disabled = false;
				return;
			}

			dlg.close();
		} catch (failure) {
			if (failure.expired)
				return;

			error.textContent = failure.message;
			submit.disabled = false;
		}
	});

	cancel.addEventListener('click', () => dlg.close());
	dlg.showModal();

	const first = form.querySelector('input:not([type="checkbox"]), select, textarea');

	(first || cancel).focus();

	return dlg;
}

function confirmDialog({ title, description, confirmText }) {
	return new Promise((resolve) => {
		let accepted = false;

		const cancel = h('button', { type: 'button', class: 'btn' }, '取消');
		const ok = h('button', { type: 'button', class: 'btn', dataset: { solid: '' } }, confirmText);
		const dlg = openDialog({ title, description, footer: [cancel, ok] });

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
	const copy = h('button', { type: 'button', class: 'btn' }, '复制');
	const close = h('button', { type: 'button', class: 'btn', dataset: { solid: '' } }, '关闭');
	const dlg = openDialog({
		title: '令牌已生成',
		description: '关闭后不再显示。',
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
	state.current = null;
	shell.hidden = true;
	login.hidden = false;
	document.title = 'ptyctl';

	if (location.hash)
		history.replaceState(null, '', location.pathname + location.search);

	for (const dlg of document.querySelectorAll('dialog[open]'))
		dlg.close();

	const user = h('input', { autocomplete: 'username', placeholder: 'admin' });
	const password = h('input', { type: 'password', autocomplete: 'current-password' });
	const error = h('p', { class: 'login-error', role: 'alert' });
	const submit = h('button', { type: 'submit', class: 'login-submit' }, '登录');
	const form = h('form', { class: 'login-form' },
		h('p', { class: 'login-line' },
			h('span', { class: 'login-cmd', text: 'ptyctl login' }),
			h('span', { class: 'login-caret', 'aria-hidden': 'true' })),
		h('label', { class: 'login-field' }, h('span', { text: '账号' }), user),
		h('label', { class: 'login-field' }, h('span', { text: '口令' }), password),
		error,
		submit);

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		error.textContent = '';

		if (!user.value.trim() || !password.value) {
			error.textContent = '账号和口令都不能为空。';
			return;
		}

		submit.disabled = true;

		try {
			state.me = await api('/api/login', {
				method: 'POST',
				body: { user: user.value.trim(), password: password.value },
			});
		} catch (failure) {
			if (failure.expired)
				return;

			error.textContent = failure.message;
			submit.disabled = false;
			return;
		}

		login.hidden = true;

		try {
			await enter();
		} catch (failure) {
			if (failure.expired)
				return;

			shell.hidden = false;
			login.hidden = true;
			renderError(failure.message);
		}
	});

	login.replaceChildren(
		h('div', { class: 'login-panel' },
			h('div', { class: 'login-top' },
				h('span', { class: 'login-mark', text: 'ptyctl' }),
				h('span', { class: 'login-host', text: location.host })),
			form,
			h('p', { class: 'login-foot', text: '节点控制台' })));
	user.focus();
}

/* --------------------------------------------------------------- 外壳 */

async function loadApps() {
	const { projects = [] } = await api('/api/projects');

	state.apps = projects;
}

async function enter() {
	shell.hidden = false;
	login.hidden = true;
	who.textContent = state.me.user;

	if (!location.hash.startsWith('#/'))
		history.replaceState(null, '', location.pathname + location.search + '#/apps');

	for (const link of nav.querySelectorAll('[data-admin]'))
		link.hidden = !state.me.admin;

	newApp.hidden = !state.me.admin;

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

		shell.hidden = false;
		login.hidden = true;
		renderError(failure.message);
	}
}

function drawNav() {
	const current = state.current;

	appsNav.replaceChildren(
		...(state.apps.map((app) => h('a', {
			class: 'nav-app',
			href: '#/apps/' + app.id,
			'aria-current': current && current.kind === 'app' &&
				current.id === app.id ? 'page' : null,
		},
			h('span', { class: 'nav-app-name', text: app.name }),
			h('span', { class: 'count', text: String((app.services || []).length) })))));

	if (!state.apps.length)
		appsNav.replaceChildren(h('p', { class: 'nav-empty', text: '没有项目' }));

	for (const link of nav.querySelectorAll('[data-nav]')) {
		if (current && current.kind === link.dataset.nav)
			link.setAttribute('aria-current', 'page');
		else
			link.removeAttribute('aria-current');
	}
}

function renderError(message) {
	state.current = null;
	drawNav();
	document.title = 'ptyctl';
	view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', {}, h('h1', { text: '出错了' }))),
		h('section', { class: 'section' },
			h('p', { class: 'form-error', text: message })));
}

/* --------------------------------------------------------------- 路由 */

function currentHash() {
	return location.hash || '#/apps';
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

	window.scrollTo(0, 0);

	try {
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

		if (id == null || !route.startsWith('#/apps')) {
			await renderAppsHome(ticket);
			return;
		}

		await renderApp(id, ticket);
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

async function renderAppsHome(ticket) {
	const first = state.apps[0];

	if (first) {
		await renderApp(first.id, ticket);
		return;
	}

	state.current = { kind: 'apps' };
	document.title = 'ptyctl';
	drawNav();
	view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', {},
				h('h1', { text: '项目' }),
				h('p', { class: 'page-meta', text: '0 个项目' }))),
		h('section', { class: 'section' },
			h('div', { class: 'empty' },
				h('p', { text: state.me.admin ? '还没有项目。' : '没有可用的项目。' }),
				state.me.admin
					? h('button', { type: 'button', class: 'btn', dataset: { solid: '' }, onclick: newAppDialog }, '新建项目')
					: null)));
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
	document.title = app.name + ' · ptyctl';
	drawNav();
	view.replaceChildren(...appView(app));
}

/* --------------------------------------------------------------- 项目 */

function newAppDialog() {
	const name = h('input', { class: 'input', placeholder: '订单系统', autocomplete: 'off' });
	const prompt = h('textarea', { class: 'textarea', rows: 5 });
	const error = h('p', { class: 'field-error', role: 'alert' });
	const nameField = field('名称', name);

	nameField.append(error);
	name.addEventListener('input', () => {
		error.textContent = '';
		name.removeAttribute('data-invalid');
	});

	formDialog({
		title: '新建项目',
		fields: [nameField, field('Prompt', prompt)],
		submitText: '创建',
		validate: () => {
			if (name.value.trim())
				return true;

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
			location.hash = '#/apps/' + app.id;

			return null;
		},
	});
}

function metaText(app, services) {
	const nodes = new Set(services.flatMap((service) => service.keys)).size;

	return '项目 #' + app.id + ' / ' + services.length + ' 个服务 / ' +
		nodes + ' 个节点';
}

function appView(app) {
	const services = app.services || [];
	const heading = h('h1', { text: app.name });
	const meta = h('p', { class: 'page-meta', text: metaText(app, services) });
	const updateMeta = (list) => {
		meta.textContent = metaText(app, list);
	};
	const terminal = terminalSection(app);
	const parts = [
		h('header', { class: 'page-head' },
			h('div', {}, heading, meta),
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
		class: 'link',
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

			if (currentHash().startsWith('#/apps/'))
				location.hash = '#/apps';
			else
				await render();
		},
	}, '删除项目');
}

/* --------------------------------------------------------------- 执行 */

function terminalSection(app) {
	const pick = h('select', { 'aria-label': '服务' });
	const command = h('input', {
		class: 'term-cmd',
		placeholder: '命令',
		'aria-label': '命令',
		spellcheck: 'false',
		autocomplete: 'off',
	});
	const run = h('button', { type: 'submit', class: 'term-run' }, '执行');
	const out = h('div', { class: 'term-out', hidden: true });
	const bar = h('form', { class: 'term-bar' },
		h('span', { class: 'term-pick' }, pick),
		h('span', { class: 'term-prompt', 'aria-hidden': 'true', text: '$' }),
		command,
		run);
	const section = h('section', { class: 'section' },
		h('div', { class: 'section-head' },
			h('h2', { text: '执行' })),
		h('div', { class: 'terminal' }, bar, out));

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

	bar.addEventListener('submit', async (event) => {
		event.preventDefault();

		const text = command.value.trim();

		if (!text) {
			command.focus();
			return;
		}

		run.disabled = true;
		run.textContent = '执行中';
		out.hidden = false;
		out.replaceChildren(h('p', { class: 'term-note', text: '正在执行…' }));

		try {
			const body = { app: app.id, command: command.value };

			if (pick.value)
				body.service = pick.value;

			const data = await api('/exec', { method: 'POST', body });

			out.replaceChildren(...(data.results || []).map(resultBlock));
		} catch (failure) {
			if (!failure.expired)
				out.replaceChildren(h('p', { class: 'term-note', text: failure.message }));
		} finally {
			run.disabled = false;
			run.textContent = '执行';
		}
	});

	return { section, refresh };
}

function resultBlock(result) {
	const status = result.error
		? h('span', { class: 'term-code', text: result.error })
		: h('span', {
			class: 'term-code',
			dataset: result.code === 0 ? {} : { fail: '' },
			text: 'exit ' + result.code,
		});

	return h('div', { class: 'term-result' },
		h('div', { class: 'term-row' },
			h('span', { class: 'term-key', text: result.key }),
			result.truncated ? h('span', { class: 'term-code', text: '已截断' }) : null,
			h('button', { type: 'button', class: 'term-copy', onclick: () => copyText(result.key) }, '复制 key'),
			status),
		result.output ? h('pre', { text: result.output }) : null);
}

/* --------------------------------------------------------------- 服务编辑 */

function servicesSection(app, refreshTerminal, updateMeta) {
	const body = h('div');
	const add = h('button', {
		type: 'button',
		class: 'btn',
		dataset: { solid: '' },
	}, '新增服务');
	const section = h('section', { class: 'section' },
		h('div', { class: 'section-head' },
			h('h2', { text: '服务' }),
			h('div', { class: 'tools' }, add)),
		body);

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
			? h('div', { class: 'table-scroll' },
				h('table', { class: 'table svc-table' },
					h('thead', {},
						h('tr', {},
							h('th', { text: '服务名' }),
							h('th', { text: '节点' }),
							h('th', { class: 'cell-prompt', text: 'Prompt' }),
							h('th', {}, h('span', { class: 'sr-only', text: '操作' })))),
					h('tbody', {}, ...services.map((service, index) => {
						const preview = (service.prompt || '').split('\n')
							.map((line) => line.trim())
							.find(Boolean);

						return h('tr', {},
							h('td', { class: 'cell-name', text: service.name }),
							h('td', {
								class: 'cell-list',
								text: service.keys.length
									? service.keys.map((key) => online.has(key)
										? key
										: key + '（不在线）').join('、')
									: '未绑定',
							}),
							h('td', { class: 'cell-prompt' },
								h('div', {
									class: 'prompt-cell',
									text: preview || '-',
									title: service.prompt || undefined,
								})),
							h('td', { class: 'cell-actions' },
								h('button', {
									type: 'button',
									class: 'link',
									onclick: () => serviceDialog(app, index, apply),
								}, '编辑'),
								h('button', {
									type: 'button',
									class: 'link',
									onclick: () => deleteService(app, index, apply),
								}, '删除')));
					}))))
			: h('div', { class: 'empty' }, h('p', { text: '没有服务。' })));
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
		class: 'textarea',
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
		placeholder: '搜索节点',
		'aria-label': '搜索节点',
	});
	const toggle = h('button', { type: 'button', class: 'link' }, '全选');
	const list = h('div', { class: 'picker-list' });
	const count = h('span', { class: 'dlg-count' });
	const manual = h('input', {
		class: 'input',
		placeholder: '节点键',
		'aria-label': '节点键',
		spellcheck: 'false',
		autocomplete: 'off',
	});
	const addManual = h('button', { type: 'button', class: 'btn' }, '添加');
	const nodes = h('div', { class: 'field' },
		h('span', { class: 'label', text: '节点' }),
		h('div', { class: 'picker-search' }, search, toggle),
		list,
		h('div', { class: 'key-add' }, manual, addManual));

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
				const box = h('input', { type: 'checkbox', checked: selected.has(node.key) });

				box.addEventListener('change', () => {
					if (box.checked)
						selected.add(node.key);
					else
						selected.delete(node.key);

					syncFooter();
				});

				return h('label', { class: 'picker-row' },
					box,
					h('span', { class: 'picker-key', text: node.key }),
					node.meta ? h('span', { class: 'picker-meta', text: node.meta }) : null);
			})
			: [h('p', {
				class: 'picker-empty',
				text: known.size ? '没有匹配的节点。' : '没有在线节点，可以直接输入节点键。',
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
			known.set(value, { key: value, meta: '不在线' });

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
		title: index >= 0 ? '编辑服务' : '新增服务',
		fields: [nameField, field('Prompt', prompt), nodes],
		aside: count,
		submitText: index >= 0 ? '保存' : '创建',
		validate: () => {
			if (name.value.trim())
				return true;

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
			return undefined;
		},
	});

	draw();

	return dlg;
}

function descriptionSection(app, heading) {
	const name = h('input', { class: 'input', value: app.name });
	const prompt = h('textarea', { class: 'textarea', rows: 6, value: app.prompt });
	const error = h('p', { class: 'form-error', hidden: true, role: 'alert' });
	const status = h('span', { class: 'save-state', role: 'status' });
	const save = h('button', { type: 'submit', class: 'btn', disabled: true }, '保存');
	const nameField = field('名称', name);
	const promptField = field('Prompt', prompt);
	const form = h('form', { class: 'section' },
		h('div', { class: 'section-head' },
			h('h2', { text: '描述' }),
			h('div', { class: 'tools' }, status, save)),
		nameField,
		promptField,
		error);

	let saved = JSON.stringify([app.name, app.prompt]);

	const sync = () => {
		const dirty = JSON.stringify([name.value, prompt.value]) !== saved;

		save.disabled = !dirty;
		save.toggleAttribute('data-solid', dirty);

		if (dirty) {
			status.textContent = '未保存';
			error.hidden = true;
			name.removeAttribute('data-invalid');
		} else if (status.textContent === '未保存') {
			status.textContent = '';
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
		save.removeAttribute('data-solid');
		status.textContent = '保存中';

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
			document.title = updated.name + ' · ptyctl';
			drawNav();
			sync();
			status.textContent = '已保存';

			setTimeout(() => {
				if (status.isConnected && status.textContent === '已保存')
					status.textContent = '';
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
		h('div', { class: 'section-head' }, h('h2', { text: '服务' })),
		services.length
			? h('div', { class: 'table-scroll' },
				h('table', { class: 'table svc-table' },
					h('thead', {},
						h('tr', {},
							h('th', { text: '服务名' }),
							h('th', { text: '节点' }),
							h('th', { class: 'cell-prompt', text: 'Prompt' }))),
					h('tbody', {}, ...services.map((service) => {
						const preview = (service.prompt || '').split('\n')
							.map((line) => line.trim())
							.find(Boolean);

						return h('tr', {},
							h('td', { class: 'cell-name', text: service.name }),
							h('td', {
								class: 'cell-list',
								text: service.keys.join('、') || '未绑定',
							}),
							h('td', { class: 'cell-prompt' },
								h('div', {
									class: 'prompt-cell',
									text: preview || '-',
									title: service.prompt || undefined,
								})));
					}))))
			: h('div', { class: 'empty' }, h('p', { text: '没有服务。' })));
}

function readonlyPrompt(app) {
	return h('section', { class: 'section' },
		h('div', { class: 'section-head' }, h('h2', { text: '描述' })),
		app.prompt
			? h('pre', { class: 'prompt-view', text: app.prompt })
			: h('p', { class: 'muted' }, '没有 prompt。'));
}

/* --------------------------------------------------------------- 节点 */

async function renderNodes(ticket) {
	const data = await api('/api/nodes');

	if (ticket !== seq)
		return;

	state.nodes = data.nodes || [];
	state.offline = data.offline || [];
	state.current = { kind: 'nodes' };
	document.title = '节点 · ptyctl';
	drawNav();

	const filter = h('input', {
		class: 'input filter',
		type: 'search',
		placeholder: '过滤',
		'aria-label': '过滤节点',
	});
	const body = h('div');

	const draw = () => {
		const query = filter.value.trim().toLowerCase();
		const nodes = state.nodes.filter((node) => !query ||
			[node.key, node.hostname, node.ip, ...(node.aliases || [])]
				.join(' ')
				.toLowerCase()
				.includes(query));

		body.replaceChildren(nodes.length
			? nodesTable(nodes)
			: h('div', { class: 'empty' },
				h('p', { text: query ? '没有匹配的节点。' : '没有在线节点。' })));
	};

	filter.addEventListener('input', draw);
	draw();

	const parts = [
		h('header', { class: 'page-head' },
			h('div', {},
				h('h1', { text: '节点' }),
				h('p', {
					class: 'page-meta',
					text: state.nodes.length + ' 个在线 / ' + state.offline.length + ' 个离线',
				})),
			h('div', { class: 'page-actions' }, filter)),
		h('section', { class: 'section' }, body),
	];

	if (state.offline.length)
		parts.push(offlineSection(state.offline));

	view.replaceChildren(...parts);
}

function nodesTable(nodes) {
	return h('div', { class: 'table-scroll' },
		h('table', { class: 'table' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '节点键' }),
					h('th', { text: '主机名' }),
					h('th', { text: 'IP' }),
					h('th', { text: '别名' }),
					h('th', { text: '项目' }))),
			h('tbody', {}, ...nodes.map(nodeRow))));
}

function nodeRow(node) {
	const names = (node.projects || []).map((id) => {
		const app = state.apps.find((item) => item.id === id);

		return app ? app.name : '#' + id;
	});

	return h('tr', {},
		h('td', {},
			h('div', { class: 'cell-keys' },
				h('code', { text: node.key }),
				h('button', {
					type: 'button',
					class: 'link',
					onclick: () => copyText(node.key),
				}, '复制'))),
		h('td', { class: 'cell-mono', text: node.hostname }),
		h('td', { class: 'cell-mono muted', text: node.ip }),
		h('td', { class: 'cell-list', text: (node.aliases || []).join('、') || '-' }),
		h('td', { class: 'cell-list', text: names.join('、') || '未引用' }));
}

function offlineSection(offline) {
	return h('section', { class: 'section' },
		h('div', { class: 'section-head' }, h('h2', { text: '离线别名' })),
		h('div', { class: 'table-scroll' },
			h('table', { class: 'table' },
				h('thead', {},
					h('tr', {},
						h('th', { text: '别名' }),
						h('th', { text: '节点键' }))),
				h('tbody', {}, ...offline.map((item) => h('tr', {},
					h('td', { class: 'cell-mono', text: item.alias }),
					h('td', { class: 'cell-mono muted', text: item.key })))))));
}

/* --------------------------------------------------------------- 账号 */

async function renderUsers(ticket) {
	const { users = [] } = await api('/api/users');

	if (ticket !== seq)
		return;

	state.current = { kind: 'users' };
	document.title = '账号 · ptyctl';
	drawNav();

	view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', {},
				h('h1', { text: '账号' }),
				h('p', { class: 'page-meta', text: users.length + ' 个账号' })),
			h('div', { class: 'page-actions' },
				h('button', {
					type: 'button',
					class: 'btn',
					dataset: { solid: '' },
					onclick: newUserDialog,
				}, '新建账号'))),
		h('section', { class: 'section' },
			users.length
				? usersTable(users)
				: h('div', { class: 'empty' }, h('p', { text: '没有账号。' }))));
}

function usersTable(users) {
	return h('div', { class: 'table-scroll' },
		h('table', { class: 'table' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '账号' }),
					h('th', { text: '角色' }),
					h('th', { text: '授权项目' }),
					h('th', {}, h('span', { class: 'sr-only', text: '操作' })))),
			h('tbody', {}, ...users.map(userRow))));
}

function userRow(user) {
	const grants = user.role === 'admin'
		? '全部'
		: (user.projects || []).map((id) => {
			const app = state.apps.find((item) => item.id === id);

			return app ? app.name : '#' + id;
		}).join('、') || '无';
	const change = h('button', {
		type: 'button',
		class: 'link',
		onclick: () => changePasswordDialog(user),
	}, '改口令');
	const remove = user.name === state.me.user
		? null
		: h('button', {
			type: 'button',
			class: 'link',
			onclick: () => deleteUser(user),
		}, '删除');

	return h('tr', {},
		h('td', { class: 'cell-name', text: user.name }),
		h('td', { text: user.role === 'admin' ? '管理员' : '普通' }),
		h('td', { class: 'cell-list', text: grants }),
		h('td', { class: 'cell-actions' }, change, remove));
}

function newUserDialog() {
	const name = h('input', { class: 'input', placeholder: 'alice', autocomplete: 'off' });
	const password = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
	const role = h('select', { class: 'select' },
		h('option', { value: 'user' }, '普通'),
		h('option', { value: 'admin' }, '管理员'));
	const nameError = h('p', { class: 'field-error', role: 'alert' });
	const passwordError = h('p', { class: 'field-error', role: 'alert' });
	const boxes = new Map();
	const checks = state.apps.length
		? h('div', { class: 'check-list' }, ...state.apps.map((app) => {
			const box = h('input', { type: 'checkbox' });

			boxes.set(app.id, box);

			return h('label', { class: 'check' }, box, h('span', { text: app.name }));
		}))
		: h('p', { class: 'field-hint' }, '没有项目。');
	const note = h('p', { class: 'field-hint', hidden: true }, '管理员可使用全部项目。');
	const nameField = field('账号', name);
	const passwordField = field('口令', password);
	const grantsField = groupField('授权项目', checks);

	nameField.append(nameError);
	passwordField.append(passwordError);
	grantsField.append(note);

	const syncRole = () => {
		const admin = role.value === 'admin';

		note.hidden = !admin;

		for (const box of boxes.values()) {
			box.disabled = admin;

			if (admin)
				box.checked = false;

			box.closest('.check')?.toggleAttribute('data-disabled', admin);
		}
	};

	role.addEventListener('change', syncRole);
	name.addEventListener('input', () => {
		nameError.textContent = '';
		name.removeAttribute('data-invalid');
	});
	password.addEventListener('input', () => {
		passwordError.textContent = '';
		password.removeAttribute('data-invalid');
	});

	formDialog({
		title: '新建账号',
		fields: [nameField, passwordField, selectField('角色', role), grantsField],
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
			const grants = [...boxes.entries()]
				.filter(([, box]) => box.checked)
				.map(([id]) => id);

			await api('/api/users', {
				method: 'POST',
				body: {
					name: name.value.trim(),
					password: password.value,
					role: role.value,
					projects: grants,
				},
			});

			await render();

			return null;
		},
	});
}

function changePasswordDialog(user) {
	const password = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
	const error = h('p', { class: 'field-error', role: 'alert' });
	const passwordField = field('新口令', password);

	passwordField.append(error);
	password.addEventListener('input', () => {
		error.textContent = '';
		password.removeAttribute('data-invalid');
	});

	formDialog({
		title: '改口令',
		description: '账号 ' + user.name,
		fields: [passwordField],
		submitText: '保存',
		validate: () => {
			if (password.value.length >= 8)
				return true;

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
			toast('已保存');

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
		await api('/api/users/' + encodeURIComponent(user.name), { method: 'DELETE' });
	} catch (failure) {
		if (!failure.expired)
			toast(failure.message);

		return;
	}

	await render();
}

/* --------------------------------------------------------------- 令牌 */

async function renderTokens(ticket) {
	const { tokens = [] } = await api('/api/tokens');

	if (ticket !== seq)
		return;

	state.current = { kind: 'tokens' };
	document.title = '令牌 · ptyctl';
	drawNav();

	view.replaceChildren(
		h('header', { class: 'page-head' },
			h('div', {},
				h('h1', { text: '令牌' }),
				h('p', { class: 'page-meta', text: tokens.length + ' 个令牌' })),
			h('div', { class: 'page-actions' },
				h('button', {
					type: 'button',
					class: 'btn',
					dataset: { solid: '' },
					onclick: newTokenDialog,
				}, '生成令牌'))),
		h('section', { class: 'section' },
			tokens.length
				? tokensTable(tokens)
				: h('div', { class: 'empty' }, h('p', { text: '没有令牌。' }))));
}

function tokensTable(tokens) {
	return h('div', { class: 'table-scroll' },
		h('table', { class: 'table' },
			h('thead', {},
				h('tr', {},
					h('th', { text: '标签' }),
					h('th', { text: '账号' }),
					h('th', { text: '创建时间' }),
					h('th', {}, h('span', { class: 'sr-only', text: '操作' })))),
			h('tbody', {}, ...tokens.map(tokenRow))));
}

function tokenRow(token) {
	const revoke = h('button', {
		type: 'button',
		class: 'link',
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
		},
	}, '吊销');

	return h('tr', {},
		h('td', { class: 'cell-name', text: token.label }),
		h('td', { class: 'cell-list', text: token.user }),
		h('td', { class: 'cell-mono muted', text: formatTime(token.created) }),
		h('td', { class: 'cell-actions' }, revoke));
}

async function newTokenDialog() {
	const label = h('input', { class: 'input', placeholder: 'ci-runner', autocomplete: 'off' });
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
					...users.map((user) => h('option', { value: user.name, text: user.name })));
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
		title: '生成令牌',
		description: '令牌只显示一次。',
		fields,
		submitText: '生成',
		validate: () => {
			if (label.value.trim())
				return true;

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

newApp.addEventListener('click', newAppDialog);

logout.addEventListener('click', async () => {
	try {
		await api('/api/logout', { method: 'POST', body: {} });
	} catch {
		// 会话可能已经失效
	}

	showLogin();
});

window.addEventListener('hashchange', () => {
	if (state.me)
		render();
});

boot();
