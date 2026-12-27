import type { PlatformInput } from '../core/platformSim';
import type { InputState } from '../core/types';

/** Teclado + mouse. O objetivo (mira) é convertido para o mundo pelo chamador. */
export class Input {
  private keys = new Set<string>();
  mouseClientX = window.innerWidth * 0.62;
  mouseClientY = window.innerHeight * 0.45;
  mouseDown = false;
  private dashQueued = false;
  private jumpQueued = false;
  private shiftQueued = false;
  private canvas: HTMLCanvasElement;
  onPause?: () => void;
  onAnyGesture?: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        this.onPause?.();
        return;
      }
      if (e.repeat) return;
      this.onAnyGesture?.();
      if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
      }
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.dashQueued = true;
      if (e.code === 'Space' || e.code === 'KeyW' || e.code === 'ArrowUp') this.jumpQueued = true;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.shiftQueued = true;
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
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
    this.keys.clear();
  }

  /** Input do modo plataforma: A/D move, Espaço/W pula, Shift investe, mouse mira/atira. */
  samplePlatform(aimWorldX: number, aimWorldY: number): PlatformInput {
    const k = this.keys;
    const jumpHeld = k.has('Space') || k.has('KeyW') || k.has('ArrowUp');
    const jumpPressed = this.jumpQueued;
    this.jumpQueued = false;
    const dashPressed = this.shiftQueued;
    this.shiftQueued = false;
    return {
      left: k.has('KeyA') || k.has('ArrowLeft'),
      right: k.has('KeyD') || k.has('ArrowRight'),
      down: k.has('KeyS') || k.has('ArrowDown'),
      jumpPressed,
      jumpHeld,
      dashPressed,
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
