import { ANALYSIS_SAMPLE_RATE, signatureOf } from '../core/analysis';
import { createDemoTrack } from '../core/demo-track';
import { MusicClock } from '../core/musicClock';
import { beatsOf, pulseAt } from '../core/rhythm';
import { ENEMIES, ENEMY_ORDER } from '../core/enemies';
import { ABILITIES, ABILITY_ORDER, RELIC_ORDER } from '../core/platformWorld';
import {
  createBossGame,
  createPlatformGame,
  resyncMusic,
  setSandboxClass,
  stepPlatform,
  type PlatformEvent,
  type PlatformState,
} from '../core/platformSim';
import { createGame, stepGame, type GameState, type SimEvent } from '../core/sim';
import { MOVESET } from '../core/movesetConfig';
import { STEM_SAMPLE_RATE, type StemMap } from '../core/stemAnalysis';
import type { ChannelId, Timeline } from '../core/types';
import { separateStems, supportsWebGpu, type SeparationProgress, type SeparationResult } from '../ml/demucsClient';
import { analyzeMix, analyzeStems } from './analysisClient';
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
import { BOSS_DODGE, Hud, SECTION_LABEL, fmtTime } from './hud';
import { PlatformRenderer } from './platformRender';
import { Renderer } from './render';
import { settings, updateSettings } from './settings';
import '../style.css';

type Phase = 'menu' | 'loading' | 'arm' | 'playing' | 'paused' | 'ended';
type Mode = 'platform' | 'arena' | 'sandbox' | 'boss';

/** Plataforma, boss e laboratório compartilham renderizador, HUD e simulação. */
function isPlatformMode(m: Mode): boolean {
  return m === 'platform' || m === 'sandbox' || m === 'boss';
}

const DT = 1 / 60;
const canvas = document.getElementById('stage') as HTMLCanvasElement;
const overlay = document.getElementById('overlay') as HTMLElement;
const renderer = new Renderer(canvas);
const platformRenderer = new PlatformRenderer(canvas);
const hud = new Hud((px) => {
  platformRenderer.setTopInset(px);
  renderer.setTopInset(px);
});
const input = new Input(canvas);

let mode: Mode = 'platform';
let phase: Phase = 'menu';
let audio: AudioEngine | null = null;
let timeline: Timeline | null = null;
let currentSamples: Float32Array | null = null;
let currentName = '';
/** ID na biblioteca da música que está na memória. */
let currentId: string | null = null;
let seedBase = 0x5eed;
let attempts = 0;
let game: GameState | null = null;
let pstate: PlatformState | null = null;
let lastFrame = performance.now();
/** Relógio da partida: transforma a posição do som em passos exatos da simulação. */
let clock = new MusicClock(1 / 60, 0);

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
}

// ---------- helpers ----------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
  input.active = p === 'playing';
  hud.setVisible(p === 'playing' || p === 'paused');
}

function hideOverlay(): void {
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
}

// ---------- modo teste (laboratório de classes) ----------
/** Clique na faixa do topo ou atalho 1–6 / 0: seleciona a classe (recoloca a cena do zero). */
function pickSandboxClass(cls: ChannelId | null): void {
  if (!pstate || !pstate.sandbox) return;
  setSandboxClass(pstate, cls);
  updateSandboxPanel();
  syncSandboxIsolation();
}
hud.strip.onPick = (cls) => pickSandboxClass(pstate?.sandboxClass === cls ? null : cls);

