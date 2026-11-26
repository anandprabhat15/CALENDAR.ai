import type { IncomingMessage, ServerResponse } from "node:http";
import { getIronSession } from "iron-session";
import { config } from "./config.js";

/** What lives in the encrypted session cookie. Small and stateless: no calendar data. */
export interface SessionData {
  id?: string;
  mode?: "demo" | "google";
  /** IANA zone of the visitor's browser; the demo calendar is laid out in it. */
  timeZone?: string;
  /**
   * Google mode only. The refresh token lets the server get fresh access tokens; access tokens
   * themselves stay in server memory and never go in the cookie.
   */
  google?: { refreshToken: string; email: string; name?: string };
  /** Set while a Google sign-in is in progress: the anti-forgery value and the browser's zone. */
  oauthState?: string;
  oauthTimeZone?: string;
}

const options = {
  cookieName: "calai_session",
  password: config.sessionSecret,
  ttl: 14 * 24 * 60 * 60, // seconds
  cookieOptions: {
    httpOnly: true, // page scripts can't read it
    secure: config.isProduction, // HTTPS only in production; plain http on localhost
    sameSite: "lax" as const, // sent on top-level navigation back from Google's sign-in
  },
  onUnsealError: (reason: string) => {
    if (reason !== "expired") console.warn(`Session cookie rejected (${reason})`);
  },
};

export function getSession(req: IncomingMessage, res: ServerResponse) {
  return getIronSession<SessionData>(req, res, options);
}
