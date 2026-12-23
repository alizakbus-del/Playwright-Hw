// @ts-check
/**
 * LinkedIn Job Search & Easy Apply – Playwright homework
 *
 * Workflow (one test, 12 steps, each wrapped in test.step and screenshotted):
 *   1  Open LinkedIn                     7  Read & verify the job description
 *   2  Log in (saved session / creds /    8  Select ONE suitable job
 *      manual)                            9  Fill the Easy Apply form + resume
 *   3  Navigate to Jobs                  10  Review all application details
 *   4  Search for the job title          11  Submit (manual by default)
 *   5  Apply filters                     12  Verify submission + save confirmation
 *   6  Open job listings
 *
 * Safety rules built in:
 *   - Applies to exactly ONE job, then stops. Retries are disabled in the config.
 *   - When a CAPTCHA, security check or 2FA page appears, the script STOPS and waits
 *     for you to solve it in the browser. It never tries to get around it.
 *   - The final "Submit application" click is left to YOU unless AUTO_SUBMIT=true.
 *   - Questions the script can't answer are left for you to fill in by hand.
 *
 * Locators are role/label based (getByRole, getByText). LinkedIn's 2026 jobs UI
 * uses generated class names, so CSS class selectors would break on every deploy.
 *
 * Run:  npx playwright test linkedin-job-automation.spec.js --headed
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Configuration (from .env – see .env.example)
// ---------------------------------------------------------------------------
try {
  process.loadEnvFile(path.join(__dirname, '.env')); // Node >= 20.12
} catch {
  /* no .env file – fall back to defaults / manual login */
}

const env = (key, fallback = '') => (process.env[key] ?? '').trim() || fallback;
const csv = (key, fallback) => env(key, fallback).split(',').map((s) => s.trim()).filter(Boolean);

const CONFIG = {
  email: env('LINKEDIN_EMAIL'),
  password: env('LINKEDIN_PASSWORD'),
  jobTitle: env('JOB_TITLE', 'QA Automation Engineer'),
  location: env('JOB_LOCATION', 'India'),
  experienceLevels: csv('EXPERIENCE_LEVELS', 'Entry-level'),
  jobTypes: csv('JOB_TYPES', 'Full-time'),
  workplaceTypes: csv('WORKPLACE_TYPES', 'Remote,Hybrid,On-site'),
  requiredKeywords: csv('REQUIRED_KEYWORDS', 'playwright,automation,javascript,testing').map((k) => k.toLowerCase()),
  minKeywordMatches: Number(env('MIN_KEYWORD_MATCHES', '2')),
  phone: env('PHONE_NUMBER'),
  city: env('CITY'),
  yearsOfExperience: env('YEARS_OF_EXPERIENCE', '2'),
  resumePath: path.resolve(__dirname, env('RESUME_PATH', './resume/resume.pdf')),
  autoSubmit: env('AUTO_SUBMIT', 'false').toLowerCase() === 'true',
  maxListingsToInspect: 15,
  humanTimeout: 10 * 60 * 1000, // how long to wait for you to do something by hand
};

/** Every option LinkedIn shows in each filter menu (the script sets ALL of them explicitly). */
const FILTER_OPTIONS = {
  'Experience level': ['Entry-level', 'Senior', 'Manager', 'Director', 'Executive'],
  'Employment type': ['Full-time', 'Part-time', 'Contract', 'Internship', 'Volunteer'],
  'Workplace type': ['On-site', 'Hybrid', 'Remote'],
};

