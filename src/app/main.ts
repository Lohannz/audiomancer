import { ANALYSIS_SAMPLE_RATE, frameAt, sectionAt, signatureOf } from '../core/analysis';
import { createDemoTrack } from '../core/demo-track';
import { ENEMIES, ENEMY_ORDER } from '../core/enemies';
import { ABILITIES, ABILITY_ORDER, RELIC_ORDER } from '../core/platformWorld';
import {
  createBossGame,
  createPlatformGame,
  currentRoom,
  setSandboxClass,
  stepPlatform,
  type PlatformEvent,
  type PlatformState,
} from '../core/platformSim';
import { createGame, stepGame, type GameState, type SimEvent } from '../core/sim';
import { MOVESET } from '../core/movesetConfig';
import { STEM_SAMPLE_RATE, type StemMap } from '../core/stemAnalysis';
import { CHANNEL_IDS, type ChannelId, type Timeline } from '../core/types';
import {
  detectWebGpu,
  separateStems,
  type SeparationProgress,
  type SeparationResult,
} from '../ml/demucsClient';
import type { DemucsBackend } from '../ml/demucsTypes';
import { resampleMono } from '../ml/fft';
import { analyze } from './analysisClient';
import { AudioEngine, decodeAudioFile, type DecodedStereo } from './audio';
import {
  deleteTrackFromLibrary,
  getLibraryMeta,
  librarySupported,
  listLibrary,
  loadTrackFromLibrary,
  saveTrackToLibrary,
  trackId,
  type LibraryMeta,
} from './library';
import { Input } from './input';
import { PlatformHud } from './platformHud';
import { PlatformRenderer } from './platformRender';
import { Renderer } from './render';
import '../style.css';

type Phase = 'menu' | 'loading' | 'arm' | 'playing' | 'paused' | 'ended';
type Mode = 'platform' | 'arena' | 'sandbox' | 'boss';

/** Plataforma, boss e laboratório compartilham renderizador, HUD e simulação. */
function isPlatformMode(m: Mode): boolean {
  return m === 'platform' || m === 'sandbox' || m === 'boss';
}

const DT = 1 / 60;
const SECTION_LABEL: Record<string, string> = {
  respiro: 'RESPIRO',
  pulso: 'PULSO',
  ataque: 'ATAQUE',
  climax: 'CLÍMAX',
};

const canvas = document.getElementById('stage') as HTMLCanvasElement;
const overlay = document.getElementById('overlay') as HTMLElement;
const renderer = new Renderer(canvas);
const platformRenderer = new PlatformRenderer(canvas);
const platformHud = new PlatformHud();
const input = new Input(canvas);

let mode: Mode = 'platform';
let phase: Phase = 'menu';
let audio: AudioEngine | null = null;
let timeline: Timeline | null = null;
let currentSamples: Float32Array | null = null;
let currentName = '';
let seedBase = 0x5eed;
let attempts = 0;
let game: GameState | null = null;
let pstate: PlatformState | null = null;
let lastFrame = performance.now();
let stepAcc = 0;
/** Envelope de transientes do Drummer no laboratório (abre/fecha o gate do áudio isolado). */
let sandboxBeatEnv = 0;

/** Stems do Demucs → áudio por classe do jogo (Synth = other + piano já somados em `other`). */
function stemsToChannelAudio(map: StemMap): Partial<Record<ChannelId, Float32Array>> {
  return {
    drummer: map.drums,
    basser: map.bass,
    guiter: map.guitar,
    synth: map.other,
    vox: map.vocals,
    piano: map.piano,
  };
}
let analysisSource: 'ai' | 'bands' = 'bands';
/** Explicação quando a IA não pôde rodar (mostrada no HUD do modo teste). */
let aiFallbackNote: string | null = null;
/** Aviso da biblioteca (ex.: não deu para salvar por falta de espaço). */
let libraryNote: string | null = null;

/** Modo teste: o playback isola o canal da classe escolhida (null = mix completo). */
function syncSandboxIsolation(): void {
  if (!audio) return;
  const cls = mode === 'sandbox' && pstate?.sandbox ? pstate.sandboxClass : null;
  audio.setIsolation(cls);
  if (cls !== 'drummer') sandboxBeatEnv = 0;
}

// ---------- HUD ----------
const hud = document.createElement('div');
hud.id = 'hud';
hud.className = 'hud hidden';
hud.innerHTML = `
  <div class="hud-top">
    <div class="hud-panel hud-left">
      <div class="hud-track"><span class="track-dot"></span><span id="hud-track-name"></span></div>
      <div class="hp-row">
        <div class="hp-bar"><div id="hud-hp-fill" class="hp-fill"></div></div>
        <span id="hud-hp-text" class="hp-text">100</span>
      </div>
      <div class="score-row"><span class="lbl">PONTOS</span> <b id="hud-score">0</b> <span id="hud-combo" class="combo"></span></div>
    </div>
    <div class="hud-panel hud-right">
      <div id="hud-section" class="section-pill">PULSO</div>
      <div id="hud-time" class="hud-time">0:00 / 0:00</div>
      <div id="hud-kills" class="hud-kills">0 abates</div>
    </div>
  </div>
  <div class="hud-bottom">
    <div class="hud-channels" id="hud-channels"></div>
    <div class="hud-hint">WASD mover · mouse mirar/atirar · Espaço dash · Esc pausar</div>
  </div>
`;
document.body.appendChild(hud);
const hudTrack = hud.querySelector('#hud-track-name') as HTMLElement;
const hudHpFill = hud.querySelector('#hud-hp-fill') as HTMLElement;
const hudHpText = hud.querySelector('#hud-hp-text') as HTMLElement;
const hudScore = hud.querySelector('#hud-score') as HTMLElement;
const hudCombo = hud.querySelector('#hud-combo') as HTMLElement;
const hudSection = hud.querySelector('#hud-section') as HTMLElement;
const hudTime = hud.querySelector('#hud-time') as HTMLElement;
const hudKills = hud.querySelector('#hud-kills') as HTMLElement;
const channelEls = new Map<string, { root: HTMLElement; fill: HTMLElement }>();
const channelsWrap = hud.querySelector('#hud-channels') as HTMLElement;
for (const c of ENEMY_ORDER) {
  const def = ENEMIES[c];
  const root = document.createElement('div');
  root.className = 'channel';
  root.style.setProperty('--c', def.color);
  root.innerHTML = `<div class="ch-head"><span class="ch-dot"></span><span class="ch-name">${def.label}</span><span class="ch-state">—</span></div><div class="ch-bar"><div class="ch-fill"></div></div>`;
  channelsWrap.appendChild(root);
  channelEls.set(c, { root, fill: root.querySelector('.ch-fill') as HTMLElement });
}

// ---------- helpers ----------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ensureAudio(): AudioEngine {
  if (!audio) audio = new AudioEngine();
  return audio;
}

