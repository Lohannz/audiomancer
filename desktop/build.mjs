// Compila o app de desktop: Audiomancer.exe (WinForms + WebView2) na raiz do projeto.
// Usa so o csc.exe do .NET Framework (ja vem no Windows) e as DLLs do SDK do
// WebView2 (reaproveita o cache do Soundpad se existir; senao baixa do NuGet e
// guarda em desktop/host/.cache). O jogo em si e o build web em dist/ - o host
// serve essa pasta por um host virtual https, sem servidor nem Node em runtime.
// Uso: node desktop/build.mjs   (ou: npm run desktop, que antes roda o build web)
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, statSync, rmSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HOST = path.join(__dirname, 'host');
const CACHE = path.join(HOST, '.cache');
const WV2_VERSION = '1.0.4443.33';
const CSPROJ = path.join(HOST, 'Program.cs');
const MANIFEST = path.join(HOST, 'app.manifest');
const ICON = path.join(__dirname, 'audiomancer.ico');
const OUT = path.join(ROOT, 'Audiomancer.exe');
const FRAMEWORK = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
// cache do host desktop do Soundpad (mesmo SDK) - evita baixar de novo nesta maquina
const SOUNDPAD_CACHE = path.resolve(ROOT, '..', 'soundpad', 'desktop', 'host', '.cache');

function findCsc() {
  const csc = path.join(FRAMEWORK, 'csc.exe');
  if (!existsSync(csc)) throw new Error('csc.exe do .NET Framework nao encontrado em ' + csc);
  return csc;
}

async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Falha ao baixar ${url}: HTTP ${res.status}`);
  const tmp = file + '.part';
  await new Promise((resolve, reject) => {
    const ws = createWriteStream(tmp);
    const reader = res.body.getReader();
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          ws.write(Buffer.from(value));
        }
        ws.end(resolve);
      } catch (err) {
        reject(err);
      }
    })();
  });
  renameSync(tmp, file);
}

function ensureIcon() {
  if (existsSync(ICON)) return;
  console.log('Gerando icone...');
  execFileSync(process.execPath, [path.join(__dirname, 'make-icon.mjs')], { stdio: 'inherit' });
}

async function ensureWebViewSdk() {
  const core = path.join(CACHE, 'Microsoft.Web.WebView2.Core.dll');
  const winforms = path.join(CACHE, 'Microsoft.Web.WebView2.WinForms.dll');
  const loader = path.join(CACHE, 'WebView2Loader.dll');
  if (existsSync(core) && existsSync(winforms) && existsSync(loader)) return { core, winforms, loader };

  // 1) reaproveita o cache do Soundpad (mesmo SDK, mesma maquina)
  const spCore = path.join(SOUNDPAD_CACHE, 'Microsoft.Web.WebView2.Core.dll');
  const spWin = path.join(SOUNDPAD_CACHE, 'Microsoft.Web.WebView2.WinForms.dll');
  const spLoader = path.join(SOUNDPAD_CACHE, 'WebView2Loader.dll');
  if (existsSync(spCore) && existsSync(spWin) && existsSync(spLoader)) {
    mkdirSync(CACHE, { recursive: true });
    copyFileSync(spCore, core);
    copyFileSync(spWin, winforms);
    copyFileSync(spLoader, loader);
    console.log('SDK do WebView2 copiado do cache local do Soundpad.');
    return { core, winforms, loader };
  }

  // 2) senao baixa o pacote NuGet
  mkdirSync(CACHE, { recursive: true });
  const nupkg = path.join(CACHE, `wv2-${WV2_VERSION}.zip`);
  if (!existsSync(nupkg)) {
    console.log('Baixando SDK do WebView2 (NuGet, ~10 MB)...');
    await download(
      `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${WV2_VERSION}/microsoft.web.webview2.${WV2_VERSION}.nupkg`,
      nupkg,
    );
  }
  const extract = path.join(CACHE, 'x');
  rmSync(extract, { recursive: true, force: true });
  mkdirSync(extract, { recursive: true });
  // .nupkg e um zip; o Expand-Archive nativo do PowerShell 5.1 extrai sem dependencias
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${nupkg}' -DestinationPath '${extract}' -Force`], { stdio: 'inherit' });
  copyFileSync(path.join(extract, 'lib', 'net462', 'Microsoft.Web.WebView2.Core.dll'), core);
  copyFileSync(path.join(extract, 'lib', 'net462', 'Microsoft.Web.WebView2.WinForms.dll'), winforms);
  copyFileSync(path.join(extract, 'build', 'native', 'x64', 'WebView2Loader.dll'), loader);
  return { core, winforms, loader };
}

async function main() {
  const csc = findCsc();
  ensureIcon();
  const sdk = await ensureWebViewSdk();

  // DLLs de runtime ficam junto do Audiomancer.exe
  for (const [from, name] of [
    [sdk.core, 'Microsoft.Web.WebView2.Core.dll'],
    [sdk.winforms, 'Microsoft.Web.WebView2.WinForms.dll'],
    [sdk.loader, 'WebView2Loader.dll'],
  ]) {
    copyFileSync(from, path.join(ROOT, name));
  }

  const args = [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    '/codepage:65001',
    `/out:${OUT}`,
    `/win32icon:${ICON}`,
    `/win32manifest:${MANIFEST}`,
    `/r:${path.join(FRAMEWORK, 'System.dll')}`,
    `/r:${path.join(FRAMEWORK, 'System.Core.dll')}`,
    `/r:${path.join(FRAMEWORK, 'System.Drawing.dll')}`,
    `/r:${path.join(FRAMEWORK, 'System.Windows.Forms.dll')}`,
    `/r:${sdk.core}`,
    `/r:${sdk.winforms}`,
    CSPROJ,
  ];
  console.log('Compilando Audiomancer.exe...');
  try {
    execFileSync(csc, args, { stdio: 'inherit' });
  } catch (err) {
    console.error('Falha ao compilar o host. Veja os erros do csc acima.');
    process.exit(1);
  }
  const kb = Math.round(statSync(OUT).size / 1024);
  console.log(`Pronto: ${OUT} (${kb} KB) + WebView2 (Core, WinForms, Loader) na raiz do projeto.`);
  if (!existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    console.warn('AVISO: dist/index.html nao existe - rode "npm run build" antes de abrir o Audiomancer.exe.');
  } else {
    console.log('Execute Audiomancer.exe (duplo clique). F11 = tela cheia.');
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
