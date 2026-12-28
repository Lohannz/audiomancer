import { frameAt, sectionAt, signatureOf } from '../core/analysis';
import { ENEMIES, ENEMY_ORDER } from '../core/enemies';
import { ABILITIES, ABILITY_ORDER, type AbilityId } from '../core/platformWorld';
import { currentRoom, type PlatformState } from '../core/platformSim';
import { CHANNEL_IDS, type ChannelId } from '../core/types';
import type { SectionLabel } from '../core/types';

const PLAY_HINT =
  'A/D ou setas mover · W/Espaço pular · Shift/V/botão direito investida (direção das setas; volta ao tocar o chão) · X espada · C rajada explosiva (barra cheia; projéteis até as laterais) · mouse mirar + clique espada · Esc pausar';
const SANDBOX_HINT =
  'MODO TESTE · invulnerável · escolha a classe no painel acima (o áudio isola o canal dela) · A/D mover · Espaço pular · Shift/V/botão direito investida (volta ao tocar o chão) · X espada · C rajada explosiva (barra cheia; projéteis até as laterais) · mouse mirar + clique · Esc pausar';
const BOSS_HINT =
  'CHEFE: A MÚSICA · cada instrumento tem seu golpe, avisado antes da batida (anel=Drummer: pule · coluna=Basser: saia · faixa=Guiter: suba/desça · equalizador=Synth: faixa segura · teclas=Piano: vãos · orbes=Vocal: corte ou corra) · A/D mover · Espaço pular (2º no ar; segure para planar) · Shift/V/botão direito investida (direção das setas; volta ao tocar o chão) · X espada · C rajada explosiva (barra cheia; projéteis até as laterais) · quicar no chefe reseta investida e pulo duplo · mouse mirar + clique espada · Esc pausar';

const SECTION_LABEL: Record<SectionLabel, string> = {
  respiro: 'RESPIRO',
  pulso: 'PULSO',
  ataque: 'ATAQUE',
  climax: 'CLÍMAX',
};

const ABILITY_KEY: Record<AbilityId, string> = {
  dash: 'SHIFT',
  doubleJump: 'PULO NO AR',
  glide: 'SEGURE PULO',
};

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** HUD DOM do modo plataforma (vida, sala/trecho da música, sigilos e canais). */
export class PlatformHud {
  private root: HTMLElement;
  private track: HTMLElement;
  private hpFill: HTMLElement;
  private hpText: HTMLElement;
  private chargeFill: HTMLElement;
  private score: HTMLElement;
  private combo: HTMLElement;
  private roomPill: HTMLElement;
  private timeText: HTMLElement;
  private killsText: HTMLElement;
  private hint: HTMLElement;
  private sigLine: HTMLElement;
  private sigKey = '';
  private analysisSource: 'ai' | 'bands' = 'bands';
  private aiNote: string | null = null;
  private channels = new Map<string, { root: HTMLElement; fill: HTMLElement; state: HTMLElement }>();
  private abilities = new Map<AbilityId, { root: HTMLElement; state: HTMLElement }>();

