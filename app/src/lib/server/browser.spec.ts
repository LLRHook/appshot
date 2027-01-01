import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { resolveChromiumExecutable } from './browser';

describe('resolveChromiumExecutable', () => {
	const originalEnv = process.env.APPSHOT_CHROME_PATH;
	let tempDir: string | null = null;

	afterEach(() => {
		if (originalEnv === undefined) {
			delete process.env.APPSHOT_CHROME_PATH;
		} else {
			process.env.APPSHOT_CHROME_PATH = originalEnv;
		}
		if (tempDir && fs.existsSync(tempDir)) {
			fs.rmSync(tempDir, { recursive: true, force: true });
			tempDir = null;
		}
	});

	it('prefers APPSHOT_CHROME_PATH when it points to an existing executable', () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshot-browser-'));
		const fakeBin = path.join(tempDir, 'chrome-mock.exe');
		fs.writeFileSync(fakeBin, '');
		process.env.APPSHOT_CHROME_PATH = fakeBin;

		expect(resolveChromiumExecutable()).toBe(fakeBin);
	});

	it('falls back to defaultExecutablePath when env vars are absent', () => {
		delete process.env.APPSHOT_CHROME_PATH;
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appshot-browser-'));
		const fakeDefault = path.join(tempDir, 'default-chrome.exe');
		fs.writeFileSync(fakeDefault, '');

		expect(resolveChromiumExecutable(fakeDefault)).toBe(fakeDefault);
	});
});
