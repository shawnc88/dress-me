import { SITEMAP_PATHS, SITE_URL } from './seo';

export function robotsText(): string {
  return ['User-agent: *', 'Allow: /', '', 'Sitemap: ' + SITE_URL + '/sitemap.xml', ''].join('\n');
}

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function sitemapXml(): string {
  const urls = SITEMAP_PATHS.map((p) => '  <url><loc>' + escapeXml(SITE_URL + p) + '</loc></url>');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}
