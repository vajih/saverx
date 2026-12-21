/**
 * SaveRx.ai - Google Apps Script Backend (Code.gs)
 *
 * Handles form POST from drug pages:
 *   1. Logs to Google Sheet (audit log)
 *   2. Sends welcome email via Resend.com immediately
 *   3. Queues follow-up emails (day 3, day 7) in EmailQueue sheet
 *
 * Time-triggered: processEmailQueue() runs hourly to send due follow-ups.
 *
 * GET ?mode=featured              — full drug list incl. drug_class / indication / description
 * GET ?mode=drug&slug=x           — single drug by slug
 * GET ?action=unsubscribe&email=x — unsubscribe handler
 *
 * Setup - Script Properties (Project Settings > Script Properties):
 *   RESEND_API_KEY = re_...
 *
 * After deploying, create a time trigger:
 *   Triggers > Add Trigger > processEmailQueue > Time-driven > Hour timer > Every hour
 */

// --- Config ---

var SHEET_ID = "19AJUSoi_q-IYMWahKJ9EsIW8vRRW1fZQOiL3X7J_hAE";
var SHEET_NAME = "CopayEnrollments";
var QUEUE_SHEET = "EmailQueue";
var HONEYPOT = "website";
var FROM_EMAIL = "SaveRx.ai <hello@newsletter.saverx.ai>";
var EMAIL_BASE_URL = "https://saverx.ai/emails/";
var SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbxFzCPGBdOz215LTi97zqgyCAzd2fACiVcBh4Ic6emYhfoL9JcH0Ns09cvbpWZ-qJs6sA/exec";
var UNSUB_SHEET = "Unsubscribes";
var ENROLL_SHEET = "EnrollmentInterest"; // Enrollment Copilot demand test (form_type=enroll_intake)
var EVENTLOG_SHEET = "EventLog";         // PII-free funnel beacons from pilot pages + /get-help/
var GA4_PROPERTY_ID = "521819447";       // GA4 Admin > Property settings > Property ID (verify with testGa4Connection)
var TEST_START = "2026-07-18";           // Enrollment demand-test launch date (GA4 report window start)
var PILOT_SLUGS = ["repatha", "dupixent", "stelara", "ozempic", "wegovy"]; // keep in sync with scripts/_add-enroll-cta.mjs
var TRACKED_EVENTS = ["assist_cta_view", "assist_cta_click", "official_site_click", "enroll_view", "intake_start", "checkout_started",
  // SMS-updates demand test (drug pages): anonymous click + email-capture counts. Views are GA4-only (one row per pageview would flood the sheet).
  "sms_interest_click", "sms_interest_email"];
var SMS_INTEREST_START = "2026-11-16";          // GA4 window start for sms_interest_view (card launch)
var SMS_INTEREST_SOURCE = "SMS interest";       // lead 'source' prefix set by assets/js/sms-interest.js: "SMS interest (coupons|updates)"

// --- Drug category mapping ---

var DRUG_CATEGORY_MAP = {
  glp1: [
    "ozempic", "wegovy", "mounjaro", "zepbound", "trulicity",
    "victoza", "saxenda", "rybelsus", "semaglutide", "tirzepatide", "liraglutide",
  ],
  cardiovascular: [
    "repatha", "eliquis", "entresto", "jardiance", "brilinta",
    "xarelto", "farxiga", "corlanor", "camzyos", "baqsimi", "kevzara",
  ],
  diabetes: [
    "freestylelibre", "freestyle libre", "dexcom", "toujeo", "tresiba",
    "basaglar", "lantus", "levemir", "januvia", "invokana",
    "metformin", "glyxambi", "janumet", "xultophy",
  ],
};

// --- Email file + subject mapping ---

var EMAIL_FILES = {
  "glp1-welcome": "glp1-welcome.html",
  "glp1-follow-up-1": "glp1-follow-up-1.html",
  "glp1-follow-up-2": "glp1-follow-up-2.html",
  "cardiovascular-welcome": "cardiovascular-welcome.html",
  "cardiovascular-follow-up-1": "cardiovascular-follow-up-1.html",
  "cardiovascular-follow-up-2": "cardiovascular-follow-up-2.html",
  "diabetes-welcome": "diabetes-cgm-welcome.html",
  "diabetes-follow-up-1": "diabetes-cgm-follow-up-1.html",
  "diabetes-follow-up-2": "diabetes-cgm-follow-up-2.html",
  "general-welcome": "welcome.html",
  "general-follow-up-1": "follow-up-1.html",
  "general-follow-up-2": "follow-up-2.html",
};

var EMAIL_SUBJECTS = {
  welcome: "Your {drug} savings are waiting - SaveRx.ai",
  "follow-up-1": "Have you enrolled in your {drug} savings yet?",
  "follow-up-2": "Last reminder: your {drug} savings program",
};

// --- Helpers ---

function getDrugCategory(drug) {
  if (!drug || drug === "N/A" || drug.trim() === "") return "general";
  var lower = drug.toLowerCase().replace(/[^a-z0-9 ]+/g, "").trim();
  var cats = Object.keys(DRUG_CATEGORY_MAP);
  for (var i = 0; i < cats.length; i++) {
    var list = DRUG_CATEGORY_MAP[cats[i]];
    for (var j = 0; j < list.length; j++) {
      if (lower.indexOf(list[j]) !== -1) return cats[i];
    }
  }
  return "general";
}

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function applyMergeTags(html, drug, toEmail) {
  var slug = slugify(drug);
  html = html.replace(/\{\$subscriber\.fields\.drug\|slugify\}/g, slug);
  html = html.replace(/\{\$subscriber\.fields\.drug\}/g, drug);
  var unsubUrl = SCRIPT_URL + "?action=unsubscribe&email=" + encodeURIComponent(toEmail);
  html = html.replace(/\{\$unsubscribe\}/g, unsubUrl);
  return html;
}

function isUnsubscribed(email, suppressOnError) {
  try {
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var sheet = ss.getSheetByName(UNSUB_SHEET);
    if (!sheet) return false;
    var data = sheet.getDataRange().getValues();
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0]).trim().toLowerCase() === email) return true;
    }
    return false;
  } catch (e) {
    return !!suppressOnError;
  }
}

// --- Resend ---

