# Audiomancer

**Qualquer música vira a fase.** Cada classe de monstro se move e ataca no ritmo
do instrumento dela na música — e você lê a música para prever os golpes. O
jogador é livre (sem QTE): anda, pula, dá dash e golpeia com a espada.

Design e decisões: [DESIGN.md](DESIGN.md).

## Modos

- **Metroidvania** (padrão): a música inteira toca em loop gapless (0 → duração)
  e cada seção da faixa vira uma **sala** do mundo. A **investida (dash, `Shift`)**
  já vem com o jogador desde o início; colete os sigilos (**Salto Vocal** na sala 2
  e **Planar** na sala 3) para abrir os portais e atravessar todas as salas.
  Ataque com **espada** (arco na direção do mouse; corta projéteis inimigos).
- **Arena rítmica**: arena top-down com a música inteira; tiro livre no mouse.
- **Boss rítmico — "A Música"** (estilo Cuphead): um único chefe numa arena de
  uma tela (duas plataformas laterais). **As fases são as seções da faixa** (com
  transição invulnerável e limpeza de tiros ao mudar de seção) e cada um dos 6
  instrumentos orbita o corpo do chefe. **Os ataques são guiados pelo sinal de
  cada canal, sem padrões inventados nem cooldowns**: *cada batida (onset) de um
  canal ativo* dispara o ataque daquele instrumento, e a força (quantidade de
  projéteis, tamanho, velocidade e dano) vem direto da música — intensidade do
  canal (alto/baixo) + força do acento. Música calma = 1 tiro pequeno e lento;
  música forte = vários, maiores e mais rápidos. Formas por instrumento: Drummer
  = ondas rasteiras nos dois sentidos; Basser = orbes de grave mirados (1–3);
  Guiter = crescente na altura do jogador (+ 2º corte no acento forte); Synth =
  notas miradas (1–4); Vocal = vibrato em leque (2–5); Piano = teclas caindo do
  céu (1–5). O corpo do chefe **respira com a energia (RMS)** da faixa: em trecho
  alto fica maior, mais alto na tela e mais agitado; em trecho baixo, menor, mais
  baixo e lento; os orbes crescem/apagam com a intensidade do canal. O jogador tem
  dash, salto duplo, planar e espada (corte o chefe e os projéteis); a vida do
  chefe escala com a duração da música (`BOSS_TUNING` em `src/core/platformSim.ts`).
  Zerar a vida do chefe = vitória; vida do jogador zerada = derrota. A faixa
  inteira toca em loop.
- **Modo teste** (laboratório): uma classe por vez, **sem tomar dano**, com todos
  os sigilos. O áudio toca **só o instrumento da classe escolhida** e as outras
  classes somem de verdade; "Nenhuma" (0) devolve o mix completo. Atalhos 1–6
  escolhem a classe. A classe assinatura da música aparece com ★ (e vira elite
  no jogo normal).

## Classes

Seis classes, uma por stem do Demucs (IA de separação de instrumentos):

| Classe | Instrumento (stem) | Moveset (no ritmo do canal) |
| --- | --- | --- |
| Drummer | drums | hop, hop, slamJump (onda de choque), roll |
| Basser | bass | bassShot (orbe mirado), wave, takeoff → airVolley → bassSlam (híbrido chão/voo) |
| Guiter | guitar | slash, risingSlash, leapSlash, finisher (crescente) |
| Synth | other | note, chordFan, flyBy (rasante) |
| Vocal | vocals | dive, vibrato (leque), swoop (rasante em curva) |
| Piano | piano | staccato, glissando (deslize rasteiro), arpeggio (leque ascendente) |

Classes de canais inativos ficam congeladas; canal ativo = move e dispara os
golpes nas batidas do canal. A **classe assinatura** da música (a mais
característica; voz sintetizada em destaque tem prioridade) nasce como **elite**:
mais vida, maior, mais dano e moveset ampliado.

## Identificação dos instrumentos (IA + fallback)

