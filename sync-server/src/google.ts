import type { Env } from "./index";

export async function googleIdentity(request: Request, env: Env) {
  const body = await request.json<{
    code: string; verifier: string; redirectUri: string; desktop: boolean;
  }>();
  const { code, verifier, redirectUri, desktop } = body;
  if (!code || typeof code !== "string" || typeof verifier !== "string" ||
      !/^[\w-]{43,128}$/.test(verifier) || typeof redirectUri !== "string") return null;

  const clientId = desktop ? env.GOOGLE_DESKTOP_ID : env.GOOGLE_WEB_ID;
  const secret = desktop ? env.GOOGLE_DESKTOP_SECRET : env.GOOGLE_WEB_SECRET;
  if (!clientId || !secret) return null;
  if (desktop ? !/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(redirectUri)
              : redirectUri !== env.GOOGLE_WEB_REDIRECT) return null;

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      code, code_verifier: verifier, redirect_uri: redirectUri,
      grant_type: "authorization_code", client_id: clientId, client_secret: secret,
    }),
  });
  if (!response.ok) return null;
  const token = await response.json<{ access_token: string; scope: string; expires_in: number }>();
  if (!token.access_token) return null;
  const profile = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + token.access_token },
  });
  if (!profile.ok) return null;
  const user = await profile.json<{ email: string; email_verified: boolean; hd?: string; name?: string }>();
  const email = user.email?.trim().toLowerCase();
  // Third-party mailboxes must prove current ownership via the email code flow.
  if (!email || user.email_verified !== true || (!email.endsWith("@gmail.com") && !user.hd)) return null;
  const drive = token.scope.split(" ").includes("https://www.googleapis.com/auth/drive.file")
    ? { accessToken: token.access_token, expiresIn: token.expires_in } : undefined;
  return { email, name: user.name, drive };
}