function hashName(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function setPhase(p: Phase): void {
  phase = p;
  canvas.style.cursor = p === 'playing' && mode === 'arena' ? 'none' : 'default';
  const overlayOwns = p === 'menu' || p === 'loading' || p === 'arm' || p === 'ended';
  hud.classList.toggle('hidden', mode !== 'arena' || overlayOwns);
  platformHud.setVisible(isPlatformMode(mode) && (p === 'playing' || p === 'paused'));
  sandboxPanel.classList.toggle('hidden', !(mode === 'sandbox' && p === 'playing'));
}

function hideOverlay(): void {
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
}

function classChips(): string {
  return ENEMY_ORDER.map((c) => {
    const d = ENEMIES[c];
    return `<div class="chip" style="--c:${d.color}"><span class="chip-dot"></span><b>${d.label}</b><span>${d.blurb}</span></div>`;
  }).join('');
}

// ---------- painel do modo teste (laboratório de classes) ----------
const ISO_RANGE: Record<ChannelId, string> = {
  basser: 'graves 30–200 Hz',
  guiter: 'médios 250–820 Hz',
  synth: 'médio-agudo 800–2500 Hz',
  vox: 'agudos 2500–9500 Hz',
  drummer: 'percussão/transientes',
  piano: 'teclas 250–4000 Hz',
};
const sandboxPanel = document.createElement('div');
sandboxPanel.id = 'sandbox-panel';
sandboxPanel.className = 'sandbox-panel hidden';
sandboxPanel.innerHTML = `
  <div class="sandbox-head"><b>MODO TESTE</b><span>uma classe por vez · sem tomar dano · todos os sigilos</span></div>
  <div class="sandbox-classes" id="sandbox-classes"></div>
  <div class="sandbox-info" id="sandbox-info"></div>
`;
document.body.appendChild(sandboxPanel);
const sandboxClassesEl = sandboxPanel.querySelector('#sandbox-classes') as HTMLElement;
const sandboxInfoEl = sandboxPanel.querySelector('#sandbox-info') as HTMLElement;
const sandboxButtons = new Map<ChannelId, HTMLButtonElement>();
let sandboxNoneBtn: HTMLButtonElement | null = null;

function buildSandboxButtons(): void {
  ENEMY_ORDER.forEach((c, idx) => {
    const def = ENEMIES[c];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sandbox-btn';
    btn.dataset.cls = c;
    btn.style.setProperty('--c', def.color);
    btn.title = def.blurb;
    btn.innerHTML = `<kbd>${idx + 1}</kbd><span class="sb-dot"></span><b>${def.label}</b>`;
    btn.addEventListener('click', () => pickSandboxClass(c));
    sandboxClassesEl.appendChild(btn);
    sandboxButtons.set(c, btn);
  });
  const none = document.createElement('button');
  none.type = 'button';
  none.className = 'sandbox-btn none';
  none.innerHTML = `<kbd>0</kbd><b>Nenhuma</b>`;
  none.addEventListener('click', () => pickSandboxClass(null));
  sandboxClassesEl.appendChild(none);
  sandboxNoneBtn = none;
}
buildSandboxButtons();

/** Clique no painel ou atalho 1–5 / 0: seleciona a classe (recoloca a cena do zero). */
function pickSandboxClass(cls: ChannelId | null): void {
  if (!pstate || !pstate.sandbox) return;
  setSandboxClass(pstate, cls);
  updateSandboxPanel();
  syncSandboxIsolation();
}

function updateSandboxPanel(): void {
  if (!pstate || !pstate.sandbox) return;
  const sig = signatureOf(pstate.timeline);
  const active = pstate.sandboxClass;
  ENEMY_ORDER.forEach((c, idx) => {
    const btn = sandboxButtons.get(c);
    if (!btn) return;
    const def = ENEMIES[c];
    const isSig = c === sig.cls;
    btn.classList.toggle('active', c === active);
    btn.classList.toggle('is-sig', isSig);
    btn.innerHTML = `<kbd>${idx + 1}</kbd><span class="sb-dot"></span><b>${def.label}</b>${
      isSig ? '<em class="sb-sig" title="classe assinatura da música">★</em>' : ''
    }`;
  });
  sandboxNoneBtn?.classList.toggle('active', active === null);
  const sigDef = ENEMIES[sig.cls];
  const sigLine = `<span class="sb-sig-line">★ assinatura da música: <b style="color:${sigDef.color}">${sigDef.label}</b>${
    sig.vocal ? ' (voz sintetizada)' : ''
  } — no jogo normal só ela nasce como elite</span>`;
  const ai = analysisSource === 'ai';
  if (active) {
    const def = ENEMIES[active];
    const isSig = active === sig.cls;
    let audioNote: string;
    if (ai) {
      audioNote = `áudio: só o stem de ${def.label} separado por IA (Demucs) — as outras classes somem de verdade`;
    } else if (active === 'drummer') {
      audioNote = 'áudio: só a percussão (gate de transientes no ritmo) — as outras classes somem';
    } else {
      audioNote = `áudio: só ${def.label} por filtro de banda (${ISO_RANGE[active]}) — as outras classes somem`;
    }
    const silent = ai && pstate ? !pstate.timeline.frames.some((f) => f.active[active]) : false;
    const silentNote = silent
      ? `<span class="sb-blurb">Esta música não tem ${def.label} audível no stem — a classe fica parada e o áudio fica em silêncio (é o esperado).</span>`
      : '';
    sandboxInfoEl.innerHTML = `<span class="sb-cur" style="--c:${def.color}"><i></i><b>${def.label}</b>${
      isSig ? ' ★ classe assinatura' : ''
    }</span><span class="sb-blurb">${def.blurb}.</span><span class="sb-audio">${audioNote}</span>${silentNote}${sigLine}`;
  } else {
    const how = ai
      ? 'A música foi separada em 6 stems por IA (Demucs) — escolha uma classe e o jogo toca só o stem do instrumento dela.'
      : 'Sem stems de IA, a música é filtrada por banda de frequência ao escolher a classe. Se o canal da classe calar, um metrônomo de 0,5 s a mantém em movimento.';
    const fallback = aiFallbackNote ? `<span class="sb-blurb">${aiFallbackNote}.</span>` : '';
    sandboxInfoEl.innerHTML = `<span class="sb-blurb">Escolha uma classe acima (ou tecle 1–6) para ver o moveset dela isolado: as outras classes somem do áudio. “Nenhuma” (0) = música completa, sala vazia. ${how}</span>${fallback}${sigLine}`;
  }
}

// ---------- screens ----------
const MODE_COPY: Record<Mode, { eyebrow: string; tagline: string; controls: string; demo: string }> = {
  platform: {
    eyebrow: 'plataforma metroidvania rítmico',
    tagline:
      'Sua música é o mundo e toca <b>inteira</b>, do início ao fim, sem parar. Cada seção vira uma <b>sala</b>, e cada monstro executa seu <b>moveset</b> no ritmo do <b>canal do instrumento dele</b> — leia a música para prever os golpes. Colete os sigilos para abrir os portais.',
    controls:
      'A/D ou setas mover · W/Espaço pular (segure para planar) · Shift investida (direção das setas; volta ao tocar o chão) · X espada · C rajada explosiva (barra cheia; projéteis até as laterais) · mouse mirar + clique espada · Esc pausar',
    demo: '▶ Jogar faixa demo',
  },
  arena: {
    eyebrow: 'arena rítmica procedural',
    tagline:
      'Sua música é a fase. Cada monstro se move no ritmo do <b>seu instrumento</b> — e você lê a música para ler o perigo. O jogador é livre: anda, mira, atira e dá dash.',
    controls: 'WASD mover · Mouse mirar e atirar · Espaço / Shift dash · Esc pausar',
    demo: '▶ Tocar faixa demo',
  },
  boss: {
    eyebrow: 'boss rítmico · a música é o chefe',
    tagline:
      'Um <b>único chefe</b>: <b>A Música</b>. As <b>fases são as seções da faixa</b> e cada um dos 6 instrumentos orbita o corpo do chefe e ataca nas <b>batidas do próprio canal</b> (Drummer ondas rasteiras, Basser orbes, Guiter crescentes, Synth notas, Vocal vibrato, Piano colunas caindo). Desvie, pule, dê dash e corte com a <b>espada</b> até zerar a vida do chefe. A faixa inteira toca em loop.',
    controls:
      'A/D ou setas mover · W/Espaço pular (2º pulo no ar; segure para planar) · Shift investida (direção das setas; volta ao tocar o chão) · X espada · C rajada explosiva (barra cheia; projéteis até as laterais) · quicar no chefe reseta investida e pulo duplo · mouse mirar + clique espada · Esc pausar',
    demo: '▶ Enfrentar o chefe (faixa demo)',
  },
  sandbox: {
    eyebrow: 'laboratório de classes · modo teste',
    tagline:
      'Veja cada classe <b>isoladamente</b>, com todos os sigilos, <b>sem tomar dano</b> e com o <b>áudio isolado</b>: ao escolher uma classe, a música passa a tocar só o canal dela e as outras somem. A classe executa o moveset em ciclo — no ritmo do canal ou, se o canal calar, num metrônomo de 0,5 s. A <b>classe assinatura</b> da música aparece com ★.',
    controls:
      'No jogo: clique numa classe (ou tecle 1–6, 0 = nenhuma/mix completo) · A/D mover · W/Espaço pular (segure para planar) · Shift investida (direção das setas; volta ao tocar o chão) · X espada · C rajada explosiva (barra cheia; projéteis até as laterais) · mouse mirar + clique espada · Esc pausar',
    demo: '▶ Abrir laboratório com a faixa demo',
  },
};

function showMenu(errorText?: string): void {
  setPhase('menu');
  overlay.classList.remove('hidden');
  const copy = MODE_COPY[mode];
  overlay.innerHTML = `
    <div class="screen menu">
      <div class="mode-tabs" role="tablist">
        <button class="mode-tab ${mode === 'platform' ? 'active' : ''}" data-mode="platform" role="tab" aria-selected="${mode === 'platform'}">Metroidvania</button>
        <button class="mode-tab ${mode === 'arena' ? 'active' : ''}" data-mode="arena" role="tab" aria-selected="${mode === 'arena'}">Arena rítmica</button>
        <button class="mode-tab ${mode === 'boss' ? 'active' : ''}" data-mode="boss" role="tab" aria-selected="${mode === 'boss'}">Boss</button>
        <button class="mode-tab ${mode === 'sandbox' ? 'active' : ''}" data-mode="sandbox" role="tab" aria-selected="${mode === 'sandbox'}">Modo teste</button>
      </div>
      <div class="eyebrow">${copy.eyebrow}</div>
      <h1>Audio<span>mancer</span></h1>
      <p class="tagline">${copy.tagline}</p>
      ${errorText ? `<div class="menu-error">${errorText}</div>` : ''}
      <div class="drop" id="drop">
        <div class="drop-icon">♫</div>
        <div class="drop-text"><b>Arraste um ou vários MP3, WAV ou OGG aqui</b><span>ou</span></div>
        <label class="btn ghost">Escolher arquivos<input type="file" id="file-input" accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.opus" multiple hidden /></label>
        <div class="drop-note">análise 100% local — seu arquivo não sai do navegador · várias músicas de uma vez entram na biblioteca</div>
      </div>
      ${
        mode !== 'arena'
          ? `<div class="ai-note">Com WebGPU, seu arquivo é separado em <b>6 stems por IA</b> (Demucs, grátis e local): cada classe reage só ao próprio instrumento e o modo teste toca só o stem escolhido. O modelo (~116 MB) baixa uma vez e fica em cache. Sem WebGPU (ou na demo), a análise usa bandas de frequência.</div>`
          : ''
      }
      <div class="actions">
        <button class="btn primary" id="demo-btn">${copy.demo}</button>
        <span class="hint">64 s sintetizados em código, sem arquivo</span>
      </div>
      <div class="library" id="library"><div class="lib-empty">Carregando sua biblioteca…</div></div>
      <div class="classes">${classChips()}</div>
      <div class="controls">${copy.controls}</div>
    </div>`;

  for (const tab of overlay.querySelectorAll<HTMLButtonElement>('.mode-tab')) {
    tab.addEventListener('click', () => {
      const m = tab.dataset.mode as Mode;
      if (m === mode) return;
      mode = m;
      showMenu(errorText);
    });
  }
  const demoBtn = overlay.querySelector('#demo-btn') as HTMLButtonElement;
  demoBtn.addEventListener('click', () => void loadDemo());
  const fileInput = overlay.querySelector('#file-input') as HTMLInputElement;
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files ?? []);
    if (files.length > 0) void openFiles(files);
  });
  const drop = overlay.querySelector('#drop') as HTMLElement;
  drop.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('label')) return;
    fileInput.click();
  });
  void renderLibrary();
}

