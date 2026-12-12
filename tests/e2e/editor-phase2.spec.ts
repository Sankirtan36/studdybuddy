import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

async function extractPagesText(filePath: string): Promise<string[]> {
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const stdFontDir = pathToFileURL(
    path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts')
  ).href.replace(/\/?$/, '/');
  const task = pdfjsLib.getDocument({ data: bytes, standardFontDataUrl: stdFontDir });
  const pdf = await task.promise;
  const out: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    const tc = await pg.getTextContent();
    out.push(
      tc.items
        .map((it) => ('str' in it ? it.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    );
  }
  await task.destroy();
  return out;
}

test('Phase 2 E2E: build 3-section lab manual, export, delete & reorder pages, re-verify', async ({
  page,
}, testInfo) => {
  await page.goto('/pdf-tools?tool=editor');
  await expect(page.locator('#panel-editor[data-editor-ready="true"]')).toBeVisible({
    timeout: 15_000,
  });

  // Open 12-page lab manual fixture
  const fixturePath = path.resolve(process.cwd(), 'tests/fixtures/lab-manual-12p.pdf');
  await page.setInputFiles('#editor-open-input', fixturePath);
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(12, { timeout: 15_000 });

  // Insert Section Break at page 4 (index 3) and page 7 (index 6)
  await page.locator('[data-ribbon-tab="layout"]').click();
  await page.locator('#editor-thumb-list [data-thumb-index="3"]').click();
  await page.locator('#editor-insert-section-btn').click();
  await page.locator('#editor-thumb-list [data-thumb-index="6"]').click();
  await page.locator('#editor-insert-section-btn').click();

  // Type header once on Section 1
  await page.locator('#editor-thumb-list [data-thumb-index="0"]').click();
  await page.locator('[data-ribbon-tab="insert"]').click();
  await page.locator('#editor-insert-header-btn').click();
  await expect(page.locator('#hf-zone-text-input')).toBeVisible();
  await page.locator('#hf-zone-text-input').fill('Computer Engineering | Operating Systems Lab Manual');
  await page.locator('#hf-close-btn').click();

  // Configure Section 2 (Index): lowerRoman startAt 1
  await page.locator('#editor-thumb-list [data-thumb-index="3"]').click();
  await page.locator('[data-ribbon-tab="insert"]').click();
  await page.locator('#editor-pn-gallery-btn').click();
  await page.locator('#editor-pn-format-open-btn').click();
  await expect(page.locator('#editor-pn-modal')).toBeVisible();
  await page.locator('#pn-enabled').check();
  await page.locator('#pn-format').selectOption('lowerRoman');
  await page.locator('#pn-start-at').fill('1');
  await page.locator('#pn-apply-btn').click();

  // Configure Section 3 (Experiments): decimal startAt 1
  await page.locator('#editor-thumb-list [data-thumb-index="6"]').click();
  await page.locator('#editor-pn-gallery-btn').click();
  await page.locator('#editor-pn-format-open-btn').click();
  await page.locator('#pn-enabled').check();
  await page.locator('#pn-format').selectOption('decimal');
  await page.locator('#pn-start-at').fill('1');
  await page.locator('#pn-apply-btn').click();

  // Export and verify downloaded PDF
  await page.locator('#editor-export-open-btn').click();
  const [download1] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-confirm-btn').click(),
  ]);
  const out1Path = testInfo.outputPath('lab-manual-out1.pdf');
  await download1.saveAs(out1Path);

  const texts1 = await extractPagesText(out1Path);
  expect(texts1).toHaveLength(12);
  expect(texts1[0]).toContain('Computer Engineering | Operating Systems Lab Manual');
  expect(texts1[0]).not.toMatch(/\bi\b/);
  expect(texts1[3]).toContain('i');
  expect(texts1[4]).toContain('ii');
  expect(texts1[5]).toContain('iii');
  expect(texts1[6]).toContain('1');
  expect(texts1[11]).toContain('6');

  // Delete an Index page (index 4 -> Index 2) and re-verify i, ii, and Experiments 1..6
  await page.locator('[data-ribbon-tab="pages"]').click();
  await page.locator('#editor-thumb-list [data-thumb-index="4"]').click();
  await page.locator('#editor-delete-btn').click();
  await expect(page.locator('#editor-pages-container > div')).toHaveCount(11);

  await page.locator('#editor-export-open-btn').click();
  const [download2] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-confirm-btn').click(),
  ]);
  const out2Path = testInfo.outputPath('lab-manual-out2.pdf');
  await download2.saveAs(out2Path);

  const texts2 = await extractPagesText(out2Path);
  expect(texts2).toHaveLength(11);
  expect(texts2[3]).toContain('i');
  expect(texts2[4]).toContain('ii');
  expect(texts2[5]).toContain('1');
  expect(texts2[10]).toContain('6');
});
