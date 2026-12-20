// Relay to the existing first-party enrollment sheet. No text is sent here.
// Never log a request, expose the provider error, or disclose duplicate status.
const endpoint = "https://script.google.com/macros/s/AKfycbxFzCPGBdOz215LTi97zqgyCAzd2fACiVcBh4Ic6emYhfoL9JcH0Ns09cvbpWZ-qJs6sA/exec";
const origins = new Set(["https://saverx.ai", "https://www.saverx.ai"]);
const fields = ["phone","drug","drug_slug","variant","consent_version","consent_text","source_page","utm_source","utm_medium","utm_campaign","utm_content","utm_term"];
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const finish = status => res.status(status).json({saved:status===200});
  if (req.method !== "POST") return finish(405);
  if (!origins.has(req.headers.origin) || process.env.VERCEL_ENV === "preview") return finish(403);
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers["content-type"] || "")) return finish(415);
  if (Number(req.headers["content-length"]) > 8192) return finish(413);
  const input = req.body;
  if (!input || input.form_type !== "text_waitlist" || input.opt_in !== "yes") return finish(400);
  const body = new URLSearchParams({form_type:"text_waitlist"});
  for (const key of fields) {
    const value = input[key] ?? "";
    if (typeof value !== "string" || /^[=+@-]/.test(value.trim()) && key !== "phone" || /[\x00-\x1f]/.test(value)) return finish(400);
    body.set(key,value.trim());
  }
  if (!/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(input.phone) ||
      !body.get("drug") || input.drug.length>80 || !/^[a-z0-9][a-z0-9_-]{0,59}$/.test(body.get("drug_slug")) ||
      !["home","content","coupons","updates"].includes(input.variant) ||
      !/^\d{4}-\d\d-\d\d-[a-z0-9-]+-check1$/.test(body.get("consent_version")) ||
      !/^\/[^?#]{0,199}$/.test(body.get("source_page")) ||
      !["Yes, add me to the free text alert waitlist.","SaveRx.ai","recurring automated text messages","STOP","HELP"].every(term=>body.get("consent_text").includes(term)) ||
      input.consent_text.length>1500) return finish(400);
  try {
    const upstream = await fetch(endpoint, {method:"POST",body,signal:AbortSignal.timeout(12000),cache:"no-store"});
    if (!upstream.ok) return finish(502);
    const result = await upstream.json();
    return finish(result?.status==="ok" && result.sheetError===null && typeof result.duplicate==="boolean" ? 200 : 502);
  } catch { return finish(502); }
}