// ---------- biblioteca de músicas (IndexedDB, com stems salvos) ----------
async function renderLibrary(): Promise<void> {
  const wrap = overlay.querySelector('#library') as HTMLElement | null;
  if (!wrap) return;
  if (!librarySupported()) {
    wrap.innerHTML = '';
    return;
  }
  let items: LibraryMeta[] = [];
  try {
    items = await listLibrary();
  } catch (err) {
    console.warn('Biblioteca:', err);
    items = [];
  }
  if (!overlay.contains(wrap)) return; // o menu já mudou
  const totalMb = items.reduce((acc, m) => acc + m.bytes, 0) / (1024 * 1024);
  const head = `<div class="lib-head"><b>SUAS MÚSICAS</b><span>${
    items.length === 0
      ? 'cada música que você carrega fica salva aqui, com os instrumentos já separados'
      : `${items.length} ${items.length === 1 ? 'música' : 'músicas'} · ${totalMb.toFixed(0)} MB no navegador`
  }</span></div>${libraryNote ? `<div class="lib-note">${escapeHtml(libraryNote)}</div>` : ''}`;
  if (items.length === 0) {
    wrap.innerHTML = `${head}<div class="lib-empty">Nenhuma música salva ainda — arraste um arquivo ou escolha um acima.</div>`;
    return;
  }
  wrap.innerHTML = `${head}<div class="lib-list">${items
    .map(
      (m) => `
    <div class="lib-item">
      <button class="lib-play" data-id="${escapeHtml(m.id)}" title="Jogar sem separar os instrumentos de novo">
        <span class="lib-icon">▶</span>
        <span class="lib-info"><b>${escapeHtml(m.name)}</b><span>${fmtTime(m.duration)} · ${
          m.hasStems ? '<em class="lib-badge">IA · 6 stems salvos</em>' : 'análise por bandas (sem stems de IA)'
        }</span></span>
      </button>
      <button class="lib-redo" data-redo="${escapeHtml(m.id)}" title="${
        m.hasStems ? 'Separar os instrumentos de novo' : 'Separar os instrumentos com IA'
      }" aria-label="Separar ${escapeHtml(m.name)} com IA">${m.hasStems ? '↻' : 'IA'}</button>
      <button class="lib-del" data-del="${escapeHtml(m.id)}" title="Remover da biblioteca" aria-label="Remover ${escapeHtml(
        m.name,
      )}">×</button>
    </div>`,
    )
    .join('')}</div>`;
  for (const btn of wrap.querySelectorAll<HTMLButtonElement>('.lib-play')) {
    btn.addEventListener('click', () => void playFromLibrary(btn.dataset.id ?? ''));
  }
  for (const btn of wrap.querySelectorAll<HTMLButtonElement>('.lib-redo')) {
    btn.addEventListener('click', () => void playFromLibrary(btn.dataset.redo ?? '', true));
  }
  for (const btn of wrap.querySelectorAll<HTMLButtonElement>('.lib-del')) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void removeFromLibrary(btn.dataset.del ?? '');
    });
  }
}

