// Vonage Verify smoke test: send a code to a phone, then check it.
// Zero dependencies. Node 20.6+.
//
// Needs VONAGE_API_KEY and VONAGE_API_SECRET in .env.
//
//   node --env-file=.env vonage-verify-test.mjs send 4917XXXXXXXX
//   node --env-file=.env vonage-verify-test.mjs check <request_id> <code>
//   node --env-file=.env vonage-verify-test.mjs cancel <request_id>
//
// The secret is never printed.

const { VONAGE_API_KEY: key, VONAGE_API_SECRET: secret } = process.env;
if (!key || !secret) { console.error("Set VONAGE_API_KEY and VONAGE_API_SECRET in .env"); process.exit(1); }

const [action, a, b] = process.argv.slice(2);
const post = async (path, fields) => {
  const body = new URLSearchParams({ api_key: key, api_secret: secret, ...fields });
  const res = await fetch("https://api.nexmo.com" + path, { method: "POST", body });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { status: String(res.status), error_text: text.slice(0, 300) }; }
};

if (action === "send" && /^\d{8,15}$/.test(a || "")) {
  const r = await post("/verify/json", { number: a, brand: "Kiebitz", code_length: "4" });
  if (r.status === "0") console.log("Code sent. request_id:", r.request_id);
  else console.log("Error", r.status + ":", r.error_text);
} else if (action === "check" && a && /^\d{4,6}$/.test(b || "")) {
  const r = await post("/verify/check/json", { request_id: a, code: b });
  if (r.status === "0") console.log("Verified. Access granted.");
  else console.log("Not verified. Access denied.", r.status + ":", r.error_text);
} else if (action === "cancel" && a) {
  const r = await post("/verify/control/json", { request_id: a, cmd: "cancel" });
  console.log(r.status === "0" ? "Cancelled." : "Error " + r.status + ": " + r.error_text);
} else {
  console.log("Usage:\n  send <phone, digits only, with country code>\n  check <request_id> <code>\n  cancel <request_id>");
}