function sendResendEmail(toEmail, drug, category, type) {
  try {
    var apiKey = PropertiesService.getScriptProperties().getProperty("RESEND_API_KEY");
    if (!apiKey) { Logger.log("Resend: No RESEND_API_KEY in Script Properties"); return false; }

    var fileKey = category + "-" + type;
    var filename = EMAIL_FILES[fileKey];
    if (!filename) { Logger.log("Resend: Unknown email key: " + fileKey); return false; }

    var templateUrl = EMAIL_BASE_URL + filename;
    var tmplRes = UrlFetchApp.fetch(templateUrl, { muteHttpExceptions: true });
    if (tmplRes.getResponseCode() !== 200) {
      Logger.log("Resend: Template fetch failed " + templateUrl + " (" + tmplRes.getResponseCode() + ")");
      return false;
    }

    var html = applyMergeTags(tmplRes.getContentText(), drug, toEmail);
    var subject = EMAIL_SUBJECTS[type].replace(/\{drug\}/g, drug);

    var res = UrlFetchApp.fetch("https://api.resend.com/emails", {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Bearer " + apiKey },
      payload: JSON.stringify({ from: FROM_EMAIL, to: [toEmail], subject: subject, html: html }),
      muteHttpExceptions: true,
    });

    var code = res.getResponseCode();
    if (code === 200 || code === 201) {
      Logger.log("Resend: OK " + type + " -> " + toEmail + " [" + drug + "]");
      return true;
    } else {
      Logger.log("Resend: Error " + code + " for " + toEmail + " -- " + res.getContentText());
      return false;
    }
  } catch (e) {
    Logger.log("Resend: Exception -- " + e.toString());
    return false;
  }
}

// --- Follow-up queue ---

function queueFollowUps(email, drug, category) {
  try {
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var sheet = ss.getSheetByName(QUEUE_SHEET);
    if (!sheet) {
      sheet = ss.insertSheet(QUEUE_SHEET);
      sheet.appendRow(["email", "drug", "category", "type", "send_at", "sent_at", "status"]);
      sheet.setFrozenRows(1);
    }
    var now = new Date();
    var d3 = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
    var d7 = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    sheet.appendRow([email, drug, category, "follow-up-1", d3.toISOString(), "", "pending"]);
    sheet.appendRow([email, drug, category, "follow-up-2", d7.toISOString(), "", "pending"]);
  } catch (e) {
    Logger.log("queueFollowUps error: " + e.toString());
  }
}

/**
 * Runs on an hourly time trigger.
 * Sends follow-up emails that are due and marks them sent/failed.
 */
function processEmailQueue() {
  try {
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var sheet = ss.getSheetByName(QUEUE_SHEET);
    if (!sheet) return;

    var now = new Date();
    var data = sheet.getDataRange().getValues();

    for (var i = 1; i < data.length; i++) {
      var row = data[i];
      var email = row[0];
      var drug = row[1];
      var category = row[2];
      var type = row[3];
      var sendAt = new Date(row[4]);
      var status = row[6];

      if (status !== "pending") continue;
      if (sendAt > now) continue;
      if (isUnsubscribed(email)) { sheet.getRange(i + 1, 7).setValue("unsubscribed"); continue; }

      var sent = sendResendEmail(email, drug, category, type);
      sheet.getRange(i + 1, 6).setValue(new Date().toISOString());
      sheet.getRange(i + 1, 7).setValue(sent ? "sent" : "failed");
    }
  } catch (e) {
    Logger.log("processEmailQueue error: " + e.toString());
  }
}

// --- One-time setup ---

/**
 * Run ONCE from the Apps Script editor to install the hourly trigger.
 * Safe to re-run — skips if trigger already exists.
 */
function createHourlyTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "processEmailQueue") {
      Logger.log("Trigger already exists — skipping.");
      return;
    }
  }
  ScriptApp.newTrigger("processEmailQueue").timeBased().everyHours(1).create();
  Logger.log("Hourly trigger created for processEmailQueue.");
}

// --- Core handlers ---

