import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * O ONNX Runtime importa seu glue WASM (`ort-wasm-simd-threaded.jsep.mjs`) e o
 * `.wasm` em tempo de execução. No dev o Vite trata esses pedidos como módulos
 * (e reclama de arquivos em public/), então servimos `/ort/*` direto do disco.
 */
function ortStaticFix(): Plugin {
  const mime: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.mjs': 'text/javascript',
    '.js': 'text/javascript',
  };
  return {
    name: 'ort-static-fix',
    configureServer(server) {
      const dir = path.join(server.config.publicDir, 'ort');
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/ort/')) return next();
        const name = url.slice('/ort/'.length).replace(/\?.*$/, '');
        if (!/^[A-Za-z0-9._-]+$/.test(name)) return next();
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) return next();
        res.setHeader('Content-Type', mime[path.extname(name)] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [ortStaticFix()],
  server: {
    port: 5199,
    strictPort: false,
    watch: {
      // polling evita EBUSY do watcher nativo do Windows em arquivos recém-criados
      usePolling: true,
      interval: 250,
      ignored: ['**/public/ort/**'],
    },
  },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
  build: { target: 'es2022' },
});
