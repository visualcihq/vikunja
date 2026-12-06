import {mkdir} from 'node:fs/promises'
import {test as base, expect, type APIRequestContext, type Page} from '@playwright/test'
import {Factory} from '../support/factory'
import {UserFactory} from '../factories/user'
import {login, setupApiUrl} from '../support/authenticateUser'
import {apiV1Url} from '../support/apiUrl'
import {updateUserSettings} from '../support/updateUserSettings'

// Screenshots of the main screens in light and dark mode for VisualCI, which compares
// them with the approved versions on every pull request. The data is fixed and the
// browser's clock is pinned, so the screenshots only change when the UI does.

const OUT = process.env.VISUALCI_OUT || 'visualci-out'
const NOW = new Date('2026-06-10T09:00:00+02:00')
const day = (offset: number, hour = 17) => {
	const d = new Date(NOW)
	d.setDate(d.getDate() + offset)
	d.setHours(hour, 0, 0, 0)
	return d.toISOString()
}

const test = base.extend<{apiContext: APIRequestContext}>({
	apiContext: [async ({playwright}, use) => {
		const apiContext = await playwright.request.newContext({baseURL: `${apiV1Url()}/`})
		Factory.setRequestContext(apiContext)
		await Factory.truncateAll()
		await use(apiContext)
		await apiContext.dispose()
	}, {auto: true}],
})

async function api(ctx: APIRequestContext, token: string, method: 'put' | 'post' | 'get', path: string, data?: object) {
	const response = await ctx[method](`${apiV1Url()}/${path}`, {
		headers: {Authorization: `Bearer ${token}`},
		data,
	})
	if (!response.ok()) {
		throw new Error(`${method.toUpperCase()} ${path}: ${response.status()} ${await response.text()}`)
	}
	return response.json()
}

async function seed(ctx: APIRequestContext, token: string) {
	const website = await api(ctx, token, 'put', 'projects', {title: 'Website relaunch', hex_color: '1973ff'})
	const home = await api(ctx, token, 'put', 'projects', {title: 'Home', hex_color: 'e8a33d'})
	await api(ctx, token, 'put', 'projects', {title: 'Reading list', hex_color: '4caf50'})

	const design = await api(ctx, token, 'put', 'labels', {title: 'Design', hex_color: 'e91e63'})
	const dev = await api(ctx, token, 'put', 'labels', {title: 'Development', hex_color: '3f51b5'})

	const websiteTasks = [
		{title: 'Write the copy for the pricing page', due_date: day(-3), priority: 3, labels: [design]},
		{title: 'Fix the contact form validation', due_date: day(-1), priority: 4, labels: [dev]},
		{title: 'Review the new navigation with the team', due_date: day(0), priority: 2},
		{title: 'Prepare images for the product pages', due_date: day(2), start_date: day(0, 9), end_date: day(4), labels: [design]},
		{title: 'Set up redirects from the old URLs', due_date: day(5), start_date: day(1, 9), end_date: day(6), labels: [dev]},
		{title: 'Cross-browser testing', due_date: day(9), start_date: day(6, 9), end_date: day(10), priority: 1},
		{title: 'Launch announcement', due_date: day(14)},
		{title: 'Pick a font pairing', done: true, labels: [design]},
	]
	const created = []
	for (const t of websiteTasks) {
		const {labels, ...task} = t
		const c = await api(ctx, token, 'put', `projects/${website.id}/tasks`, {
			description: '',
			...task,
		})
		for (const l of labels || []) {
			await api(ctx, token, 'put', `tasks/${c.id}/labels`, {label_id: l.id})
		}
		created.push(c)
	}
	await api(ctx, token, 'post', `tasks/${created[0].id}`, {
		...created[0],
		description: '<p>The pricing page needs new copy for the three plans, the FAQ and the comparison table.</p><ul><li>Plans</li><li>FAQ</li><li>Comparison table</li></ul>',
	})
	for (const t of [
		{title: 'Book the boiler service', due_date: day(-2)},
		{title: 'Renew the car insurance', due_date: day(3)},
		{title: 'Water the plants'},
	]) {
		await api(ctx, token, 'put', `projects/${home.id}/tasks`, t)
	}

	const views = await api(ctx, token, 'get', `projects/${website.id}/views`)
	const view = (kind: string) => views.find((v: {view_kind: string | number}) => v.view_kind === kind || String(v.view_kind) === kind)
	return {website, views: {list: view('list'), gantt: view('gantt'), table: view('table'), kanban: view('kanban')}, task: created[0]}
}

async function settle(page: Page) {
	await page.waitForLoadState('networkidle')
	await page.evaluate(() => document.fonts.ready)
	await page.evaluate(async () => {
		await Promise.all([...document.images].map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r })))
	})
	await page.mouse.move(0, 0)
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
	await page.waitForTimeout(500)
}

const CSS = `
*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }
/* "Created 3 minutes ago": the server's real time, not the pinned clock */
.task-view .created { visibility: hidden !important; }
`

test('screens', async ({page, apiContext, browser}) => {
	test.setTimeout(240_000)
	await mkdir(OUT, {recursive: true})

	const [user] = await UserFactory.create(1, {
		username: 'alex',
		name: 'Alex Morgan',
		email: 'alex@example.com',
		// The home page greeting is picked by a hash of this date
		created: '2026-01-05T10:00:00Z',
		updated: '2026-01-05T10:00:00Z',
	})
	const {token} = await login(page, apiContext, user)
	const {website, views, task} = await seed(apiContext, token)

	const screens: [string, string][] = [
		['project-list', `/projects/${website.id}/${views.list.id}`],
		['project-table', `/projects/${website.id}/${views.table.id}`],
		['project-kanban', `/projects/${website.id}/${views.kanban.id}`],
		['project-gantt', `/projects/${website.id}/${views.gantt.id}`],
		['task-detail', `/tasks/${task.id}`],
		['upcoming', '/tasks/by/upcoming'],
		['projects', '/projects'],
		['labels', '/labels'],
		['settings', '/user/settings/general'],
		// Last, so it shows the same "Last viewed" projects in both schemes
		['home', '/'],
	]

	for (const scheme of ['light', 'dark']) {
		await updateUserSettings(apiContext, token, {
			name: 'Alex Morgan',
			timezone: 'Europe/Berlin',
			frontend_settings: {color_schema: scheme},
		})
		await page.clock.setFixedTime(NOW)
		await page.setViewportSize({width: 1280, height: 800})
		await page.addStyleTag({content: CSS}).catch(() => {})
		for (const [name, path] of screens) {
			await page.goto(path)
			await page.addStyleTag({content: CSS})
			await settle(page)
			await page.screenshot({path: `${OUT}/${name}-${scheme}.png`, fullPage: true})
		}

		const context = await browser.newContext({colorScheme: scheme as 'light' | 'dark', viewport: {width: 1280, height: 800}, timezoneId: 'Europe/Berlin'})
		const loggedOut = await context.newPage()
		await setupApiUrl(loggedOut)
		await loggedOut.clock.setFixedTime(NOW)
		await loggedOut.goto('/login')
		await loggedOut.addStyleTag({content: CSS})
		await settle(loggedOut)
		await loggedOut.screenshot({path: `${OUT}/login-${scheme}.png`, fullPage: true})
		await context.close()
	}
	expect(true).toBe(true)
})
