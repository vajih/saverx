// Relay to the existing first-party enrollment sheet. No text is sent here.
// Never log a request, expose the provider error, or disclose duplicate status.
const endpoint = "https://script.google.com/macros/s/AKfycbxFzCPGBdOz215LTi97zqgyCAzd2fACiVcBh4Ic6emYhfoL9JcH0Ns09cvbpWZ-qJs6sA/exec";
const origins = new Set(["https://saverx.ai", "https://www.saverx.ai"]);
const fields = ["phone","drug","drug_slug","variant","consent_version","consent_text","source_page","utm_source","utm_medium","utm_campaign","utm_content","utm_term"];
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary","Origin");
  if (origins.has(req.headers.origin)) res.setHeader("Access-Control-Allow-Origin",req.headers.origin);
  if (req.method === "GET") return res.status(200).json({service:"saverx-signup-v1"});
  const finish = status => res.status(status).json({saved:status===200});
  if (req.method !== "POST") return finish(405);
  if (!origins.has(req.headers.origin) || process.env.VERCEL_ENV === "preview") return finish(403);
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers["content-type"] || "")) return finish(415);
  if (Number(req.headers["content-length"]) > 8192) return finish(413);
  return saveSignup(req.body,finish);
}

export async function saveSignup(input,finish) {
  if (input?.form_type === "interest_email") {
    if (input.opt_in !== "yes" || typeof input.email !== "string" ||
        !/^[^=+@\s-][^@\s]*@[^@\s]+\.[^@\s]+$/.test(input.email) || input.email.length > 254 ||
        typeof input.drug !== "string" || !input.drug.trim() || input.drug.length > 80 ||
        /^[=+@-]/.test(input.drug.trim()) || /[\x00-\x1f]/.test(input.drug) ||
        !["home","content","coupons","updates"].includes(input.variant)) return finish(400);
    const body = new URLSearchParams({email:input.email, drug:input.drug.trim(), source:"SMS interest (" + input.variant + ")"});
    return record(body,finish,true);
  }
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
  return record(body,finish,false);
}

async function record(body,finish,email) {
  try {
    const upstream = await fetch(endpoint, {method:"POST",body,signal:AbortSignal.timeout(12000)});
    if (!upstream.ok) return finish(502);
    const result = await upstream.json();
    return finish(result?.status==="ok" && result.sheetError===null && (email ? Object.hasOwn(result,"emailSent") : typeof result.duplicate==="boolean") ? 200 : 502);
  } catch { return finish(502); }
}
