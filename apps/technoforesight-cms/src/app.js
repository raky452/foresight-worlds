// Builds the Express app (kept separate from server.js so tests can start it in-process).
import express from 'express';
import nunjucks from 'nunjucks';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { config } from './config.js';
import { tenant } from './lib/tenant.js';
import { mediaRoutes } from './public-site/media.js';
import { publicRoutes } from './public-site/routes.js';
import { adminRoutes } from './admin/routes.js';
import { teDate, enDate, enDateTime, teAgo, isoLocal } from './lib/util.js';

const assetVersion = Date.now().toString(36);

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  const env = nunjucks.configure(path.join(config.root, 'src', 'views'), { autoescape: true, express: app, noCache: config.env === 'development' });
  env.addFilter('media', (p) => (p ? (/^https?:/.test(p) ? p : `/media/${p}`) : ''));
  env.addFilter('img', (p, spec = '652') => (p ? (/^https?:/.test(p) ? p : `/media-webp/${spec}/${p}`) : '/static/img/placeholder.svg'));
  env.addFilter('tedate', teDate);
  env.addFilter('endate', enDate);
  env.addFilter('endatetime', enDateTime);
  env.addFilter('teago', (d) => teAgo(d));
  env.addFilter('isolocal', (d) => (d ? isoLocal(d) : ''));
  env.addFilter('mapcount', (pages) => (pages || []).reduce((a, p) => a + (p.maps?.length || 0), 0));
  env.addGlobal('assetVersion', assetVersion);
  app.locals.firebaseWeb = config.firebaseWeb;

  app.use(compression());
  app.get('/healthz', (req, res) => res.type('text').send('ok'));
  app.use('/static', express.static(path.join(config.root, 'src', 'static'), { maxAge: '7d' }));
  app.use(cookieParser());
  app.use(tenant());
  app.use(mediaRoutes());
  app.use('/admin', adminRoutes());
  app.get('/login', (req, res) => res.redirect('/admin/login'));
  app.use(publicRoutes());

  app.use((req, res) => {
    res.status(404).render('classic/error.njk', { status: 404, message: 'ఈ పేజీ కనిపించలేదు. (Page not found)', pageTitle: '404', noindex: true });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    if (req.path.startsWith('/admin/api') || req.headers.accept?.includes('application/json')) {
      return res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : err.message });
    }
    if (!res.locals.site) return res.status(status).type('text').send(err.message);
    res.status(status).render('classic/error.njk', { status, message: status >= 500 ? 'Something went wrong.' : err.message, noindex: true });
  });
  return app;
}
