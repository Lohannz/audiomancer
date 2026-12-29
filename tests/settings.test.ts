import { describe, expect, it } from 'vitest';
import { parseSettings } from '../src/app/settings';

describe('opções salvas', () => {
  it('sem nada salvo usa os padrões e segue o "reduzir movimento" do sistema', () => {
    expect(parseSettings(null)).toEqual({ music: 0.8, sfx: 0.7, reduceFx: false });
    expect(parseSettings(null, true).reduceFx).toBe(true);
  });

  it('a escolha salva vence a do sistema', () => {
    expect(parseSettings('{"music":0,"sfx":0.25,"reduceFx":false}', true)).toEqual({
      music: 0,
      sfx: 0.25,
      reduceFx: false,
    });
  });

  it('valor estragado nunca vira volume alto demais nem NaN', () => {
    expect(parseSettings('{"music":40,"sfx":"alto","reduceFx":1}')).toEqual({ music: 1, sfx: 0.7, reduceFx: false });
    for (const raw of ['{quebrado', 'null', '[]', '7']) expect(parseSettings(raw).music).toBe(0.8);
  });
});