function doGet(e) {
  // -- Funnel event beacon (PII-free; called via <img> ping from pilot pages / get-help)
  if (e && e.parameter && e.parameter.mode === "track") {
    try {
      var ev = String(e.parameter.ev || "").trim();
      if (TRACKED_EVENTS.indexOf(ev) !== -1) {
        var ss0 = SpreadsheetApp.openById(SHEET_ID);
        var log = ss0.getSheetByName(EVENTLOG_SHEET);
        if (!log) {
          log = ss0.insertSheet(EVENTLOG_SHEET);
          log.appendRow(["timestamp", "event", "slug", "extra"]);
          log.setFrozenRows(1);
        }
        log.appendRow([
          new Date().toISOString(),
          ev,
          String(e.parameter.slug || "").trim().toLowerCase().slice(0, 60),
          String(e.parameter.x || "").trim().slice(0, 60),
        ]);
      }
    } catch (err) { Logger.log("track error: " + err.toString()); }
    return ContentService.createTextOutput("1");
  }

  // -- Aggregated demand-test metrics (JSON; aggregates only, never PII)
  if (e && e.parameter && e.parameter.mode === "metrics") {
    try {
      return ContentService.createTextOutput(JSON.stringify(computeEnrollMetrics()))
        .setMimeType(ContentService.MimeType.JSON);
    } catch (err) {
      return ContentService.createTextOutput(JSON.stringify({ error: err.toString() }))
        .setMimeType(ContentService.MimeType.JSON);
    }
  }

  // -- Individual drug lookup
  if (e && e.parameter && e.parameter.mode === "drug") {
    try {
      var slug = String(e.parameter.slug || "").trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/, "");
      var ss = SpreadsheetApp.openById(SHEET_ID);
      var sheet = ss.getSheetByName("Featured");
      var item = null;
      if (sheet && slug) {
        var rows = sheet.getDataRange().getValues();
        var headers = rows[0].map(function(h) { return String(h).trim().toLowerCase(); });
        for (var i = 1; i < rows.length; i++) {
          var row = rows[i];
          var rec = {};
          headers.forEach(function(h, idx) { rec[h] = row[idx]; });
          var nameSlug = String(rec["name"] || "").toLowerCase()
            .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/, "");
          if (nameSlug === slug) {
            item = {
              brand:           String(rec["name"]          || "").trim(),
              generic:         String(rec["generic"]        || "").trim(),
              manufacturer:    String(rec["manufacturer"]   || "").trim(),
              cash_price:      rec["cash_price"] !== "" ? Number(rec["cash_price"]) : null,
              copay_price:     rec["as_low_as"]  !== "" ? Number(rec["as_low_as"])  : null,
              manufacturerUrl: String(rec["url"]            || "").trim(),
              drug_class:      String(rec["drug_class"]     || "").trim(),
              indication:      String(rec["indication"]     || "").trim(),
              description:     String(rec["description"]    || "").trim(),
            };
            break;
          }
        }
      }
      return ContentService.createTextOutput(JSON.stringify({ item: item }))
        .setMimeType(ContentService.MimeType.JSON);
    } catch (err) {
      return ContentService.createTextOutput(JSON.stringify({ item: null, error: err.toString() }))
        .setMimeType(ContentService.MimeType.JSON);
    }
  }

  // -- Featured drugs feed
  if (e && e.parameter && e.parameter.mode === "featured") {
    try {
      var ss = SpreadsheetApp.openById(SHEET_ID);
      var sheet = ss.getSheetByName("Featured");
      if (!sheet) throw new Error("Featured sheet not found");
      var rows = sheet.getDataRange().getValues();
      var headers = rows[0].map(function(h) { return String(h).trim().toLowerCase(); });
      var items = [];
      for (var i = 1; i < rows.length; i++) {
        var row = rows[i];
        var rec = {};
        headers.forEach(function(h, idx) { rec[h] = row[idx]; });
        var activeVal = String(rec["active"]).trim().toUpperCase();
        if (activeVal === "FALSE" || activeVal === "0") continue;
        items.push({
          name:         String(rec["name"]         || "").trim(),
          generic:      String(rec["generic"]       || "").trim(),
          manufacturer: String(rec["manufacturer"]  || "").trim(),
          cash_price:   rec["cash_price"] !== "" ? Number(rec["cash_price"]) : null,
          as_low_as:    rec["as_low_as"]  !== "" ? Number(rec["as_low_as"])  : null,
          url:          String(rec["url"]           || "").trim(),
          priority:     rec["priority"]   !== "" ? Number(rec["priority"])   : 999,
          active:       true,
          drug_class:   String(rec["drug_class"]    || "").trim(),
          indication:   String(rec["indication"]    || "").trim(),
          description:  String(rec["description"]   || "").trim(),
        });
      }
      items.sort(function(a, b) { return a.priority - b.priority; });
      return ContentService.createTextOutput(JSON.stringify({ items: items }))
        .setMimeType(ContentService.MimeType.JSON);
    } catch (err) {
      return ContentService.createTextOutput(JSON.stringify({ error: err.toString(), items: [] }))
        .setMimeType(ContentService.MimeType.JSON);
    }
  }

  // -- Unsubscribe
  if (e && e.parameter && e.parameter.action === "unsubscribe") {
    var email = (e.parameter.email || "").trim().toLowerCase();
    if (email && email.indexOf("@") !== -1) {
      try {
        var ss = SpreadsheetApp.openById(SHEET_ID);
        var sheet = ss.getSheetByName(UNSUB_SHEET);
        if (!sheet) {
          sheet = ss.insertSheet(UNSUB_SHEET);
          sheet.appendRow(["email", "unsubscribed_at"]);
          sheet.setFrozenRows(1);
        }
        if (!isUnsubscribed(email)) { sheet.appendRow([email, new Date().toISOString()]); }
        Logger.log("Unsubscribed: " + email);
      } catch (err) {
        Logger.log("Unsubscribe error: " + err.toString());
      }
      return HtmlService.createHtmlOutput(
        "<html><head><meta charset=\"utf-8\"><title>Unsubscribed - SaveRx.ai</title>" +
        "<style>body{font-family:sans-serif;text-align:center;padding:80px 20px;color:#333;}" +
        "h1{color:#0b2a4e;font-size:28px;}p{color:#64748b;font-size:16px;margin:12px 0;}" +
        "a{color:#3b82f6;}</style></head><body>" +
        "<h1>You've been unsubscribed</h1>" +
        "<p>You won't receive any more emails from SaveRx.ai.</p>" +
        "<p><a href=\"https://saverx.ai\">Return to SaveRx.ai</a></p>" +
        "</body></html>"
      );
    }
  }
  return ContentService.createTextOutput("OK");
}

