import { NextResponse, type NextRequest } from "next/server";

// Uploads above the limit are refused here, before the rewrite to the API. Next cuts request
// bodies at experimental.proxyClientMaxBodySize but forwards the original length, so the API
// would otherwise wait for bytes that never come and the request would hang until it times out.
const MAX_BYTES = 26 * 1024 * 1024;

export function proxy(request: NextRequest) {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) {
    return NextResponse.json({ error: "Files can be at most 25 MB." }, { status: 413 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/api/documents/:path*",
};
