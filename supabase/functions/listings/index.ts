// Homes for sale and for rent in San Francisco, for the map's Homes layer.
// Data: RentCast (https://www.rentcast.io). The API key stays on the server.
//
// Setup:
//   supabase secrets set RENTCAST_API_KEY=...
//   supabase db push            (creates the listings_cache table)
//   supabase functions deploy listings --no-verify-jwt
//
// RentCast bills per request, so results are cached in listings_cache and
// refreshed at most every LISTINGS_MAX_AGE_HOURS (default 168 = weekly).
// One refresh costs about (sale pages + rental pages) requests, capped by
// LISTINGS_MAX_PAGES per kind (default 4, 500 listings a page).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const KEY = Deno.env.get("RENTCAST_API_KEY") ?? "";
const MAX_AGE_H = Number(Deno.env.get("LISTINGS_MAX_AGE_HOURS") ?? 168);
const MAX_PAGES = Number(Deno.env.get("LISTINGS_MAX_PAGES") ?? 4);
const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

// Compact record the map reads: t = "s" (for sale) or "r" (for rent).
type Home = {
  id: string; t: "s" | "r"; lat: number; lon: number; a: string;
  p: number | null; bd: number | null; ba: number | null; sf: number | null;
  ty: string | null; yr: number | null; lot: number | null; hoa: number | null;
  dom: number | null; ld: string | null;
};

// deno-lint-ignore no-explicit-any
function slim(x: any, t: "s" | "r"): Home | null {
  if (typeof x.latitude !== "number" || typeof x.longitude !== "number") return null;
  return {
    id: String(x.id), t, lat: x.latitude, lon: x.longitude,
    a: x.formattedAddress ?? x.addressLine1 ?? "",
    p: x.price ?? null, bd: x.bedrooms ?? null, ba: x.bathrooms ?? null,
    sf: x.squareFootage ?? null, ty: x.propertyType ?? null,
    yr: x.yearBuilt ?? null, lot: x.lotSize ?? null, hoa: x.hoa?.fee ?? null,
    dom: x.daysOnMarket ?? null, ld: x.listedDate ? String(x.listedDate).slice(0, 10) : null,
  };
}

async function pull(path: string, t: "s" | "r"): Promise<Home[]> {
  const out: Home[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const u = new URL(`https://api.rentcast.io/v1/listings/${path}`);
    u.searchParams.set("city", "San Francisco");
    u.searchParams.set("state", "CA");
    u.searchParams.set("status", "Active");
    u.searchParams.set("limit", "500");
    u.searchParams.set("offset", String(page * 500));
    const r = await fetch(u, { headers: { "X-Api-Key": KEY, accept: "application/json" } });
    if (!r.ok) throw new Error(`RentCast ${path} ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const rows = await r.json();
    for (const x of rows) { const h = slim(x, t); if (h) out.push(h); }
    if (rows.length < 500) break;
  }
  return out;
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...CORS, "content-type": "application/json", ...extra },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "GET") return json({ error: "GET only" }, 405);

  const { data: cached } = await db.from("listings_cache")
    .select("data, updated_at").eq("id", "sf").maybeSingle();
  const age = cached ? (Date.now() - Date.parse(cached.updated_at)) / 36e5 : Infinity;
  const fresh = () =>
    json({ updated: cached!.updated_at, homes: cached!.data }, 200, {
      "cache-control": "public, max-age=3600",
    });
  if (cached && age < MAX_AGE_H) return fresh();
  if (!KEY) return cached ? fresh() : json({ error: "Listings aren't set up yet." }, 503);

  try {
    const [sale, rent] = await Promise.all([
      pull("sale", "s"),
      pull("rental/long-term", "r"),
    ]);
    const homes = [...sale, ...rent];
    const updated = new Date().toISOString();
    await db.from("listings_cache").upsert({ id: "sf", data: homes, updated_at: updated });
    return json({ updated, homes }, 200, { "cache-control": "public, max-age=3600" });
  } catch (e) {
    console.error(e);
    // Keep showing the last good copy if RentCast is down or out of credits.
    return cached ? fresh() : json({ error: "Couldn't load listings right now." }, 502);
  }
});
