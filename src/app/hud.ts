import { sectionAt, signatureOf } from '../core/analysis';
import { ENEMIES } from '../core/enemies';
import { currentRoom, type PlatformState } from '../core/platformSim';
import { ABILITIES, ABILITY_ORDER, type AbilityId } from '../core/platformWorld';
import type { GameState } from '../core/sim';
import type { ChannelId, SectionLabel, Timeline } from '../core/types';
import { ChannelStrip } from './channelStrip';

export const SECTION_LABEL: Record<SectionLabel, string> = {
  respiro: 'Respiro',
  pulso: 'Pulso',
  ataque: 'Ataque',
  climax: 'Clímax',
};

const ABILITY_KEY: Record<AbilityId, string> = {
  dash: 'Shift',
  doubleJump: 'Pule no ar',
  glide: 'Segure o pulo',
};

/** Como escapar do golpe de cada instrumento do chefe; aparece na faixa dele durante o aviso. */
export const BOSS_DODGE: Record<ChannelId, string> = {
  drummer: 'pule o anel',
  basser: 'saia da coluna',
  guiter: 'suba ou desça',
  synth: 'ache o vão',
  vox: 'corte os orbes',
  piano: 'fique entre as teclas',
};

/** Segundos com a dica de controles na tela; depois ela só existe na pausa. */
const HINT_TIME = 12;

export function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** HUD em DOM dos quatro modos. Cada campo só toca o DOM quando o valor muda. */
export class Hud {
  readonly strip = new ChannelStrip();
  private root: HTMLElement;
  private top: HTMLElement;
  private el: Record<
    'track' | 'hp' | 'hpText' | 'charge' | 'score' | 'combo' | 'time' | 'kills' | 'place' | 'boss' | 'bossHp' | 'marks' | 'song' | 'head' | 'lab' | 'hint' | 'sig',
    HTMLElement
  >;
  private abilities = new Map<AbilityId, HTMLElement>();
  private shown = new WeakMap<HTMLElement, string>();
  private songOf: Timeline | null = null;
  private source: 'ai' | 'bands' = 'bands';
  private aiNote: string | null = null;

  /** `onHeight` recebe a altura do HUD do topo: o palco começa logo abaixo dele. */
  constructor(onHeight: (px: number) => void) {
    const root = document.createElement('div');
    root.id = 'hud';
    root.className = 'hud hidden';
    root.innerHTML = `
      <div class="hud-top">
        <div class="song"><div class="song-parts" data-f="song"></div><i class="song-head" data-f="head"></i></div>
        <div class="hud-row">
          <div class="vitals">
            <div class="meter hp"><i data-f="hp"></i></div><b class="hp-num" data-f="hpText"></b>
            <div class="meter charge" title="Rajada"><i data-f="charge"></i></div><kbd class="charge-key">C</kbd>
          </div>
          <div class="center">
            <div class="track" data-f="track"></div>
            <div class="boss-bar" data-f="boss"><i data-f="bossHp"></i><div class="boss-marks" data-f="marks"></div></div>
            <div class="place"><span data-f="place"></span><span class="sig" data-f="sig"></span></div>
          </div>
          <div class="status">
            <span class="combo" data-f="combo"></span><b class="score" data-f="score"></b>
            <span class="kills" data-f="kills"></span><span class="time" data-f="time"></span>
          </div>
        </div>
        <div class="lab hidden" data-f="lab"></div>
      </div>
      <div class="hud-bottom">
        <div class="hint" data-f="hint"></div>
        <div class="abilities"></div>
      </div>`;
    document.body.appendChild(root);
    this.root = root;
    this.top = root.querySelector('.hud-top') as HTMLElement;
    this.top.insertBefore(this.strip.el, this.top.querySelector('.lab'));
    this.el = {} as Hud['el'];
    for (const n of root.querySelectorAll<HTMLElement>('[data-f]')) this.el[n.dataset.f as keyof Hud['el']] = n;
    const wrap = root.querySelector('.abilities') as HTMLElement;
    for (const id of ABILITY_ORDER) {
      const ab = ABILITIES[id];
      const n = document.createElement('div');
      n.className = 'ability';
      n.style.setProperty('--c', ab.color);
      n.innerHTML = `<i>${ab.glyph}</i><b>${ab.label}</b><span>${ABILITY_KEY[id]}</span>`;
      wrap.appendChild(n);
      this.abilities.set(id, n);
    }
    new ResizeObserver(() => {
      if (!root.classList.contains('hidden')) onHeight(this.top.offsetHeight);
    }).observe(this.top);
  }

  private text(el: HTMLElement, value: string): void {
    if (this.shown.get(el) === value) return;
    this.shown.set(el, value);
    el.textContent = value;
  }

  /** Barras por transform: não disparam layout a cada quadro. */
  private fill(el: HTMLElement, k: number): void {
    const v = Math.max(0, Math.min(1, k)).toFixed(3);
    if (this.shown.get(el) === v) return;
    this.shown.set(el, v);
    el.style.transform = `scaleX(${v})`;
  }

