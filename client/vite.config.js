import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Two separate apps are built from this one folder:
//   customer (default): the bank + UPI pages for customers
//   staff:              the back office for bank employees and managers only
// Choose with VITE_APP=customer or VITE_APP=staff (see the npm scripts).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const app = (process.env.VITE_APP || env.VITE_APP) === 'staff' ? 'staff' : 'customer';
  const page = app === 'staff'
    ? { THEME: '#102720', ICON: '/staff', TITLE: 'PaySphere Bank Staff' }
    : { THEME: '#17382d', ICON: '/paysphere', TITLE: 'PaySphere' };
  return {
    plugins: [react(), {
      name: 'app-html',
      transformIndexHtml: (html) => html.replaceAll('%APP%', app).replace(/%(THEME|ICON|TITLE)%/g, (_, key) => page[key]),
    }],
    define: { 'import.meta.env.VITE_APP': JSON.stringify(app) },
    build: { outDir: app === 'staff' ? 'dist-staff' : 'dist-customer' },
    server: { proxy: { '/api': 'http://localhost:4000' } },
  };
});