async function playFromLibrary(id: string, separateAgain = false): Promise<void> {
  if (phase === 'loading' || !id) return;
  showLoading('Abrindo da sua biblioteca…');
  await sleep(30);
  let item = null;
  try {
    item = await loadTrackFromLibrary(id);
  } catch (err) {
    console.warn('Biblioteca:', err);
  }
  if (!item) {
    showMenu('Não encontrei essa música na biblioteca — tente carregar o arquivo de novo.');
    return;
  }
  // Já tem stems salvos: pula decodificação e Demucs; toca direto
  if (item.stems && !separateAgain) {
    await startTrack(item.samples, item.meta.name, item.meta.seed, { preloadedStems: item.stems });
    return;
  }
  // Sem stems (importada em lote) ou a pedido (botão IA/↻): separa a partir do áudio salvo.
  // Ele é mono, então o resultado fica um pouco abaixo de separar o arquivo original em estéreo.
  const gpu = await detectWebGpu();
  const canSeparate = gpu || separateAgain;
  const mono = canSeparate ? resampleMono(item.samples, ANALYSIS_SAMPLE_RATE, STEM_SAMPLE_RATE) : null;
  await startTrack(item.samples, item.meta.name, item.meta.seed, {
    stereo: mono ? { left: mono, right: mono, sampleRate: STEM_SAMPLE_RATE } : null,
    savedId: id,
    allowCpu: separateAgain,
    keepSaved: item.stems !== null,
  });
}

async function removeFromLibrary(id: string): Promise<void> {
  if (!id) return;
  try {
    await deleteTrackFromLibrary(id);
  } catch (err) {
    console.warn('Biblioteca:', err);
  }
  void renderLibrary();
}

function showLoading(text: string): void {
  setPhase('loading');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `<div class="screen loading"><div class="spinner"></div><div class="loading-text">${text}</div></div>`;
}

function showArm(name: string): void {
  setPhase('arm');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen card-screen">
      <div class="eyebrow">música analisada</div>
      <h2>${escapeHtml(name)}</h2>
      <p class="tagline">O navegador pediu um clique para liberar o som.</p>
      <button class="btn primary big" id="arm-btn">▶ Começar</button>
    </div>`;
  (overlay.querySelector('#arm-btn') as HTMLButtonElement).addEventListener('click', () => {
    void startPlayback();
  });
}

function showPause(): void {
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen card-screen">
      <div class="eyebrow">${mode === 'sandbox' ? 'pausa · modo teste' : 'pausa'}</div>
      <h2>Respirando…</h2>
      <p class="tagline">${escapeHtml(currentName)}${mode === 'sandbox' ? ' — ao recomeçar, o laboratório volta para a classe assinatura.' : ''}</p>
      <div class="btn-col">
        <button class="btn primary" id="resume-btn">Continuar</button>
        <button class="btn ghost" id="restart-btn">Recomeçar</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
    </div>`;
  (overlay.querySelector('#resume-btn') as HTMLButtonElement).addEventListener('click', () => void resumeGame());
  (overlay.querySelector('#restart-btn') as HTMLButtonElement).addEventListener('click', () => void restartRun());
  (overlay.querySelector('#menu-btn') as HTMLButtonElement).addEventListener('click', () => toMenu());
}

function showResult(g: GameState): void {
  const won = g.status === 'won';
  const accuracy = g.stats.shotsFired > 0 ? Math.round((g.stats.hits / g.stats.shotsFired) * 100) : 0;
  const killsChips = ENEMY_ORDER.map((c) => {
    const d = ENEMIES[c];
    return `<div class="res-chip" style="--c:${d.color}"><b>${g.stats.killsByClass[c]}</b><span>${d.label}</span></div>`;
  }).join('');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen result ${won ? 'won' : 'lost'}">
      <div class="eyebrow">${won ? 'você atravessou a música inteira' : 'a música te venceu'}</div>
      <h2>${won ? 'VITÓRIA' : 'FIM DA LINHA'}</h2>
      <div class="result-score"><span>PONTOS</span><b>${g.stats.score.toLocaleString('pt-BR')}</b></div>
      <div class="result-grid">
        <div><span>Abates</span><b>${g.stats.kills}</b></div>
        <div><span>Precisão</span><b>${accuracy}%</b></div>
        <div><span>Dano sofrido</span><b>${g.stats.damageTaken}</b></div>
        <div><span>Tempo</span><b>${fmtTime(g.time)} / ${fmtTime(g.timeline.duration)}</b></div>
      </div>
      <div class="res-chips">${killsChips}</div>
      <div class="btn-row">
        <button class="btn primary" id="again-btn">Jogar de novo</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      <div class="controls">${escapeHtml(currentName)}</div>
    </div>`;
  (overlay.querySelector('#again-btn') as HTMLButtonElement).addEventListener('click', () => void restartRun());
  (overlay.querySelector('#menu-btn') as HTMLButtonElement).addEventListener('click', () => toMenu());
}

function showBossResult(state: PlatformState): void {
  const boss = state.boss;
  if (!boss) return;
  const won = state.status === 'won';
  const accuracy = state.stats.shotsFired > 0 ? Math.round((state.stats.hits / state.stats.shotsFired) * 100) : 0;
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen result ${won ? 'won' : 'lost'}">
      <div class="eyebrow">${won ? 'você venceu A MÚSICA' : 'A MÚSICA te venceu'}</div>
      <h2>${won ? 'CHEFE DERROTADO' : 'FIM DA LINHA'}</h2>
      <div class="result-score"><span>PONTOS</span><b>${state.stats.score.toLocaleString('pt-BR')}</b></div>
      <div class="result-grid">
        <div><span>Fase alcançada</span><b>${boss.phaseIndex + 1} / ${state.timeline.sections.length}</b></div>
        <div><span>Vida do chefe</span><b>${Math.ceil(boss.hp)} / ${boss.maxHp}</b></div>
        <div><span>Dano sofrido</span><b>${state.stats.damageTaken}</b></div>
        <div><span>Precisão</span><b>${accuracy}%</b></div>
        <div><span>Tempo</span><b>${fmtTime(state.time)}</b></div>
        <div><span>Música</span><b>${fmtTime(state.timeline.duration)}</b></div>
      </div>
      <div class="btn-row">
        <button class="btn primary" id="again-btn">Lutar de novo</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      <div class="controls">${escapeHtml(currentName)}</div>
    </div>`;
  (overlay.querySelector('#again-btn') as HTMLButtonElement).addEventListener('click', () => void restartRun());
  (overlay.querySelector('#menu-btn') as HTMLButtonElement).addEventListener('click', () => toMenu());
}

