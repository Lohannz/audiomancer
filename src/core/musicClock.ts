/**
 * Relógio musical: transforma a posição do áudio (que anda aos saltos do AudioContext) numa
 * sequência de passos fixos da simulação, cada um com o SEU tempo na música.
 *
 * Antes, todos os passos de um mesmo quadro liam `audio.time` e recebiam o mesmo instante,
 * enquanto os timers dos golpes contavam 1/60 cada: aviso e batida iam se afastando. Aqui o
 * passo k cai exatamente em `início + k * dt`, então contar timers ou olhar a música dá na mesma.
 *
 * Puro (sem Web Audio): o app passa a posição contínua, sem módulo do loop.
 */
export interface ClockStep {
  /** Posição na música (s), já dobrada pelo loop. */
  time: number;
  /** A música pulou (aba congelada, som travado): quem tem golpe marcado precisa remarcar. */
  jumped: boolean;
}

/** Diferença (s) entre o relógio e o som que vira salto em vez de correção suave. */
const RESYNC = 0.25;
/** Quanto do erro é corrigido por quadro: some em ~0,2 s sem tremer com o passo do áudio. */
const PULL = 0.12;

export class MusicClock {
  private est = 0;
  private sim = 0;
  private started = false;
  private jumped = false;

  constructor(
    readonly dt: number,
    /** Duração do loop (s); 0 = não repete. */
    readonly loop: number,
  ) {}

  /** Última posição contínua entregue à simulação. */
  get position(): number {
    return this.sim;
  }

  /** Posição estimada agora, para desenhar entre dois passos. */
  get visualTime(): number {
    return this.wrap(Math.max(this.sim, Math.min(this.est, this.sim + this.dt)));
  }

  private wrap(t: number): number {
    if (this.loop <= 0) return t;
    const m = t % this.loop;
    return m < 0 ? m + this.loop : m;
  }

  /**
   * Avança um quadro. `heard` = posição contínua do que está saindo nas caixas agora;
   * `frameDt` = tempo desde o quadro anterior. Devolve quantos passos a simulação deve dar.
   */
  advance(heard: number, frameDt: number): number {
    if (!this.started) {
      this.started = true;
      this.est = heard;
      this.sim = heard;
      return 0;
    }
    this.est += frameDt;
    const err = heard - this.est;
    if (Math.abs(err) > RESYNC) this.est = heard;
    else this.est += err * PULL;
    const behind = this.est - this.sim;
    if (behind > RESYNC || behind < -RESYNC) {
      // correr atrás de mais de 1/4 de segundo seria um avanço rápido injogável: pula junto
      this.sim = this.est - this.dt;
      this.jumped = true;
    }
    return Math.max(0, Math.floor((this.est - this.sim) / this.dt + 1e-6));
  }

  /** Consome um passo e devolve o instante dele na música. */
  step(): ClockStep {
    this.sim += this.dt;
    const out = { time: this.wrap(this.sim), jumped: this.jumped };
    this.jumped = false;
    return out;
  }
}