  constructor() {
    const root = document.createElement('div');
    root.id = 'phud';
    root.className = 'hud phud hidden';
    root.innerHTML = `
      <div class="hud-top">
        <div class="hud-panel hud-left">
          <div class="hud-track"><span class="track-dot"></span><span id="phud-track-name"></span></div>
          <div id="phud-sig" class="sig-line"></div>
          <div class="hp-row">
            <div class="hp-bar"><div id="phud-hp-fill" class="hp-fill"></div></div>
            <span id="phud-hp-text" class="hp-text">100</span>
          </div>
          <div class="charge-row">
            <span class="charge-lbl">EXPLOSÃO <kbd>C</kbd></span>
            <div class="charge-bar"><div id="phud-charge-fill" class="charge-fill"></div></div>
          </div>
          <div class="score-row"><span class="lbl">PONTOS</span> <b id="phud-score">0</b> <span id="phud-combo" class="combo"></span></div>
        </div>
        <div class="hud-panel hud-right">
          <div id="phud-room" class="section-pill">SALA 1</div>
          <div id="phud-time" class="hud-time">0:00</div>
          <div id="phud-kills" class="hud-kills">0 abates</div>
        </div>
      </div>
      <div class="hud-bottom">
        <div class="hud-channels" id="phud-channels"></div>
        <div class="hud-abilities" id="phud-abilities"></div>
        <div class="hud-hint" id="phud-hint"></div>
      </div>
    `;
    document.body.appendChild(root);
    this.root = root;
    this.track = root.querySelector('#phud-track-name') as HTMLElement;
    this.hpFill = root.querySelector('#phud-hp-fill') as HTMLElement;
    this.hpText = root.querySelector('#phud-hp-text') as HTMLElement;
    this.chargeFill = root.querySelector('#phud-charge-fill') as HTMLElement;
    this.score = root.querySelector('#phud-score') as HTMLElement;
    this.combo = root.querySelector('#phud-combo') as HTMLElement;
    this.roomPill = root.querySelector('#phud-room') as HTMLElement;
    this.timeText = root.querySelector('#phud-time') as HTMLElement;
    this.killsText = root.querySelector('#phud-kills') as HTMLElement;
    this.hint = root.querySelector('#phud-hint') as HTMLElement;
    this.hint.textContent = PLAY_HINT;
    this.sigLine = root.querySelector('#phud-sig') as HTMLElement;

    const chWrap = root.querySelector('#phud-channels') as HTMLElement;
    for (const c of ENEMY_ORDER) {
      const def = ENEMIES[c];
      const el = document.createElement('div');
      el.className = 'channel';
      el.style.setProperty('--c', def.color);
      el.innerHTML = `<div class="ch-head"><span class="ch-dot"></span><span class="ch-name">${def.label}</span><span class="ch-state">—</span></div><div class="ch-bar"><div class="ch-fill"></div></div>`;
      chWrap.appendChild(el);
      this.channels.set(c, {
        root: el,
        fill: el.querySelector('.ch-fill') as HTMLElement,
        state: el.querySelector('.ch-state') as HTMLElement,
      });
    }

    const abWrap = root.querySelector('#phud-abilities') as HTMLElement;
    for (const id of ABILITY_ORDER) {
      const ab = ABILITIES[id];
      const el = document.createElement('div');
      el.className = 'ability';
      el.style.setProperty('--c', ab.color);
      el.innerHTML = `<span class="ab-glyph">${ab.glyph}</span><span class="ab-text"><b>${ab.label}</b><span class="ab-key">${ABILITY_KEY[id]}</span></span>`;
      abWrap.appendChild(el);
      this.abilities.set(id, { root: el, state: el.querySelector('.ab-key') as HTMLElement });
    }
  }

  setTrack(name: string): void {
    this.track.textContent = name;
  }