const AUTH_FILE = path.join(__dirname, 'auth', 'linkedin-state.json');
const SHOTS_DIR = path.join(__dirname, 'screenshots');
const CONFIRMATION_FILE = path.join(__dirname, 'application-confirmation.json');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
let shotCounter = 0;
/** Saves a numbered screenshot and attaches it to the HTML report. */
async function snap(page, name, testInfo) {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${String(++shotCounter).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
  console.log(`  📸 ${path.relative(__dirname, file)}`);
}

function banner(msg) {
  const line = '='.repeat(78);
  console.log(`\n${line}\n⏸  MANUAL ACTION NEEDED: ${msg}\n${line}\n`);
}

const CHALLENGE_URL = /\/(checkpoint|challenge|authwall|uas\/login-submit)|captcha/i;

/** True if LinkedIn is showing a CAPTCHA / security check / verification page. */
async function isChallenge(page) {
  if (CHALLENGE_URL.test(page.url())) return true;
  // CSS and text selectors can't share one comma list in Playwright, so combine them with .or()
  const markers = page
    .locator('iframe[src*="captcha" i], iframe[title*="captcha" i], #captcha-internal, input[name="pin"]')
    .or(page.getByText(/security (check|verification)|let'?s do a quick security check|enter the (verification )?code/i))
    .filter({ visible: true }); // the normal login page has a hidden captcha iframe – ignore it
  return (await markers.count().catch(() => 0)) > 0;
}

/**
 * If a CAPTCHA / verification is showing, stop and wait for the human to solve it.
 * The script never interacts with the challenge itself.
 */
async function stopForVerificationIfNeeded(page, testInfo) {
  if (!(await isChallenge(page))) return;
  await snap(page, 'verification-detected', testInfo);
  banner('LinkedIn is asking for a CAPTCHA / verification. Solve it in the browser window. The script will continue once it is gone.');
  await expect
    .poll(async () => !(await isChallenge(page)), { timeout: CONFIG.humanTimeout, intervals: [2000] })
    .toBe(true);
  await page.waitForLoadState('domcontentloaded');
  console.log('  ✅ Verification cleared by user – resuming.');
}

/** page.goto that tolerates LinkedIn's redirects (they abort the original navigation). */
async function safeGoto(page, url) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  } catch (e) {
    if (!/ERR_ABORTED|interrupted by another navigation/i.test(String(e))) throw e;
  }
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(1500);
}

/** Logged in = LinkedIn's session cookie (li_at) exists and we're not on a login/verification page. */
async function isLoggedIn(page) {
  if (/\/(login|checkpoint|authwall|signup|uas\/)/.test(page.url())) return false;
  const cookies = await page.context().cookies('https://www.linkedin.com');
  return cookies.some((c) => c.name === 'li_at' && c.value);
}

// --- Jobs page locators (role based) -----------------------------------------
const L = {
  searchBox: (page) => page.getByRole('textbox', { name: /describe the job you want|search by title/i }).first(),
  locationButton: (page) => page.getByRole('main').getByRole('button', { name: /^Location/ }).first(),
  locationBox: (page) => page.getByRole('textbox', { name: /^Location$/i }).first(),
  easyApplyFilter: (page) => page.getByRole('checkbox', { name: 'Filter by Easy Apply' }),
  // Once a filter is active LinkedIn renames its button after the selection ("Filter by Entry-level")
  filterMenuButton: (page, group) => page.getByRole('toolbar').getByRole('button', {
    name: new RegExp(`^Filter by (${[group, ...FILTER_OPTIONS[group]].map(escapeRe).join('|')})\\b`),
  }).first(),
  // Menu options carry an aria-label attribute; the toolbar button's own checkbox does not
  filterOption: (page, option) => page.locator(`input[type="checkbox"][aria-label="${option}"]`).first(),
  showResults: (page) => page.getByText('Show results', { exact: true }).filter({ visible: true }).first(),
  // Result cards are buttons named "<title> <company> … Dismiss <title> job …"
  jobCards: (page) => page.getByRole('main').getByRole('button', { name: /^(?!Dismiss ).*Dismiss .+ job/ }),
  detailTitleLink: (page) => page.locator('a[href*="/jobs/view/"]').filter({ visible: true }).first(),
  detailCompanyLink: (page) => page.getByRole('link', { name: /^Company, / }).first(),
  easyApplyButton: (page) => page.getByRole('button', { name: /easy apply to this job/i }).first(),
  applyDialog: (page) => page.getByRole('dialog').filter({ visible: true }).last(),
};

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Text of the "About the job" section of the open listing. */
async function readDescription(page) {
  await expect(page.getByRole('heading', { name: 'About the job' }).first()).toBeVisible({ timeout: 15_000 });
  return page.evaluate(() => {
    const h = [...document.querySelectorAll('h2')].find((e) => /about the job/i.test(e.textContent || ''));
    let box = h?.parentElement;
    while (box && box.innerText.length < 200) box = box.parentElement; // climb to the section that holds the text
    return box ? box.innerText : '';
  });
}

/**
 * LinkedIn's filter checkboxes are visually hidden <input>s behind styled labels.
 * Click the visible label if there is one; otherwise trigger the input's own click
 * (the same event a user's click on the label sends).
 */
async function toggleCheckbox(page, box) {
  const id = await box.getAttribute('id');
  const label = id ? page.locator(`label[for="${id}"]`).filter({ visible: true }) : null;
  if (label && (await label.count())) await label.first().click();
  else await box.evaluate((el) => /** @type {HTMLElement} */ (el).click());
}

/** Opens a filter menu (if needed) and waits for its options. */
async function openFilterMenu(page, group) {
  const first = L.filterOption(page, FILTER_OPTIONS[group][0]);
  if (!(await first.count())) await L.filterMenuButton(page, group).click();
  await expect(first).toBeAttached({ timeout: 10_000 });
}

/** Sets one toolbar filter menu so that exactly the `wanted` options are ticked. */
async function setFilterGroup(page, group, wanted) {
  const options = FILTER_OPTIONS[group];
  const unknown = wanted.filter((w) => !options.includes(w));
  if (unknown.length) throw new Error(`Unknown ${group} option(s): ${unknown.join(', ')}. Valid: ${options.join(', ')}`);

  await openFilterMenu(page, group);
  let changed = false;
  for (const option of options) {
    const box = L.filterOption(page, option);
    const want = wanted.includes(option);
    if ((await box.isChecked()) !== want) {
      const text = box.locator('xpath=../../..').getByText(option, { exact: true });
      if (await text.isVisible().catch(() => false)) await text.click();
      else await toggleCheckbox(page, box);
      await page.waitForTimeout(400);
      expect(await box.isChecked(), `${group} → ${option}`).toBe(want);
      changed = true;
    }
  }
  // Ticks are only pending until "Show results" is pressed (Escape would discard them)
  const show = L.showResults(page);
  if (changed && (await show.isVisible().catch(() => false))) {
    await show.click();
    await page.waitForTimeout(2500); // results reload
  } else {
    await closeMenus(page);
  }
}

/** Reads back which options of a filter menu are ticked. */
async function readFilterGroup(page, group) {
  await openFilterMenu(page, group);
  const ticked = [];
  for (const option of FILTER_OPTIONS[group]) {
    if (await L.filterOption(page, option).isChecked()) ticked.push(option);
  }
  return ticked;
}

async function closeMenus(page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
}

/** Fills in the Easy Apply fields the script can answer. Anything else is left for you to fill in. */
async function fillKnownFields(dialog) {
  // Resume upload (only if a file is configured and the step offers an upload input)
  const fileInput = dialog.locator('input[type="file"]').first();
  if ((await fileInput.count()) > 0 && fs.existsSync(CONFIG.resumePath)) {
    const resumeName = path.basename(CONFIG.resumePath);
    if (!(await dialog.getByText(resumeName).count())) {
      await fileInput.setInputFiles(CONFIG.resumePath);
      console.log(`  📄 Uploaded resume: ${resumeName}`);
    }
  }

  // Text inputs matched by their accessible label
  const textRules = [
    { label: /mobile phone|phone number/i, value: CONFIG.phone },
    { label: /^city|location \(city\)/i, value: CONFIG.city },
    { label: /years of (work )?experience|how many years/i, value: CONFIG.yearsOfExperience },
  ];
  const inputs = dialog.locator('input[type="text"], input:not([type]), input[type="tel"], input[type="number"]');
  for (let i = 0; i < (await inputs.count()); i++) {
    const input = inputs.nth(i);
    if (!(await input.isVisible()) || (await input.inputValue()).trim()) continue; // keep pre-filled values
    const labelText = await input.evaluate((el) =>
      (/** @type {HTMLInputElement} */ (el).labels?.[0]?.innerText || el.getAttribute('aria-label') || '').trim());
    const rule = textRules.find((r) => r.value && r.label.test(labelText));
    if (rule) {
      await input.fill(rule.value);
      if (/city|location/i.test(labelText)) {
        const option = dialog.page().getByRole('option').first(); // autocomplete suggestion
        if (await option.isVisible({ timeout: 2000 }).catch(() => false)) await option.click();
      }
      console.log(`  ✏️  Filled "${labelText}"`);
    }
  }
}

async function dialogHasErrors(dialog) {
  // LinkedIn's class names change, so also match the visible error wording
  const errs = dialog
    .locator('.artdeco-inline-feedback--error, [data-test-form-element-error-messages], [aria-invalid="true"]')
    .or(dialog.getByText(/^(please (enter|make|select)|this field is required|enter a (valid|whole|decimal))/i))
    .filter({ visible: true });
  return (await errs.count()) > 0;
}

// ---------------------------------------------------------------------------
// The test
// ---------------------------------------------------------------------------
test.describe.configure({ mode: 'serial', retries: 0 });

test('LinkedIn: search, verify and apply to ONE job', async ({ browser }, testInfo) => {
  if (fs.existsSync(CONFIRMATION_FILE)) {
    const prev = JSON.parse(fs.readFileSync(CONFIRMATION_FILE, 'utf8'));
    test.skip(prev.status === 'submitted', `Already applied to "${prev.jobTitle}" – the rule is ONE job. Delete application-confirmation.json to reset.`);
  }

  const context = await browser.newContext({
    storageState: fs.existsSync(AUTH_FILE) ? AUTH_FILE : undefined,
  });
  const page = await context.newPage();

  /** @type {{title:string, company:string, url:string, matched:string[]}} */
  let selectedJob;

  // 1 ─────────────────────────────────────────────────────────────────────────
  await test.step('1. Open LinkedIn', async () => {
    await safeGoto(page, 'https://www.linkedin.com/');
    await expect(page).toHaveTitle(/LinkedIn/i);
    await snap(page, 'linkedin-home', testInfo);
  });

  // 2 ─────────────────────────────────────────────────────────────────────────
  await test.step('2. Log in', async () => {
    // /login redirects to the feed when a saved session is still valid
    await safeGoto(page, 'https://www.linkedin.com/login');
    await stopForVerificationIfNeeded(page, testInfo);

    if (await isLoggedIn(page)) {
      console.log('  🔑 Reused saved session.');
    } else {
      if (CONFIG.email && CONFIG.password) {
        await page.getByRole('textbox', { name: /email or phone/i }).fill(CONFIG.email);
        await page.getByRole('textbox', { name: /password/i }).fill(CONFIG.password);
        await snap(page, 'login-form-filled', testInfo);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      } else {
        banner('No credentials in .env – please log in manually in the browser window.');
      }
      // Wait for the session cookie; solve any verification step along the way
      await expect
        .poll(async () => {
          await stopForVerificationIfNeeded(page, testInfo);
          return isLoggedIn(page);
        }, { timeout: CONFIG.humanTimeout, intervals: [2000] })
        .toBe(true);

      fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
      await context.storageState({ path: AUTH_FILE });
      console.log('  🔑 Logged in – session saved for next runs.');
    }
    await page.waitForTimeout(2000);
    await snap(page, 'logged-in-feed', testInfo);
  });

  // 3 ─────────────────────────────────────────────────────────────────────────
  await test.step('3. Navigate to the Jobs section', async () => {
    const jobsLink = page.getByRole('banner').getByRole('link', { name: /^Jobs/ });
    if (await jobsLink.isVisible().catch(() => false)) {
      await jobsLink.click();
    } else {
      await safeGoto(page, 'https://www.linkedin.com/jobs/');
    }
    await expect(page).toHaveURL(/\/jobs\//);
    await stopForVerificationIfNeeded(page, testInfo);
    await snap(page, 'jobs-section', testInfo);
  });

  // 4 ─────────────────────────────────────────────────────────────────────────
  await test.step(`4. Search for "${CONFIG.jobTitle}"`, async () => {
    const box = L.searchBox(page);
    await expect(box).toBeVisible({ timeout: 20_000 });
    await box.click();
    await box.fill(CONFIG.jobTitle);
    await box.press('Enter');
    await page.waitForURL(/\/jobs\/search/, { timeout: 30_000 });
    await stopForVerificationIfNeeded(page, testInfo);
    await expect(L.jobCards(page).first()).toBeVisible({ timeout: 30_000 });
    await snap(page, 'search-results', testInfo);
  });

  // 5 ─────────────────────────────────────────────────────────────────────────
  await test.step('5. Apply filters (location, experience level, job type, workplace, Easy Apply)', async () => {
    // Location
    const locBtn = L.locationButton(page);
    if (!(await locBtn.innerText()).toLowerCase().includes(CONFIG.location.toLowerCase())) {
      await locBtn.click();
      const locBox = L.locationBox(page);
      await expect(locBox).toBeVisible();
      await locBox.fill(CONFIG.location);
      const suggestion = page.getByRole('option').first();
      if (await suggestion.isVisible({ timeout: 3000 }).catch(() => false)) await suggestion.click();
      else await locBox.press('Enter');
      await page.waitForTimeout(2500);
    }

    // Menu filters. LinkedIn's AI search may tick options by itself, so every option is set.
    await setFilterGroup(page, 'Experience level', CONFIG.experienceLevels);
    await closeMenus(page);
    await setFilterGroup(page, 'Employment type', CONFIG.jobTypes);
    await closeMenus(page);
    await setFilterGroup(page, 'Workplace type', CONFIG.workplaceTypes);
    await closeMenus(page);

    // Easy Apply only – external company sites are out of scope.
    // Set last: the toolbar is rebuilt each time a menu filter is applied.
    const easy = L.easyApplyFilter(page);
    if (!(await easy.isChecked())) {
      await toggleCheckbox(page, easy);
      await page.waitForTimeout(2500);
    }
    await stopForVerificationIfNeeded(page, testInfo);

    // Verify every filter is really active
    await expect(L.locationButton(page)).toContainText(new RegExp(CONFIG.location, 'i'));
    await expect(L.easyApplyFilter(page)).toBeChecked();
    for (const [group, wanted] of [
      ['Experience level', CONFIG.experienceLevels],
      ['Employment type', CONFIG.jobTypes],
      ['Workplace type', CONFIG.workplaceTypes],
    ]) {
      const ticked = await readFilterGroup(page, /** @type {string} */ (group));
      if (group === 'Experience level') await snap(page, 'filter-experience-level', testInfo);
      await closeMenus(page);
      expect(ticked.sort(), `${group} filter`).toEqual([...wanted].sort());
    }
    console.log(`  🔎 Filters: location=${CONFIG.location}, experience=${CONFIG.experienceLevels}, type=${CONFIG.jobTypes}, workplace=${CONFIG.workplaceTypes}, Easy Apply`);

    await expect(L.jobCards(page).first()).toBeVisible({ timeout: 30_000 });
    await snap(page, 'filtered-results', testInfo);
  });

  // 6–8 ───────────────────────────────────────────────────────────────────────
  await test.step('6–8. Open listings, read & verify descriptions, select ONE suitable job', async () => {
    const cards = L.jobCards(page);
    const total = Math.min(await cards.count(), CONFIG.maxListingsToInspect);
    console.log(`  Inspecting up to ${total} listings…`);

    for (let i = 0; i < total; i++) {
      const card = cards.nth(i);
      await card.scrollIntoViewIfNeeded();
      // The card's ✕ button is labelled "Dismiss <title> job" – the most reliable source of the title
      const dismissLabel = (await card.getByRole('button', { name: /^Dismiss .+ job$/ }).first().getAttribute('aria-label').catch(() => '')) || '';
      let title = (dismissLabel.match(/^Dismiss (.+) job$/) || [])[1] || '';
      if (/\bApplied\b/.test(await card.innerText())) continue; // skip jobs already applied to

      // 6. Open the listing (click the left part of the card, away from the Dismiss ✕)
      await card.click({ position: { x: 60, y: 20 } });
      await stopForVerificationIfNeeded(page, testInfo);
      if (title) await expect(L.detailTitleLink(page)).toContainText(title.slice(0, 20), { timeout: 15_000 }).catch(() => {});
      title = title || ((await L.detailTitleLink(page).innerText().catch(() => '')) || '').trim();

      // 7. Read & verify the description
      const description = (await readDescription(page).catch(() => '')).toLowerCase();
      if (!description) continue;
      const company = ((await L.detailCompanyLink(page).getAttribute('aria-label').catch(() => '')) || '')
        .replace(/^Company,\s*/, '').replace(/\.$/, '');
      const titleWords = CONFIG.jobTitle.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
      const titleRelevant = titleWords.some((w) => title.toLowerCase().includes(w));
      const matched = CONFIG.requiredKeywords.filter((k) => description.includes(k));
      const hasEasyApply = await L.easyApplyButton(page).isVisible().catch(() => false);

      console.log(`  [${i + 1}] ${title} @ ${company} – keywords ${matched.length}/${CONFIG.requiredKeywords.length} (${matched.join(', ')}), easyApply=${hasEasyApply}`);

      if (titleRelevant && matched.length >= CONFIG.minKeywordMatches && hasEasyApply) {
        // 8. Select this ONE job
        const href = (await L.detailTitleLink(page).getAttribute('href')) || page.url();
        const jobId = (href.match(/\/jobs\/view\/(\d+)/) || [])[1];
        selectedJob = { title, company, url: jobId ? `https://www.linkedin.com/jobs/view/${jobId}/` : page.url(), matched };
        await page.getByRole('heading', { name: 'About the job' }).first().scrollIntoViewIfNeeded();
        await snap(page, 'selected-job-description', testInfo);
        await L.easyApplyButton(page).scrollIntoViewIfNeeded();
        await snap(page, 'selected-job-header', testInfo);
        break;
      }
    }

    expect(selectedJob, 'No suitable Easy Apply job found – widen JOB_TITLE / filters / REQUIRED_KEYWORDS').toBeTruthy();
    console.log(`  ✅ Selected: "${selectedJob.title}" at ${selectedJob.company} (${selectedJob.url})`);
  });

  // 9 ─────────────────────────────────────────────────────────────────────────
  await test.step('9. Complete the Easy Apply form with my information and resume', async () => {
    if (!fs.existsSync(CONFIG.resumePath)) {
      console.warn(`  ⚠️  Resume not found at ${CONFIG.resumePath} – LinkedIn will use your saved resume, or you can upload one by hand.`);
    }
    await L.easyApplyButton(page).click();
    await stopForVerificationIfNeeded(page, testInfo);

    const dialog = L.applyDialog(page);
    await expect(dialog).toBeVisible({ timeout: 20_000 });

    const submitBtn = dialog.getByRole('button', { name: /submit application/i });
    const reviewBtn = dialog.getByRole('button', { name: /review( your application)?/i });
    const nextBtn = dialog.getByRole('button', { name: /continue to next step|^next$/i });

    for (let stepNo = 1; stepNo <= 12; stepNo++) {
      if (await submitBtn.isVisible().catch(() => false)) break; // reached Review page

      await fillKnownFields(dialog);
      await snap(page, `easy-apply-step-${stepNo}`, testInfo);

      const advance = (await reviewBtn.isVisible().catch(() => false)) ? reviewBtn : nextBtn;
      if (await advance.isVisible().catch(() => false)) {
        await advance.click();
        await page.waitForTimeout(1500);
      } else {
        banner('Could not find the Next/Review button. Please move the form forward by hand.');
        await page.waitForTimeout(5000);
      }

      // Questions the script can't answer (e.g. screening questions): ask the human
      if (await dialogHasErrors(dialog)) {
        await snap(page, `easy-apply-step-${stepNo}-needs-input`, testInfo);
        banner('Some questions need your answer. Fill in the highlighted fields in the browser. The script continues by itself once no errors are left.');
        await expect
          .poll(async () => (await submitBtn.isVisible().catch(() => false)) || !(await dialogHasErrors(dialog)),
            { timeout: CONFIG.humanTimeout, intervals: [1500] })
          .toBe(true);
        await page.waitForTimeout(2000); // give the human a moment before the script clicks Next again
      }
      await stopForVerificationIfNeeded(page, testInfo);
    }

    await expect(submitBtn, 'Did not reach the Review page').toBeVisible({ timeout: CONFIG.humanTimeout });
  });

  // 10 ────────────────────────────────────────────────────────────────────────
  await test.step('10. Review all application details', async () => {
    const dialog = L.applyDialog(page);
    const reviewText = (await dialog.innerText()).replace(/\n{2,}/g, '\n');
    await testInfo.attach('review-page-text', { body: reviewText, contentType: 'text/plain' });

    // Sanity checks on what will be sent
    if (CONFIG.phone) expect(reviewText.replace(/\D/g, '')).toContain(CONFIG.phone.replace(/\D/g, ''));
    expect(reviewText.toLowerCase()).toMatch(/resume|cv|\.pdf|\.docx/);

    // Scroll through the review panel, taking screenshots as we go
    for (let s = 0; s < 5; s++) {
      await snap(page, `review-${s + 1}`, testInfo);
      const atEnd = await dialog.evaluate((root) => {
        const el = [root, ...root.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 10 && getComputedStyle(e).overflowY !== 'visible');
        if (!el) return true;
        el.scrollBy(0, el.clientHeight * 0.9);
        return el.scrollTop + el.clientHeight >= el.scrollHeight - 5;
      }).catch(() => true);
      if (atEnd) break;
    }
    await snap(page, 'review-final', testInfo);
    console.log('  📝 Review page captured. Check the screenshots / browser before submitting.');
  });

  // 11 ────────────────────────────────────────────────────────────────────────
  await test.step(`11. Submit the application (${CONFIG.autoSubmit ? 'automated' : 'MANUAL'})`, async () => {
    const submitBtn = L.applyDialog(page).getByRole('button', { name: /submit application/i });

    if (CONFIG.autoSubmit) {
      await submitBtn.click();
    } else {
      banner(`Please check the application to "${selectedJob.title}" at ${selectedJob.company} and click "Submit application" yourself. To cancel, close the dialog and stop the test.`);
      await expect(page.getByRole('button', { name: /submit application/i })).toHaveCount(0, { timeout: CONFIG.humanTimeout });
    }
    await stopForVerificationIfNeeded(page, testInfo);
  });

  // 12 ────────────────────────────────────────────────────────────────────────
  await test.step('12. Verify successful submission', async () => {
    const confirmation = page.getByText(/your application was sent|application sent|application submitted/i).first();
    await expect(confirmation).toBeVisible({ timeout: 30_000 });
    await snap(page, 'application-confirmation', testInfo);

    // Close the post-apply dialog and confirm the job now shows "Applied"
    const done = page.getByRole('button', { name: /^done$|^dismiss$/i }).first();
    if (await done.isVisible().catch(() => false)) await done.click();
    await safeGoto(page, selectedJob.url);
    await expect(page.getByText(/^Applied\b/).first()).toBeVisible({ timeout: 20_000 });
    await snap(page, 'job-marked-applied', testInfo);

    const record = {
      status: 'submitted',
      jobTitle: selectedJob.title,
      company: selectedJob.company,
      jobUrl: selectedJob.url,
      matchedKeywords: selectedJob.matched,
      submittedBy: CONFIG.autoSubmit ? 'automation' : 'manual (human clicked Submit)',
      submittedAt: new Date().toISOString(),
    };
    fs.writeFileSync(CONFIRMATION_FILE, JSON.stringify(record, null, 2));
    await testInfo.attach('application-confirmation.json', { path: CONFIRMATION_FILE, contentType: 'application/json' });
    console.log(`\n🎉 Application confirmed and saved to ${path.basename(CONFIRMATION_FILE)}`);
  });

  await context.close();
});
