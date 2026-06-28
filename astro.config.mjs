// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import vercel from '@astrojs/vercel';

// Production URL. Update if the primary domain ever changes.
//
// output:'static' keeps every page prerendered at build time. The Vercel
// adapter additionally enables on-demand server rendering for any route that
// opts in with `export const prerender = false` — currently only the
// /api/audit-request endpoint. All existing pages stay static.
export default defineConfig({
  site: 'https://www.quietcite.com',
  output: 'static',
  adapter: vercel(),
  integrations: [sitemap()],
});