function doPost(e) {
  var sheetErr = null;
  var emailResult = null;
  try {
    if (!e || !e.parameter) return ContentService.createTextOutput("No payload");

    var p = e.parameter;
    if (p[HONEYPOT] && p[HONEYPOT].trim() !== "") return ContentService.createTextOutput("Ignored");

    // --- Enrollment Copilot demand test: separate intake pipeline ---
    if ((p.form_type || "") === "enroll_intake") return handleEnrollIntake(p);

    // --- Text-alerts waitlist (phone + drug). Capture only; no texts are sent from here. ---
    if ((p.form_type || "") === "text_waitlist") return handleTextWaitlist(p);

    var email = (p.email || "").trim().toLowerCase();
    var drug = (p.drug || p.medication || "N/A").trim();
    var source = (p.source || "unknown").trim();
    var ts = new Date().toISOString();

    if (!email || email.indexOf("@") === -1) return ContentService.createTextOutput("Invalid email");

    try {
      var ss = SpreadsheetApp.openById(SHEET_ID);
      var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
      sheet.appendRow([ts, email, drug, source, p["user-agent"] || ""]);
    } catch (err) {
      sheetErr = err.toString();
      Logger.log("Sheet error: " + sheetErr);
    }

    var category = getDrugCategory(drug);
    if (!isUnsubscribed(email)) {
      emailResult = sendResendEmail(email, drug, category, "welcome");
    }
    queueFollowUps(email, drug, category);

    return ContentService.createTextOutput(
      JSON.stringify({ status: "ok", sheetError: sheetErr, emailSent: emailResult })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    Logger.log("doPost error: " + err.toString());
    return ContentService.createTextOutput(
      JSON.stringify({ status: "error", message: err.toString() })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// --- Text-alerts waitlist (form_type=text_waitlist) ---

var WAITLIST_SHEET = "TextWaitlist";
var WAITLIST_HEADERS = [
  "timestamp", "phone", "drug", "drug_slug", "variant", "consent_version", "consent_text",
  "source_page", "utm_source", "utm_medium", "utm_campaign", "user_agent", "status",
  "utm_content", "utm_term",   // appended later: older sheets get these header cells added automatically
];

/**
 * Campaign label: lowercase [a-z0-9_-], or "" (drop) when empty, over 100 chars after cleaning, email-like, or containing a
 * phone-like run (10+ digits in one run of digits and phone punctuation). KEEP IN SYNC with sanitizeUtm() in
 * assets/js/sms-interest.js and saverx-savings-watch/src/validate.js (a test runs them on the same inputs).
 */
function sanitizeUtm_(value) {
  if (typeof value !== "string") return "";
  var raw = value.trim().toLowerCase();
  if (!raw || raw.length > 300) return "";
  if (raw.indexOf("@") !== -1) return "";
  var runs = raw.match(/[0-9 ().+\-]+/g) || [];
  for (var i = 0; i < runs.length; i++) if (runs[i].replace(/\D/g, "").length >= 10) return "";
  var v = raw.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!v || v.length > 100) return "";
  return v;
}

/** US (NANP) mobile -> "+1XXXXXXXXXX", or "" if it is not a plausible number. */
function normalizeUsPhone(raw) {
  var d = String(raw || "").replace(/\D/g, "");
  if (d.length === 11 && d.charAt(0) === "1") d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return "";
  if (/^(\d)\1{9}$/.test(d)) return "";                     // 5555555555, 2222222222 ...
  if (d.slice(3, 6) === "555" && /^01\d\d$/.test(d.slice(6))) return "";   // 555-01xx fictional range
  return "+1" + d;
}

/**
 * Stores one waitlist row per (phone, drug_slug). The exact consent wording the visitor saw, its version, the time and
 * the page are saved with the row as the consent record. Sheet write first; nothing else can fail the response.
 * No text message is sent from here: the first message goes out only after A2P approval, and it asks the person to
 * reply YES to confirm.
 */
function handleTextWaitlist(p) {
  try {
    var phone = normalizeUsPhone(p.phone);
    if (!phone) return ContentService.createTextOutput("Invalid phone");
    var slug = String(p.drug_slug || "").trim().toLowerCase().slice(0, 60);
    var row = [
      new Date().toISOString(),
      phone,
      String(p.drug || "").trim().slice(0, 80),
      slug,
      String(p.variant || "").trim().slice(0, 20),
      String(p.consent_version || "").trim().slice(0, 40),
      String(p.consent_text || "").trim().slice(0, 1500),
      String(p.source_page || "").trim().slice(0, 200),
      sanitizeUtm_(p.utm_source),                // sanitized again here: never trust client values
      sanitizeUtm_(p.utm_medium),
      sanitizeUtm_(p.utm_campaign),
      String(p.useragent || "").trim().slice(0, 300),
      "waitlist",
      sanitizeUtm_(p.utm_content),
      sanitizeUtm_(p.utm_term),
    ];
    var dup = false, sheetErr = null;
    try {
      var ss = SpreadsheetApp.openById(SHEET_ID);
      var sheet = ss.getSheetByName(WAITLIST_SHEET);
      if (!sheet) {
        sheet = ss.insertSheet(WAITLIST_SHEET);
        sheet.appendRow(WAITLIST_HEADERS);
        sheet.setFrozenRows(1);
      }
      var data = sheet.getDataRange().getValues();
      // Older sheets were created before utm_content/utm_term: add the missing header cells (existing headers rewritten identically)
      if (data[0] && data[0].length < WAITLIST_HEADERS.length && sheet.getRange) {
        sheet.getRange(1, 1, 1, WAITLIST_HEADERS.length).setValues([WAITLIST_HEADERS]);
      }
      // First-touch: a repeat signup for the same phone + drug is skipped, so the original campaign is kept.
      for (var i = 1; i < data.length; i++) {
        if (String(data[i][1]) === phone && String(data[i][3]) === slug) { dup = true; break; }
      }
      if (!dup) {
        var r = sheet.getLastRow() + 1;
        if (sheet.getRange) sheet.getRange(r, 2).setNumberFormat("@");      // keep "+1832..." as text, never a number/formula
        if (sheet.getRange) sheet.getRange(r, 1, 1, row.length).setValues([row]); else sheet.appendRow(row);
      }
    } catch (err) {
      sheetErr = err.toString();
      Logger.log("TextWaitlist sheet error: " + sheetErr);
    }
    return ContentService.createTextOutput(
      JSON.stringify({ status: "ok", duplicate: dup, sheetError: sheetErr })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    Logger.log("handleTextWaitlist error: " + err.toString());
    return ContentService.createTextOutput(
      JSON.stringify({ status: "error", message: err.toString() })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

// --- Enrollment Copilot demand test (form_type=enroll_intake) ---

var ENROLL_HEADERS = [
  "timestamp", "intake_id", "email", "phone", "drug", "drug_slug",
  "insurance_category", "prescription_status", "primary_difficulty", "difficulty_text",
  "service_preference", "checkout_result", "consent_contact", "consent_sms",
  "visitor_id", "source_page", "utm_source", "utm_medium", "utm_campaign", "user_agent",
];

/**
 * Handles POSTs from /get-help/ (assets/js/enroll.js).
 * Rules (same discipline as the lead flow):
 *   - The sheet write must always be attempted; email errors are silent.
 *   - The same intake_id may POST twice (checkout_result update) — the second
 *     POST updates the existing row instead of appending, and sends no email.
 */
function handleEnrollIntake(p) {
  var sheetErr = null;
  var emailResult = null;
  try {
    var email = (p.email || "").trim().toLowerCase();
    if (!email || email.indexOf("@") === -1) return ContentService.createTextOutput("Invalid email");

    var intakeId = (p.intake_id || "").trim();
    var isUpdate = false;

    try {
      var ss = SpreadsheetApp.openById(SHEET_ID);
      var sheet = ss.getSheetByName(ENROLL_SHEET);
      if (!sheet) {
        sheet = ss.insertSheet(ENROLL_SHEET);
        sheet.appendRow(ENROLL_HEADERS.concat(["follow_up_status"]));
        sheet.setFrozenRows(1);
      }

      // Dedup by intake_id: update checkout_result on re-post
      if (intakeId) {
        var data = sheet.getDataRange().getValues();
        for (var i = 1; i < data.length; i++) {
          if (String(data[i][1]) === intakeId) {
            isUpdate = true;
            sheet.getRange(i + 1, ENROLL_HEADERS.indexOf("checkout_result") + 1)
              .setValue((p.checkout_result || "").trim());
            break;
          }
        }
      }

      if (!isUpdate) {
        sheet.appendRow([
          new Date().toISOString(),
          intakeId,
          email,
          (p.phone || "").trim(),
          (p.drug || "N/A").trim(),
          (p.drug_slug || "").trim(),
          (p.insurance_category || "").trim(),
          (p.prescription_status || "").trim(),
          (p.primary_difficulty || "").trim(),
          (p.difficulty_text || "").trim().slice(0, 500),
          (p.service_preference || "").trim(),
          (p.checkout_result || "").trim(),
          (p.consent_contact || "").trim(),
          (p.consent_sms || "").trim(),
          (p.visitor_id || "").trim(),
          (p.source_page || "").trim(),
          (p.utm_source || "").trim(),
          (p.utm_medium || "").trim(),
          (p.utm_campaign || "").trim(),
          (p.useragent || "").trim(),
        ]);
        SpreadsheetApp.flush();
      }
    } catch (err) {
      sheetErr = err.toString();
      Logger.log("EnrollIntake sheet error: " + sheetErr);
    }

    if (sheetErr) {
      return ContentService.createTextOutput(JSON.stringify({ status: "error", emailSent: false }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    if (!isUpdate && p.consent_contact === "yes" && !isTestEnrollment_(intakeId) && !isUnsubscribed(email, true)) {
      emailResult = sendEnrollConfirmation(email, (p.drug || "your medication").trim());
    }

    return ContentService.createTextOutput(
      JSON.stringify({ status: "ok", sheetError: sheetErr, emailSent: emailResult, updated: isUpdate })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    Logger.log("handleEnrollIntake error: " + err.toString());
    return ContentService.createTextOutput(
      JSON.stringify({ status: "error", message: err.toString() })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

/** Sends the enrollment-intake confirmation email. Silent failure by design. */
function sendEnrollConfirmation(toEmail, drug) {
  try {
    var apiKey = PropertiesService.getScriptProperties().getProperty("RESEND_API_KEY");
    if (!apiKey) { Logger.log("EnrollConfirm: No RESEND_API_KEY"); return false; }

    var tmplRes = UrlFetchApp.fetch(EMAIL_BASE_URL + "enroll-confirmation.html", { muteHttpExceptions: true });
    if (tmplRes.getResponseCode() !== 200) {
      Logger.log("EnrollConfirm: template fetch failed (" + tmplRes.getResponseCode() + ")");
      return false;
    }

    var html = applyMergeTags(tmplRes.getContentText(), drug, toEmail);
    var res = UrlFetchApp.fetch("https://api.resend.com/emails", {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Bearer " + apiKey },
      payload: JSON.stringify({
        from: FROM_EMAIL,
        to: [toEmail],
        subject: "We received your enrollment help request | SaveRx.ai",
        html: html,
      }),
      muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    if (code === 200 || code === 201) { Logger.log("EnrollConfirm: OK"); return true; }
    Logger.log("EnrollConfirm: Error " + code);
    return false;
  } catch (e) {
    Logger.log("EnrollConfirm: Exception -- " + e.toString());
    return false;
  }
}

// --- Demand-test metrics + daily report ---

/**
 * Pulls pilot-page sessions from GA4 via the Analytics Data advanced service.
 * Setup (one-time, in the Apps Script editor): Services (+) -> "Google Analytics
 * Data API" -> Add. The script owner's Google account must have access to the
 * GA4 property. Fails soft: metrics still work without GA4.
 */
function fetchGa4PilotStats() {
  var out = { total_sessions: 0, by_page: {}, by_source: {}, error: null };
  try {
    if (typeof AnalyticsData === "undefined") {
      out.error = "AnalyticsData service not enabled (Editor > Services > + > Google Analytics Data API)";
      return out;
    }
    var pilotFilter = {
      orGroup: {
        expressions: PILOT_SLUGS.map(function (s) {
          return { filter: { fieldName: "pagePath", stringFilter: { matchType: "CONTAINS", value: "/drugs/" + s } } };
        }),
      },
    };
    var dates = [{ startDate: TEST_START, endDate: "today" }];
    var prop = "properties/" + GA4_PROPERTY_ID;

    // Page rows overlap. Only GA4's ungrouped report supplies the denominator.
    function sessions(filter) {
      var req = { metrics: [{ name: "sessions" }], dateRanges: dates };
      if (filter) req.dimensionFilter = filter;
      var report = AnalyticsData.Properties.runReport(req, prop);
      return Number(((report.rows || [])[0] || {metricValues:[{value:0}]}).metricValues[0].value);
    }
    out.total_sessions = sessions(pilotFilter);
    out.site_sessions = sessions(null);

    // Sessions by pilot page
    var byPage = AnalyticsData.Properties.runReport({
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "sessions" }],
      dateRanges: dates,
      dimensionFilter: pilotFilter,
    }, prop);
    (byPage.rows || []).forEach(function (r) {
      var path = r.dimensionValues[0].value || "";
      var m = path.match(/\/drugs\/([^\/]+)/);
      var slug = m ? m[1] : path;
      var n = Number(r.metricValues[0].value) || 0;
      out.by_page[slug] = (out.by_page[slug] || 0) + n;

    });

    // Sessions by traffic source (pilot pages only) — separates facebook/paid from organic
    var bySource = AnalyticsData.Properties.runReport({
      dimensions: [{ name: "sessionSource" }],
      metrics: [{ name: "sessions" }],
      dateRanges: dates,
      dimensionFilter: pilotFilter,
    }, prop);
    (bySource.rows || []).forEach(function (r) {
      var src = r.dimensionValues[0].value || "(direct)";
      out.by_source[src] = (out.by_source[src] || 0) + (Number(r.metricValues[0].value) || 0);
    });
  } catch (e) {
    out.error = e.toString();
  }
  return out;
}

/** Run from the editor to verify GA4_PROPERTY_ID + service access. */
function testGa4Connection() {
  var r = fetchGa4PilotStats();
  Logger.log(JSON.stringify(r));
  if (r.error) {
    Logger.log("GA4 NOT CONNECTED — check: (1) Services > Google Analytics Data API added, " +
      "(2) property ID " + GA4_PROPERTY_ID + " matches GA4 Admin > Property settings, " +
      "(3) this Google account has access to that property.");
  } else {
    Logger.log("GA4 OK — " + r.total_sessions + " pilot-page sessions since " + TEST_START);
  }
  return r;
}

/**
 * Aggregates the EventLog + EnrollmentInterest tabs into decision metrics.
 * Aggregate counts only — no emails, phones, or free text ever leave here.
 * Thresholds per docs/SAVERX_ENROLLMENT_COPILOT_VALIDATION_PLAN.md §6.
 */
/**
 * Text-updates demand test (drug-page "coming soon" card). Aggregates only, never PII.
 *  - interested  = anonymous click beacons (EventLog), one per browser per drug (deduped client-side)
 *  - emails      = DISTINCT emails in the lead sheet whose source starts with "SMS interest"
 *  - views       = GA4 event count for sms_interest_view (approximate: GA4 misses visitors who decline analytics)
 */
function computeSmsInterest(ss, now) {
  var d7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  var d1 = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  function bump(obj, key) { if (key) obj[key] = (obj[key] || 0) + 1; }
  var out = {
    interested: { total: 0, last7: 0, last24: 0 }, by_drug: {},
    emails: { total: 0, last7: 0, last24: 0 }, emails_by_drug: {},
    by_variant: { coupons: { interested: 0, emails: 0, phones: 0 }, updates: { interested: 0, emails: 0, phones: 0 } },
    // Text-alerts waitlist (TextWaitlist tab): signups = rows (one per phone+drug), people = distinct phone numbers.
    waitlist: { signups: 0, people: 0, last7: 0, last24: 0 }, waitlist_by_drug: {},
    waitlist_by_campaign: {}, waitlist_people_by_campaign: {},   // utm_campaign ("(none)" when untagged); people = distinct phones
    views: null, view_error: null, interest_rate_pct: null, email_rate_pct: null, waitlist_rate_pct: null,
  };
  var wl = ss.getSheetByName(WAITLIST_SHEET);
  if (wl) {
    var wr = wl.getDataRange().getValues(), seenPhone = {}, seenPair = {}, seenCampPhone = {};
    for (var k = 1; k < wr.length; k++) {
      var phone = String(wr[k][1] || "").trim(), wslug = String(wr[k][3] || "").trim().toLowerCase();
      if (!phone) continue;
      if (seenPair[phone + "|" + wslug]) continue;               // defensive: backend already dedupes
      seenPair[phone + "|" + wslug] = true;
      var wt = new Date(wr[k][0]);
      out.waitlist.signups++;
      if (!seenPhone[phone]) { seenPhone[phone] = true; out.waitlist.people++; }
      if (wt >= d7) out.waitlist.last7++;
      if (wt >= d1) out.waitlist.last24++;
      bump(out.waitlist_by_drug, wslug);
      var camp = String(wr[k][10] || "").trim().toLowerCase() || "(none)";
      bump(out.waitlist_by_campaign, camp);
      if (!seenCampPhone[camp + "|" + phone]) { seenCampPhone[camp + "|" + phone] = true; bump(out.waitlist_people_by_campaign, camp); }
      var wv = String(wr[k][4] || "").trim();
      if (out.by_variant[wv]) out.by_variant[wv].phones++;
    }
  }
  var log = ss.getSheetByName(EVENTLOG_SHEET);
  if (log) {
    var rows = log.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][1]) !== "sms_interest_click") continue;
      var t = new Date(rows[i][0]);
      out.interested.total++;
      if (t >= d7) out.interested.last7++;
      if (t >= d1) out.interested.last24++;
      bump(out.by_drug, String(rows[i][2] || "").trim());
      var v = String(rows[i][3] || "").trim();
      if (out.by_variant[v]) out.by_variant[v].interested++;
    }
  }
  var leads = ss.getSheetByName(SHEET_NAME);
  if (leads) {
    var lr = leads.getDataRange().getValues(), seen = {}, allEmails = Object.create(null);
    for (var j = 1; j < lr.length; j++) {
      var address = String(lr[j][1] || "").trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+$/.test(address)) allEmails[address] = true;
      var source = String(lr[j][3] || "");
      if (source.indexOf(SMS_INTEREST_SOURCE) !== 0) continue;
      var email = String(lr[j][1] || "").trim().toLowerCase();
      if (!email || seen[email]) continue;                       // distinct people
      seen[email] = true;
      var ts = new Date(lr[j][0]);
      out.emails.total++;
      if (ts >= d7) out.emails.last7++;
      if (ts >= d1) out.emails.last24++;
      bump(out.emails_by_drug, String(lr[j][2] || "").trim().toLowerCase());
      var m = source.match(/\((coupons|updates)\)/);
      if (m) out.by_variant[m[1]].emails++;
    }
    out.lead_sheet_addresses = Object.keys(allEmails).length;
  }
  var g = fetchGa4SmsViews();
  out.views = g.views; out.view_error = g.error || null;
  if (out.views > 0) out.interest_rate_pct = Math.round((out.interested.total / out.views) * 1000) / 10;
  if (out.interested.total > 0) out.email_rate_pct = Math.round((out.emails.total / out.interested.total) * 1000) / 10;
  if (out.views > 0) out.waitlist_rate_pct = Math.round((out.waitlist.signups / out.views) * 1000) / 10;
  return out;
}

/** GA4 event count for the card's view event (no custom dimensions needed). */
function fetchGa4SmsViews() {
  try {
    if (typeof AnalyticsData === "undefined") return { views: null, error: "AnalyticsData service not enabled" };
    var res = AnalyticsData.Properties.runReport({
      metrics: [{ name: "eventCount" }],
      dateRanges: [{ startDate: SMS_INTEREST_START, endDate: "today" }],
      dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { matchType: "EXACT", value: "sms_interest_view" } } },
    }, "properties/" + GA4_PROPERTY_ID);
    var r = res.rows || [];
    return { views: r.length ? (Number(r[0].metricValues[0].value) || 0) : 0 };
  } catch (e) { return { views: null, error: e.toString() }; }
}

// Confirmed internal test. Match only its intake ID without publishing it or an email.
function isTestEnrollment_(id) {
  if (!id) return false;
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(id).trim(), Utilities.Charset.UTF_8);
  var digest = bytes.map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join("");
  return digest === "322b7840e543e297a9af56e87faee347d6eff113a24807454f94f52b19ec1ebe";
}

function computeEnrollMetrics() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var now = new Date();
  var d7 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  var d1 = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  function bump(obj, key) { if (key) obj[key] = (obj[key] || 0) + 1; }

  // -- EventLog (funnel top)
  var ev = { total: {}, last7: {}, last24: {}, by_drug: {} };
  var log = ss.getSheetByName(EVENTLOG_SHEET);
  if (log) {
    var rows = log.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      var t = new Date(rows[i][0]);
      var name = String(rows[i][1]);
      var slug = String(rows[i][2] || "");
      bump(ev.total, name);
      if (t >= d7) bump(ev.last7, name);
      if (t >= d1) bump(ev.last24, name);
      if (slug) {
        ev.by_drug[slug] = ev.by_drug[slug] || {};
        bump(ev.by_drug[slug], name);
      }
    }
  }

  // -- EnrollmentInterest (funnel bottom)
  var it = {
    total: 0, last7: 0, last24: 0,
    by_drug: {}, by_insurance: {}, by_difficulty: {}, by_tier: {}, by_source: {},
    paid_pref: 0, checkout: { started: 0, completed: 0, abandoned: 0 },
  };
  var enroll = ss.getSheetByName(ENROLL_SHEET);
  if (enroll) {
    var er = enroll.getDataRange().getValues();
    for (var j = 1; j < er.length; j++) {
      if (isTestEnrollment_(er[j][1])) continue;
      var ts = new Date(er[j][0]);
      var dslug = String(er[j][5] || "unknown");
      var ins = String(er[j][6] || "unknown");
      var diff = String(er[j][8] || "unknown");
      var tier = String(er[j][10] || "unknown");
      var chk = String(er[j][11] || "");
      var src = String(er[j][16] || "").trim() || "organic/direct";
      it.total++;
      if (ts >= d7) it.last7++;
      if (ts >= d1) it.last24++;
      bump(it.by_drug, dslug);
      bump(it.by_insurance, ins);
      bump(it.by_difficulty, diff);
      bump(it.by_tier, tier);
      bump(it.by_source, src);
      if (tier === "paid_999" || tier === "paid_1999") it.paid_pref++;
      if (chk === "started") it.checkout.started++;
      if (chk === "completed") it.checkout.completed++;
      if (chk === "abandoned") it.checkout.abandoned++;
    }
  }

  // -- Threshold evaluation (green/yellow/red)
  function rate(n, d) { return d > 0 ? Math.round((n / d) * 1000) / 10 : null; } // percent, 1dp
  function status(val, green, yellow) {
    if (val === null) return "no-data";
    if (val >= green) return "green";
    if (val >= yellow) return "yellow";
    return "red";
  }
  var ga4 = fetchGa4PilotStats();

  var views = ev.total.assist_cta_view || 0;
  var clicks = ev.total.assist_cta_click || 0;
  var starts = ev.total.intake_start || 0;
  // Prefer real GA4 sessions as the CTA denominator; fall back to card views
  var hasSessions = !ga4.error && ga4.total_sessions > 0;
  var ctaRate = hasSessions ? rate(clicks, ga4.total_sessions) : rate(clicks, views);
  var ctaName = hasSessions ? "CTA click rate (clicks / pilot sessions, GA4)" : "CTA click rate (clicks / card views)";
  var ctaTarget = hasSessions ? ">=6% of sessions" : ">=6% (proxy: views, not sessions)";
  var completionRate = rate(it.total, starts);
  var paidRate = rate(it.paid_pref, it.total);
  var checkoutRate = rate(it.checkout.started, it.paid_pref);

  var thresholds = [
    { name: ctaName, value: ctaRate, unit: "%", target: ctaTarget, status: status(ctaRate, 6, 3) },
    { name: "Intake completion (completes / starts)", value: completionRate, unit: "%", target: ">=40%", status: status(completionRate, 40, 25) },
    { name: "Paid-tier preference (paid / completes)", value: paidRate, unit: "%", target: ">=25%", status: status(paidRate, 25, 15) },
    { name: "Checkout started (/ paid selections)", value: checkoutRate, unit: "%", target: ">=30%", status: status(checkoutRate, 30, 15) },
    { name: "Real card entries (checkout completed)", value: it.checkout.completed, unit: "", target: ">=10", status: it.checkout.completed >= 10 ? "green" : (it.checkout.completed >= 3 ? "yellow" : (it.total > 0 ? "red" : "no-data")) },
  ];

  var smsInterest;
  try { smsInterest = computeSmsInterest(ss, now); } catch (e) { smsInterest = { error: e.toString() }; }

  return {
    generated_at: now.toISOString(),
    sms_interest: smsInterest,
    events: ev,
    intakes: it,
    ga4: ga4,
    funnel: { pilot_sessions: hasSessions ? ga4.total_sessions : null, cta_views: views, cta_clicks: clicks, intake_starts: starts, intake_completes: it.total, paid_pref: it.paid_pref, checkout_started: it.checkout.started, checkout_completed: it.checkout.completed },
    thresholds: thresholds,
    note: "Intakes exclude confirmed tests. Anonymous events may include tests. Sessions from GA4 (since " + TEST_START + ", pilot pages); funnel top from EventLog beacons.",
  };
}

// Private daily report only. Never expose follow-up state via the public metrics route.
function guidedFollowUp_(ss) {
  var sheet = ss.getSheetByName(ENROLL_SHEET);
  var summary = { pending: 0, verified: 0, needsSetup: false };
  if (!sheet) return summary;
  var rows = sheet.getDataRange().getValues();
  var column = rows[0].indexOf("follow_up_status");
  summary.needsSetup = column < 0;
  var unsub = ss.getSheetByName(UNSUB_SHEET);
  var blocked = new Set(unsub ? unsub.getDataRange().getValues().slice(1).map(function (r) {
    return String(r[0]).trim().toLowerCase();
  }) : []);
  rows.slice(1).forEach(function (r) {
    if (r[10] !== "paid_999" && r[10] !== "paid_1999") return;
    if (!r[1] || isTestEnrollment_(r[1])) return;
    var status = column < 0 ? "" : String(r[column] || "").trim().toLowerCase();
    // Only an operator can mark a verified receipt. Ignore browser checkout claims.
    if (status === "verified") summary.verified++;
    var email = String(r[2]).trim().toLowerCase();
    if (r[12] === "yes" && email.includes("@") && !blocked.has(email) &&
        (!status || status === "new")) summary.pending++;
  });
  return summary;
}

function guidedReportLine_() {
  try {
    var q = guidedFollowUp_(SpreadsheetApp.openById(SHEET_ID));
    return "<p><b>Guided help</b> · " + q.pending + " awaiting review · " +
      q.verified + " verified payments (all time). " +
      (q.needsSetup ? "Add follow_up_status in EnrollmentInterest and reconcile prior replies before contacting anyone." :
       "Check prior replies and consent in EnrollmentInterest before responding.") + "</p>";
  } catch (err) {
    return "<p>Guided help counts unavailable. Review EnrollmentInterest manually.</p>";
  }
}

/**
 * Daily scorecard email → REPORT_RECIPIENTS Script Property
 * (comma-separated, e.g. "vajihkhan@gmail.com,asma@example.com"),
 * falls back to vajihkhan@gmail.com.
 * Install with createDailyReportTrigger() — runs daily at 6pm script time.
 */
function dailyEnrollmentReport() {
  try {
    var apiKey = PropertiesService.getScriptProperties().getProperty("RESEND_API_KEY");
    if (!apiKey) { Logger.log("dailyReport: no RESEND_API_KEY"); return; }
    var toRaw = PropertiesService.getScriptProperties().getProperty("REPORT_RECIPIENTS") || "vajihkhan@gmail.com,asmavkhan@gmail.com";
    var to = toRaw.split(",").map(function (s) { return s.trim(); }).filter(String);

    var m = computeEnrollMetrics();
    var dot = { green: "🟢", yellow: "🟡", red: "🔴", "no-data": "⚪" };
    var f = m.funnel;

    var rowsHtml = m.thresholds.map(function (t) {
      var v = t.value === null ? "—" : (t.value + (t.unit || ""));
      return "<tr><td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;'>" + dot[t.status] + " " + t.name +
        "</td><td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;text-align:right;'><b>" + v +
        "</b></td><td style='padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#64748b;'>" + t.target + "</td></tr>";
    }).join("");

    function topOf(obj, n) {
      return Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; }).slice(0, n)
        .map(function (k) { return k + " (" + obj[k] + ")"; }).join(", ") || "—";
    }

    var html =
      "<div style='font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:640px;margin:0 auto;color:#0f172a;'>" +
      "<h2 style='margin:16px 0 4px;'>SaveRx demand test — daily scorecard</h2>" +
      "<p style='color:#64748b;margin:0 0 16px;'>" + new Date().toDateString() + " · last 24h: " +
      (m.events.last24.assist_cta_click || 0) + " CTA clicks · " + m.intakes.last24 + " intakes</p>" +
      guidedReportLine_() +
      (m.ga4 && !m.ga4.error && m.ga4.site_sessions != null
        ? "<p>Sitewide GA4 sessions since " + TEST_START + ": " + m.ga4.site_sessions + ". Pilot sessions are a subset. Page rows can overlap.</p>" : "") +
      (m.sms_interest && m.sms_interest.lead_sheet_addresses != null
        ? "<p>Distinct addresses in CopayEnrollments (all sources, including possible tests): " + m.sms_interest.lead_sheet_addresses + ". This count does not establish verification or permission to contact.</p>" : "") +
      "<p style='font-size:15px;margin:0 0 6px;'><b>Funnel (all-time):</b> " +
      (f.pilot_sessions !== null ? f.pilot_sessions + " pilot sessions (GA4) → " : "") +
      f.cta_views + " card views → " + f.cta_clicks + " clicks → " + f.intake_starts + " intake starts → " +
      f.intake_completes + " completes → " + f.paid_pref + " paid-tier picks → " +
      f.checkout_started + " checkouts started → " + f.checkout_completed + " completed</p>" +
      (m.sms_interest && !m.sms_interest.error
        ? "<p style='font-size:15px;margin:10px 0;'><b>Text-alerts waitlist (phone numbers):</b> " + m.sms_interest.waitlist.people +
          " people · " + m.sms_interest.waitlist.signups + " signups (" + m.sms_interest.waitlist.last24 + " in the last 24h)" +
          (m.sms_interest.waitlist_rate_pct !== null ? " · " + m.sms_interest.waitlist_rate_pct + "% of card views" : "") +
          " · top drugs: " + topOf(m.sms_interest.waitlist_by_drug, 5) +
          "<br><span style='font-size:13px;color:#64748b;'>phones by campaign: " + topOf(m.sms_interest.waitlist_people_by_campaign, 6) + "</span></p>" +
          "<p style='font-size:15px;margin:10px 0;'><b>Text-updates interest (demand test):</b> " + m.sms_interest.interested.total +
          " interested (" + m.sms_interest.interested.last24 + " in the last 24h) · " + m.sms_interest.emails.total + " left an email" +
          (m.sms_interest.email_rate_pct !== null ? " (" + m.sms_interest.email_rate_pct + "% of interested)" : "") +
          (m.sms_interest.interest_rate_pct !== null ? " · " + m.sms_interest.interest_rate_pct + "% of card views" : "") +
          "<br><span style='font-size:13px;color:#64748b;'>coupons wording: " + m.sms_interest.by_variant.coupons.interested + " interested / " +
          m.sms_interest.by_variant.coupons.emails + " emails · updates wording: " + m.sms_interest.by_variant.updates.interested + " / " +
          m.sms_interest.by_variant.updates.emails + " · top drugs: " + topOf(m.sms_interest.by_drug, 5) + "</span></p>"
        : "") +
      "<table style='border-collapse:collapse;width:100%;font-size:14px;margin:12px 0;'>" +
      "<tr style='text-align:left;color:#64748b;'><th style='padding:6px 10px;'>Decision threshold</th><th style='padding:6px 10px;text-align:right;'>Now</th><th style='padding:6px 10px;'>Target</th></tr>" +
      rowsHtml + "</table>" +
      "<p style='font-size:14px;margin:8px 0;'><b>Top drugs:</b> " + topOf(m.intakes.by_drug, 5) + "<br>" +
      "<b>Insurance mix:</b> " + topOf(m.intakes.by_insurance, 5) + "<br>" +
      "<b>Top difficulties:</b> " + topOf(m.intakes.by_difficulty, 3) + "<br>" +
      "<b>Intakes by source:</b> " + topOf(m.intakes.by_source, 4) +
      (m.ga4 && !m.ga4.error
        ? "<br><b>Pilot sessions by source (GA4):</b> " + topOf(m.ga4.by_source, 4) +
          "<br><b>Pilot sessions by page (GA4):</b> " + topOf(m.ga4.by_page, 5)
        : "<br><i style='color:#94a3b8'>GA4 not connected: " + ((m.ga4 || {}).error || "unknown") + "</i>") +
      "</p>" +
      "<p style='font-size:14px;'><a href='https://saverx.ai/dashboard/enrollment.html' style='color:#0b6e5c;font-weight:600;'>Open the live dashboard →</a></p>" +
      "<p style='font-size:12px;color:#94a3b8;'>Aggregate counts only — no patient data in this email. Thresholds: docs/SAVERX_ENROLLMENT_COPILOT_VALIDATION_PLAN.md §6. Sessions live in GA4; card views are the proxy denominator here.</p>" +
      "</div>";

    UrlFetchApp.fetch("https://api.resend.com/emails", {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Bearer " + apiKey },
      payload: JSON.stringify({
        from: FROM_EMAIL,
        to: to,
        subject: "SaveRx demand test " + dot[(m.thresholds[0] || {}).status || "no-data"] + " — " +
          m.intakes.last24 + " intakes today, " + f.intake_completes + " total",
        html: html,
      }),
      muteHttpExceptions: true,
    });
    Logger.log("dailyReport sent to: " + to.join(", "));
  } catch (e) {
    Logger.log("dailyEnrollmentReport error: " + e.toString());
  }
}

/** Run ONCE from the editor — installs the daily 6pm report trigger. Safe to re-run. */
function createDailyReportTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "dailyEnrollmentReport") {
      Logger.log("Daily report trigger already exists — skipping.");
      return;
    }
  }
  ScriptApp.newTrigger("dailyEnrollmentReport").timeBased().everyDays(1).atHour(18).create();
  Logger.log("Daily trigger created: dailyEnrollmentReport at ~6pm (script timezone).");
}

// --- Diagnostics ---

function testConnection() {
  var result = { sheet: null, sheetError: null, resendKey: null, tabs: [] };
  try {
    var ss = SpreadsheetApp.openById(SHEET_ID);
    result.sheet = ss.getName();
    result.tabs = ss.getSheets().map(function(s) { return s.getName(); });
  } catch (e) {
    result.sheetError = e.toString();
  }
  var key = PropertiesService.getScriptProperties().getProperty("RESEND_API_KEY");
  result.resendKey = key ? "SET (length " + key.length + ")" : "NOT SET";
  Logger.log("testConnection result: " + JSON.stringify(result));
  return result;
}

function testPostSimulation() {
  var fakeEvent = {
    parameter: { email: "test-simulation@saverx.ai", drug: "Ozempic", source: "Editor Test Simulation" },
  };
  var result = doPost(fakeEvent);
  Logger.log("testPostSimulation result: " + result.getContent());
}
