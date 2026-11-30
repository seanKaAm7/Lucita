import { defineConfig } from 'astro/config';

export default defineConfig({
  site: process.env.BLOG_SITE || undefined,
  base: process.env.BLOG_BASE || '/',
  trailingSlash: 'always',
  output: 'static',
  devToolbar: { enabled: false },
  markdown: {
    shikiConfig: {
      themes: { light: 'github-light-high-contrast', dark: 'github-dark-high-contrast' },
      defaultColor: false,
    },
  },
});
