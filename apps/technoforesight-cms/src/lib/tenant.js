// Picks the newspaper (site) for each request from its domain.
import { config } from '../config.js';
import { findSiteByHost, getSite } from './content.js';

export function tenant() {
  return async (req, res, next) => {
    try {
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
      let id = await findSiteByHost(host);
      const pd = process.env.PLATFORM_DOMAIN;
      if (!id && pd && host.endsWith('.' + pd)) id = host.slice(0, -(pd.length + 1)).replace(/^www\./, '');
      if (!id) id = config.defaultSite;
      const site = await getSite(id);
      if (!site) return res.status(404).type('text').send(`No site is configured for ${host}.`);
      if (site.status === 'suspended' && !req.path.startsWith('/admin')) return res.status(503).type('text').send('This site is temporarily unavailable.');
      req.site = site;
      res.locals.site = site;
      res.locals.s = site.settings;
      // Absolute base URL used in canonical links, sitemaps and share links. During the
      // parallel run this is the staging address, so search engines are never pointed at it.
      res.locals.base = `${req.protocol}://${host}`;
      next();
    } catch (e) { next(e); }
  };
}
