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

export const POST: APIRoute = async ({ request }) => {
  // 1) Parse JSON body.
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'bad json' }, 400);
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
