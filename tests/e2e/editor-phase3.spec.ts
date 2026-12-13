import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

async function extractPdfText(filePath: string): Promise<string> {
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const stdFontDir = pathToFileURL(
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts')
  ).href.replace(/\/?$/, '/');
  const task = pdfjsLib.getDocument({ data: bytes, standardFontDataUrl: stdFontDir });
  const pdf = await task.promise;
  const pg = await pdf.getPage(1);
  const tc = await pg.getTextContent();
  const out = tc.items
    .map((it) => ('str' in it ? it.str : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  await task.destroy();
  return out;
}

test('Phase 3 E2E: click-and-type, auto-remove empty, image, 3x3 table with Tab, arrow, export & verify', async ({
  page,
}, testInfo) => {
  await page.goto('/pdf-tools?tool=editor');
  await expect(page.locator('#panel-editor[data-editor-ready="true"]')).toBeVisible({
    timeout: 15_000,
  });

  // Start with a blank page
  await page.locator('#editor-empty-blank-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(1);

  // Click on blank spot to create a text box, then blur without typing -> auto-removed
  const pageSlot = page.locator('#editor-pages-container > div').first();
  const box = await pageSlot.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + 120, box!.y + 120);
  await expect(page.locator('[data-textbox-editor]')).toHaveCount(1);
  // Click in header margin to blur without typing
  await page.mouse.click(box!.x + 120, box!.y + 15);
  await expect(page.locator('[data-textbox-editor]')).toHaveCount(0);

  // Click on blank spot again and type lab manual heading
  await page.mouse.click(box!.x + 100, box!.y + 120);
  const tb = page.locator('[data-textbox-editor]').first();
  await expect(tb).toBeVisible();
  await tb.type('Operating Systems Lab Manual');
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Escape');

  // Undo and redo
  await page.locator('#editor-undo-btn').click();
  await page.locator('#editor-redo-btn').click();

  // Insert picture (PNG fixture)
  await page.locator('[data-ribbon-tab="insert"]').click();
  await page.setInputFiles(
    '#insert-picture-input',
    path.resolve(process.cwd(), 'tests/fixtures/sample.png')
  );
  await expect(page.locator('[data-object-type="image"]')).toHaveCount(1, { timeout: 10_000 });

  // Insert 3x3 table via custom modal and fill cells with Tab
  await page.locator('[data-ribbon-tab="insert"]').click();
  await page.locator('#insert-table-btn').click();
  await page.locator('#insert-table-custom-btn').click();
  await page.locator('#table-cols-input').fill('3');
  await page.locator('#table-rows-input').fill('3');
  await page.locator('#editor-table-form button[type="submit"]').click();
  await expect(page.locator('[data-object-type="table"]')).toHaveCount(1);

  const firstCell = page.locator('[data-object-type="table"] td [contenteditable]').first();
  await firstCell.click();
  await firstCell.type('Trial');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Input');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Output');

  // Insert an arrow
  await page.locator('[data-ribbon-tab="insert"]').click();
  await page.locator('#insert-shape-btn').click();
  await page.locator('[data-shape-kind="arrow"]').click();
  await expect(page.locator('[data-object-type="line"]')).toHaveCount(1);

  // Export and verify
  await page.locator('#editor-export-open-btn').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-confirm-btn').click(),
  ]);
  const outPath = testInfo.outputPath('phase3-out.pdf');
  await download.saveAs(outPath);

  const text = await extractPdfText(outPath);
  expect(text).toContain('Operating Systems Lab Manual');
  expect(text).toContain('Trial');
  expect(text).toContain('Input');
  expect(text).toContain('Output');
});
