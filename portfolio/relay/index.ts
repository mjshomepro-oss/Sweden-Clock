// Quote relay for the portfolio tracker (Supabase Edge Function).
// The tracker page can't call the public quote feeds directly (browsers block it),
// so this fetches the quotes server-side and hands them back.
// It only ever receives ticker symbols — never share counts or account details.
//   GET ?s=NVDA,MSFT,QQQ  ->  { at, q: { NVDA: { p: primaryData, s: secondaryData, ms: marketStatus } | { n: normalized }, ... } }

const ALLOWED_ORIGINS = ["https://mjshomepro-oss.github.io"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

const NASDAQ_HEADERS = {
  "User-Agent": UA,
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  "Origin": "https://www.nasdaq.com",
  "Referer": "https://www.nasdaq.com/",
};

async function nasdaq(sym: string, log: string[]) {
  for (const cls of ["stocks", "etf"]) {
    try {
      const r = await fetch(`https://api.nasdaq.com/api/quote/${encodeURIComponent(sym)}/info?assetclass=${cls}`, {
        headers: NASDAQ_HEADERS, signal: AbortSignal.timeout(4000),
      });
      if (!r.ok) { log.push(`nasdaq ${sym} ${cls} HTTP ${r.status}`); continue; }
      const d = (await r.json())?.data;
      if (d?.primaryData) return { p: d.primaryData, s: d.secondaryData ?? null, ms: d.marketStatus ?? null };
    } catch (e) { log.push(`nasdaq ${sym} ${cls} ${e}`); break; }
  }
  return null;
}

// Yahoo's chart feed, reduced here to { prev, reg, ext, kind, ts }.
function etMinutes(unix: number) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(unix * 1000));
  return +p.find((x) => x.type === "hour")!.value * 60 + +p.find((x) => x.type === "minute")!.value;
}
async function yahoo(sym: string, log: string[]) {
  for (const host of ["query1", "query2"]) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1m&range=1d&includePrePost=true`, {
        headers: { "User-Agent": UA, "Accept": "application/json" }, signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) { log.push(`yahoo ${sym} ${host} HTTP ${r.status}`); continue; }
      const res = (await r.json())?.chart?.result?.[0];
      const m = res?.meta, ts: number[] = res?.timestamp ?? [], cl: (number | null)[] = res?.indicators?.quote?.[0]?.close ?? [];
      const reg = m?.regularMarketPrice;
      if (!(reg > 0)) continue;
      let prev = m.previousClose ?? m.chartPreviousClose ?? reg, ext: number | null = null, kind: string | null = null, t = m.regularMarketTime;
      let i = ts.length - 1; while (i >= 0 && cl[i] == null) i--;
      if (i >= 0 && ts[i] > m.regularMarketTime) {
        const min = etMinutes(ts[i]);
        if (min < 570 || min >= 960) { ext = cl[i]; t = ts[i]; kind = min < 570 ? "pre" : "post"; if (kind === "pre") prev = reg; }
      }
      const when = new Date(t * 1000).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
      return { n: { prev, reg, ext, kind, ts: when, rt: m.regularMarketTime } };
    } catch (e) { log.push(`yahoo ${sym} ${host} ${e}`); }
  }
  return null;
}

async function one(sym: string, log: string[]) {
  // Yahoo answers from Supabase's servers; Nasdaq usually doesn't, so it is only the backup.
  return (await yahoo(sym, log)) ?? (await nasdaq(sym, log));
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  const cors = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
  // Only the tracker page may use this relay.
  if (!ALLOWED_ORIGINS.includes(origin)) return new Response("Forbidden", { status: 403, headers: cors });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: cors });

  const raw = new URL(req.url).searchParams.get("s") ?? "";
  const syms = [...new Set(raw.toUpperCase().split(",").filter((s) => /^[A-Z][A-Z0-9.\-]{0,15}$/.test(s)))].slice(0, 40);
  const log: string[] = [];
  const got = await Promise.all(syms.map((s) => one(s, log)));
  const q: Record<string, unknown> = {};
  syms.forEach((s, i) => { if (got[i]) q[s] = got[i]; });

  return new Response(JSON.stringify({ at: Date.now(), q, ...(new URL(req.url).searchParams.has("debug") ? { log } : {}) }), {
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
});