/** Linha abaixo das faixas: o que está tocando e por que pode estar em silêncio. */
function updateSandboxPanel(): void {
  if (!pstate || !pstate.sandbox) return;
  const cls = pstate.sandboxClass;
  if (!cls) {
    hud.setLab('<span>Música inteira, sala vazia. Clique numa faixa ou tecle 1 a 6 para isolar um instrumento.</span>');
    return;
  }
  const def = ENEMIES[cls];
  const ai = analysisSource === 'ai';
  const note =
    beatsOf(pstate.timeline, cls).length === 0
      ? ai
        ? `Esta música não tem ${def.label}. O silêncio e a classe parada são o resultado certo.`
        : `Não achei ${def.label} nesta música; a classe segue um metrônomo de 0,5 s.`
      : ai
        ? `Você ouve só ${def.label}, separado por IA. Quando ele cala, a classe para.`
        : `Você ouve ${def.label} por filtro de frequência, então outros instrumentos podem vazar.`;
  hud.setLab(
    `<b style="color:${def.color}">${def.label}${cls === signatureOf(pstate.timeline).cls ? ' ★' : ''}</b><span>${note}</span>${
      aiFallbackNote ? `<span class="warn">${escapeHtml(aiFallbackNote)}</span>` : ''
    }`,
  );
}

// ---------- opções ----------
function settingsHtml(): string {
  const slider = (id: string, label: string, v: number) =>
    `<label class="opt">${label}<input type="range" min="0" max="100" step="5" value="${Math.round(v * 100)}" data-opt="${id}" /></label>`;
  return `<div class="opts">${slider('music', 'Música', settings.music)}${slider('sfx', 'Efeitos', settings.sfx)}
    <label class="opt check"><input type="checkbox" data-opt="reduceFx" ${settings.reduceFx ? 'checked' : ''} />Reduzir clarões e tremor</label></div>`;
}

function bindSettings(): void {
  for (const el of overlay.querySelectorAll<HTMLInputElement>('[data-opt]')) {
    el.addEventListener('input', () => {
      if (el.dataset.opt === 'reduceFx') updateSettings({ reduceFx: el.checked });
      else updateSettings({ [el.dataset.opt as 'music' | 'sfx']: Number(el.value) / 100 });
      audio?.applyVolumes();
    });
  }
}

const KEYS_PLATFORM: [string, string][] = [
  ['A D', 'andar'],
  ['Espaço', 'pular, segure para planar'],
  ['Shift', 'investida'],
  ['X ou clique', 'espada'],
  ['C', 'rajada, com a barra cheia'],
  ['Esc', 'pausar'],
];
const KEYS_ARENA: [string, string][] = [
  ['W A S D', 'mover'],
  ['Mouse', 'mirar e atirar'],
  ['Espaço', 'dash'],
  ['Esc', 'pausar'],
];

function keysHtml(): string {
  return `<dl class="keys">${(mode === 'arena' ? KEYS_ARENA : KEYS_PLATFORM)
    .map(([k, what]) => `<div><dt><kbd>${k}</kbd></dt><dd>${what}</dd></div>`)
    .join('')}</dl>`;
}

// ---------- screens ----------
const MODES: Record<Mode, { name: string; about: string; demo: string }> = {
  platform: {
    name: 'Metroidvania',
    about: 'Cada seção da música é uma sala, e cada monstro ataca na batida do próprio instrumento. Pegue os sigilos para abrir os portais.',
    demo: 'Jogar com a faixa demo',
  },
  boss: {
    name: 'Boss',
    about: 'O chefe é a música. Os seis instrumentos orbitam o corpo dele, e cada golpe cai numa batida que você ouve. Ataque nos respiros entre as frases.',
    demo: 'Enfrentar a faixa demo',
  },
  arena: {
    name: 'Arena',
    about: 'Sobreviva à música do início ao fim. Vista de cima, com tiro e dash; os inimigos entram com os instrumentos.',
    demo: 'Jogar com a faixa demo',
  },
  sandbox: {
    name: 'Modo teste',
    about: 'Escolha um instrumento: só ele toca e só a classe dele aparece. Você não toma dano, e o jogo mostra cada golpe e o motivo dele.',
    demo: 'Testar com a faixa demo',
  },
};

