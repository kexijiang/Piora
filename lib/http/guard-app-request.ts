import { hasPendingApplicationRestore } from "../app-backup-state";
import { isApiRequestAllowed, isApiRequestHostAllowed } from "../request-security";
import {
  isDesktopTokenEnabled,
  isValidDesktopToken,
  isValidBasicAuthorization,
  isWebPasswordEnabled,
  PI_DESKTOP_TOKEN_HEADER,
} from "../web-auth";

export function guardAppRequest(request: Request, pathname = new URL(request.url).pathname): Response | undefined {
  const isApiRequest = pathname === "/api" || pathname.startsWith("/api/");
  const isTrustedRequest = isApiRequest ? isApiRequestAllowed(request) : isApiRequestHostAllowed(request);
  if (!isTrustedRequest) {
    return isApiRequest
      ? Response.json({ error: "Untrusted API request" }, { status: 403 })
      : new Response("Untrusted request", { status: 403 });
  }

  const desktopToken = process.env.PI_DESKTOP_TOKEN;
  if (isDesktopTokenEnabled(desktopToken) && !isValidDesktopToken(request.headers.get(PI_DESKTOP_TOKEN_HEADER), desktopToken)) {
    const options = { status: 403, headers: { "X-Piora-Local-Service": "true", "Cache-Control": "no-store" } };
    return isApiRequest
      ? Response.json({ error: "Desktop authentication required", service: "Piora local service" }, options)
      : new Response("Piora local service — Desktop authentication required", options);
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (isWebPasswordEnabled(password) && !isValidBasicAuthorization(request.headers.get("authorization"), password)) {
    return new Response("Authentication required", {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": 'Basic realm="Pi Web", charset="UTF-8"',
      },
    });
  }

  if (isApiRequest && !["GET", "HEAD", "OPTIONS"].includes(request.method)
    && !pathname.startsWith("/api/settings/backup") && hasPendingApplicationRestore()) {
    return Response.json({ error: "Piora data import is ready. Restart the application to continue.", code: "backup_pending" }, { status: 503 });
  }
}
