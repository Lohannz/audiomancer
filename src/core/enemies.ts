import type { ChannelId } from './types';

export type EnemyKind = 'tank' | 'lunge' | 'orbit' | 'erratic' | 'dash';

export interface EnemyDef {
  cls: ChannelId;
  label: string;
  color: string;
  radius: number;
  hp: number;
  /** Velocidade base quando o canal está ativo (px/s) */
  speed: number;
  /** Dano de contato no jogador (0 = não fere por contato) */
  contactDamage: number;
  /** Dano de projétil (Synth) */
  shotDamage: number;
  score: number;
  maxAlive: number;
  kind: EnemyKind;
  /** Frase curta para o HUD/legenda */
  blurb: string;
}

export const ENEMIES: Record<ChannelId, EnemyDef> = {
  basser: {
    cls: 'basser',
    label: 'Basser',
    color: '#ff9f43',
    radius: 24,
    hp: 64,
    speed: 64,
    contactDamage: 18,
    shotDamage: 0,
    score: 30,
    maxAlive: 5,
    kind: 'tank',
    blurb: 'anda, voa e desce com slam no baixo',
  },
  guiter: {
    cls: 'guiter',
    label: 'Guiter',
    color: '#ff5d73',
    radius: 16,
    hp: 26,
    speed: 108,
    contactDamage: 12,
    shotDamage: 0,
    score: 20,
    maxAlive: 7,
    kind: 'lunge',
    blurb: 'corta, salta e dispara acordes',
  },
  synth: {
    cls: 'synth',
    label: 'Synth',
    color: '#4cc9f0',
    radius: 15,
    hp: 22,
    speed: 84,
    contactDamage: 0,
    shotDamage: 9,
    score: 20,
    maxAlive: 5,
    kind: 'orbit',
    blurb: 'voa, rasga em fly-by e solta notas',
  },
  vox: {
    cls: 'vox',
    label: 'Vocal',
    color: '#c77dff',
    radius: 13,
    hp: 18,
    speed: 140,
    contactDamage: 11,
    shotDamage: 0,
    score: 20,
    maxAlive: 6,
    kind: 'erratic',
    blurb: 'voz sintetizada: bote, curva e vibrato',
  },
  drummer: {
    cls: 'drummer',
    label: 'Drummer',
    color: '#ffd23f',
    radius: 14,
    hp: 24,
    speed: 110,
    contactDamage: 12,
    shotDamage: 0,
    score: 22,
    maxAlive: 7,
    kind: 'dash',
    blurb: 'pula, rola e desce o slam na batida',
  },
  piano: {
    cls: 'piano',
    label: 'Piano',
    color: '#34d399',
    radius: 15,
    hp: 20,
    speed: 86,
    contactDamage: 10,
    shotDamage: 9,
    score: 20,
    maxAlive: 5,
    kind: 'orbit',
    blurb: 'staccato, glissando rasteiro e arpejo em leque',
  },
};

export const ENEMY_ORDER: readonly ChannelId[] = ['drummer', 'basser', 'guiter', 'synth', 'vox', 'piano'];