function showPlatformResult(state: PlatformState): void {
  if (state.boss) {
    showBossResult(state);
    return;
  }
  const won = state.status === 'won';
  const accuracy =
    state.stats.shotsFired > 0 ? Math.round((state.stats.hits / state.stats.shotsFired) * 100) : 0;
  const sig = signatureOf(state.timeline);
  const sigDef = ENEMIES[sig.cls];
  const killsChips = ENEMY_ORDER.map((c) => {
    const d = ENEMIES[c];
    return `<div class="res-chip${c === sig.cls ? ' is-sig' : ''}" style="--c:${d.color}"><b>${state.stats.killsByClass[c]}</b><span>${d.label}${
      c === sig.cls ? ' ★' : ''
    }</span></div>`;
  }).join('');
  const relicChips = ABILITY_ORDER.map((id) => {
    const ab = ABILITIES[id];
    const owned = state.abilities[id];
    return `<div class="res-chip ${owned ? '' : 'off'}" style="--c:${ab.color}"><b>${owned ? ab.glyph : '·'}</b><span>${ab.label}</span></div>`;
  }).join('');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen result ${won ? 'won' : 'lost'}">
      <div class="eyebrow">${won ? 'você atravessou a música inteira' : 'a música te venceu'}</div>
      <h2>${won ? 'VITÓRIA' : 'FIM DA LINHA'}</h2>
      <div class="result-score"><span>PONTOS</span><b>${state.stats.score.toLocaleString('pt-BR')}</b></div>
      <div class="result-grid">
        <div><span>Salas visitadas</span><b>${state.stats.roomsVisited} / ${state.world.rooms.length}</b></div>
        <div><span>Sigilos</span><b>${state.stats.relics} / ${RELIC_ORDER.length}</b></div>
        <div><span>Abates</span><b>${state.stats.kills}</b></div>
        <div><span>Precisão</span><b>${accuracy}%</b></div>
        <div><span>Dano sofrido</span><b>${state.stats.damageTaken}</b></div>
        <div><span>Tempo</span><b>${fmtTime(state.time)}</b></div>
        <div><span>Classe assinatura</span><b style="color:${sigDef.color}">★ ${sigDef.label}${sig.vocal ? ' (voz)' : ''}</b></div>
      </div>
      <div class="res-chips">${relicChips}</div>
      <div class="res-chips">${killsChips}</div>
      <div class="btn-row">
        <button class="btn primary" id="again-btn">Jogar de novo</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      <div class="controls">${escapeHtml(currentName)}</div>
    </div>`;
  (overlay.querySelector('#again-btn') as HTMLButtonElement).addEventListener('click', () => void restartRun());
  (overlay.querySelector('#menu-btn') as HTMLButtonElement).addEventListener('click', () => toMenu());
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- fluxo ----------
async function loadDemo(): Promise<void> {
  if (phase === 'loading') return;
  showLoading('Sintetizando a faixa demo…');
  await sleep(40);
  const samples = createDemoTrack();
  // A demo é sintetizada com os instrumentos já separados por banda: não precisa de IA nem biblioteca
  await startTrack(samples, 'Faixa demo — 120 BPM', 0x5eed, {});
}

const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i;

function looksLikeAudio(file: File): boolean {
  return /^audio\//.test(file.type) || AUDIO_EXT_RE.test(file.name);
}

/**
 * Entrada de arquivos (seletor ou arrastar-e-soltar): 1 arquivo joga na hora;
 * vários são importados em lote para a biblioteca (decodifica e salva todos,
 * depois volta ao menu para escolher qual tocar).
 */
async function openFiles(fileList: File[]): Promise<void> {
  if (phase === 'loading' || fileList.length === 0) return;
  if (fileList.length === 1) {
    await loadFile(fileList[0]!);
    return;
  }
  const valid = fileList.filter((f) => looksLikeAudio(f) && f.size <= MAX_AUDIO_BYTES);
  const rejected = fileList.length - valid.length;
  if (valid.length === 0) {
    showMenu('Nenhum desses arquivos parece áudio (ou passa de 80 MB). Use MP3, WAV, OGG, M4A, FLAC ou OPUS.');
    return;
  }
  if (valid.length === 1) {
    await loadFile(valid[0]!);
    return;
  }
  await importFiles(valid, rejected);
}

/** Lote: decodifica e grava cada música na biblioteca, com progresso e resumo. */
async function importFiles(files: File[], rejected: number): Promise<void> {
  if (!librarySupported()) {
    // sem IndexedDB não há onde guardar o lote: carrega o primeiro normalmente
    await loadFile(files[0]!);
    return;
  }
  const total = files.length;
  let saved = 0;
  let skipped = 0;
  const failed: string[] = [];
  for (let i = 0; i < total; i++) {
    const file = files[i]!;
    showLoading(`Importando ${i + 1} de ${total}: "${escapeHtml(file.name)}"…`);
    await sleep(20);
    try {
      const id = trackId(file.name, file.size);
      const existing = await getLibraryMeta(id);
      if (existing) {
        skipped++;
        continue;
      }
      const decoded = await decodeAudioFile(file);
      if (decoded.samples.length < ANALYSIS_SAMPLE_RATE * 3) {
        failed.push(`${file.name} (menos de 3 s)`);
        continue;
      }
      await saveTrackToLibrary({
        id,
        name: file.name,
        duration: decoded.samples.length / ANALYSIS_SAMPLE_RATE,
        seed: hashName(file.name + file.size),
        samples: decoded.samples,
        stems: null,
      });
      saved++;
    } catch (err) {
      console.warn('Importação falhou:', file.name, err);
      failed.push(file.name);
    }
  }
  const parts: string[] = [];
  if (saved > 0) parts.push(`${saved} ${saved === 1 ? 'música adicionada' : 'músicas adicionadas'} à biblioteca`);
  if (skipped > 0) parts.push(`${skipped} já ${skipped === 1 ? 'estava' : 'estavam'} na biblioteca`);
  if (rejected > 0) parts.push(`${rejected} ${rejected === 1 ? 'ignorado' : 'ignorados'} (não parece áudio ou passa de 80 MB)`);
  if (failed.length > 0) parts.push(`falhou: ${failed.join(', ')}`);
  libraryNote =
    parts.join(' · ') +
    (saved > 0
      ? '. Clique em uma música para jogar; use "IA" (ou ↻) para separar os instrumentos depois.'
      : '.');
  showMenu();
}

async function loadFile(file: File): Promise<void> {
  if (phase === 'loading') return;
  if (!looksLikeAudio(file)) {
    showMenu('Esse arquivo não parece áudio. Use MP3, WAV, OGG, M4A, FLAC ou OPUS.');
    return;
  }
  if (file.size > MAX_AUDIO_BYTES) {
    showMenu('Arquivo muito grande (mais de 80 MB).');
    return;
  }
  const id = trackId(file.name, file.size);
  // Já está na biblioteca COM os instrumentos separados? Toca na hora, sem Demucs de novo.
  try {
    if (librarySupported()) {
      const meta = await getLibraryMeta(id);
      if (meta?.hasStems) {
        showLoading(`Abrindo “${escapeHtml(file.name)}” da biblioteca…`);
        await sleep(30);
        const saved = await loadTrackFromLibrary(id);
        if (saved) {
          await startTrack(saved.samples, saved.meta.name, saved.meta.seed, { preloadedStems: saved.stems });
          return;
        }
      }
    }
  } catch (err) {
    console.warn('Biblioteca:', err);
  }
  showLoading(`Decodificando “${escapeHtml(file.name)}”…`);
  await sleep(40);
  try {
    const decoded = await decodeAudioFile(file);
    await startTrack(decoded.samples, file.name, hashName(file.name + file.size), {
      stereo: decoded.stereo,
      savedId: id,
    });
  } catch (err) {
    showMenu(err instanceof Error ? escapeHtml(err.message) : 'Não consegui carregar esse arquivo.');
  }
}

// ---------- separação por IA (Demucs 6 stems via WebGPU) ----------
function showSeparationUi(cpu: boolean): void {
  setPhase('loading');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen loading sep-screen">
      <div class="eyebrow">separação por IA · roda no seu navegador</div>
      <h2>Ouvindo os instrumentos…</h2>
      <div class="sep-track"><div class="sep-fill" id="sep-fill"></div></div>
      <div class="loading-text" id="sep-detail">Preparando o modelo Demucs…</div>
      <p class="tagline sep-note">O Demucs separa a música em <b>6 stems</b> (bateria, baixo, outros, voz, guitarra e piano): é isso que faz cada classe reagir só ao próprio instrumento e o modo teste tocar só o stem escolhido. O modelo (~116 MB, Demucs MIT) baixa uma vez e fica em cache — o áudio não sai do seu computador.</p>
      ${
        cpu
          ? '<p class="tagline sep-note"><b>Rodando na CPU (WASM):</b> é bem mais lento que na WebGPU — deixe rodar ou pule para a análise por frequência.</p>'
          : ''
      }
      <div class="btn-row"><button class="btn ghost" id="sep-skip">Pular e jogar com análise por frequência</button></div>
    </div>`;
}

