import { test, expect } from '@playwright/test';
import { libraryOptions } from './workspace-helpers';
test('studio controls and smart editing at narrow and desktop widths', async ({ page }) => {
  await page.goto('/');
  for (const [width, height] of [
    [1280, 720],
    [1120, 700],
    [390, 844],
    [320, 640],
    [844, 390],
    [768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(width >= 1120 ? '.ui-standard' : '.ui-mobile')).toBeVisible();
    await expect(page.getByRole('button', { name: '스마트 편집', exact: true })).toBeInViewport();
    await page.screenshot({ path: 'artifacts/studio-' + width + '.png' });
    await page.getByRole('button', { name: '스마트 편집', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: '스마트 편집 닫기' }).click();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width + 1);
  }
});
test('review and ripple a known silence, undo, export an edited MP4', async ({ page }) => {
  await page.goto('/');
  const samples = await page.evaluate(async () => {
    const path = '/tests/fixtures.browser.ts';
    return (await import(/* @vite-ignore */ path)).makeFixtures();
  });
  const wav = samples.find((v: { name: string }) => v.name.endsWith('.wav'));
  const buffer = Buffer.from(wav.bytes);
  buffer.fill(0, 44 + 96000, 44 + 96000 * 2);
  await libraryOptions(page);
  await page.getByLabel('가져오면서 타임라인에 연속 배치').check();
  await page.getByLabel('미디어 파일 선택').setInputFiles([
    { name: 'voice.wav', mimeType: 'audio/wav', buffer },
    { name: 'scene.mp4', mimeType: 'video/mp4', buffer: Buffer.from(samples[0].bytes) },
  ]);
  await expect(page.locator('.timeline-clip.video')).toHaveCount(1);
  await page.getByRole('button', { name: '스마트 편집', exact: true }).click();
  const dialog = page.locator('dialog.smart');
  await dialog.getByText('프록시', { exact: true }).click();
  await dialog.getByText('프록시 만들기').click();
  await expect(dialog.getByText('원본으로 복귀')).toBeVisible();
  await dialog.getByText('무음 제거').click();
  await dialog.getByLabel('음성 트랙').selectOption({ label: '음악' });
  await dialog.getByText('오디오 분석').click();
  await expect(dialog.locator('.smart-cue')).toHaveCount(1);
  await page.screenshot({ path: 'artifacts/smart.png' });
  await dialog.getByText('잘라내기', { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.timeline-clip.audio')).toHaveCount(4);
  await page.locator('.mobile-undo').click();
  await expect(page.locator('.timeline-clip.audio')).toHaveCount(2);
  await page.locator('.mobile-redo').click();
  await page.locator('.timeline-clip.video').first().click();
  await page.getByText('색보정', { exact: true }).click();
  await page.locator('.color-box input').first().press('ArrowRight');
  await page.locator('.export-button').click();
  await page.getByLabel('파일 형식').selectOption('mp4');
  await page.getByRole('dialog').getByRole('button', { name: '내보내기', exact: true }).click();
  await expect(page.getByText('내보내기가 완료됐습니다.')).toBeVisible({ timeout: 90000 });
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: '파일 다운로드', exact: true }).click();
  await (await wait).saveAs('artifacts/smart.mp4');
});
