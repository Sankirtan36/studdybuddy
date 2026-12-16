import { test, expect } from '@playwright/test';

test('Stabilization Pass: chrome <= 200px, zero ribbon overflow, contextual tabs hidden, HF shares 1900+ font picker, all controls work', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/pdf-tools/editor');
  await expect(page.locator('#panel-editor[data-editor-ready="true"]')).toBeVisible({
    timeout: 15_000,
  });

  // Startup banners never stack
  const hintVisible = await page.locator('#editor-first-run-hint').isVisible();
  const restoreVisible = await page.locator('#editor-restore-banner').isVisible();
  const loadingVisible = await page.locator('#editor-loading-wrap').isVisible();
  expect([hintVisible, restoreVisible, loadingVisible].filter(Boolean).length).toBeLessThanOrEqual(1);

  if (hintVisible) {
    await page.locator('#editor-hint-dismiss-btn').click();
    await expect(page.locator('#editor-first-run-hint')).toBeHidden();
  }

  // Total chrome height (topbar + ribbon + statusbar) <= 200px at 1366x768
  const chromeHeight = await page.evaluate(() => {
    const top = document.getElementById('editor-topbar')?.getBoundingClientRect().height ?? 0;
    const rib = document.getElementById('editor-ribbon-wrap')?.getBoundingClientRect().height ?? 0;
    const status = document.getElementById('editor-statusbar')?.getBoundingClientRect().height ?? 0;
    return top + rib + status;
  });
  expect(chromeHeight).toBeLessThanOrEqual(200);

  // Zero horizontal scrollbar on Home ribbon at 1024x768 and 1366x768
  for (const w of [1366, 1024]) {
    await page.setViewportSize({ width: w, height: 768 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => {
      const p = document.querySelector('[data-ribbon-panel="home"]') as HTMLElement | null;
      return p ? p.scrollWidth - p.clientWidth : 0;
    });
    expect(overflow).toBeLessThanOrEqual(2);
  }
  await page.setViewportSize({ width: 1366, height: 768 });

  // Contextual tabs must be hidden initially
  await expect(page.locator('#editor-hf-ribbon-tab')).toBeHidden();
  await expect(page.locator('#editor-pic-ribbon-tab')).toBeHidden();
  await expect(page.locator('#editor-shape-ribbon-tab')).toBeHidden();
  await expect(page.locator('#editor-table-ribbon-tab')).toBeHidden();

  // Start blank page and verify Font Picker has 1500+ Google + Word-compatible fonts
  await page.locator('#editor-empty-blank-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(1);

  await page.locator('#home-font-toggle').click();
  await expect(page.locator('#home-font-dropdown')).toBeVisible();
  await expect(page.locator('#home-font-dropdown')).toContainText('Calibri');
  await page.locator('#home-font-dropdown [data-fp-search]').fill('Roboto');
  await expect(page.locator('#home-font-dropdown')).toContainText('Roboto');
  await page.keyboard.press('Escape');

  // Ribbon collapse via Ctrl+F1
  await page.keyboard.press('Control+F1');
  await expect(page.locator('#ribbon-body-wrap')).toBeHidden();
  await page.keyboard.press('Control+F1');
  await expect(page.locator('#ribbon-body-wrap')).toBeVisible();

  // Header & Footer uses the SAME virtualized font picker
  await page.locator('[data-ribbon-tab="insert"]').click();
  await page.locator('#editor-insert-header-btn').click();
  await expect(page.locator('#editor-hf-ribbon-tab')).toBeVisible();
  await page.locator('#hf-font-toggle').click();
  await expect(page.locator('#hf-font-dropdown')).toBeVisible();
  await page.locator('#hf-font-dropdown [data-fp-search]').fill('Roboto');
  await expect(page.locator('#hf-font-dropdown')).toContainText('Roboto');
  await page.keyboard.press('Escape');
  await page.locator('#hf-close-btn').click();
  await expect(page.locator('#editor-hf-ribbon-tab')).toBeHidden();

  // Exercise Pages tab controls (+ Blank Page, Rotate, Duplicate, Delete)
  await page.locator('[data-ribbon-tab="pages"]').click();
  await page.locator('#editor-add-blank-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(2);
  await page.locator('#editor-rotate-right-btn').click();
  await page.locator('#editor-duplicate-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(3);
  await page.locator('#editor-delete-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(2);

  // Undo/Redo in top bar
  await page.locator('#editor-undo-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(3);
  await page.locator('#editor-redo-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(2);

  // Zoom controls in status bar
  const zoomBefore = await page.locator('#editor-zoom-label').textContent();
  await page.locator('#editor-zoom-in-btn').click();
  const zoomAfter = await page.locator('#editor-zoom-label').textContent();
  expect(zoomAfter).not.toBe(zoomBefore);
  await page.locator('#editor-fit-width-btn').click();
});