function updateSepProgress(p: SeparationProgress): void {
  const fill = overlay.querySelector('#sep-fill') as HTMLElement | null;
  const detail = overlay.querySelector('#sep-detail') as HTMLElement | null;
  if (!fill || !detail) return;
  const frac =
    p.stage === 'download' ? p.value * 0.25 : p.stage === 'compile' ? 0.25 + p.value * 0.05 : 0.3 + p.value * 0.7;
  fill.style.width = `${Math.max(3, Math.round(frac * 100))}%`;
  detail.textContent = p.detail;
}

/** Roda a separação com tela de progresso + botão de pular. Devolve null se pulada/falhou. */
function runSeparationWithUi(
  stereo: DecodedStereo,
  plan: readonly DemucsBackend[],
): Promise<SeparationResult | null> {
  showSeparationUi(plan.includes('wasm'));
  const job = separateStems(stereo.left, stereo.right, updateSepProgress, { plan });
  return new Promise<SeparationResult | null>((resolve) => {
    let finished = false;
    const finish = (v: SeparationResult | null) => {
      if (finished) return;
      finished = true;
      resolve(v);
    };
    const skip = overlay.querySelector('#sep-skip') as HTMLButtonElement | null;
    skip?.addEventListener('click', () => {
      job.cancel();
      finish(null);
    });
    job.promise.then((res) => finish(res)).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('Separação por IA falhou; usando análise por frequência:', msg);
      aiFallbackNote = `IA indisponível (${msg}) — usando análise por frequência`;
      finish(null);
    });
  });
}

interface StartOpts {
  /** Estéreo 44,1 kHz do arquivo recém-decodificado (entrada do Demucs). */
  stereo?: DecodedStereo | null;
  /** Stems já salvos na biblioteca: pula a separação por IA. */
  preloadedStems?: StemMap | null;
  /** ID da biblioteca para gravar (ou atualizar) a música e os stems ao final. */
  savedId?: string | null;
  /** Separa mesmo sem WebGPU, na CPU (lento): só quando o jogador pede. */
  allowCpu?: boolean;
  /** Já há stems bons salvos: se a nova separação falhar, não os apaga. */
  keepSaved?: boolean;
}

/** Refaz a leitura das batidas a partir dos instrumentos separados (fora da thread da página). */
async function readStems(base: Timeline, samples: Float32Array, stems: StemMap, stemRate: number): Promise<Timeline> {
  showLoading('Lendo a batida de cada instrumento…');
  return analyze({ kind: 'stems', base, samples, stems, rate: ANALYSIS_SAMPLE_RATE, stemRate });
}

