// Public "Free AI Visibility Audit" intake endpoint.
//
// A visitor on /audit submits { email, domain, name?, agency?, honeypot? }.
// This server function validates the submission and relays it to a private
// Discord channel via a webhook URL kept in the Vercel env var
// QC_INTAKE_WEBHOOK. The Quietcite engine (quietcite/intake.py) polls that
// channel, parses the fenced ```json block inside the embed description, runs
// the real multi-engine citation audit, and emails the snapshot to the
// requester. NOTHING about the webhook URL is ever hardcoded here.
//
// Engine-side contract (quietcite/intake.py _extract_payload): it accepts a
// fenced ```json block in `content` OR an embed `description` carrying that
// JSON. Required keys: email, domain. Optional: name, agency. We post BOTH a
// content line and a fenced-json embed description so either parser branch
// works.
//
// This endpoint MUST run as a server function, not be prerendered. All other
// pages on the site stay static; only this route is on-demand.
import type { APIRoute } from 'astro';

export const prerender = false;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Mirror of the engine's _EMAIL_RE / _valid_email.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function validEmail(email: string): boolean {
  return EMAIL_RE.test((email || '').trim());
}

// Mirror of the engine's _norm_domain: strip scheme, path, leading www.
function normDomain(domain: string): string {
  let d = (domain || '').trim().toLowerCase();
  d = d.replace(/^https?:\/\//, '');
  d = d.split('/')[0];
  if (d.startsWith('www.')) d = d.slice(4);
  return d;
}

function validDomain(domain: string): boolean {
  const d = normDomain(domain);
  return d.length > 0 && d.includes('.') && !d.includes(' ');
}

// Trim + cap free-text fields so a bot can't stuff the Discord embed.
function clean(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

// ---------------------------------------------------------------------------
// Best-effort abuse guards (no external state, no paid services).
//
// These raise the cost of casual scripted abuse without a datastore. They are
// intentionally cheap and imperfect. FUTURE ENHANCEMENT: real durable rate
// limiting (KV/Upstash) and email double-opt-in confirmation, both of which
// require shared state we deliberately do not add here.
// ---------------------------------------------------------------------------

// Only accept browser posts that originate from our own site. Script abuse
// (curl, bots) usually sends no Origin or a foreign one.
const ALLOWED_ORIGINS = new Set([
  'https://www.quietcite.com',
  'https://quietcite.com',
]);

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (origin) return ALLOWED_ORIGINS.has(origin);
  // Some browsers omit Origin on same-origin POSTs; fall back to Referer.
  const referer = request.headers.get('referer');
  if (referer) {
    try {
      const u = new URL(referer);
      return ALLOWED_ORIGINS.has(u.origin);
    } catch {
      return false;
    }
  }
  // No Origin and no Referer -> treat as non-browser/script abuse.
  return false;
}

// Per-instance in-memory throttle. Module-level state survives between
// invocations on a warm serverless instance only, so this is best-effort
// across instances, not a guarantee. Map of ip -> recent request timestamps.
const RATE_MAX = 3; // requests
const RATE_WINDOW_MS = 10 * 60 * 1000; // per 10 minutes
const hits = new Map<string, number[]>();

function clientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for') || '';
  return xff.split(',')[0]?.trim() || 'unknown';
}

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  // Opportunistic cleanup so the Map cannot grow unbounded on a warm instance.
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      const live = v.filter((t) => now - t < RATE_WINDOW_MS);
      if (live.length === 0) hits.delete(k);
      else hits.set(k, live);
    }
  }
  return false;
}

// Reject absurdly long fields outright (raw, before trimming) to cut abuse.
const MAX_RAW_FIELD = 2000;
function absurdlyLong(body: any): boolean {
  for (const k of ['email', 'domain', 'name', 'agency', 'honeypot']) {
    const v = body?.[k];
    if (typeof v === 'string' && v.length > MAX_RAW_FIELD) return true;
  }
  return false;
}

export const POST: APIRoute = async ({ request }) => {
  // 1) Parse JSON body.
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'bad json' }, 400);
  }

  // 1a) Same-origin guard: reject cross-origin / scripted posts.
  if (!sameOrigin(request)) {
    return json({ ok: false, error: 'forbidden' }, 403);
  }

  // 1b) Absurdly long fields -> reject before doing any work.
  if (absurdlyLong(body)) {
    return json({ ok: false, error: 'invalid input' }, 400);
  }

  // 1c) Best-effort per-IP throttle (in-memory, per warm instance).
  if (rateLimited(clientIp(request))) {
    return json({ ok: false, error: 'Too many requests. Please try again in a few minutes.' }, 429);
  }

  // 2) Honeypot: if the hidden field is filled, this is a bot. Return a
  //    success-shaped 200 so the bot gets no signal, but do nothing.
  const honeypot = clean(body?.honeypot, 500);
  if (honeypot.length > 0) {
    return json({ ok: true });
  }

  // 3) Validate the real fields.
  const email = clean(body?.email).toLowerCase();
  const domain = normDomain(clean(body?.domain));
  const name = clean(body?.name);
  const agency = clean(body?.agency);

  if (!validEmail(email)) {
    return json({ ok: false, error: 'Please enter a valid work email.' }, 400);
  }
  if (!validDomain(domain)) {
    return json({ ok: false, error: 'Please enter a valid domain (e.g. examplefirm.com).' }, 400);
  }

  // 4) The webhook URL is a Vercel env var Chris sets. If it is missing the
  //    relay cannot work, so fail loudly (clear 500) to make setup obvious.
  const webhook = import.meta.env.QC_INTAKE_WEBHOOK || process.env.QC_INTAKE_WEBHOOK;
  if (!webhook) {
    return json(
      { ok: false, error: 'Intake is not configured yet. Please try again later.' },
      500
    );
  }

  // 5) Build the Discord payload. It is human-readable (a title + embed fields
  //    for the human reading the channel) AND machine-readable: the embed
  //    description still carries a fenced json block holding exactly
  //    {email,domain,name,agency}, which the engine parser
  //    (quietcite/intake.py::_extract_payload) scans for. Keys must stay
  //    exactly email, domain, name, agency.
  const submission = { email, domain, name, agency };
  const fenced = '```json\n' + JSON.stringify(submission) + '\n```';
  const discordPayload = {
    content: 'New audit request',
    embeds: [
      {
        title: 'New audit request',
        // The fenced json block here is what the engine parses. The pretty
        // fields below are for the human; the engine ignores them.
        description: fenced,
        color: 0x60a5fa,
        fields: [
          { name: 'Email', value: email, inline: true },
          { name: 'Domain', value: domain, inline: true },
          { name: 'Name', value: name || '—', inline: true },
          { name: 'Agency', value: agency || '—', inline: true },
        ],
        footer: { text: 'Quietcite • public audit request' },
        timestamp: new Date().toISOString(),
      },
    ],
  };

  // 6) Relay to Discord. Never leak the webhook URL or Discord errors to the
  //    caller; just report ok/not-ok.
  try {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(discordPayload),
    });
    // Discord returns 204 No Content on a successful webhook post.
    if (!res.ok && res.status !== 204) {
      return json({ ok: false, error: 'Could not submit your request. Please try again.' }, 502);
    }
  } catch {
    return json({ ok: false, error: 'Could not submit your request. Please try again.' }, 502);
  }

  return json({ ok: true });
};

// A GET to this route just confirms it exists (useful for a health check) and
// never reveals whether the webhook is configured.
export const GET: APIRoute = async () =>
  json({ ok: true, endpoint: 'audit-request', method: 'POST' });
