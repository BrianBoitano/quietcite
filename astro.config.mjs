// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Production URL. Update if the primary domain ever changes.
export default defineConfig({
  site: 'https://www.quietcite.com',
  integrations: [sitemap()],
});
