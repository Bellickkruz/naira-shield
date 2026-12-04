export const send = (res, code, body) => {
  res.statusCode = code;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
};
export async function readBody(req) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 4000) throw Object.assign(new Error("Too large"), { status: 413 }); }
  try { return JSON.parse(raw || "{}"); } catch { throw Object.assign(new Error("Bad JSON"), { status: 400 }); }
}
export const fail = (res, e) => send(res, e.status >= 400 && e.status < 500 ? e.status : 500, { error: String(e.message || e) });
