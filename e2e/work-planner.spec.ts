import { expect, test, type Page } from '@playwright/test';
import {
  buildFixtureWorkbook,
  FIXTURE_NAMES,
} from '../src/server/xlsx/__fixtures__/teamPlanning.js';
import { XLSX_CONTENT_TYPE } from '../src/shared/index.js';

const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'e2e-admin-secret';

function trackRuntimeErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  return errors;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test.describe('work-planner Hybrid UI E2E (work-planner:VISUAL-REFRESH-U3)', () => {
  test('Årshjul & Swimlane → header/toolbar warnings → floor-first roles & team groups → paint popover & sandbox reset', async ({
    page,
  }) => {
    const errors = trackRuntimeErrors(page);

    // 1. Open Annual Wheel (Årshjul) for 2026 and verify hybrid legend + swimlane switch
    await page.goto('/?view=annual&year=2026&layout=wheel');
    await expect(page.getByRole('heading', { name: 'Work Planner' })).toBeVisible();
    await expect(page.getByText(/work-planner v\d+\.\d+\.\d+/)).toBeVisible();
    await expect(page.getByLabel('Annual planning wheel for 2026')).toBeVisible();
    await expect(
      page.getByText('Weekly absence share (red/amber dots = engine warnings)'),
    ).toBeVisible();
    await expect(page.getByText('Demo workspace')).toBeVisible();
    await expect(page.getByTestId('sandbox-banner')).toHaveCount(0);

    // Switch briefly to 12-month swimlane and back to wheel
    await page.getByRole('button', { name: '12-month swimlane' }).click();
    await expect(page).toHaveURL(/layout=swimlane/);
    await expect(page.getByText('Capacity heat & warnings')).toBeVisible();
    await page.getByRole('button', { name: 'Annual wheel', exact: true }).click();
    await expect(page.getByLabel('Annual planning wheel for 2026')).toBeVisible();

    // 2. Drill down from December 2026 into the Operational Timeline (planted collisions on Dec 8 & Dec 15)
    await page.locator('[role="button"][aria-label="December 2026"]').click();
    await expect(page).toHaveURL(/from=2026-11-30/);
    await expect(page).toHaveURL(/zoom=6w/);

    // 3. Floor-first role visibility (+ Show 8 other roles) & team group subheaders
    const toggleOtherRoles = page.getByTestId('toggle-other-roles');
    await expect(toggleOtherRoles).toHaveText('+ Show 8 other roles');
    const gaCapacityRow = page.locator('main').getByText('GA Tracking', { exact: true });
    await expect(gaCapacityRow).toHaveCount(0);
    await toggleOtherRoles.click();
    await expect(toggleOtherRoles).toHaveText('Hide other roles');
    await expect(gaCapacityRow).toBeVisible();
    await toggleOtherRoles.click();
    await expect(toggleOtherRoles).toHaveText('+ Show 8 other roles');

    await expect(page.getByRole('button', { name: /^Platform · \d+$/ })).toBeVisible();

    // 4. Date-header warning indicator -> day-filtered FindingsPanel -> Show whole range -> Deploy drawer
    const dec8WarningBadge = page.getByRole('button', { name: /^8 Dec 2026: \d+ warnings$/ });
    await expect(dec8WarningBadge).toBeVisible();
    await dec8WarningBadge.click();
    await expect(page.getByRole('heading', { name: 'Warnings on 8 Dec 2026' })).toBeVisible();
    await page.getByRole('button', { name: 'Show whole range' }).click();
    await expect(page.getByRole('heading', { name: 'Warnings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open deploy' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Open deploy' }).first().click();
    await expect(page.getByRole('heading', { name: /^Deploy \d/, level: 2 })).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();

    // Also verify toolbar summary Warnings (N) pill remains visible
    const warningsBtn = page
      .getByTestId('timeline-toolbar')
      .getByRole('button', { name: /^Warnings \(\d+\)$/ });
    await expect(warningsBtn).toBeVisible();

    // 5. Absence edit via Paint absences popover: drag-paint a 2-day vacation on Oskar Nyström (2–3 Dec 2026)
    await page.getByRole('button', { name: 'Paint absences', exact: true }).click();
    await page.getByRole('button', { name: 'Vacation', exact: true }).click();
    await expect(page.getByText('Brush: Vacation')).toBeVisible();

    const startCell = page.locator('[title="Oskar Nyström, 2 Dec 2026: available"]');
    const endCell = page.locator('[title="Oskar Nyström, 3 Dec 2026: available"]');
    await startCell.scrollIntoViewIfNeeded();
    await expect(startCell).toBeVisible();
    const startBox = await startCell.boundingBox();
    const endBox = await endCell.boundingBox();
    if (!startBox || !endBox) throw new Error('Expected bounding boxes for absence cells');

    await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2, { steps: 5 });
    await page.mouse.up();

    // Dismiss active brush via Done chip
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByText('Brush: Vacation')).toHaveCount(0);

    // Verify painted absence persisted and sandbox banner appeared
    await expect(page.locator('[title="Oskar Nyström, 2 Dec 2026: Vacation"]')).toBeVisible();
    await expect(page.locator('[title="Oskar Nyström, 3 Dec 2026: Vacation"]')).toBeVisible();
    const banner = page.getByTestId('sandbox-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Sandbox mode');

    // Reloading keeps sandbox state intact
    await page.reload();
    await expect(page.getByTestId('sandbox-banner')).toBeVisible();
    await expect(page.locator('[title="Oskar Nyström, 2 Dec 2026: Vacation"]')).toBeVisible();

    // 6. Reset sandbox from the sandbox banner
    await banner.getByRole('button', { name: 'Reset sandbox' }).click();
    await banner.getByRole('button', { name: 'Confirm reset' }).click();
    await expect(page.getByTestId('sandbox-banner')).toHaveCount(0);
    await expect(page.getByText('Demo workspace')).toBeVisible();
    await expect(page.locator('[title="Oskar Nyström, 2 Dec 2026: available"]')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('.xlsx import wizard with dry-run summary, forced visitor anonymization, commit & export', async ({
    page,
  }) => {
    const errors = trackRuntimeErrors(page);

    await page.goto('/?from=2025-11-10&zoom=6w');
    await expect(page.getByText('54 of 54 people')).toBeVisible();

    // Open Import / Export drawer
    await page.getByRole('button', { name: 'Import / Export' }).click();
    await expect(page.getByRole('heading', { name: 'Import & export' })).toBeVisible();

    // Anonymize checkbox is checked and locked on for non-admin visitors (D2)
    const anonymizeCheckbox = page.getByLabel('Anonymize person & manager names');
    await expect(anonymizeCheckbox).toBeChecked();
    await expect(anonymizeCheckbox).toBeDisabled();

    // Upload synthetic 8-sheet fixture workbook (zero real PII)
    const workbookBytes = Buffer.from(buildFixtureWorkbook());
    await page.locator('input[type="file"]').setInputFiles({
      name: 'synthetic-team-planning.xlsx',
      mimeType: XLSX_CONTENT_TYPE,
      buffer: workbookBytes,
    });

    // Run dry-run preview
    await page.getByRole('button', { name: 'Run dry-run preview' }).click();
    const preview = page.getByTestId('import-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Anonymized');
    await expect(preview).toContainText('Vacations');
    await expect(preview).toContainText('Deploy Schedule');

    const peopleRow = preview.getByRole('row', { name: /^People / });
    await expect(peopleRow.locator('td').nth(1)).toHaveText('7');
    await expect(peopleRow.locator('td').nth(2)).toHaveText('54');
    const teamsRow = preview.getByRole('row', { name: /^Teams / });
    await expect(teamsRow.locator('td').nth(1)).toHaveText('3 (3 rotating)');
    await expect(teamsRow.locator('td').nth(2)).toHaveText('12');

    // Commit import into private sandbox
    await page.getByRole('button', { name: 'Import into private sandbox' }).click();
    await expect(page.getByTestId('import-success')).toBeVisible();
    await expect(page.getByTestId('sandbox-banner')).toBeVisible();
    await expect(page.getByText('7 of 7 people')).toBeVisible();

    // Verify no original fixture name part leaked (spaces/hyphens split, any case, glued possessives per AGENTS.md)
    const workspaceRes = await page.request.get('/api/workspace');
    expect(workspaceRes.ok()).toBe(true);
    const workspaceText = await workspaceRes.text();
    const nameParts = [...new Set(FIXTURE_NAMES.flatMap((n) => n.split(/[\s-]+/)).filter(Boolean))];
    for (const part of nameParts) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegExp(part)}(?:[:'\u2019]?s|['\u2019])?(?![\\p{L}\\p{N}])`,
        'iu',
      );
      expect(workspaceText, `leaked name part: ${part}`).not.toMatch(pattern);
    }

    // Verify both export endpoints return 200 with non-empty payloads
    const jsonExport = await page.request.get('/api/export.json');
    expect(jsonExport.status()).toBe(200);
    expect((await jsonExport.json()).people).toHaveLength(7);

    const xlsxExport = await page.request.get('/api/export.xlsx');
    expect(xlsxExport.status()).toBe(200);
    expect((await xlsxExport.body()).byteLength).toBeGreaterThan(1000);

    // Clean up sandbox
    const banner = page.getByTestId('sandbox-banner');
    await banner.getByRole('button', { name: 'Reset sandbox' }).click();
    await banner.getByRole('button', { name: 'Confirm reset' }).click();
    await expect(page.getByTestId('sandbox-banner')).toHaveCount(0);

    expect(errors).toEqual([]);
  });

  test('Admin unlock allows toggling anonymizer off in dry-run preview and locks cleanly', async ({
    page,
  }) => {
    const errors = trackRuntimeErrors(page);

    await page.goto('/');
    await expect(page.getByText('Demo workspace')).toBeVisible();

    // Open Admin panel and verify wrong password is rejected
    await page.getByRole('button', { name: 'Admin unlock' }).click();
    await expect(page.getByRole('heading', { name: 'Admin access' })).toBeVisible();
    await page.getByLabel('Admin password').fill('wrong-password');
    await page.getByRole('button', { name: 'Unlock admin' }).click();
    await expect(page.getByRole('alert')).toContainText('401');

    // Unlock with real E2E admin password
    await page.getByLabel('Admin password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Unlock admin' }).click();
    await expect(page.getByText('Admin session active')).toBeVisible();

    // Open Import / Export and verify anonymizer can now be unchecked for preview
    await page.getByRole('button', { name: 'Import / Export' }).click();
    const anonymizeCheckbox = page.getByLabel('Anonymize person & manager names');
    await expect(anonymizeCheckbox).toBeEnabled();
    await anonymizeCheckbox.uncheck();

    const workbookBytes = Buffer.from(buildFixtureWorkbook());
    await page.locator('input[type="file"]').setInputFiles({
      name: 'synthetic-team-planning.xlsx',
      mimeType: XLSX_CONTENT_TYPE,
      buffer: workbookBytes,
    });
    await page.getByRole('button', { name: 'Run dry-run preview' }).click();
    const preview = page.getByTestId('import-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Original names kept');
    await expect(page.getByRole('button', { name: 'Replace canonical workspace' })).toBeVisible();

    // Lock admin again and verify anonymizer snaps back to checked + disabled
    await page.getByRole('button', { name: 'Admin', exact: true }).click();
    await page.getByRole('button', { name: 'Lock admin' }).click();
    await expect(page.getByRole('button', { name: 'Unlock admin' })).toBeVisible();

    await page.getByRole('button', { name: 'Import / Export' }).click();
    await expect(page.getByLabel('Anonymize person & manager names')).toBeChecked();
    await expect(page.getByLabel('Anonymize person & manager names')).toBeDisabled();

    // Only the deliberate wrong-password 401 may appear in console; zero unexpected errors.
    const unexpected = errors.filter((e) => !e.includes('status of 401 (Unauthorized)'));
    expect(unexpected).toEqual([]);
  });
});
