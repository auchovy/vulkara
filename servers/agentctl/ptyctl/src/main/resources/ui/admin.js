'use strict';

/*
 * ptyctl 控制台。
 *
 * 没有框架：每个视图都从接口拿数据，重建那一块 DOM。所有用户数据一律走
 * textContent，应用名、prompt 和命令输出都当纯文本处理。
 */

const view = document.getElementById('view');
const nav = document.getElementById('nav');
const logout = document.getElementById('logout');

let me = null;

/* --------------------------------------------------------------- 小工具 */

function el(tag, props = {}, ...kids) {
	const node = document.createElement(tag);

	for (const [key, value] of Object.entries(props)) {
		if (key === 'class')
			node.className = value;
		else if (key === 'text')
			node.textContent = value;
		else if (key === 'value')
			continue;
		else if (key.startsWith('on'))
			node.addEventListener(key.slice(2).toLowerCase(), value);
		else if (value === true)
			node.setAttribute(key, '');
		else if (value !== false && value != null)
			node.setAttribute(key, value);
	}

	if (props.value !== undefined && 'value' in node)
		node.value = props.value;

	for (const kid of kids.flat()) {
		if (kid == null || kid === false)
			continue;

		node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
	}

	return node;
}

function field(label, control, hint) {
	return el('div', {},
		el('label', { text: label }),
		control,
		hint ? el('div', { class: 'note', text: hint }) : null);
}

function table(headers, rows) {
	return el('table', {},
		el('thead', {}, el('tr', {}, ...headers.map((h) => el('th', { text: h })))),
		el('tbody', {}, ...rows));
}

function go(hash) {
	if (location.hash === hash)
		render();
	else
		location.hash = hash;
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

	if (res.status === 401 && me) {
		me = null;
		renderLogin();

		const error = new Error('登录已失效，请重新登录');

		error.expired = true;
		throw error;
	}

	if (!res.ok)
		throw new Error((data && data.error) || res.status + ' ' + res.statusText);

	return data;
}

function copy(text) {
	if (navigator.clipboard)
		navigator.clipboard.writeText(text);
}

function setActive(hash) {
	for (const link of nav.querySelectorAll('[data-nav]'))
		link.classList.toggle('on', link.getAttribute('href') === hash);
}

/* --------------------------------------------------------------- 登录 */

function renderLogin() {
	nav.hidden = true;

	const user = el('input', { autocomplete: 'username', placeholder: 'admin' });
	const password = el('input', { type: 'password', autocomplete: 'current-password' });
	const status = el('div', { class: 'note' });
	const submit = el('button', { type: 'submit' }, '登录');
	const form = el('form', {},
		field('账号', user),
		field('口令', password),
		status,
		el('div', { class: 'actions' }, submit));

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		submit.disabled = true;
		status.className = 'note';
		status.textContent = '验证中…';

		try {
			me = await api('/api/login', {
				method: 'POST',
				body: { user: user.value, password: password.value },
			});
			await start();
		} catch (error) {
			status.className = 'note err';
			status.textContent = error.message;
		} finally {
			submit.disabled = false;
		}
	});

	view.replaceChildren(el('div', { class: 'login' },
		el('h1', { text: 'ptyctl' }),
		form));
	user.focus();
}

/* --------------------------------------------------------------- 引导 */

async function start() {
	nav.hidden = false;
	document.getElementById('who').textContent = me.user;

	for (const link of nav.querySelectorAll('[data-admin]'))
		link.hidden = !me.admin;

	await render();
}

async function boot() {
	try {
		me = await api('/api/me');
	} catch {
		me = null;
	}

	if (me)
		await start();
	else
		renderLogin();
}

/* --------------------------------------------------------------- 路由 */

