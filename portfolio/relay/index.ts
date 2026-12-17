// Quote relay for the portfolio tracker (Supabase Edge Function).
// The tracker page can't call Nasdaq's quote API directly (browsers block it),
// so this fetches the public quotes server-side and hands them back.
// It only ever receives ticker symbols — never share counts or account details.
//   GET ?s=NVDA,MSFT,QQQ  ->  { at, q: { NVDA: { p: primaryData, s: secondaryData, ms: marketStatus }, ... } }

const ALLOWED_ORIGINS = ["https://mjshomepro-oss.github.io"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

async function one(sym: string) {
  for (const cls of ["stocks", "etf"]) {
    try {
      const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/info?assetclass=${cls}`, {
        headers: { "User-Agent": UA, "Accept": "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) continue;
      const d = (await r.json())?.data;
      if (d?.primaryData) return { p: d.primaryData, s: d.secondaryData ?? null, ms: d.marketStatus ?? null };
    } catch (_) { /* try the next asset class */ }
  }
  return null;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  const cors = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors });

  const raw = new URL(req.url).searchParams.get("s") ?? "";
  const syms = [...new Set(raw.toUpperCase().split(",").filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))].slice(0, 40);
  const got = await Promise.all(syms.map(one));
  const q: Record<string, unknown> = {};
  syms.forEach((s, i) => { if (got[i]) q[s] = got[i]; });

  return new Response(JSON.stringify({ at: Date.now(), q }), {
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
});
