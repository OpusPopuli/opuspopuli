import { NextResponse } from "next/server";
import { isCountyFips } from "@/lib/shapes";
import { fetchCountyShapes } from "@/lib/server/shapes";

/**
 * A county's published drawing, for the browser (#1498).
 *
 * The browser reads its reader's own county here, not from the public
 * shapes host directly: a GET of `county-<fips>.json` would put the reader's
 * address and home county together in a URL, which access logs keep — the
 * pairing the county shapes read was kept out of the audit log to avoid
 * (#1456). Here the county travels in a POST body, which no log records,
 * and the Worker's own read of the edge-cached file carries no reader.
 *
 * Never logs the FIPS. `no-store`: the answer is about one reader.
 */
const PRIVATE = { "cache-control": "no-store" } as const;

export async function POST(request: Request) {
  const fips = await fipsFrom(request);
  if (!isCountyFips(fips)) {
    return NextResponse.json(null, { status: 400, headers: PRIVATE });
  }
  const shapes = await fetchCountyShapes(fips);
  return NextResponse.json(shapes, {
    status: shapes ? 200 : 404,
    headers: PRIVATE,
  });
}

async function fipsFrom(request: Request): Promise<string | null> {
  try {
    const body = (await request.json()) as { fips?: unknown };
    return typeof body?.fips === "string" ? body.fips : null;
  } catch {
    return null;
  }
}
