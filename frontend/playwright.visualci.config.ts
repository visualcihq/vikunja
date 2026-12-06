import {defineConfig} from '@playwright/test'
import base from './playwright.config'

// Screenshots for VisualCI (tests/visualci): one worker, no retries.
export default defineConfig({
	...base,
	testDir: './tests/visualci',
	retries: 0,
	workers: 1,
	reporter: 'list',
	use: {
		...base.use,
		timezoneId: 'Europe/Berlin',
		locale: 'en-GB',
		viewport: {width: 1280, height: 800},
		screenshot: 'off',
	},
	projects: undefined,
})
