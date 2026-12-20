import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';

function apkMimePlugin(): Plugin {
  return {
    name: 'apk-mime-plugin',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url && (req.url === '/teletrack.apk' || req.url.startsWith('/teletrack.apk?'))) {
          const apkFile = path.resolve(__dirname, 'public/teletrack.apk');
          if (fs.existsSync(apkFile)) {
            const stat = fs.statSync(apkFile);
            res.writeHead(200, {
              'Content-Type': 'application/vnd.android.package-archive',
              'Content-Disposition': 'attachment; filename="teletrack.apk"',
              'Cache-Control': 'no-cache, no-store, must-revalidate',
              'Pragma': 'no-cache',
              'Expires': '0',
              'Content-Length': stat.size
            });
            fs.createReadStream(apkFile).pipe(res);
            return;
          }
        }
        next();
      });
    }
  };
}

const envAllowedHosts = (process.env.VITE_ALLOWED_HOSTS || '')
  .split(',')
  .map(h => h.trim())
  .filter(Boolean);
const allowedHosts = envAllowedHosts.length > 0 ? envAllowedHosts : ['localhost', '127.0.0.1'];

export default defineConfig({
  plugins: [react(), apkMimePlugin()],
  server: {
    host: true,
    port: 3100,
    allowedHosts,
    proxy: {
      '/api': {
        target: 'http://localhost:4100',
        changeOrigin: true
      }
    }
  },
  preview: {
    host: true,
    port: 3100,
    allowedHosts
  }
});