async function render() {
	if (!me)
		return;

	const hash = location.hash || '#/apps';
	const detail = hash.match(/^#\/apps\/(\d+)$/);

	try {
		if (detail)
			await appView(Number(detail[1]));
		else if (hash === '#/nodes' && me.admin)
			await nodesView();
		else if (hash === '#/users' && me.admin)
			await usersView();
		else if (hash === '#/tokens')
			await tokensView();
		else
			await appsView();
	} catch (error) {
		if (error.expired)
			return;

		view.replaceChildren(el('h1', { text: '出错了' }),
			el('div', { class: 'note err', text: error.message }));
	}
}

/* --------------------------------------------------------------- 应用 */

async function appsView() {
	setActive('#/apps');

	const data = await api('/api/apps');
	const list = data.apps || [];
	const rows = list.map((app) => {
		const services = (app.services || [])
			.map((s) => s.name + ' (' + s.keys.length + ')')
			.join(' · ');

		return el('tr', {},
			el('td', { class: 'num', text: String(app.id) }),
			el('td', {}, el('a', { href: '#/apps/' + app.id, text: app.name })),
			el('td', { class: 'note', text: services || '未配置服务' }),
			el('td', { class: 'right' },
				el('a', { href: '#/apps/' + app.id, text: '打开' })));
	});

	view.replaceChildren(
		el('h1', { text: '应用' }),
		el('p', { class: 'lede', text: '应用把服务映射到 ptyc 节点。agent 通过 /app/list 发现应用，用 /info 拿节点键，再用 /exec 执行命令。' }),
		el('div', { class: 'section', text: '清单' }),
		list.length
			? table(['id', '名称', '服务', ''], rows)
			: el('div', { class: 'empty', text: '还没有应用。' }),
		...me.admin ? [
			el('div', { class: 'section', text: '新建' }),
			newAppCard(),
		] : []);
}

function newAppCard() {
	const name = el('input', { placeholder: '订单系统' });
	const prompt = el('textarea', { placeholder: '这个应用由哪些服务组成、数据放在哪里、agent 操作时要注意什么。' });
	const status = el('div', { class: 'note' });
	const submit = el('button', { type: 'submit' }, '创建');
	const form = el('form', { class: 'card' },
		el('div', { class: 'card-head' }, el('strong', {}, '新应用')),
		field('名称', name, '例如：订单系统'),
		field('Prompt', prompt, '会通过 /info 原样返回给 agent。'),
		status,
		el('div', { class: 'actions' }, submit));

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		submit.disabled = true;
		status.className = 'note';
		status.textContent = '创建中…';

		try {
			const app = await api('/api/apps', {
				method: 'POST',
				body: { name: name.value, prompt: prompt.value },
			});

			go('#/apps/' + app.id);
		} catch (error) {
			status.className = 'note err';
			status.textContent = error.message;
			submit.disabled = false;
		}
	});

	return form;
}

async function appView(id) {
	setActive('#/apps');

	const app = await api('/info?id=' + id);
	const nodes = me.admin ? ((await api('/api/nodes')).nodes || []) : [];
	const heading = el('h1', { text: app.name });
	const parts = [
		heading,
		el('p', { class: 'lede', text: '应用 #' + app.id }),
	];

	if (me.admin) {
		const run = runCard(app);
		const editor = appEditor(app, nodes, heading, run.refresh);
		parts.push(el('div', { class: 'section', text: '描述' }), editor.promptCard);
		parts.push(el('div', { class: 'section', text: '服务' }), editor.serviceCard);
		parts.push(el('div', { class: 'section', text: '执行' }), run.card);
		parts.push(el('div', { class: 'actions' }, editor.remove));
	} else {
		parts.push(el('div', { class: 'section', text: '描述' }),
			el('pre', { text: app.prompt || '（没有 prompt）' }));
		parts.push(el('div', { class: 'section', text: '服务' }),
			...readonlyServices(app));
		parts.push(el('div', { class: 'section', text: '执行' }), runCard(app).card);
	}

	view.replaceChildren(...parts);
}

function readonlyServices(app) {
	const services = app.services || [];

	if (!services.length)
		return [el('div', { class: 'empty', text: '还没有服务。' })];

	return services.map((service) => el('div', { class: 'service' },
		el('div', { class: 'service-head' }, el('strong', { text: service.name })),
		service.keys.length
			? el('div', { class: 'actions' }, ...service.keys.map((key) => el('code', { text: key })))
			: el('div', { class: 'note', text: '没有节点。' })));
}