  /** De onde vem a identificação dos instrumentos: stems de IA (Demucs) ou bandas de frequência. */
  setAnalysisSource(source: 'ai' | 'bands', note: string | null = null): void {
    this.analysisSource = source;
    this.aiNote = note;
    this.sigKey = '';
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  private updateSignature(state: PlatformState): void {
    if (state.boss) {
      const key = `boss|${state.boss.phaseIndex}|${this.analysisSource}`;
      if (key === this.sigKey) return;
      this.sigKey = key;
      this.sigLine.style.setProperty('--c', '#ffe6a8');
      const src = this.analysisSource === 'ai' ? 'IA · stems' : 'bandas';
      this.sigLine.innerHTML = `<span class="sig-star">★</span> <b>A MÚSICA</b> <span class="sig-note">o chefe é a faixa — cada instrumento tem um golpe, disparado na batida do canal · ${src}</span>`;
      return;
    }
    const sig = signatureOf(state.timeline);
    const def = ENEMIES[sig.cls];
    const key = `${sig.cls}|${sig.vocal}|${this.analysisSource}|${this.aiNote ?? ''}`;
    if (key === this.sigKey) return;
    this.sigKey = key;
    this.sigLine.style.setProperty('--c', def.color);
    const src =
      this.analysisSource === 'ai'
        ? '<span class="sig-src ai" title="instrumentos separados por IA (Demucs 6 stems)">IA · stems</span>'
        : `<span class="sig-src" title="${this.aiNote ?? 'identificação por bandas de frequência'}">bandas</span>`;
    this.sigLine.innerHTML = `<span class="sig-star">★</span> <span class="sig-lbl">ASSINATURA</span> <b>${def.label}</b>${
      sig.vocal ? ' <span class="sig-note">voz sintetizada · elite</span>' : ' <span class="sig-note">elite</span>'
    } · ${src}`;
    this.sigLine.title = this.aiNote ?? '';
  }

  update(state: PlatformState, musicTime: number): void {
    const p = state.player;
    const sandbox = state.sandbox;
    const boss = state.boss;
    const hpPct = Math.max(0, Math.min(100, (100 * p.hp) / p.maxHp));
    this.hpFill.style.width = `${hpPct.toFixed(1)}%`;
    this.hpFill.classList.toggle('low', !sandbox && hpPct < 30);
    this.hpText.textContent = sandbox ? '∞' : String(Math.max(0, Math.ceil(p.hp)));
    const chargePct = Math.max(0, Math.min(1, p.charge));
    this.chargeFill.style.width = `${(chargePct * 100).toFixed(0)}%`;
    this.chargeFill.classList.toggle('full', chargePct >= 1);
    this.root.classList.toggle('sandbox', sandbox);
    this.root.classList.toggle('boss', !!boss);
    this.score.textContent = state.stats.score.toLocaleString('pt-BR');
    if (state.combo >= 2) {
      this.combo.textContent = `COMBO ${state.combo}`;
      this.combo.classList.add('show');
    } else {
      this.combo.classList.remove('show');
    }
    const room = currentRoom(state);
    const section = sectionAt(state.timeline, musicTime);
    if (boss) {
      const secLabel = section.label === 'climax' ? 'CLÍMAX' : SECTION_LABEL[section.label];
      this.roomPill.textContent = `CHEFE · FASE ${boss.phaseIndex + 1}/${state.timeline.sections.length} · ${secLabel}`;
      this.roomPill.dataset.label = section.label;
    } else {
      this.roomPill.textContent = sandbox
        ? `MODO TESTE · SALA ${room.index + 1}/${state.world.rooms.length}`
        : `SALA ${room.index + 1}/${state.world.rooms.length} · ${SECTION_LABEL[room.label]}`;
      this.roomPill.dataset.label = room.label;
    }
    this.roomPill.classList.toggle('test', sandbox);
    // a música inteira toca do início ao fim; o rótulo mostra onde a faixa está agora
    this.timeText.textContent = `${fmtTime(musicTime)} / ${fmtTime(state.timeline.duration)} · ${SECTION_LABEL[section.label]}`;
    this.timeText.dataset.section = section.label;
    if (boss) {
      this.killsText.textContent = `Chefe ${Math.ceil(boss.hp)} / ${boss.maxHp} de vida`;
      this.hint.textContent = BOSS_HINT;
    } else if (sandbox) {
      const chosen = state.sandboxClass;
      this.killsText.textContent = chosen
        ? `LAB · ${ENEMIES[chosen].label} · invulnerável`
        : 'LAB · escolha uma classe · invulnerável';
      this.hint.textContent = SANDBOX_HINT;
    } else {
      this.killsText.textContent = `${state.stats.kills} ${state.stats.kills === 1 ? 'abate' : 'abates'}`;
      this.hint.textContent = PLAY_HINT;
    }
    this.updateSignature(state);

    const frame = frameAt(state.timeline, musicTime);
    for (const c of CHANNEL_IDS) {
      const el = this.channels.get(c);
      if (!el) continue;
      el.fill.style.width = `${Math.round(frame.intensity[c] * 100)}%`;
      const active = frame.active[c];
      const lab = sandbox && state.sandboxClass === (c as ChannelId);
      el.root.classList.toggle('is-active', active);
      el.root.classList.toggle('is-lab', lab);
      el.root.classList.toggle('is-onset', frame.onset[c] > 0.05);
      el.state.textContent = active ? 'ATIVO' : lab ? 'LAB' : '—';
    }
    for (const id of ABILITY_ORDER) {
      const el = this.abilities.get(id);
      if (!el) continue;
      const owned = state.abilities[id];
      el.root.classList.toggle('owned', owned);
      el.state.textContent = owned ? 'ATIVO' : ABILITY_KEY[id];
    }
  }
}
