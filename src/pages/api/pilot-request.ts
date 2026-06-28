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

export const POST: APIRoute = async ({ request }) => {
  // 1) Parse JSON body.
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'bad json' }, 400);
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