- **Com WebGPU (Chrome/Edge atuais):** ao carregar um arquivo, o jogo roda o
  **Demucs v4 htdemucs_6s** (6 stems: drums, bass, other, vocals, guitar, piano)
  inteiramente no navegador — Web Worker + ONNX Runtime Web (WebGPU). O modelo
  (~116 MB, fp32) é baixado uma vez do Hugging Face e fica no Cache Storage; o
  áudio **nunca sai da máquina**. Há uma tela de progresso com botão
  **"Pular e jogar com análise por frequência"**.
- **Sem WebGPU, na demo ou se você pular:** a análise usa bandas de frequência
  (Basser 30–200 Hz, Guiter 250–800 Hz, Synth 800–2500 Hz, Vocal 2500–9000 Hz,
  Drummer = transientes). Nesse modo o **Piano** fica zerado (classe só de IA) e
  o Modo teste isola o áudio com filtros de banda (+ gate de transientes no
  Drummer) em vez de stems reais.

## Movesets e IA (fácil de ajustar)

Cada classe tem um **papel**, um **caminho** e uma **frase rítmica** (um golpe por
batida do canal), e a IA escolhe o golpe por **regras situacionais** (distância,
jogador acima/abaixo, no chão/ar, posição na frase, último golpe). Tudo isso mora
num único arquivo comentado: **[`src/core/movesetConfig.ts`](src/core/movesetConfig.ts)**.

- `MOVESET[classe].phrase` / `phrases`: a sequência de golpes por batida (mude a
  ordem ou os nomes e o ritmo dos ataques muda).
- `MOVESET[classe].rules`: regras `{ move, score, minDist/maxDist, playerAbove,
  playerBelow, grounded, flying, slots, lastMoveNot, label }`. Maior `score` vence
  (a frase padrão vale 1). `label` é o texto do "porquê" no debug.
- `MOVESET[classe].phrase` também aceita `'rest'` = **respiro**: consome uma batida
  sem atacar (pausa visível entre frases; nenhuma regra ataca por cima dele). Todas
  as classes têm pelo menos um respiro por ciclo, o que dá a sensação de "cantar"
  (frases com começo, fim e suspiro).
- `MOVESET[classe].path`: velocidade, banda de distância no chão (`keepMin`/
  `keepMax`), órbita/altitude/recuo dos voadores e `groove` (0..1): fração do ciclo
  de batida em que o inimigo se move — ele **anda em pulso com a música** (anda na
  janela após a batida e para até a próxima), em vez de deslizar continuamente.
- `MOVE_LEAD`: telegrafo (segundos antes da batida) de cada golpe. Os números de
  dano/velocidade/quantidade ficam em `fireMove` (`src/core/platformSim.ts`).
- **Leitura da batida**: `MOVE_WEIGHT` (1 leve, 2 médio, 3 pesado), `MOVE_LIGHT_ALT`
  (o que um golpe vira em batida rápida) e `BEAT` (`strongMin` = força mínima do
  onset para batida forte; `fastGap` = intervalo até a próxima batida abaixo do
  qual ela é "rápida"; `waitStrong` = quanto um golpe pesado espera por uma batida
  forte; `leadSlack` = folga para começar o telegrafo). Na prática: golpes leves
  saem em qualquer batida; médios/pesados não saem em batida rápida (viram a
  alternativa leve); golpes pesados (`slamJump`, `bassSlam`, `finisher`,
  `chordFan`, `arpeggio`) preferem uma batida forte — esperam até `waitStrong` por
  ela e, se não houver forte à vista, saem na fraca mesmo (o debug mostra
  `sem batida forte à vista` ou `batida rápida → slash`).