async function startTrack(
  samples: Float32Array,
  name: string,
  baseSeed: number,
  opts: StartOpts = {},
): Promise<void> {
  if (samples.length < ANALYSIS_SAMPLE_RATE * 3) {
    showMenu('Música muito curta — precisa de pelo menos 3 segundos.');
    return;
  }
  showLoading('Analisando a música…');
  await sleep(40);
  let baseTl: Timeline;
  try {
    baseTl = await analyze({ kind: 'mix', samples, rate: ANALYSIS_SAMPLE_RATE });
  } catch {
    showMenu('Não consegui analisar este áudio.');
    return;
  }

  // Identificação dos instrumentos: stems salvos > separação por IA (Demucs) > bandas.
  let finalTl = baseTl;
  analysisSource = 'bands';
  aiFallbackNote = null;
  let stemMap: StemMap | null = null;
  const stereo = opts.stereo ?? null;
  if (opts.preloadedStems) {
    stemMap = opts.preloadedStems;
    finalTl = await readStems(baseTl, samples, stemMap, STEM_SAMPLE_RATE);
    analysisSource = 'ai';
  } else if (stereo) {
    // WebGPU de verdade (requestAdapter), não só a presença de navigator.gpu.
    // Sem fallback automático para CPU: WASM só quando o jogador pediu (`allowCpu`).
    const gpu = await detectWebGpu();
    if (gpu || opts.allowCpu) {
      const plan: DemucsBackend[] = gpu ? ['webgpu'] : ['wasm'];
      const res = await runSeparationWithUi(stereo, plan);
      if (res) {
        // uma classe por stem: drums→Drummer, bass→Basser, guitar→Guiter, other→Synth, vocals→Vocal, piano→Piano
        stemMap = {
          drums: res.stems.drums,
          bass: res.stems.bass,
          other: res.stems.other,
          vocals: res.stems.vocals,
          guitar: res.stems.guitar,
          piano: res.stems.piano,
        };
        finalTl = await readStems(baseTl, samples, stemMap, res.sampleRate);
        analysisSource = 'ai';
        console.info(
          `Demucs (${res.backend}): 6 stems em ${(res.elapsedMs / 1000).toFixed(1)}s, resíduo ${res.residualDb} dB (${res.sampleRate} Hz)`,
        );
        if (res.warnings.length > 0) console.warn('Demucs avisos:', res.warnings.join('; '));
      }
    } else {
      aiFallbackNote = 'WebGPU indisponível neste navegador — usando análise por frequência';
    }
  } else if (!opts.preloadedStems && opts.savedId) {
    aiFallbackNote = 'Música salva sem stems de IA — análise por frequência (use o botão "IA" na biblioteca para separar)';
  }

  // Arquivo novo: grava a música + stems na biblioteca para não separar de novo depois.
  // A biblioteca preserva stems já salvos quando `stems` vem null (não destrutivo).
  if (opts.savedId && !opts.preloadedStems && librarySupported() && (stemMap || !opts.keepSaved)) {
    try {
      showLoading('Salvando na sua biblioteca…');
      await sleep(20);
      await saveTrackToLibrary({
        id: opts.savedId,
        name,
        duration: samples.length / ANALYSIS_SAMPLE_RATE,
        seed: baseSeed,
        samples,
        stems: stemMap,
      });
      libraryNote = null;
    } catch (err) {
      console.warn('Não consegui salvar na biblioteca:', err);
      libraryNote = 'Não consegui salvar na biblioteca (armazenamento cheio ou bloqueado?). A música ainda vai tocar.';
    }
  }

  const a = ensureAudio();
  await a.resume();
  a.load(samples);
  a.loadStems(stemMap ? stemsToChannelAudio(stemMap) : null, STEM_SAMPLE_RATE);
  timeline = finalTl;
  currentSamples = samples;
  currentName = name;
  seedBase = baseSeed;
  attempts = 0;
  hudTrack.textContent = name;
  platformHud.setTrack(name);
  platformHud.setAnalysisSource(analysisSource, aiFallbackNote);
  if (a.state !== 'running') {
    showArm(name);
    return;
  }
  beginRun();
}

async function startPlayback(): Promise<void> {
  if (!audio) return;
  await audio.resume();
  if (audio.state !== 'running') {
    showArm(currentName);
    return;
  }
  beginRun();
}

function beginRun(): void {
  if (!timeline || !audio || !currentSamples) return;
  attempts++;
  const seed = (seedBase + attempts * 7919) >>> 0;
  input.resetTransient();
  audio.load(currentSamples);
  audio.setIsolation(null);
  stepAcc = 0;
  if (isPlatformMode(mode)) {
    game = null;
    pstate =
      mode === 'boss'
        ? createBossGame(timeline, { seed })
        : createPlatformGame(timeline, {
            seed,
            sandbox: mode === 'sandbox',
            // com stems de IA o laboratório não força canal/metrônomo: só toca o que o instrumento toca
            sandboxMetronome: analysisSource !== 'ai',
          });
    platformRenderer.reset();
    // a música inteira toca do início ao fim (em loop completo), sem cortar por sala
    audio.playLoopAll();
    if (mode === 'sandbox') {
      // começa já mostrando a classe assinatura da música; o painel permite trocar
      setSandboxClass(pstate, signatureOf(timeline).cls);
      updateSandboxPanel();
    }
    syncSandboxIsolation();
  } else {
    pstate = null;
    game = createGame(timeline, { seed });
    renderer.reset();
    audio.setIsolation(null);
    audio.playFrom(0);
  }
  setPhase('playing');
  hideOverlay();
  lastFrame = performance.now();
}

async function pauseGame(): Promise<void> {
  if (phase !== 'playing' || !audio) return;
  setPhase('paused');
  await audio.pause();
  input.resetTransient();
  showPause();
}

async function resumeGame(): Promise<void> {
  if (phase !== 'paused' || !audio) return;
  await audio.resume();
  setPhase('playing');
  hideOverlay();
  lastFrame = performance.now();
}

async function restartRun(): Promise<void> {
  if (!timeline || !currentSamples) return;
  const a = ensureAudio();
  await a.resume();
  if (a.state !== 'running') {
    showArm(currentName);
    return;
  }
  beginRun();
}

function toMenu(): void {
  audio?.stop();
  audio?.setIsolation(null);
  audio?.loadStems(null);
  game = null;
  pstate = null;
  timeline = null;
  currentSamples = null;
  analysisSource = 'bands';
  aiFallbackNote = null;
  platformHud.setAnalysisSource('bands', null);
  showMenu();
}

function onRunEnd(g: GameState): void {
  setPhase('ended');
  input.resetTransient();
  if (audio && g.status === 'dead') audio.stop();
  showResult(g);
}

function onPlatformEnd(state: PlatformState): void {
  setPhase('ended');
  input.resetTransient();
  // vitória ou morte encerram a faixa (o resultado aparece com o SFX de fim)
  if (audio) audio.stop();
  showPlatformResult(state);
}

input.onPause = () => {
  if (phase === 'playing') void pauseGame();
  else if (phase === 'paused') void resumeGame();
};
// atalhos do laboratório: 1–5 escolhem a classe, 0 limpa a sala
window.addEventListener('keydown', (e) => {
  if (phase !== 'playing' || mode !== 'sandbox' || !pstate?.sandbox || e.repeat) return;
  if (e.code === 'Digit0' || e.code === 'Numpad0') {
    pickSandboxClass(null);
    return;
  }
  const m = /^(?:Digit|Numpad)([1-6])$/.exec(e.code);
  if (!m) return;
  const cls = ENEMY_ORDER[Number(m[1]) - 1];
  if (cls) pickSandboxClass(cls);
});
input.onAnyGesture = () => {
  if (phase === 'playing' && audio && audio.state === 'suspended') void audio.resume();
};

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = phase === 'menu' ? 'copy' : 'none';
  if (phase === 'menu') overlay.querySelector('#drop')?.classList.add('dragging');
});
window.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) overlay.querySelector('#drop')?.classList.remove('dragging');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  if (phase !== 'menu') return;
  overlay.querySelector('#drop')?.classList.remove('dragging');
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (files.length > 0) void openFiles(files);
});

// ---------- HUD ----------
function updateHud(g: GameState): void {
  if (!timeline) return;
  const p = g.player;
  const hpPct = Math.max(0, (100 * p.hp) / p.maxHp);
  hudHpFill.style.width = `${hpPct.toFixed(1)}%`;
  hudHpFill.classList.toggle('low', hpPct < 30);
  hudHpText.textContent = String(Math.ceil(p.hp));
  hudScore.textContent = g.stats.score.toLocaleString('pt-BR');
  if (g.combo >= 2) {
    hudCombo.textContent = `COMBO ${g.combo}`;
    hudCombo.classList.add('show');
  } else {
    hudCombo.classList.remove('show');
  }
  const frame = frameAt(timeline, g.time);
  const section = sectionAt(timeline, g.time);
  hudSection.textContent = SECTION_LABEL[section.label] ?? section.label.toUpperCase();
  hudSection.dataset.label = section.label;
  hudTime.textContent = `${fmtTime(g.time)} / ${fmtTime(g.timeline.duration)}`;
  hudKills.textContent = `${g.stats.kills} ${g.stats.kills === 1 ? 'abate' : 'abates'}`;
  for (const c of CHANNEL_IDS) {
    const el = channelEls.get(c);
    if (!el) continue;
    el.fill.style.width = `${Math.round(frame.intensity[c] * 100)}%`;
    const active = frame.active[c];
    el.root.classList.toggle('is-active', active);
    el.root.classList.toggle('is-onset', frame.onset[c] > 0.05);
    const stateEl = el.root.querySelector('.ch-state') as HTMLElement | null;
    if (stateEl) stateEl.textContent = active ? 'ATIVO' : '—';
  }
}

