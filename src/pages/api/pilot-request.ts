// "Free 30-day white-label pilot" intake endpoint.
//
// Distinct from /api/audit-request: the free audit self-serves a snapshot by
// email, while a pilot request is a human-engaged lead. It collects full
// context (agency, requester, the specific client + client domain, and what a
// win looks like) and routes it to Chris via the SAME private Discord webhook
// (QC_INTAKE_WEBHOOK). The engine routes on the "type":"pilot" key.
//
// The embed is human-readable (title + inline fields) AND machine-readable: a
// fenced ```json block in the embed description carries EXACTLY:
//   {"type":"pilot","email","agency","name","client_name","client_domain","notes"}
// which the engine parser (quietcite/intake.py::_extract_payload) reads.
//
// Server function, not prerendered. The webhook URL is never hardcoded.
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

const ALLOWED_ORIGINS = new Set([
  'https://www.quietcite.com',
  'https://quietcite.com',
]);

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (origin) return ALLOWED_ORIGINS.has(origin);
  const referer = request.headers.get('referer');
  if (referer) {
    try {
      const u = new URL(referer);
      return ALLOWED_ORIGINS.has(u.origin);
    } catch {
      return false;
    }
  }
  return false;
}

// Per-instance in-memory throttle (best-effort across warm instances only).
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
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      const live = v.filter((t) => now - t < RATE_WINDOW_MS);
      if (live.length === 0) hits.delete(k);
      else hits.set(k, live);
    }
  }
  return false;
}

// Reject absurdly long fields outright (raw, before trimming).
const MAX_RAW_FIELD = 4000; // pilot notes can be longer than audit fields
function absurdlyLong(body: any): boolean {
  for (const k of ['name', 'email', 'agency', 'client_name', 'client_domain', 'notes', 'honeypot']) {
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

  // 2) Honeypot: filled means a bot. Return success-shaped 200, do nothing.
  const honeypot = clean(body?.honeypot, 500);
  if (honeypot.length > 0) {
    return json({ ok: true });
  }

  // 3) Validate the real fields.
  const name = clean(body?.name);
  const email = clean(body?.email).toLowerCase();
  const agency = clean(body?.agency);
  const clientName = clean(body?.client_name);
  const clientDomain = normDomain(clean(body?.client_domain));
  const notes = clean(body?.notes, 1000);

  if (!name) {
    return json({ ok: false, error: 'Please enter your name.' }, 400);
  }
  if (!validEmail(email)) {
    return json({ ok: false, error: 'Please enter a valid work email.' }, 400);
  }
  if (!agency) {
    return json({ ok: false, error: 'Please enter your agency name.' }, 400);
  }
  if (!clientName) {
    return json({ ok: false, error: 'Please enter the client business name.' }, 400);
  }
  if (!validDomain(clientDomain)) {
    return json({ ok: false, error: 'Please enter a valid client domain (e.g. clientfirm.com).' }, 400);
  }

  // 4) The webhook URL is a Vercel env var. Missing -> clear 500.
  const webhook = import.meta.env.QC_INTAKE_WEBHOOK || process.env.QC_INTAKE_WEBHOOK;
  if (!webhook) {
    return json(
      { ok: false, error: 'Intake is not configured yet. Please try again later.' },
      500
    );
  }

  // 5) Build the Discord payload. Human-readable title + inline fields, and a
  //    fenced json block in the description the engine parses. The "type":
  //    "pilot" key is how the engine routes this as a pilot, not an audit.
  //    Keys must stay exactly: type, email, agency, name, client_name,
  //    client_domain, notes.
  const submission = {
    type: 'pilot',
    email,
    agency,
    name,
    client_name: clientName,
    client_domain: clientDomain,
    notes,
  };
  const fenced = '```json\n' + JSON.stringify(submission) + '\n```';
  const discordPayload = {
    content: 'New pilot request',
    embeds: [
      {
        title: 'New pilot request',
        // The fenced json block here is what the engine parses; the fields
        // below are for the human reading the channel.
        description: fenced,
        color: 0xa78bfa,
        fields: [
          { name: 'Agency', value: agency, inline: true },
          { name: 'Requester', value: name, inline: true },
          { name: 'Email', value: email, inline: true },
          { name: 'Client', value: clientName, inline: true },
          { name: 'Client domain', value: clientDomain, inline: true },
        ],
        footer: { text: 'Quietcite • white-label pilot request' },
        timestamp: new Date().toISOString(),
      },
    ],
  };

  // 6) Relay to Discord. Never leak the webhook URL or Discord errors.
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

// A GET confirms the route exists; never reveals whether the webhook is set.
export const GET: APIRoute = async () =>
  json({ ok: true, endpoint: 'pilot-request', method: 'POST' });