function appEditor(app, nodes, heading, refreshRun) {
	const name = el('input', { value: app.name });
	const prompt = el('textarea', { value: app.prompt });
	const status = el('div', { class: 'note' });

	const services = (app.services || []).map((s) => ({
		name: s.name,
		keys: [...(s.keys || [])],
	}));

	const serviceBox = el('div');
	const serviceCard = el('div', { class: 'card' },
		el('div', { class: 'card-head' }, el('strong', {}, '服务与节点')),
		serviceBox,
		el('div', { class: 'actions' },
			el('button', {
				type: 'button',
				class: 'ghost',
				onclick: () => {
					services.push({ name: '', keys: [] });
					draw();
				},
			}, '添加服务')));

	const save = el('button', { type: 'button' }, '保存');
	const promptCard = el('div', { class: 'card' },
		field('名称', name),
		field('Prompt', prompt, '会通过 /info 原样返回给 agent。'),
		status,
		el('div', { class: 'actions' }, save));

	save.addEventListener('click', async () => {
		save.disabled = true;
		status.className = 'note';
		status.textContent = '保存中…';

		try {
			const updated = await api('/api/apps/' + app.id, {
				method: 'PATCH',
				body: {
					name: name.value,
					prompt: prompt.value,
					services,
				},
			});

			app.name = updated.name;
			app.prompt = updated.prompt;
			app.services = updated.services;
			heading.textContent = updated.name;
			refreshRun();
			status.className = 'note ok';
			status.textContent = '已保存。';
		} catch (error) {
			status.className = 'note err';
			status.textContent = error.message;
		} finally {
			save.disabled = false;
		}
	});

	const remove = el('button', { type: 'button', class: 'danger' }, '删除应用');

	remove.addEventListener('click', async () => {
		if (!confirm('删除应用「' + app.name + '」？账号里对它的授权也会一并清掉。'))
			return;

		try {
			await api('/api/apps/' + app.id, { method: 'DELETE' });
			go('#/apps');
		} catch (error) {
			alert(error.message);
		}
	});

	function draw() {
		if (!services.length) {
			serviceBox.replaceChildren(el('div', { class: 'empty', text: '还没有服务。每个服务是一组节点键。' }));
			return;
		}

		serviceBox.replaceChildren(...services.map(serviceRow));
	}

	function serviceRow(service, index) {
		const serviceName = el('input', { value: service.name, placeholder: 'auth' });

		serviceName.addEventListener('input', () => {
			service.name = serviceName.value;
		});

		const keys = el('textarea', { class: 'keys' });
		keys.value = service.keys.join('\n');
		keys.placeholder = '每行一个节点键，例如 db1@10.0.0.5';

		keys.addEventListener('input', () => {
			service.keys = keys.value.split('\n').map((v) => v.trim()).filter(Boolean);
		});

		const removeService = el('button', {
			type: 'button',
			class: 'ghost',
			onclick: () => {
				services.splice(index, 1);
				draw();
			},
		}, '删除');

		return el('div', { class: 'service' },
			el('div', { class: 'service-head' }, serviceName, removeService),
			el('label', { text: '节点键' }),
			keys,
			nodePicker(service, keys, nodes));
	}

	draw();

	return { promptCard, serviceCard, remove };
}

function nodePicker(service, keys, nodes) {
	if (!nodes.length)
		return el('div', { class: 'note', text: '没有在线节点可以挑选，直接填节点键。' });

	const select = el('select', {},
		el('option', { value: '' }, '从在线节点添加…'),
		...nodes.map((node) => el('option', { value: node.key }, node.key)));

	select.addEventListener('change', () => {
		if (select.value && !service.keys.includes(select.value)) {
			service.keys.push(select.value);
			keys.value = service.keys.join('\n');
		}

		select.value = '';
	});

	return select;
}

/* --------------------------------------------------------------- 执行 */

