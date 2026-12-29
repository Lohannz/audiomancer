import type { PlatformInput } from '../core/platformSim';
import type { InputState } from '../core/types';

/**
 * Código físico da tecla com reserva pelo `key` (layout/ambiente). Alguns
 * ambientes entregam teclas modificadoras (Shift) com `e.code` vazio; sem esta
 * reserva o Shift nunca era reconhecido e a investida não disparava.
 */
export function keyId(e: Pick<KeyboardEvent, 'code' | 'key'> & { keyCode?: number; which?: number }): string {
  // Shift por qualquer sinal disponível (keyCode 16 é o mais universal entre ambientes)
  if (e.keyCode === 16 || e.which === 16) return 'ShiftLeft';
  const code = e.code;
  if (code && code !== 'Unidentified' && !/^Shift$/i.test(code)) return code;
  const k = e.key ?? '';
  if (/^shift$/i.test(k) || /^shift(left|right)$/i.test(k)) return 'ShiftLeft';
  if (k === ' ' || k === 'Spacebar') return 'Space';
  if (k === 'Control') return 'ControlLeft';
  if (k === 'Alt') return 'AltLeft';
  if (k.length === 1) {
    if (/[a-z]/i.test(k)) return `Key${k.toUpperCase()}`;
    if (/[0-9]/.test(k)) return `Digit${k}`;
  }
  return k;
}

/** Teclado + mouse. O objetivo (mira) é convertido para o mundo pelo chamador. */
export class Input {
  private keys = new Set<string>();
  mouseClientX = window.innerWidth * 0.62;
  mouseClientY = window.innerHeight * 0.45;
  mouseDown = false;
  private dashQueued = false;
  private jumpQueued = false;
  private shiftQueued = false;
  private blastQueued = false;
  /** Fora da partida as teclas pertencem à página (botões, controles de volume). */
  active = false;
  onPause?: () => void;
  onAnyGesture?: () => void;

  constructor(canvas: HTMLCanvasElement) {
    // captura (true): recebe a tecla antes de qualquer elemento que pare a propagação
    window.addEventListener(
      'keydown',
      (e) => {
        const code = keyId(e);
        if (code === 'Escape') {
          this.onPause?.();
          return;
        }
        if (!this.active) return;
        const firstPress = !this.keys.has(code);
        // repeat só é ignorado quando a tecla já estava registrada (robusto contra
        // ambientes que marcam modificadores como repeat logo no primeiro keydown)
        if (e.repeat && !firstPress) return;
        this.onAnyGesture?.();
        if (code === 'Space' || code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight') {
          e.preventDefault();
        }
        this.keys.add(code);
        if (code === 'Space' || code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Shift') this.dashQueued = true;
        if (code === 'Space' || code === 'KeyW' || code === 'ArrowUp') this.jumpQueued = true;
        // Shift = investida; V = alternativa sem modificador
        if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Shift' || code === 'KeyV') this.shiftQueued = true;
        if (code === 'KeyC') this.blastQueued = true;
      },
      true,
    );
    window.addEventListener(
      'keyup',
      (e) => {
        const code = keyId(e);
        this.keys.delete(code);
        if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Shift') {
          this.keys.delete('ShiftLeft');
          this.keys.delete('ShiftRight');
        }
      },
      true,
    );
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDown = false;
    });
    canvas.addEventListener('mousemove', (e) => {
      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
    });
    canvas.addEventListener('mousedown', (e) => {
      this.onAnyGesture?.();
      if (e.button === 0) {
        this.mouseDown = true;
        this.mouseClientX = e.clientX;
        this.mouseClientY = e.clientY;
      }
      // botão direito = investida (alternativa ao Shift)
      if (e.button === 2) this.shiftQueued = true;
      e.preventDefault();
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  resetTransient(): void {
    this.mouseDown = false;
    this.dashQueued = false;
    this.jumpQueued = false;
    this.shiftQueued = false;
    this.blastQueued = false;
    this.keys.clear();
  }

  /**
   * Input do modo plataforma: WASD/setas move, Espaço/W pula, Shift investe na
   * direção das setas, X espada, C explosão, mouse mira/clica (espada).
   */
  samplePlatform(aimWorldX: number, aimWorldY: number): PlatformInput {
    const k = this.keys;
    const jumpHeld = k.has('Space') || k.has('KeyW') || k.has('ArrowUp');
    const jumpPressed = this.jumpQueued;
    this.jumpQueued = false;
    const dashPressed = this.shiftQueued;
    this.shiftQueued = false;
    const blastPressed = this.blastQueued;
    this.blastQueued = false;
    return {
      left: k.has('KeyA') || k.has('ArrowLeft'),
      right: k.has('KeyD') || k.has('ArrowRight'),
      up: k.has('KeyW') || k.has('ArrowUp'),
      down: k.has('KeyS') || k.has('ArrowDown'),
      jumpPressed,
      jumpHeld,
      dashPressed,
      attack: k.has('KeyX'),
      blastPressed,
      shoot: this.mouseDown,
      aimX: aimWorldX,
      aimY: aimWorldY,
    };
  }

  sample(aimWorldX: number, aimWorldY: number): InputState {
    const k = this.keys;
    const left = k.has('KeyA') || k.has('ArrowLeft');
    const right = k.has('KeyD') || k.has('ArrowRight');
    const up = k.has('KeyW') || k.has('ArrowUp');
    const down = k.has('KeyS') || k.has('ArrowDown');
    const dash = this.dashQueued;
    this.dashQueued = false;
    return {
      moveX: (right ? 1 : 0) - (left ? 1 : 0),
      moveY: (down ? 1 : 0) - (up ? 1 : 0),
      aimX: aimWorldX,
      aimY: aimWorldY,
      shoot: this.mouseDown,
      dash,
    };
  }
}
