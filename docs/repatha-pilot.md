# SaveRx | Repatha pilot • December 19, 2026

## Before launch

Update the bound Apps Script project from scripts/Code.gs and publish a new version of the existing web app deployment, keeping the same URL. Verify the dashboard and the next scheduled email. Anonymous starts cannot be matched reliably to a specific test.

Review the five website files in the diff. Test the homepage guide links and the Repatha guide’s pharmacy section on mobile and desktop. Use a test backend to verify the request is received and a confirmation email arrives. The existing form uses sendBeacon or an opaque fetch, so browser events alone cannot prove delivery. Confirm a person can answer requests within the advertised one business day before promoting the service.

## First sale

Exclude confirmed tests from follow-up and reporting. For the next genuine request, verify consent and check for a prior reply before using the approved contact channel. Keep sensitive details out of email.

> Thanks for requesting help from SaveRx. Would you still like someone to walk you through the application? You can also use the free checklist. If you want guided help, we’ll confirm the service and fee with you before you pay. Please don’t email medical records or insurance numbers.

Confirm the scope, price, cancellation terms and availability first. Use the business’s approved payment method. Record a sale only after independently verifying receipt. The current site accepts requests only. Before enabling Stripe, review the service terms, update all “no payment today” messages, and test both payment links, cancellation, receipts and payment reconciliation in test mode. Never put personal or medication details in the payment URL.

## Two-week traffic experiment

Start after deployment. Ask three independent pharmacies willing to review the resource to share the guide if useful. Use one public education post as a second channel. No paid ads or patient lists. Keep campaign tags generic.

**Pharmacy invitation**

> When someone asks why their savings card didn’t work, what do you wish they knew before calling back? We built a free guide with questions to ask at the counter. Would you review it and tell us one thing to improve? If useful, you’re welcome to share it. SaveRx also offers optional paid application help.

https://saverx.ai/drugs/repatha-copay-card.html?utm_source=pharmacy&utm_medium=referral&utm_campaign=guide01#pharmacy-troubleshooting

**Public post**

> A higher price at pickup? Start with one question. “Was it my insurance or the savings card that didn’t go through?” Ask for the exact message. Our free Repatha guide walks through what to check next. Optional guided enrollment is available for a fee.

https://saverx.ai/drugs/repatha-copay-card.html?utm_source=linkedin&utm_medium=social&utm_campaign=guide01#pharmacy-troubleshooting

## What to measure

Compare the next 14 days with the previous 14. Count new guide sessions by source, help clicks, confirmed requests, fulfilled services and verified receipts. Aim for 50 new guide sessions and one verified sale. These are targets, not predictions. Use GA4 session source for the new links. The guide events use placement guide_troubleshooting in GA4 only and do not feed the separate spreadsheet click counter. Do not combine those denominators.

The two free choices were consolidated into free_self. Compare historical free_self plus free_only with that single option going forward. The new reservation_requested event represents a browser submission with no checkout available. checkout_offered means a link was configured. Neither indicates payment.