function runCard(app) {
	const service = el('select');
	const command = el('input', { class: 'grow', placeholder: 'cd /tmp && ls -l' });
	const status = el('div', { class: 'note' });
	const out = el('div', { class: 'run-out' });
	const button = el('button', { type: 'button' }, '执行');

	/* 保存应用后只换选项，命令和结果留在原地。 */
	function refresh() {
		const keep = service.value;

		service.replaceChildren(
			el('option', { value: '' }, '全部服务'),
			...(app.services || []).map((s) => el('option', { value: s.name }, s.name)));
		service.value = keep;
	}

	refresh();

	button.addEventListener('click', async () => {
		if (!command.value.trim()) {
			status.className = 'note err';
			status.textContent = '先写一条命令。';
			return;
		}

		button.disabled = true;
		status.className = 'note';
		status.textContent = '执行中…';
		out.replaceChildren();

		try {
			const body = { app: app.id, command: command.value };

			if (service.value)
				body.service = service.value;

			const result = await api('/exec', { method: 'POST', body });

			status.textContent = '';
			out.replaceChildren(...(result.results || []).map(resultBlock));

			if (!(result.results || []).length)
				out.replaceChildren(el('div', { class: 'empty', text: '没有节点。' }));
		} catch (error) {
			status.className = 'note err';
			status.textContent = error.message;
		} finally {
			button.disabled = false;
		}
	});

	command.addEventListener('keydown', (event) => {
		if (event.key === 'Enter')
			button.click();
	});

	const card = el('div', { class: 'card' },
		el('div', { class: 'inline' }, service, command, button),
		status,
		out);

	return { card, refresh };
}

function resultBlock(result) {
	const badge = result.error
		? el('span', { class: 'badge bad', text: result.error })
		: el('span', {
			class: 'badge ' + (result.code === 0 ? 'good' : 'bad'),
			text: 'exit ' + result.code,
		});

	return el('div', { class: 'result' },
		el('div', { class: 'result-head' },
			el('span', { class: 'key', text: result.key }),
			badge,
			result.truncated ? el('span', { class: 'badge', text: '输出已截断' }) : null,
			el('button', {
				type: 'button',
				class: 'ghost',
				onclick: () => copy(result.key),
			}, '复制 key')),
		result.output ? el('pre', { text: result.output }) : null);
}

/* --------------------------------------------------------------- 节点 */

async function nodesView() {
	setActive('#/nodes');

	const data = await api('/api/nodes');
	const filter = el('input', { placeholder: '过滤 key、主机名或别名' });
	const box = el('div');

	function draw() {
		const q = filter.value.trim().toLowerCase();
		const nodes = (data.nodes || []).filter((node) =>
			!q ||
			node.key.toLowerCase().includes(q) ||
			node.hostname.toLowerCase().includes(q) ||
			node.aliases.join(',').toLowerCase().includes(q));

		const rows = nodes.map((node) => el('tr', {},
			el('td', {},
				el('code', { text: node.key }),
				el('div', { class: 'actions' },
					el('button', {
						type: 'button',
						class: 'ghost',
						onclick: () => copy(node.key),
					}, '复制 key'))),
			el('td', { text: node.hostname }),
			el('td', { class: 'note', text: node.ip }),
			el('td', {}, ...(node.aliases.length
				? node.aliases.map((alias) => el('span', { class: 'badge', text: alias }))
				: [el('span', { class: 'note', text: '-' })])),
			el('td', { class: 'note', text: node.apps.length ? node.apps.join(', ') : '未授权' })));

		box.replaceChildren(nodes.length
			? table(['key', '主机名', 'IP', '别名', '应用'], rows)
			: el('div', { class: 'empty', text: '没有匹配的在线节点。' }));

		if (data.offline && data.offline.length)
			box.append(
				el('div', { class: 'section', text: '离线别名' }),
				table(['别名', '节点键'], data.offline.map((item) => el('tr', {},
					el('td', {}, el('code', { text: item.alias })),
					el('td', { class: 'note', text: item.key })))));
	}

	filter.addEventListener('input', draw);

	view.replaceChildren(
		el('h1', { text: '节点' }),
		el('p', { class: 'lede', text: '连接到 ptyctl 的 ptyc 节点。key 是主机名加来源 IP；只有被应用引用的节点才能被执行。' }),
		el('div', { class: 'section', text: '在线' }),
		filter,
		el('div', { class: 'actions' }),
		box);

	draw();
}