  setTrack(name: string): void {
    this.text(this.el.track, name);
  }

  /** De onde vem a identificação dos instrumentos: stems de IA (Demucs) ou bandas de frequência. */
  setAnalysisSource(source: 'ai' | 'bands', note: string | null = null): void {
    this.source = source;
    this.aiNote = note;
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  /** Linha do Modo teste logo abaixo das faixas; null esconde. */
  setLab(html: string | null): void {
    this.el.lab.classList.toggle('hidden', html === null);
    this.el.lab.innerHTML = html ?? '';
    this.strip.el.classList.toggle('pickable', html !== null);
  }

  /** Mapa da música: um trecho por seção, na largura da duração dele. */
  private showSong(tl: Timeline): void {
    if (this.songOf === tl) return;
    this.songOf = tl;
    const width = (s: { start: number; end: number }) => `${((s.end - s.start) / tl.duration) * 100}%`;
    this.el.song.innerHTML = tl.sections.map((s) => `<i data-label="${s.label}" style="width:${width(s)}"></i>`).join('');
    this.el.marks.innerHTML = tl.sections.map((s) => `<i style="width:${width(s)}"></i>`).join('');
  }

  private common(tl: Timeline, t: number, hp: number, maxHp: number, safe: boolean, score: number, combo: number): void {
    this.showSong(tl);
    const e = this.el;
    this.fill(e.hp, hp / maxHp);
    e.hp.classList.toggle('low', !safe && hp / maxHp < 0.3);
    this.text(e.hpText, safe ? '∞' : String(Math.max(0, Math.ceil(hp))));
    this.text(e.score, score.toLocaleString('pt-BR'));
    this.text(e.combo, combo >= 2 ? `${combo}×` : '');
    this.text(e.time, `${fmtTime(t)} de ${fmtTime(tl.duration)}`);
    this.fill(e.head, t / tl.duration);
  }

  updatePlatform(state: PlatformState, t: number): void {
    const { player: p, boss, sandbox } = state;
    const e = this.el;
    this.common(state.timeline, t, p.hp, p.maxHp, sandbox, state.stats.score, state.combo);
    this.fill(e.charge, p.charge);
    e.charge.classList.toggle('full', p.charge >= 1);
    this.root.dataset.mode = boss ? 'boss' : sandbox ? 'sandbox' : 'platform';

    const section = SECTION_LABEL[sectionAt(state.timeline, t).label];
    const src = this.source === 'ai' ? 'instrumentos separados por IA' : 'instrumentos por frequência';
    if (boss) {
      this.fill(e.bossHp, boss.hp / boss.maxHp);
      e.boss.classList.toggle('shielded', boss.invuln > 0);
      this.text(e.place, `A Música, fase ${boss.phaseIndex + 1} de ${state.timeline.sections.length}: ${section}`);
      this.text(e.kills, `${Math.ceil(boss.hp)} de vida`);
      this.text(e.sig, src);
    } else {
      const room = currentRoom(state);
      this.text(
        e.place,
        sandbox ? `Modo teste: ${section}` : `Sala ${room.index + 1} de ${state.world.rooms.length}: ${SECTION_LABEL[room.label]}`,
      );
      this.text(e.kills, sandbox ? 'sem dano' : `${state.stats.kills} ${state.stats.kills === 1 ? 'abate' : 'abates'}`);
      const sig = ENEMIES[signatureOf(state.timeline).cls];
      this.text(e.sig, `★ elite: ${sig.label}`);
      e.sig.style.color = sig.color;
    }
    e.sig.title = this.aiNote ?? src;

    const act = boss?.act ?? null;
    const acting = act && !act.struck ? act.cls : null;
    this.strip.update(state.timeline, t, true, acting, acting ? BOSS_DODGE[acting] : '', state.sandboxClass ?? null);

    for (const [id, n] of this.abilities) n.classList.toggle('owned', state.abilities[id]);
    const hint = boss
      ? 'As faixas do topo mostram a próxima batida de cada instrumento. Quando uma acende, vem o golpe dela.'
      : sandbox
        ? 'Clique numa faixa do topo ou tecle 1 a 6 para isolar um instrumento. 0 toca a música inteira.'
        : 'Os monstros atacam na batida do próprio instrumento. Olhe as faixas do topo.';
    this.text(e.hint, hint);
    e.hint.classList.toggle('gone', state.time > HINT_TIME);
  }

  updateArena(g: GameState): void {
    this.root.dataset.mode = 'arena';
    this.common(g.timeline, g.time, g.player.hp, g.player.maxHp, false, g.stats.score, g.combo);
    this.text(this.el.place, SECTION_LABEL[sectionAt(g.timeline, g.time).label]);
    this.text(this.el.sig, '');
    this.text(this.el.kills, `${g.stats.kills} ${g.stats.kills === 1 ? 'abate' : 'abates'}`);
    this.strip.update(g.timeline, g.time, false, null, '', null);
    this.text(this.el.hint, 'WASD move, mouse mira e atira, Espaço dá o dash.');
    this.el.hint.classList.toggle('gone', g.time > HINT_TIME);
  }
}
