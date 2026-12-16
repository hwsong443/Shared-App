/**
 * B1: offline-restart tests run their offline client in a PERSISTENT browser profile (on-disk
 * storage, like an installed app), not an ephemeral one.
 *
 * Evidence (CI traces, runs 49841403088 and 49858812161, Linux WebKit): after Playwright-initiated
 * navigations (page.goto / page.reload) in an ephemeral context, the previously ACTIVATED service
 * worker registration was gone (`active: null`, a fresh worker `installing`), and navigations were
 * fetched from the network instead of the worker — so the offline reload failed with "WebKit
 * encountered an internal error". Nothing in the app unregisters the worker. Real Safari/Home
 * Screen apps keep registrations in persistent storage; a persistent test profile does the same.
 * The restart is still a genuine page.reload() of the same document with the network disabled.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { signIn } from './helpers';

type User = { email: string; password: string };
type Opened = { context: BrowserContext; page: Page };

export const test = base.extend<{ openPersistent: (user: User) => Promise<Opened> }>({
  openPersistent: async ({ browser }, provide, testInfo) => {
    const opened: { context: BrowserContext; dir: string }[] = [];
    await provide(async (user) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-profile-'));
      const u = testInfo.project.use;
      const context = await browser.browserType().launchPersistentContext(dir, {
        channel: u.channel,
        baseURL: u.baseURL,
        locale: u.locale,
        timezoneId: u.timezoneId,
        userAgent: u.userAgent,
        deviceScaleFactor: u.deviceScaleFactor,
        serviceWorkers: 'allow',
        viewport: { width: 402, height: 874 },
      });
      // Playwright's configured tracing (retain-on-failure) also records this context.
      opened.push({ context, dir });
      const page = context.pages()[0] ?? (await context.newPage());
      await signIn(page, user);
      await expect(page.getByTestId('today')).toBeVisible();
      return { context, page };
    });
    for (const o of opened) {
      await o.context.close().catch(() => undefined);
      fs.rmSync(o.dir, { recursive: true, force: true });
    }
  },
});
export { expect };
