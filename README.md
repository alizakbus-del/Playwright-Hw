# LinkedIn Job Search & Apply Automation (Playwright + JavaScript)

## Deliverables

| Deliverable | Where |
|---|---|
| Test script | `linkedin-job-automation.spec.js` |
| Screenshots of execution | `screenshots/` (numbered in order), also in the HTML report (`npx playwright show-report`) |
| Application confirmation | `screenshots/NN-application-confirmation.png`, `screenshots/NN-job-marked-applied.png` and `application-confirmation.json` |
| Workflow explanation | this file |

## Setup & run

```bash
npm install
npx playwright install chromium
cp .env.example .env          # then fill in your data (see below)
mkdir resume                  # put your CV at resume/resume.pdf
npm run apply                 # = npx playwright test linkedin-job-automation.spec.js --headed
```

`.env` holds your job title, location, filters, phone number, city and resume path. You can leave
`LINKEDIN_EMAIL` and `LINKEDIN_PASSWORD` empty and log in by hand in the opened browser. After the
first login the session is saved to `auth/linkedin-state.json`, so later runs skip the login.
`.env`, `auth/` and `resume/` are all git-ignored.

## Workflow (short explanation)

The script is one Playwright test split into 12 `test.step`s. Each step takes a screenshot.

1. **Open LinkedIn.** Goes to linkedin.com and checks the page title.
2. **Log in.** Reuses a saved session if there is one. Otherwise it fills in the credentials from
   `.env`, or waits for you to log in by hand. On success it saves the session.
3. **Navigate to Jobs.** Clicks *Jobs* in the top navigation bar.
4. **Search.** Types the job title into LinkedIn's search box ("Describe the job you want") and
   presses Enter.
5. **Apply filters.** Through the filter toolbar it sets the **location**, the **Easy Apply** filter,
   and the **Experience level**, **Employment type** and **Workplace type** menus. LinkedIn's AI search
   sometimes ticks options by itself, so the script sets every option in each menu explicitly. It
   then reopens each menu to check the selection and screenshots the result.
6. **Open listings.** Clicks the result cards one by one (up to 15) and skips jobs already applied to.
7. **Read & verify the description.** Reads the title, company and full description. It checks that
   the title matches the search and that at least `MIN_KEYWORD_MATCHES` of `REQUIRED_KEYWORDS`
   (e.g. *playwright, automation, javascript*) appear in the text. The job must also offer Easy Apply.
8. **Select ONE job.** Takes the first listing that passes every check and stops looking.
9. **Complete the application.** Opens Easy Apply, uploads the resume, and fills in phone, city and
   years of experience. It moves through the steps with *Next*. If LinkedIn shows a required
   question the script can't answer, it **pauses** so you can answer it by hand.
10. **Review.** On the Review page it checks that the phone number and resume are present, saves
    the review text to the report and screenshots the whole panel.
11. **Submit.** By default (`AUTO_SUBMIT=false`) the script **waits for you** to check the details
    and click *Submit application* yourself. Set `AUTO_SUBMIT=true` only if your course counts
    automated submission as approved automation.
12. **Verify.** Waits for LinkedIn's "Your application was sent" message and screenshots it.
    It then reopens the job, checks that it shows **Applied**, and writes
    `application-confirmation.json`.

## Safety rules (how the assignment rules are enforced)

- **Only ONE job.** The search loop stops at the first suitable job, retries are disabled, and the
  test **skips itself** if `application-confirmation.json` already records a submission.
- **CAPTCHA / verification.** Before and after every navigation, `stopForVerificationIfNeeded()` looks
  for checkpoint/challenge URLs, CAPTCHA iframes, "security check" text and 2FA PIN fields. When it
  finds one, it takes a screenshot, prints a *MANUAL ACTION NEEDED* banner and waits (up to 10 min)
  for **you** to solve it. The script never interacts with the challenge.
- **No bypassing protections.** The script uses a normal, visible browser with no stealth plugins,
  no CAPTCHA solvers and no faked fingerprints, and it moves at human speed (`slowMo`).
- **You stay in control.** Final submission is manual by default, and questions the script can't
  answer are left for you to fill in.

## Notes

- LinkedIn changes its markup often and uses generated class names, so the script finds elements by
  role and label (the `L` object). If a step fails, check the trace/video in `test-results/` and
  update the locator there.
- LinkedIn's User Agreement restricts automated activity on the site. Run this only on your own
  account, for this single homework application, and keep the human-in-the-loop defaults.
