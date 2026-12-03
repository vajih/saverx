# SaveRx.ai: Team Onboarding Summary

**For:** Ali (new to the team). Shared with Vali.
**Written:** December 3, 2026, from a review of the repo as of its last commit (Nov 21, 2026, PR #28).
**Read this first, then:** `CLAUDE.md`, `ROADMAP.md`, `STRATEGY_APRIL_2026.md`, `DEV_WORKFLOW.md`.

---

## 1. SaveRx in one paragraph

SaveRx.ai is a free website that helps patients lower the cost of expensive prescription drugs, especially specialty and brand-name drugs (GLP-1s such as Ozempic, Wegovy and Mounjaro; biologics such as Dupixent and Stelara; Repatha; diabetes devices). Each of about 370 drug pages explains the manufacturer copay or assistance programs, the insurance and cash-price paths, and where to go next. We are **not** a pharmacy, a telehealth provider or a prescriber. We are the trusted research layer between "my doctor wants me on this drug" and "I've started taking it", and we earn when we refer people to partners.

## 2. Who is who

| Role | Person |
|---|---|
| Founder / product owner | Asma Khan |
| Advisor and co-builder (strategy, engineering, repo) | Vajih Khan |
| Operating entity named in the privacy policy and terms | Sterling Ridge Management LP |

Working rule (from `DEV_WORKFLOW.md`): **one repo, one `main`, everyone works on a branch and opens a pull request.** No parallel copies of the codebase.

## 3. How we make money (the plan)

Traffic from search lands on a drug page. We capture an email (or, in newer tests, a phone number) and monetize in these ways:

1. **Affiliate referrals.** One live stream today: GLP-1 telehealth offers through the Katalys/RevOffers network (Embody GLP1 at a $400 CPA, Novi Weight Loss). Hims & Hers, Ro, Calibrate, Noom and Found are listed on the comparison page, but their affiliate applications are not confirmed in the repo.
2. **Display ads (AdSense).** Blocked until the cookie banner shipped; the banner is now live. Application status is not recorded in the repo.
3. **Email sequences** with affiliate and partner CTAs (welcome, day 3 and day 7; a day 14 GLP-1 template exists but `Code.gs` does not queue it yet).
4. **Later:** sponsored sends, lead sale or co-registration, revenue-share with telehealth partners, a paid "SaveRx+" companion, employer or B2B deals.

The April strategy memo's main warning still applies: **one affiliate is a single point of failure.** Getting to three or more active revenue streams is the top business priority.

## 4. What is in the repo

| Area | Where | What it is |
|---|---|---|
| Drug pages | `drugs/<slug>/index.html` (~364) | Static HTML, generated from a shared template and patched in bulk by scripts. Each has an email-capture form, an insurance-tier accordion ("What will I pay?"), outbound tracking, a text-alerts card and the AI chat widget. |
| Conditions, categories, guides | `conditions/` (44), `categories/` (7), `learn/` (5 articles) | SEO and navigation layers above the drug pages. |
| Comparison and GLP-1 pages | `drugs/glp1-online.html`, `get-glp1.html`, `ozempic-vs-wegovy.html`, `mounjaro-vs-ozempic.html`, `comparisons.html` | The highest-intent affiliate pages. |
| Experts page | `experts/`, `backend/experts/` | A contact form for patients and experts, backed by its own Apps Script and its own spreadsheet. |
| Email | `emails/` (15 HTML templates), `docs/EMAIL_SEQUENCES.md` | Segmented by GLP-1, cardiovascular, diabetes and general. |
| Main backend | `scripts/Code.gs` | Google Apps Script. Writes to a Google Sheet, sends email through Resend, queues follow-ups, handles unsubscribes, and takes the enrollment and text-waitlist forms. |
| AI chat | `saverx-chat-proxy/` | Cloudflare Worker that proxies to OpenAI and recommends affiliate options when it detects GLP-1 intent. |
| Savings Watch | `saverx-savings-watch/` | A separate Cloudflare Worker with a D1 database, Twilio SMS and an admin queue. See section 5. |
| Admin | `admin-server.js`, `admin.html`, `dashboard/` | Lead and funnel dashboards (a local Node server, plus a dashboard page). |
| Data | `data/*.json` | Drug list, categories, affiliate providers, featured drugs, Savings Watch switches. |
| Tooling | `scripts/_add-*.mjs`, `scripts/build-*.py`, `scripts/check-*.py`, `test/` | Idempotent injectors that patch many static pages at once, build and check scripts, and `node --test` suites. |
| Docs | `docs/` | Specs, runbooks and plans. **Excluded from the public site** by `_config.yml`. |

**Stack and hard constraints**

- Cloudflare Pages hosts the site, deployed with `wrangler pages deploy . --project-name saverx`. Two Cloudflare Workers sit beside it.
- Drug pages are **static, vanilla HTML/CSS/JS. No framework, no bundler, no build step.** Don't introduce one.
- Use the existing design tokens in `assets/css/tokens.css`. Don't add new colors.
- Keep GTM (`GTM-MVZBBF7R`) on every page.
- Never change the Apps Script deployment URL. It is baked into hundreds of pages, so update it with a new *version* on the existing deployment.
- The Sheet write in `doPost` must always succeed, and form submissions must always show success to the visitor (email failures stay silent).
- Never commit `.env`, lead CSVs (PII) or `node_modules/`.
- To change many pages, write or re-run an idempotent injector in `scripts/`. Don't hand-edit hundreds of files.

## 5. What has been built in the last few months

The repo's own docs are partly out of date (see section 7), so this comes from the commit history.

- **Apr 2026.** Email delivery moved from MailerLite to Resend, with a CAN-SPAM unsubscribe flow. GLP-1 affiliate cards, the GLP-1 comparison page and an affiliate-aware AI chat shipped. Strategy memo written.
- **Jul 2026. Enrollment Copilot demand test.** A `/get-help/` intake and a two-path CTA (official manufacturer link or guided enrollment help) on five pilot pages: Repatha, Dupixent, Stelara, Ozempic as the control, and Wegovy. It also added `official_site_click` tracking site-wide. Goal: learn whether people will pay for hands-on enrollment help before building anything bigger. See `docs/ENROLLMENT_TEST_DEPLOY.md`.
- **Nov 2026.** Experts page and a refreshed shared footer.
- **Nov 2026. Savings Watch.** A free service where a visitor gives a mobile number, verifies it and consents to texts, and SaveRx researches and verifies their savings options and texts a private, expiring results link. The MVP is built (Repatha pilot) but **gated off**. The Worker is not deployed, Turnstile is not configured, and A2P 10DLC approval for Twilio is still needed (`docs/SAVINGS_WATCH_A2P_CAMPAIGN.md`).
- **Nov 2026. Text-alerts waitlist.** The currently live variant of the same idea. It captures a mobile number and a medication into a `TextWaitlist` sheet tab, with A/B headlines, first-touch campaign attribution and consent versioning. **No texts are sent yet**; it measures demand. It sits on the drug pages, the homepage and 67 content pages (`docs/TEXT_WAITLIST.md`).
- **Nov 2026.** A slim bottom cookie banner with equal Accept and Reject buttons, plus GA4 hygiene fixes (reporting only from `saverx.ai`, an owner opt-out, and a lost homepage conversion event).

**The pattern worth noticing:** we run cheap demand tests (a CTA, a form, a waitlist) before building real products. Keep doing that.

## 6. Where the strategy is heading

- **Near term (April memo and roadmap, partly done).** Prove the funnel: get more affiliate partners, finish email CTAs, build the revenue dashboard, show real trust signals (named author, medical reviewer, founder bio) for Google's health-content standards, and read out the Enrollment Copilot and text-waitlist tests.
- **Under discussion, not yet in the repo.** A partnership with a licensed pharmacist and pharmacy. The idea is to move from referral site toward a clinical platform: credibility, billable clinical services and dispensing access that pure-digital competitors lack. It needs legal and regulatory review before any build. Treat any revenue figures you hear for it as projections, not data.
- **Longer term.** Employer and health-plan deals, manufacturer patient-support work and a paid companion.

## 7. Things to know before you touch anything

1. **Some docs are stale.** `CLAUDE.md` and `ROADMAP.md` still read as April 2026 (361 pages, unchecked to-do lists), and `HANDOFF.md` is dated April 7. Trust the git log and the newer docs (`docs/TEXT_WAITLIST.md`, `docs/SAVINGS_WATCH_*`, `docs/ENROLLMENT_TEST_DEPLOY.md`) over the April checklists. Updating `CLAUDE.md` is a good first task.
2. **Secret hygiene (confirm with Vajih).** A Resend API key was once committed to `HANDOFF.md`. It was removed from the current files, but it remains in git history, and **the repo is public**. The docs say the key must be rotated. Confirm that has been done. No key-shaped strings were found in the current tree.
3. **PII.** Lead exports (`data/*.csv`) are gitignored. Keep it that way. Never put emails or phone numbers into GA4 events or beacon URLs.
4. **Health and privacy sensitivity.** Medication plus contact details counts as consumer health data under several state laws. Collect the minimum, keep consent wording identical to what's recorded (changing it means changing the consent version string), and don't give clinical advice on the site.
5. **Partner rule from the strategy memo.** Partners pay for distribution; we control the content. Don't sign exclusivity longer than 90 days or let a partner edit our content.
6. **Check what is actually deployed.** The repo shows what is merged, not what is live. Before assuming a feature is live, check the deployed site and the Cloudflare and Apps Script consoles. In particular, confirm that the hourly follow-up trigger is installed in Apps Script. The Day 14 GLP-1 email template (`emails/glp1-follow-up-3.html`) is in the repo, but `scripts/Code.gs` has no `follow-up-3` queue entry, so it never sends.

## 8. Suggested first week

1. Read `CLAUDE.md`, this file, then `STRATEGY_APRIL_2026.md` sections 0 to 4.
2. Follow `DEV_WORKFLOW.md` to clone, set up your git identity and create a first branch.
3. Run the tests: `node --test test/*.test.mjs`.
4. Open a few drug pages (Repatha, Ozempic) in the browser and trace one email signup through `assets/js/` to `scripts/Code.gs`.
5. Ask Vajih or Asma for read access to the Google Sheet and GA4, and for the current demand-test numbers.
6. Pick a small, safe first change, such as refreshing the stale facts in `CLAUDE.md`.
