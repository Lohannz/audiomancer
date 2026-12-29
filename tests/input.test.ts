import { describe, expect, it } from 'vitest';
import { keyId } from '../src/app/input';

describe('input — normalização do código da tecla', () => {
  it('usa o code físico quando presente', () => {
    expect(keyId({ code: 'ShiftLeft', key: 'Shift' })).toBe('ShiftLeft');
    expect(keyId({ code: 'KeyX', key: 'x' })).toBe('KeyX');
    expect(keyId({ code: 'ArrowLeft', key: 'ArrowLeft' })).toBe('ArrowLeft');
  });

  it('cai no key quando o ambiente entrega code vazio (Shift deixa de sumir)', () => {
    // ambiente embutido entrega modificadores com code vazio — era a causa do dash nunca disparar
    expect(keyId({ code: '', key: 'Shift' })).toBe('ShiftLeft');
    expect(keyId({ code: 'Unidentified', key: 'Shift' })).toBe('ShiftLeft');
    expect(keyId({ code: '', key: ' ' })).toBe('Space');
    expect(keyId({ code: '', key: 'x' })).toBe('KeyX');
    expect(keyId({ code: '', key: 'c' })).toBe('KeyC');
    expect(keyId({ code: '', key: 'ArrowUp' })).toBe('ArrowUp');
    expect(keyId({ code: '', key: 'Escape' })).toBe('Escape');
  });

  it('reconhece Shift por keyCode 16, code "Shift" ou key variante', () => {
    expect(keyId({ code: '', key: 'Unidentified', keyCode: 16 })).toBe('ShiftLeft');
    expect(keyId({ code: 'ShiftLeft', key: 'Shift', keyCode: 16 })).toBe('ShiftLeft');
    expect(keyId({ code: 'ShiftRight', key: 'Shift', keyCode: 16 })).toBe('ShiftLeft');
    expect(keyId({ code: 'Shift', key: 'Shift' })).toBe('ShiftLeft');
    expect(keyId({ code: '', key: 'ShiftLeft' })).toBe('ShiftLeft');
    expect(keyId({ code: '', key: 'v' })).toBe('KeyV');
  });
});
