# Quietcite site

One-page Astro site for Quietcite (white-label GEO for agencies). Same stack as chrisayersbooks and thebroadcastseries: Astro on Vercel.

It is intentionally a single answer-first page that doubles as a live GEO demo (semantic structure, FAQ block, FAQPage + ProfessionalService JSON-LD, sitemap, robots). If it can get itself cited by AI, that is the proof.

## Run locally

```
npm install
npm run dev      # http://localhost:4321
npm run build    # outputs to ./dist
```

## Deploy to Vercel

Option A, dashboard (simplest, since the domain already lives in Vercel):
1. Push this folder to a new GitHub repo (e.g. `quietcite-site`).
2. In Vercel, New Project, import the repo. Framework preset auto-detects Astro. Build `npm run build`, output `dist`.
3. Project, Settings, Domains, add `quietcite.com` (and `www`). One click since the domain is already in your Vercel account.

Option B, CLI:
```
npm i -g vercel
vercel            # link/create the project
vercel --prod     # deploy
# then assign quietcite.com to the project in the dashboard
```

## Before launch (small edits)

- Replace `hello@quietcite.com` in `src/pages/index.astro` with the real inbox once mail is set up on the domain.
- Add a real physical address in the footer before you run any email outreach (CAN-SPAM needs it). It currently says "Washington, USA".
- Optional: add an OG image at `/public/og.png` and reference it with `og:image`.