function showMenu(errorText?: string): void {
  setPhase('menu');
  overlay.classList.remove('hidden');
  const copy = MODES[mode];
  const say = (c: ChannelId) => (mode === 'boss' ? `Para escapar: ${BOSS_DODGE[c]}` : ENEMIES[c].blurb);
  overlay.innerHTML = `
    <div class="screen menu">
      <h1>Audiomancer</h1>
      <div class="mode-tabs" role="tablist">${(Object.keys(MODES) as Mode[])
        .map((m) => `<button class="mode-tab" data-mode="${m}" role="tab" aria-selected="${m === mode}">${MODES[m].name}</button>`)
        .join('')}</div>
      <p class="about">${copy.about}</p>
      ${errorText ? `<div class="menu-error" role="alert">${errorText}</div>` : ''}
      <div class="menu-cols">
        <section class="load">
          ${
            timeline && currentSamples
              ? `<button class="btn primary again" id="again-btn">Jogar “${escapeHtml(currentName)}”</button>`
              : ''
          }
          <div class="drop" id="drop">
            <b>Solte uma música aqui</b>
            <label class="btn primary">Escolher arquivos<input type="file" id="file-input" accept="audio/*,.mp3,.wav,.ogg,.m4a,.flac,.opus" multiple hidden /></label>
            <span>MP3, WAV, OGG, M4A, FLAC ou OPUS. O arquivo não sai do seu computador.</span>
          </div>
          <button class="btn ghost" id="demo-btn">${copy.demo}</button>
          <p class="fine">${
            supportsWebGpu()
              ? 'Uma IA local separa a música em seis instrumentos. O modelo (116 MB) baixa só na primeira vez.'
              : 'Este navegador não tem WebGPU, então os instrumentos são lidos por frequência. Na lista ao lado, “IA” separa pelo processador: funciona, mas leva uns 20 minutos por música.'
          }</p>
        </section>
        <section class="library" id="library"></section>
      </div>
      <div class="cast">${ENEMY_ORDER.map(
        (c) => `<div style="--c:${ENEMIES[c].color}"><b>${ENEMIES[c].label}</b><span>${say(c)}</span></div>`,
      ).join('')}</div>
      <div class="menu-foot">${keysHtml()}${settingsHtml()}</div>
    </div>`;

  bindSettings();
  for (const tab of overlay.querySelectorAll<HTMLButtonElement>('.mode-tab')) {
    tab.addEventListener('click', () => {
      const m = tab.dataset.mode as Mode;
      if (m === mode) return;
      mode = m;
      showMenu(errorText);
    });
  }
  overlay.querySelector('#again-btn')?.addEventListener('click', () => void playLoaded());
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
  const head = `<div class="lib-head"><h2>Suas músicas</h2><span>${
    items.length === 0 ? '' : `${items.length} ${items.length === 1 ? 'salva' : 'salvas'}, ${totalMb.toFixed(0)} MB`
  }</span></div>${libraryNote ? `<div class="lib-note">${escapeHtml(libraryNote)}</div>` : ''}`;
  if (items.length === 0) {
    wrap.innerHTML = `${head}<div class="lib-empty">As músicas que você abrir ficam aqui com os instrumentos já separados, prontas para jogar de novo.</div>`;
    return;
  }
  wrap.innerHTML = `${head}<div class="lib-list">${items
    .map(
      (m) => `
    <div class="lib-item">
      <button class="lib-play" data-id="${escapeHtml(m.id)}" title="Jogar">
        <b>${escapeHtml(m.name)}</b><span>${fmtTime(m.duration)}${m.hasStems ? ', instrumentos separados' : m.hasFile ? ', ainda sem separação' : ', sem separação: solte o arquivo de novo para separar'}</span>
      </button>
      ${
        m.hasFile
          ? `<button class="lib-redo" data-redo="${escapeHtml(m.id)}" title="${
              m.hasStems ? 'Separar os instrumentos de novo' : 'Separar os instrumentos com IA'
            }" aria-label="Separar ${escapeHtml(m.name)} com IA">${m.hasStems ? '↻' : 'IA'}</button>`
          : ''
      }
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
  if (id === currentId && !separateAgain && (await playLoaded())) return;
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
  const { name, seed } = item.meta;
  // Já tem stems salvos: pula decodificação e Demucs; toca direto
  if (item.stems && !separateAgain) {
    await startTrack(item.samples, name, seed, { id, preloadedStems: item.stems });
    return;
  }
  if (item.brokenStems) console.warn('Stems salvos ignorados:', item.brokenStems);
  // Separa sozinha só na primeira vez (importada em lote). Se já foi pulada ou falhou, espera o
  // jogador pedir: repetir uma espera longa a cada partida é pior que jogar por frequência.
  if (item.file && (separateAgain || (supportsWebGpu() && !item.meta.aiSkipped))) {
    try {
      const decoded = await decodeAudioFile(item.file);
      await startTrack(decoded.samples, name, seed, {
        id,
        stereo: decoded.stereo,
        file: item.file,
        allowCpu: separateAgain,
        keepSaved: item.stems !== null,
      });
      return;
    } catch (err) {
      console.warn('Arquivo salvo ilegível:', err);
    }
  }
  await startTrack(item.samples, name, seed, {
    id,
    note: item.file ? 'instrumentos por frequência; “IA” na biblioteca separa' : 'para separar com IA, solte o arquivo de novo',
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
      <h2>Pausa</h2>
      <p class="tagline">${escapeHtml(currentName)}</p>
      <div class="btn-col">
        <button class="btn primary" id="resume-btn">Continuar</button>
        <button class="btn ghost" id="restart-btn">Recomeçar</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      ${settingsHtml()}
      ${keysHtml()}
    </div>`;
  bindSettings();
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
      <h2>${won ? 'Vitória' : 'Fim da linha'}</h2>
      <p class="tagline">${won ? 'Você atravessou a música inteira.' : 'A música venceu desta vez.'}</p>
      <div class="result-score"><span>Pontos</span><b>${g.stats.score.toLocaleString('pt-BR')}</b></div>
      <div class="result-grid">
        <div><span>Abates</span><b>${g.stats.kills}</b></div>
        <div><span>Precisão</span><b>${accuracy}%</b></div>
        <div><span>Dano sofrido</span><b>${Math.round(g.stats.damageTaken)}</b></div>
        <div><span>Tempo</span><b>${fmtTime(g.time)} / ${fmtTime(g.timeline.duration)}</b></div>
      </div>
      <div class="res-chips">${killsChips}</div>
      <div class="btn-row">
        <button class="btn primary" id="again-btn">Jogar de novo</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      <p class="fine">${escapeHtml(currentName)}</p>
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
      <h2>${won ? 'Chefe derrotado' : 'Fim da linha'}</h2>
      <p class="tagline">${won ? 'Você venceu A Música.' : `Você chegou à fase ${boss.phaseIndex + 1} de ${state.timeline.sections.length}: ${SECTION_LABEL[state.timeline.sections[boss.phaseIndex]?.label ?? 'pulso']}.`}</p>
      <div class="result-score"><span>Pontos</span><b>${state.stats.score.toLocaleString('pt-BR')}</b></div>
      <div class="result-grid">
        <div><span>Vida do chefe</span><b>${Math.ceil(boss.hp)} / ${boss.maxHp}</b></div>
        <div><span>Dano sofrido</span><b>${Math.round(state.stats.damageTaken)}</b></div>
        <div><span>Precisão</span><b>${accuracy}%</b></div>
        <div><span>Tempo</span><b>${fmtTime(state.time)}</b></div>
      </div>
      <div class="btn-row">
        <button class="btn primary" id="again-btn">Lutar de novo</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      <p class="fine">${escapeHtml(currentName)}</p>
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
      <h2>${won ? 'Vitória' : 'Fim da linha'}</h2>
      <p class="tagline">${won ? 'Você atravessou a música inteira.' : 'A música venceu desta vez.'}</p>
      <div class="result-score"><span>Pontos</span><b>${state.stats.score.toLocaleString('pt-BR')}</b></div>
      <div class="result-grid">
        <div><span>Salas visitadas</span><b>${state.stats.roomsVisited} / ${state.world.rooms.length}</b></div>
        <div><span>Sigilos</span><b>${state.stats.relics} / ${RELIC_ORDER.length}</b></div>
        <div><span>Abates</span><b>${state.stats.kills}</b></div>
        <div><span>Precisão</span><b>${accuracy}%</b></div>
        <div><span>Dano sofrido</span><b>${Math.round(state.stats.damageTaken)}</b></div>
        <div><span>Tempo</span><b>${fmtTime(state.time)}</b></div>
        <div><span>Classe assinatura</span><b style="color:${sigDef.color}">★ ${sigDef.label}${sig.vocal ? ' (voz)' : ''}</b></div>
      </div>
      <div class="res-chips">${relicChips}</div>
      <div class="res-chips">${killsChips}</div>
      <div class="btn-row">
        <button class="btn primary" id="again-btn">Jogar de novo</button>
        <button class="btn ghost" id="menu-btn">Trocar música</button>
      </div>
      <p class="fine">${escapeHtml(currentName)}</p>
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
      // salva por uma versão antiga, sem instrumentos nem arquivo: aproveita para guardar o arquivo
      if (existing && (existing.hasStems || existing.hasFile)) {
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
        file,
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
      ? '. Clique em uma música para jogar: os instrumentos são separados na primeira vez.'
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
      if (id === currentId && analysisSource === 'ai' && (await playLoaded())) return;
      const meta = await getLibraryMeta(id);
      if (meta?.hasStems) {
        showLoading(`Abrindo “${escapeHtml(file.name)}” da biblioteca…`);
        await sleep(30);
        const saved = await loadTrackFromLibrary(id);
        if (saved?.stems) {
          await startTrack(saved.samples, saved.meta.name, saved.meta.seed, { id, preloadedStems: saved.stems });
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
      id,
      stereo: decoded.stereo,
      file,
    });
  } catch (err) {
    showMenu(err instanceof Error ? escapeHtml(err.message) : 'Não consegui carregar esse arquivo.');
  }
}

// ---------- separação por IA (Demucs 6 stems via WebGPU) ----------
function showSeparationUi(): void {
  setPhase('loading');
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="screen loading sep-screen">
      <h2>Separando os instrumentos</h2>
      <div class="sep-track"><div class="sep-fill" id="sep-fill"></div></div>
      <div class="loading-text" id="sep-detail">Preparando o modelo Demucs…</div>
      <p class="fine">A IA roda no seu computador e a música não sai dele. Depois de separada, ela fica salva e abre na hora.</p>
      <div class="btn-row"><button class="btn ghost" id="sep-skip">Pular e ler por frequência</button></div>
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
/** Devolve os stems ou, em texto, por que a música vai sem eles. */
function runSeparationWithUi(stereo: DecodedStereo): Promise<SeparationResult | string> {
  showSeparationUi();
  // sem WebGPU só se chega aqui a pedido do jogador, e aí é a CPU mesmo
  const job = separateStems(stereo.left, stereo.right, updateSepProgress, supportsWebGpu() ? undefined : ['wasm']);
  return new Promise<SeparationResult | string>((resolve) => {
    let finished = false;
    const finish = (v: SeparationResult | string) => {
      if (finished) return;
      finished = true;
      resolve(v);
    };
    const skip = overlay.querySelector('#sep-skip') as HTMLButtonElement | null;
    skip?.addEventListener('click', () => {
      job.cancel();
      finish('separação pulada; “IA” na biblioteca separa depois');
    });
    job.promise.then((res) => finish(res)).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('Separação por IA falhou; usando análise por frequência:', msg);
      finish(`a separação por IA falhou (${msg})`);
    });
  });
}

interface StartOpts {
  /** ID na biblioteca (null = demo). */
  id?: string | null;
  /** Estéreo 44,1 kHz do arquivo decodificado (entrada do Demucs). */
  stereo?: DecodedStereo | null;
  /** Arquivo original, guardado para uma nova separação não perder qualidade. */
  file?: Blob | null;
  /** Stems já salvos na biblioteca: pula a separação por IA. */
  preloadedStems?: StemMap | null;
  /** Separa mesmo sem WebGPU, na CPU (~20 min): só quando o jogador pede. */
  allowCpu?: boolean;
  /** Já há stems bons salvos: se a nova separação falhar, não os apaga. */
  keepSaved?: boolean;
  /** Por que os instrumentos vão ser lidos por frequência. */
  note?: string | null;
}

/**
 * Prepara uma música e começa a partida. Só troca a música carregada no fim: se algo falhar no
 * meio, a anterior continua pronta para jogar.
 */
async function startTrack(samples: Float32Array, name: string, seed: number, opts: StartOpts = {}): Promise<void> {
  if (samples.length < ANALYSIS_SAMPLE_RATE * 3) {
    showMenu('Música curta demais: use uma com pelo menos 3 segundos.');
    return;
  }
  // Identificação dos instrumentos: stems salvos > separação por IA (Demucs) > bandas.
  let stems = opts.preloadedStems ?? null;
  let note = opts.note ?? null;
  if (!stems && opts.stereo) {
    if (supportsWebGpu() || opts.allowCpu) {
      const res = await runSeparationWithUi(opts.stereo);
      if (typeof res === 'string') note = res;
      else {
        stems = { ...res.stems };
        console.info(`Demucs (${res.backend}): ${(res.elapsedMs / 1000).toFixed(1)} s, resíduo ${res.residualDb} dB`);
      }
    } else note = 'este navegador não tem WebGPU';
    // Grava ANTES de qualquer outra etapa: a separação é a parte cara e não pode se perder.
    if (opts.id && librarySupported() && (stems || !opts.keepSaved)) {
      await saveOpened(opts.id, name, seed, samples, stems, opts.file ?? null);
    }
  }

  showLoading(stems ? 'Lendo a batida de cada instrumento…' : 'Analisando a música…');
  await sleep(20);
  let tl: Timeline;
  try {
    tl = stems
      ? await analyzeStems(samples, ANALYSIS_SAMPLE_RATE, stems, STEM_SAMPLE_RATE)
      : await analyzeMix(samples, ANALYSIS_SAMPLE_RATE);
  } catch {
    showMenu('Não consegui analisar este áudio.');
    return;
  }

  const a = ensureAudio();
  a.load(samples);
  a.loadStems(stems ? stemsToChannelAudio(stems) : null, STEM_SAMPLE_RATE);
  timeline = tl;
  currentSamples = samples;
  currentId = opts.id ?? null;
  currentName = name;
  seedBase = seed;
  attempts = 0;
  analysisSource = stems ? 'ai' : 'bands';
  aiFallbackNote = stems ? null : note;
  await playLoaded();
}

async function saveOpened(
  id: string,
  name: string,
  seed: number,
  samples: Float32Array,
  stems: StemMap | null,
  file: Blob | null,
): Promise<void> {
  showLoading('Salvando na sua biblioteca…');
  await sleep(20);
  const duration = samples.length / ANALYSIS_SAMPLE_RATE;
  try {
    await saveTrackToLibrary({ id, name, duration, seed, samples, stems, file, aiSkipped: !stems });
    libraryNote = null;
  } catch (err) {
    console.warn('Não consegui salvar na biblioteca:', err);
    libraryNote = 'Não consegui salvar na biblioteca (armazenamento cheio ou bloqueado?). A música ainda vai tocar.';
  }
}

/** Joga a música que já está na memória, no modo escolhido. Não decodifica, separa nem analisa nada. */
async function playLoaded(): Promise<boolean> {
  if (!timeline || !currentSamples) return false;
  const a = ensureAudio();
  await a.resume();
  hud.setTrack(currentName);
  hud.setAnalysisSource(analysisSource, aiFallbackNote);
  if (a.state !== 'running') showArm(currentName);
  else beginRun();
  return true;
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
    hud.setLab(null);
    if (mode === 'sandbox') {
      // começa já mostrando a classe assinatura da música; o painel permite trocar
      setSandboxClass(pstate, signatureOf(timeline).cls);
      updateSandboxPanel();
    }
    // isola ANTES de tocar: o Modo teste nunca deixa escapar um pedaço da música cheia
    syncSandboxIsolation();
    clock = new MusicClock(DT, timeline.duration);
    // a música inteira toca do início ao fim (em loop completo), sem cortar por sala
    audio.playLoopAll();
  } else {
    pstate = null;
    game = createGame(timeline, { seed });
    renderer.reset();
    hud.setLab(null);
    audio.setIsolation(null);
    clock = new MusicClock(DT, 0);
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
  game = null;
  pstate = null;
  // a música continua na memória: trocar de modo não pode custar outra espera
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

// Trocar de janela solta as teclas: continuar rodando seria apanhar sem poder reagir
function pauseIfPlaying(): void {
  if (phase === 'playing') void pauseGame();
}
window.addEventListener('blur', pauseIfPlaying);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseIfPlaying();
});

input.onPause = () => {
  if (phase === 'playing') void pauseGame();
  else if (phase === 'paused') void resumeGame();
};
// atalhos do laboratório: 1–6 escolhem a classe, 0 limpa a sala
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

  if (phase === 'playing' && audio && timeline) {
    // a música manda: o relógio diz quantos passos cabem até o que está sendo ouvido agora
    const steps = clock.advance(audio.position, dt);
    for (let i = 0; i < steps; i++) {
      const at = clock.step();
      if (mode === 'arena' && game) {
        if (at.jumped) game.time = Math.max(game.time, at.time - DT);
        const mw = renderer.screenToWorld(input.mouseClientX, input.mouseClientY);
        stepGame(game, DT, input.sample(mw.x, mw.y));
        if (game.events.length > 0) {
          renderer.handleEvents(game.events);
          handleSfx(game.events);
        }
        if (game.status !== 'playing') {
          onRunEnd(game);
          break;
        }
      } else if (pstate) {
        if (at.jumped) resyncMusic(pstate);
        const mw = platformRenderer.screenToWorld(input.mouseClientX, input.mouseClientY);
        stepPlatform(pstate, DT, input.samplePlatform(mw.x, mw.y), at.time);
        if (pstate.events.length > 0) {
          platformRenderer.handleEvents(pstate.events, pstate);
          handlePlatformSfx(pstate.events);
        }
        if (pstate.status !== 'playing') {
          onPlatformEnd(pstate);
          break;
        }
      }
    }
  }

  if (isPlatformMode(mode) && pstate) {
    const mw = platformRenderer.screenToWorld(input.mouseClientX, input.mouseClientY);
    const mtime = clock.visualTime;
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
      audio.setIsolationGate(0.05 + Math.min(1.15, pulseAt(pstate.timeline, 'drummer', mtime) * 1.6));
    }
    platformRenderer.render(pstate, mw, dt, phase !== 'playing', mtime);
    hud.updatePlatform(pstate, mtime);
  } else if (mode === 'arena' && game) {
    const mw = renderer.screenToWorld(input.mouseClientX, input.mouseClientY);
    renderer.render(game, mw, dt, phase !== 'playing');
    hud.updateArena(game);
  } else {
    platformRenderer.renderIdle(dt);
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
    get clock() {
      return clock;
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

