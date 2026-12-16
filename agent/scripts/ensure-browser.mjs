import { execFileSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { chromium } from 'playwright';

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) throw new Error('Set a dedicated PLAYWRIGHT_BROWSERS_PATH');

const executable = chromium.executablePath();
try {
  accessSync(executable, constants.X_OK);
} catch {
  // A partially removed install may still have Playwright's completion marker.
  execFileSync(process.execPath, ['node_modules/playwright/cli.js', 'install', '--no-shell', '--force', 'chromium'], {
    stdio: 'inherit',
  });
  accessSync(executable, constants.X_OK);
}
