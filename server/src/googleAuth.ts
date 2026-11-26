import { auth } from "@googleapis/calendar";
import { config } from "./config.js";
import type { OAuthClient } from "./providers/GoogleCalendarProvider.js";

/** Only what the app needs: who you are, your events, and others' free/busy. */
export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.freebusy",
];

export function oauthClient(redirectUri?: string): OAuthClient {
  if (!config.google) throw new Error("Google sign-in isn't configured");
  return new auth.OAuth2(config.google.clientId, config.google.clientSecret, redirectUri);
}

/** A client that can call Google for a signed-in user; it renews access tokens by itself. */
export function clientForUser(refreshToken: string): OAuthClient {
  const client = oauthClient();
  client.setCredentials({ refresh_token: refreshToken });
  return client;
}