/* --------------------------------------------------------------- 账号 */

async function usersView() {
	setActive('#/users');

	const [{ users }, { apps }] = await Promise.all([
		api('/api/users'),
		api('/api/apps'),
	]);

	const name = el('input', { placeholder: 'alice' });
	const password = el('input', { type: 'password', placeholder: '至少 8 位' });
	const role = el('select', {},
		el('option', { value: 'user' }, '普通账号'),
		el('option', { value: 'admin' }, '管理员'));
	const appBoxes = new Map();
	const appList = el('div', { class: 'actions' },
		...(apps || []).map((app) => {
			const box = el('input', { type: 'checkbox', value: String(app.id) });

			box.style.width = 'auto';
			appBoxes.set(app.id, box);

			return el('label', { class: 'inline' }, box, el('span', { text: app.name }));
		}));

	if (!(apps || []).length)
		appList.append(el('span', { class: 'note', text: '还没有应用。' }));

	const status = el('div', { class: 'note' });
	const submit = el('button', { type: 'submit' }, '创建');
	const form = el('form', { class: 'card' },
		el('div', { class: 'card-head' }, el('strong', {}, '新账号')),
		field('账号', name),
		field('口令', password),
		field('角色', role, '普通账号只能使用被授权的应用；管理员可以管理应用、节点和账号。'),
		field('授权应用', appList),
		status,
		el('div', { class: 'actions' }, submit));

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		submit.disabled = true;
		status.className = 'note';
		status.textContent = '创建中…';

		const chosen = [...appBoxes.entries()]
			.filter(([, box]) => box.checked)
			.map(([id]) => id);

		try {
			await api('/api/users', {
				method: 'POST',
				body: {
					name: name.value,
					password: password.value,
					role: role.value,
					apps: chosen,
				},
			});

			await usersView();
		} catch (error) {
			status.className = 'note err';
			status.textContent = error.message;
			submit.disabled = false;
		}
	});

	const appNames = new Map((apps || []).map((app) => [app.id, app.name]));
	const rows = (users || []).map((user) => userRow(user, appNames));

	view.replaceChildren(
		el('h1', { text: '账号' }),
		el('p', { class: 'lede', text: '账号决定谁能看到哪些应用。令牌跟在账号上，吊销账号时它的令牌一起失效。' }),
		el('div', { class: 'section', text: '清单' }),
		users.length
			? table(['账号', '角色', '授权应用', ''], rows)
			: el('div', { class: 'empty', text: '没有账号。' }),
		el('div', { class: 'section', text: '新建' }),
		form);
}

function userRow(user, appNames) {
	const apps = user.role === 'admin'
		? '全部'
		: (user.apps || []).map((id) => appNames.get(id) || ('#' + id)).join(', ') || '无';

	const actions = el('td', { class: 'right' });
	const change = el('button', { type: 'button', class: 'ghost' }, '改口令');
	const remove = el('button', { type: 'button', class: 'danger' }, '删除');

	change.addEventListener('click', () => {
		const input = el('input', { type: 'password', placeholder: '新口令，至少 8 位' });
		const save = el('button', { type: 'button' }, '保存');
		const cancel = el('button', { type: 'button', class: 'ghost' }, '取消');
		const editor = el('div', { class: 'inline' }, input, save, cancel);

		save.addEventListener('click', async () => {
			try {
				await api('/api/users/' + encodeURIComponent(user.name), {
					method: 'PATCH',
					body: { password: input.value },
				});
				editor.replaceChildren(el('span', { class: 'note ok', text: '已更新' }));
			} catch (error) {
				editor.append(el('span', { class: 'note err', text: error.message }));
			}
		});

		cancel.addEventListener('click', () => {
			editor.replaceWith(change, remove);
		});

		change.replaceWith(editor);
		remove.remove();
		input.focus();
	});

	remove.addEventListener('click', async () => {
		if (!confirm('删除账号「' + user.name + '」？它的令牌会一起失效。'))
			return;

		try {
			await api('/api/users/' + encodeURIComponent(user.name), { method: 'DELETE' });
			await usersView();
		} catch (error) {
			alert(error.message);
		}
	});

	actions.append(change, remove);

	return el('tr', {},
		el('td', {}, el('strong', { text: user.name })),
		el('td', { text: user.role === 'admin' ? '管理员' : '普通' }),
		el('td', { class: 'note', text: apps }),
		actions);
}

