import { defineConfig } from '@playwright/test';
import { resolveChromiumExecutable } from './src/lib/server/browser';

const executablePath = resolveChromiumExecutable();

export default defineConfig({
	workers: 1,
	timeout: 45_000,
	use: {
		baseURL: 'http://127.0.0.1:4173',
		headless: true,
		launchOptions: executablePath ? { executablePath } : undefined
	},
	webServer: {
		command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
		url: 'http://127.0.0.1:4173',
		reuseExistingServer: false,
		env: executablePath ? { APPSHOT_CHROME_PATH: executablePath } : undefined,
		timeout: 60_000
	},
	testMatch: '**/*.e2e.{ts,js}'
});
