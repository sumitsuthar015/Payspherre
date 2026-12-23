import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Two separate apps are built from this one folder:
//   customer (default): the bank + UPI pages for customers
//   staff:              the back office for bank employees and managers only
// Choose with VITE_APP=customer or VITE_APP=staff (see the npm scripts).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const app = (process.env.VITE_APP || env.VITE_APP) === 'staff' ? 'staff' : 'customer';
  const outDir = app === 'staff' ? 'dist-staff' : 'dist-customer';
  const manifestSource = path.resolve(process.cwd(), 'public', `manifest-${app}.json`);
  const builtAt = new Date().toISOString();
  const buildId = builtAt.replace(/[-:TZ.]/g, '').slice(0, 14);
  const versionPayload = JSON.stringify({ buildId, app, builtAt }, null, 2);

  const page = app === 'staff'
    ? {
      THEME: '#0F172A',
      ICON: '/staff',
      TITLE: 'PaySphere Bank Staff',
      SHORT: 'PS Staff',
      DESC: 'Back-office operations portal for authorized PaySphere demo bank employees and managers.',
    }
    : {
      THEME: '#2563EB',
      ICON: '/paysphere',
      TITLE: 'PaySphere',
      SHORT: 'PaySphere',
      DESC: 'Demo UPI payment app and digital bank with verification ledger, QR signing, and safety controls.',
    };

  return {
    plugins: [
      react(),
      {
        name: 'app-pwa',
        transformIndexHtml: (html) =>
          html.replaceAll('%APP%', app).replace(/%(THEME|ICON|TITLE|SHORT|DESC)%/g, (_, key) => page[key]),
        // Serve the right /manifest.json and /version.json in dev mode (5173 customer / 5174 staff)
        configureServer(server) {
          server.middlewares.use('/manifest.json', (_req, res, next) => {
            if (!fs.existsSync(manifestSource)) return next();
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.end(fs.readFileSync(manifestSource));
          });
          server.middlewares.use('/version.json', (_req, res) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ buildId: 'dev', app, builtAt }));
          });
        },
        // Emit matching /manifest.json, /version.json, and build-stamped /sw.js into dist-*
        closeBundle() {
          const outRoot = path.resolve(process.cwd(), outDir);
          if (!fs.existsSync(outRoot)) return;
          if (fs.existsSync(manifestSource)) {
            fs.copyFileSync(manifestSource, path.join(outRoot, 'manifest.json'));
          }
          fs.writeFileSync(path.join(outRoot, 'version.json'), versionPayload);
          const swOut = path.join(outRoot, 'sw.js');
          if (fs.existsSync(swOut)) {
            const swText = fs.readFileSync(swOut, 'utf8');
            const stamped = swText.replace(/const CACHE_VERSION = '[^']+';/, `const CACHE_VERSION = 'v3-${buildId}';`);
            fs.writeFileSync(swOut, stamped);
          }
        },
      },
    ],
    define: {
      'import.meta.env.VITE_APP': JSON.stringify(app),
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    build: { outDir },
    server: { proxy: { '/api': 'http://localhost:4000' } },
    preview: { proxy: { '/api': 'http://localhost:4000' } },
  };
});