function handleSfx(events: SimEvent[]): void {
  if (!audio) return;
  for (const ev of events) {
    if (ev.type === 'shoot') audio.playSfx('shoot');
    else if (ev.type === 'hit') audio.playSfx('hit');
    else if (ev.type === 'kill') audio.playSfx('kill');
    else if (ev.type === 'hurt') audio.playSfx('hurt');
    else if (ev.type === 'dash') audio.playSfx('dash');
    else if (ev.type === 'enemyShoot') audio.playSfx('enemyShoot');
    else if (ev.type === 'win') audio.playSfx('win');
    else if (ev.type === 'lose') audio.playSfx('lose');
  }
}

function handlePlatformSfx(events: PlatformEvent[]): void {
  if (!audio) return;
  for (const ev of events) {
    if (ev.type === 'shoot') audio.playSfx('shoot');
    else if (ev.type === 'hit') audio.playSfx('hit');
    else if (ev.type === 'kill') audio.playSfx('kill');
    else if (ev.type === 'hurt') audio.playSfx('hurt');
    else if (ev.type === 'dash') audio.playSfx('dash');
    else if (ev.type === 'jump') audio.playSfx('jump');
    else if (ev.type === 'stomp') audio.playSfx('stomp');
    else if (ev.type === 'blast') audio.playSfx('blast');
    else if (ev.type === 'sword') audio.playSfx('swing');
    else if (ev.type === 'relic') audio.playSfx('relic');
    else if (ev.type === 'gate') audio.playSfx('gate');
    else if (ev.type === 'enemyShoot') audio.playSfx('enemyShoot');
    else if (ev.type === 'takeoff') audio.playSfx('takeoff');
    else if (ev.type === 'rush') audio.playSfx('rush');
    else if (ev.type === 'slam') audio.playSfx('slam');
    else if (ev.type === 'bossStrike') audio.playSfx(ev.kind === 'column' || ev.kind === 'chord' ? 'slam' : 'enemyShoot');
    else if (ev.type === 'bossHit') audio.playSfx('hit');
    else if (ev.type === 'bossDown') audio.playSfx('kill');
    else if (ev.type === 'win') audio.playSfx('win');
    else if (ev.type === 'lose') audio.playSfx('lose');
  }
}

// ---------- loop ----------
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;

  if (phase === 'playing' && mode === 'arena' && game && audio && timeline) {
    const target = audio.time;
    let steps = 0;
    while (game.time + DT <= target + 1e-4 && game.status === 'playing' && steps < 8) {
      const mw = renderer.screenToWorld(input.mouseClientX, input.mouseClientY);
      const inp = input.sample(mw.x, mw.y);
      stepGame(game, DT, inp);
      steps++;
      if (game.events.length > 0) {
        renderer.handleEvents(game.events);
        handleSfx(game.events);
      }
      if (game.status !== 'playing') {
        onRunEnd(game);
        break;
      }
    }
  } else if (phase === 'playing' && isPlatformMode(mode) && pstate && audio && timeline) {
    stepAcc += dt;
    let steps = 0;
    while (stepAcc >= DT && steps < 6 && pstate.status === 'playing') {
      stepAcc -= DT;
      const mw = platformRenderer.screenToWorld(input.mouseClientX, input.mouseClientY);
      const inp = input.samplePlatform(mw.x, mw.y);
      stepPlatform(pstate, DT, inp, audio.time);
      steps++;
      if (pstate.events.length > 0) {
        platformRenderer.handleEvents(pstate.events, pstate);
        handlePlatformSfx(pstate.events);
      }
      if (pstate.status !== 'playing') {
        onPlatformEnd(pstate);
        break;
      }
    }
    if (stepAcc > 0.25) stepAcc = 0;
  }

  if (isPlatformMode(mode) && pstate) {
    const mw = platformRenderer.screenToWorld(input.mouseClientX, input.mouseClientY);
    const mtime = audio ? audio.time : 0;
    // laboratório SEM stems (análise por bandas): no Drummer o áudio isolado abre no
    // transiente e fecha entre batidas. Com stems de IA toca a bateria separada de verdade.
    if (
      mode === 'sandbox' &&
      audio &&
      !audio.hasStems &&
      pstate.sandbox &&
      phase === 'playing' &&
      pstate.sandboxClass === 'drummer'
    ) {
      const fr = frameAt(pstate.timeline, mtime);
      sandboxBeatEnv = Math.max(fr.onset.drummer, sandboxBeatEnv * 0.84);
      audio.setIsolationGate(0.05 + Math.min(1.15, sandboxBeatEnv * 2.4));
    }
    platformRenderer.render(pstate, mw, dt, phase !== 'playing', mtime);
    platformHud.update(pstate, mtime);
  } else if (mode === 'arena' && game) {
    const mw = renderer.screenToWorld(input.mouseClientX, input.mouseClientY);
    renderer.render(game, mw, dt, phase !== 'playing');
    updateHud(game);
  }
}

showMenu();
requestAnimationFrame(frame);

// Hook de inspeção/depuração apenas em desenvolvimento (não vai para o build)
if (import.meta.env.DEV) {
  const keyLog: Array<Record<string, unknown>> = [];
  const logKey = (type: string) => (e: KeyboardEvent) => {
    keyLog.push({
      type,
      code: e.code,
      key: e.key,
      keyCode: e.keyCode,
      which: e.which,
      repeat: e.repeat,
      t: Math.round(performance.now()),
    });
    if (keyLog.length > 80) keyLog.shift();
  };
  window.addEventListener('keydown', logKey('down'), true);
  window.addEventListener('keyup', logKey('up'), true);
  (window as unknown as Record<string, unknown>).__audiomancer = {
    /** Últimos eventos de teclado (diagnóstico em dev). */
    get keys() {
      return keyLog;
    },
    get input() {
      return input;
    },
    get game() {
      return game;
    },
    get platform() {
      return pstate;
    },
    get phase() {
      return phase;
    },
    get mode() {
      return mode;
    },
    get timeline() {
      return timeline;
    },
    get audio() {
      return audio;
    },
    get samples() {
      return currentSamples;
    },
    get hasAudioStems() {
      return audio?.hasStems ?? false;
    },
    get analysisSource() {
      return analysisSource;
    },
    /** Tabela de movesets/IA (mutável no console para ajustes ao vivo em dev). */
    moveset: MOVESET,
    get aiFallbackNote() {
      return aiFallbackNote;
    },
  };
}

