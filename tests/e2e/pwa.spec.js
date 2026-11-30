import { test, expect } from '@playwright/test';
import { openApp, expectNoErrors } from './helpers.js';

async function installMenu(page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Install Cutline…' }).click();
}

test('Chromium resolves a unique Pages app identity and finds no installability errors', async ({ page, baseURL }) => {
  const errors = await openApp(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const session = await page.context().newCDPSession(page);
  await session.send('Page.enable');
  const { errors: manifestErrors, manifest } = await session.send('Page.getAppManifest');
  expect(manifestErrors).toEqual([]);
  // Unlike start_url and scope, an explicit id resolves against the origin.
  // The old id: './' made this https://host/ and collided with sibling PWAs.
  expect(manifest.id).toBe(baseURL);
  expect(manifest.startUrl).toBe(baseURL);
  expect(manifest.scope).toBe(baseURL);
  expect((await session.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
  const sizes = await page.evaluate(async () => {
    const manifest = await (await fetch('manifest.webmanifest')).json();
    return Promise.all(manifest.icons.filter((i) => i.type === 'image/png').map(async (icon) => {
      const image = new Image();
      image.src = icon.src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }));
  });
  expect(sizes).toEqual(['192x192', '512x512', '512x512']);
  await expectNoErrors(errors);
});

test('install help remains accessible when Chrome does not offer a prompt', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });
  });
  await openApp(page);
  await installMenu(page);
  await expect(page.getByRole('dialog', { name: 'Install Cutline', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Chromebook');
  await expect(page.getByRole('dialog')).toContainText('administrator');
});

test('the installed app window disables the install action', async ({ page }) => {
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => query === '(display-mode: standalone)' ? { matches: true } : matchMedia(query);
  });
  await openApp(page);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Cutline is installed' })).toBeDisabled();
});

for (const outcome of ['accepted', 'dismissed', 'error']) {
  test(`install action consumes a native prompt once (${outcome})`, async ({ page }) => {
    await openApp(page);
    await page.evaluate((outcome) => {
      window.installPromptCalls = 0;
      const event = new Event('beforeinstallprompt', { cancelable: true });
      event.prompt = () => {
        window.installPromptCalls++;
        window.installPromptHadActivation = navigator.userActivation.isActive;
        return outcome === 'error' ? Promise.reject(new Error('Prompt unavailable')) : Promise.resolve();
      };
      event.userChoice = Promise.resolve({ outcome });
      window.dispatchEvent(event);
      window.installEventPrevented = event.defaultPrevented;
    }, outcome);
    await installMenu(page);
    expect(await page.evaluate(() => window.installEventPrevented)).toBe(true);
    expect(await page.evaluate(() => window.installPromptCalls)).toBe(1);
    expect(await page.evaluate(() => window.installPromptHadActivation)).toBe(true);
    if (outcome === 'accepted') {
      await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await expect(page.getByRole('menuitem', { name: 'Cutline is installed' })).toBeDisabled();
    } else {
      if (outcome === 'error') {
        await expect(page.getByRole('dialog', { name: 'Install Cutline', exact: true })).toBeVisible();
        await page.getByRole('dialog').locator('.dialog-buttons button').click();
      } else {
        await expect(page.getByText('Installation cancelled. You can keep editing in this tab.')).toBeVisible();
      }
      await installMenu(page);
      await expect(page.getByRole('dialog', { name: 'Install Cutline', exact: true })).toBeVisible();
      expect(await page.evaluate(() => window.installPromptCalls)).toBe(1);
    }
  });
}

test('activation preserves sibling caches and offline launches use the current app shell', async ({ page, context, baseURL }) => {
  // Seed origin-wide caches before the app installs its worker.
  await page.goto(new URL('tests/fixtures/photo.png', baseURL).href);
  const prefix = `cutline:${baseURL}:`;
  await page.evaluate(async ({ prefix, baseURL }) => {
    await caches.open(`${prefix}obsolete`);
    await caches.open(`${prefix}runtime-v1`);
    await caches.open(`cutline:${location.origin}/another-editor/:old-version`);
    const other = await caches.open('other-pages-app');
    // A foreign cache with the same request URL must never replace Cutline's shell.
    await other.put(new URL('index.html', baseURL), new Response('<h1>Wrong app</h1>', { headers: { 'content-type': 'text/html' } }));
  }, { prefix, baseURL });
  await openApp(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const keys = await page.evaluate(() => caches.keys());
  expect(keys).toContain('other-pages-app');
  expect(keys).toContain(`cutline:${new URL(baseURL).origin}/another-editor/:old-version`);
  expect(keys).toContain(`${prefix}runtime-v1`);
  expect(keys).not.toContain(`${prefix}obsolete`);
  await context.setOffline(true);
  await page.goto(`${baseURL}?source=launcher`);
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeVisible();
  await expect(page.getByText('Wrong app')).toHaveCount(0);
});