/* --------------------------------------------------------------- 令牌 */

async function tokensView() {
	setActive('#/tokens');

	const { tokens } = await api('/api/tokens');
	const users = me.admin ? (await api('/api/users')).users : [];
	const label = el('input', { placeholder: 'ci-runner' });
	const owner = el('select', {},
		...users.map((user) => el('option', { value: user.name }, user.name)));
	const status = el('div', { class: 'note' });
	const banner = el('div');
	const submit = el('button', { type: 'submit' }, '生成');
	const form = el('form', { class: 'card' },
		el('div', { class: 'card-head' }, el('strong', {}, '新令牌')),
		field('标签', label, '用来区分调用方，例如 ci-runner、ops。'),
		me.admin ? field('所属账号', owner) : null,
		status,
		el('div', { class: 'actions' }, submit));

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		submit.disabled = true;
		status.className = 'note';
		status.textContent = '生成中…';

		try {
			const body = { label: label.value };

			if (me.admin)
				body.user = owner.value;

			const result = await api('/api/tokens', { method: 'POST', body });

			status.textContent = '';
			label.value = '';
			banner.replaceChildren(el('div', { class: 'card' },
				el('div', { class: 'card-head' }, el('strong', {}, '令牌只显示这一次')),
				el('pre', { text: result.token }),
				el('div', { class: 'actions' },
					el('button', {
						type: 'button',
						class: 'ghost',
						onclick: () => copy(result.token),
					}, '复制'))));

			await tokensView();
			view.prepend(banner.firstChild);
		} catch (error) {
			status.className = 'note err';
			status.textContent = error.message;
		} finally {
			submit.disabled = false;
		}
	});

	const rows = (tokens || []).map((token) => {
		const remove = el('button', { type: 'button', class: 'danger' }, '吊销');

		remove.addEventListener('click', async () => {
			if (!confirm('吊销令牌「' + token.label + '」？'))
				return;

			try {
				await api('/api/tokens/' + token.id, { method: 'DELETE' });
				await tokensView();
			} catch (error) {
				alert(error.message);
			}
		});

		return el('tr', {},
			el('td', { text: token.label }),
			el('td', { class: 'note', text: token.user }),
			el('td', { class: 'note', text: token.created ? new Date(token.created * 1000).toLocaleString() : '-' }),
			el('td', { class: 'right' }, remove));
	});

	view.replaceChildren(
		el('h1', { text: '令牌' }),
		el('p', { class: 'lede', text: 'agent 用 Authorization: Bearer <token> 调用。令牌继承所属账号的应用授权。' }),
		el('div', { class: 'section', text: '清单' }),
		tokens.length
			? table(['标签', '账号', '创建时间', ''], rows)
			: el('div', { class: 'empty', text: '没有令牌。' }),
		el('div', { class: 'section', text: '新建' }),
		form,
		banner);
}

/* --------------------------------------------------------------- 启动 */

logout.addEventListener('click', async () => {
	try {
		await api('/api/logout', { method: 'POST', body: {} });
	} catch {
		// 会话可能已经失效
	}

	me = null;
	location.hash = '';
	renderLogin();
});

window.addEventListener('hashchange', () => {
	if (me)
		render();
});

boot();
