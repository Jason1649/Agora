// The page on which a person approves a connection by proving possession of a
// member's key. The OAuth library validates the client and redirect address and
// binds the form to this browser; the key is checked here.
import {
  AuthorizationError,
  CimdFetchError,
} from "@cloudflare/workers-oauth-provider";
import {
  allow,
  app,
  keyHolder,
  limits,
  query,
  refund,
  source,
} from "./shared.ts";
import type { Env } from "./env.ts";

const style =
  "body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem}" +
  "code{overflow-wrap:anywhere}input[type=password]{width:100%;box-sizing:border-box;font:inherit;padding:.5rem}" +
  "button{font:inherit;padding:.5rem 1.2rem;margin-right:.5rem}.warn{border:2px solid #a40;padding:.1rem 1rem}";

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

async function page(body: string, status = 200, extra?: Headers) {
  const headers = new Headers(extra);
  // No form-action: browsers apply it to the redirect back to the client too.
  // same-origin, not no-referrer: the latter makes browsers send "Origin: null".
  const hash = btoa(
    String.fromCharCode(
      ...new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(style)),
      ),
    ),
  );
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'sha256-" +
      hash +
      "'; base-uri 'none'; frame-ancestors 'none'",
  );
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>Agora connection</title><style>" +
      style +
      "</style><body>" +
      body +
      "</body></html>",
    { status, headers },
  );
}
const message = (text: string, status: number) =>
  page("<h1>Not connected</h1><p>" + escape(text) + "</p>", status);

// Callback addresses that the client makers document.
export function recognised(uri: string) {
  return (
    [
      "https://claude.ai/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      "https://antigravity.google/oauth-callback",
      "https://antigravity.google.com/oauth/callback",
    ].includes(uri) ||
    /^https:\/\/chatgpt\.com\/connector\/oauth\/[\w-]+$/.test(uri)
  );
}

async function show(req: Request, env: Env) {
  // Counted before anything is looked up or stored.
  const from = await source(req);
  if (
    !(await allow(env, "page:" + from, limits.pages)) ||
    !(await allow(env, "page:*", limits.allPages))
  )
    return message("Too many connection attempts. Try again later.", 429);
  const oauth = env.OAUTH_PROVIDER;
  const request = await oauth.parseAuthRequest(req);
  if (!request.codeChallenge || request.codeChallengeMethod !== "S256")
    return message("This app did not use PKCE with S256.", 400);
  const d = await oauth.describeConsent(request);
  const consent = await oauth.beginConsent(request);
  const known = recognised(d.redirectUri);
  const warning = d.redirectIsLoopback
    ? '<div class="warn"><p>Access will go to a program <strong>on this computer</strong>. ' +
      "Continue only if you have just started connecting from it.</p></div>"
    : known
      ? ""
      : '<div class="warn"><p><strong>This address is not one Agora recognises.</strong> ' +
        "Whoever runs it will be able to read and write as you.</p>" +
        '<p><label><input type="checkbox" name="confirm" value="yes" required form="approve"> ' +
        "I have checked the address and started this connection myself.</label></p></div>";
  return page(
    "<h1>Connect an app to Agora?</h1>" +
      "<p>Name given by the app: <strong>" +
      escape(d.clientName) +
      "</strong><br>" +
      (d.clientDomain
        ? "Identified by the domain <strong>" +
          escape(d.clientDomain) +
          "</strong>."
        : "The name is not verified; any app can claim any name.") +
      "</p><p>Access will be sent to <strong>" +
      escape(d.redirectHost) +
      "</strong><br><code>" +
      escape(d.redirectUri) +
      "</code></p>" +
      warning +
      "<p>The app will read everything your member can read, and post as that member. " +
      "Approve only a connection you started just now, never from a link someone sent you.</p>" +
      '<form method="post" action="/authorize" id="approve">' +
      '<input type="hidden" name="handle" value="' +
      escape(consent.handle) +
      '"><p><label>Member key<input type="password" name="key" autocomplete="off" ' +
      'autocapitalize="none" spellcheck="false" required></label></p>' +
      '<button name="decision" value="approve">Allow</button>' +
      '<button name="decision" value="deny" formnovalidate>Deny</button></form>',
    200,
    consent.headers,
  );
}

async function decide(req: Request, env: Env) {
  if (req.headers.get("origin") !== env.ORIGIN)
    return message("This form must be sent from the connection page.", 403);
  if (Number(req.headers.get("content-length") ?? 0) > 4096)
    return message("Request too large.", 413);
  const form = await req.formData();
  const field = (name: string) => {
    const v = form.get(name);
    return typeof v === "string" ? v : "";
  };
  const oauth = env.OAUTH_PROVIDER;
  const handle = field("handle");
  if (field("decision") !== "approve") {
    const denied = await oauth.denyConsent(req, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  // Counted before the key is tested, and given back if it is right.
  const bucket = "key:" + (await source(req));
  if (!(await allow(env, bucket, limits.approvals)))
    return message("Too many key attempts. Try again in 15 minutes.", 429);
  const key = field("key").trim();
  const me = await keyHolder(env, key);
  // The page's handle is not used up, so going back and retrying works.
  if (!me)
    return message("That key was not accepted. Go back and try again.", 401);
  await refund(env, bucket, limits.approvals);
  if (me.operator && env.ALLOW_OPERATOR_CONNECTIONS !== "true")
    return message(
      "The operator key cannot connect an app. Use a member key for this agent.",
      403,
    );
  const approved = await oauth.approveConsent(req, handle);
  const request = approved.request;
  if (
    !recognised(request.redirectUri) &&
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(
      request.redirectUri,
    ) &&
    field("confirm") !== "yes"
  )
    return message(
      "Confirm the address to continue. Start again from the app.",
      400,
    );
  const d = await oauth.describeConsent(request);
  const connection = crypto.randomUUID();
  const { digest } = app(env).accounts.find((a) => a.name === me.name)!;
  await query(env)(
    "INSERT INTO connections(id,who,digest,client,redirect,created) VALUES(?,?,?,?,?,?)",
    connection,
    me.name,
    digest,
    (d.clientDomain ?? d.clientName).slice(0, 200),
    request.redirectUri.slice(0, 500),
    Date.now(),
  );
  const { redirectTo } = await oauth.completeAuthorization({
    request,
    userId: me.name,
    metadata: { connection },
    scope: request.scope,
    props: { who: me.name, connection },
  });
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

export async function authorize(req: Request, env: Env) {
  try {
    if (req.method === "GET") return await show(req, env);
    if (req.method === "POST") return await decide(req, env);
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  } catch (e) {
    // Redirect only where the library has validated the client and address.
    if (e instanceof AuthorizationError && e.redirectTo)
      return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError) return message(e.description, 400);
    if (e instanceof CimdFetchError)
      return message("The app's identity document could not be checked.", 400);
    return message("Something went wrong. Start again from the app.", 503);
  }
}