A lógica que lê essa tabela é `src/core/enemyBrains.ts` (`chooseMoveAI`), pura e
determinística. O **ambiente** também é respeitado (`platformSim.ts`): inimigos de
chão nunca andam/rolam/escorregem para fora de um vão (param na beirada), pulos e
investidas têm o alvo limitado ao mesmo piso (`safeGroundX`/`ledgeScale`/`slamJumpTargetX`),
o Basser só mergulha (bassSlam) para piso sólido e, por segurança, se algum inimigo
de chão acabar caindo num vão (ex.: empurrão), ele volta para o piso sólido mais
próximo em vez de sumir. No **Modo teste**, cada inimigo mostra acima de si a intenção
atual da IA e o motivo (ex.: `IA ROLL! · longe → roll para fechar`). Em
desenvolvimento, `window.__audiomancer.moveset` expõe a tabela (mutável pelo
console) para ajustes ao vivo. Há testes das frases e regras em
`tests/enemyAi.test.ts`.

Identidades atuais: **Drummer** brigão de chão (sem projétil: hop/slamJump/roll);
**Basser** tanque híbrido (chão ↔ voo, decola se o jogador está acima, slam no
pouso); **Guiter** duelista (footsies, risingSlash anti-aéreo, leapSlash, finisher);
**Synth** artilheiro voador (kite: orbita, recua, flyBy para escapar, chordFan);
**Vocal** predadora aérea (circula acima, dive/swoop com mira antecipada, vibrato);
**Piano** esgrimista de teclas (staccato, glissando para trocar de lado, arpejo
em escada com notas saindo a cada 60 ms).

Créditos da IA: [Demucs](https://github.com/facebookresearch/demucs) (Meta, MIT);
export ONNX e DSP do ramo espectral de
[ChordWave](https://github.com/ichinaski/chordwave) (MIT, `src/ml/fft.ts` e
`src/ml/demucsDsp.ts`); modelo espelhado por ChordWave no Hugging Face;
[ONNX Runtime Web](https://onnxruntime.ai/) (MIT).

## Biblioteca (músicas salvas com os stems)

Toda música que você carrega fica salva no próprio navegador (**IndexedDB**), junto
com os 6 stems separados por IA (PCM 16 bits: mono 32 kHz para a faixa e mono
44,1 kHz para os stems; ~100 MB por música de 3 min). A lista **"Suas músicas"**
aparece no menu: clique para jogar na hora, sem decodificar nem rodar o Demucs de
novo (carrega em menos de 1 s). Reenviar o mesmo arquivo também reaproveita a
entrada salva. O `×` remove a música da biblioteca. Se você pular a separação,
a música é salva sem stems (badge "análise por bandas") e pode ser reenviada
depois para ganhar os stems. O áudio continua sem sair do computador.

## Rodar

```powershell
cd projects\audiomancer
npm install
npm run dev      # desenvolvimento em http://localhost:5199
npm test         # núcleo puro (análise, stems, simulação)
npm run build    # typecheck + bundle estático em dist/
npm run preview  # serve o build (use -- --port 5200 se quiser outra porta)
```

Na tela inicial escolha a aba (Metroidvania / Arena rítmica / Modo teste) e
clique em **Jogar faixa demo** (música sintetizada embutida; usa análise por
bandas) ou arraste um `.mp3/.wav/.ogg` (usa Demucs quando há WebGPU).

## Controles

| Ação | Tecla |
| --- | --- |
| Mover | `A/D` ou setas (plataforma) · `WASD` (arena) |
| Pular / planar | `W` / `Espaço` (segure no ar para planar) |
| Investida (dash) | `Shift` |
| Mirar | mouse |
| Golpear com a espada (Metroidvania/Modo teste) | botão esquerdo |
| Atirar (Arena) | botão esquerdo (segure) |
| Escolher classe no Modo teste | clique no painel ou teclas `1`–`6` (`0` = nenhuma) |
| Pausar | `Esc` |

## Estrutura

```
src/core/     puro, testável no Node: FFT/análise, stems, timeline, RNG, simulações, demo
src/app/      navegador: decode/playback (mix + stems), input, render, HUD, telas
src/ml/       separação por IA: worker Demucs (ONNX Runtime Web), DSP/FFT (MIT, ChordWave)
public/ort/   wasm do ONNX Runtime servido pela própria origem
tests/        vitest do núcleo
```
