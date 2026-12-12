import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const PROD_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// Inject CSP meta only in production builds so Vite dev HMR inline preamble and WebSocket remain unblocked while file:// production loads enforce strict CSP.
function injectProductionCspPlugin(): Plugin {
  return {
    name: 'pots-ui-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const cspMetaTag = `    <meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`;
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n${cspMetaTag}`,
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), injectProductionCspPlugin()],
  server: {
    host: '127.0.0.1',
    port: 18140,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 18140,
    strictPort: true,
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@xyflow/')) {
            return 'xyflow';
          }
          if (id.includes('node_modules/lucide-react/')) {
            return 'icons';
          }
          return undefined;
        },
      },
    },
  },
});
