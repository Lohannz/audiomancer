# Audiomancer

**Qualquer música vira a fase.** Cada classe de monstro se move e ataca no ritmo
do instrumento dela na música — e você lê a música para prever os golpes. O
jogador é livre (sem QTE): anda, pula, dá dash e golpeia com a espada.

Design e decisões: [DESIGN.md](DESIGN.md).

## Modos

- **Metroidvania** (padrão): a música inteira toca em loop gapless (0 → duração)
  e cada seção da faixa vira uma **sala** do mundo. A **investida (dash, `Shift`)**
  já vem com o jogador desde o início: avanço rápido de **distância fixa** (190 px)
  na direção das direcionais apertadas (8 direções; sem direcional, para onde está
  olhando). A carga **volta sempre que o jogador toca o chão** (e ao quicar no
  chefe, ou ao renascer de um vão) — no ar é uma investida por salto; colete os sigilos
  (**Salto Vocal** na sala 2 e **Planar** na sala 3) para abrir os portais e
  atravessar todas as salas. Ataque básico com **espada** no `X` (na direção em
  que olha) ou no botão esquerdo do mouse (arco na direção do cursor; corta
  projéteis inimigos). A barra de **explosão** enche com o tempo: cheia, `C`
  dispara uma rajada em leque de projéteis na direção em que olha; eles
  atravessam a sala ferindo inimigos/chefe e limpando projéteis/orbes pelo
  caminho, e só estouram ao bater nas laterais.
- **Arena rítmica**: arena top-down com a música inteira; tiro livre no mouse.
- **Boss rítmico — "A Música"** (estilo Cuphead): um único chefe numa arena de
  uma tela (duas plataformas laterais). **As fases são as seções da faixa** (com
  transição invulnerável e limpeza de avisos/golpes ao mudar de seção) e cada um
  dos 6 instrumentos orbita o corpo do chefe. **Cada instrumento tem o seu próprio
  golpe — nada de rajadas de projéteis**: o chefe lê as **batidas reais de cada
  canal** (onsets do instrumento na música) e agenda o golpe **em cima de uma
  batida do próprio canal**. O telegrafo aparece na arena durante o aviso
  (0,34–0,95 s antes) e o golpe dispara no instante em que o instrumento toca
  aquela batida. Canal calado não tem batida e não ataca; depois de
  atacar, o instrumento pula 1 ou 2 batidas suas. O chefe luta em **frases**: alguns
  golpes seguidos de um respiro curto, para você ler e revidar.
  A força = intensidade do canal na batida (0,65) + acento da batida (0,35), que
  escala área, velocidade, quantidade e dano. O chefe faz **um golpe por vez**
  (aviso → batida → efeito → recuperação curta) e a fila entre os instrumentos
  mistura tempo de espera, volume do canal e força da batida, então música densa
  vira ritmo de chefe, não enxurrada. Movesets:
  **Drummer** = anel de choque rasteiro no chão (pule ou saia da área);
  **Basser** = coluna de grave no seu X (saia para o lado);
  **Guiter** = faixa de corte horizontal na sua altura (suba/desça da faixa);
  **Synth** = acorde de 2–4 pilares de equalizador em 7 faixas, sempre sobrando
  faixa segura; **Piano** = 3–6 teclas em cascata (passe pelos vãos); **Vocal** =
  1–3 orbes de vibrato lentos que te perseguem (corte com a
  espada ou corra). Golpes múltiplos caem nas **próximas
  notas reais** do instrumento; se só houver uma, saem juntos, como um acorde.
  Todo golpe tem **telegrafo visual próprio** antes da batida, e a faixa do
  instrumento no topo diz como desviar;
  os orbes dos instrumentos pulsam a cada batida do próprio canal e o que está
  devendo o golpe ganha um halo durante o aviso.
  O corpo do chefe **se move por uma IA guiada pelo RMS** (envelopes rápido e
  lento da energia): calmo = **deriva** devagar e baixo no centro; médio =
  **arcos** amplos alternando lados com bojo para cima/baixo; energia sustentada
  = **figura-8** no alto; crescendo = **investida** rasante na direção do
  jogador; pico forte = **mergulho** com aviso de coluna no chão antes de cair
  (dá tempo de sair). O corpo também respira com a energia (tamanho/agitação) e
  ferir por contato segue valendo; os orbes crescem/apagam com a intensidade do
  canal. O jogador tem dash direcional, salto duplo, planar, espada (`X` ou
  mouse) e explosão carregada (`C`); **quicar no corpo do chefe** (cair por cima)
  dá um impulso para cima e **reseta a investida e o salto duplo**. A vida do
  chefe escala com a duração da música (`BOSS_TUNING` em `src/core/platformSim.ts`).
  Zerar a vida do chefe = vitória; vida do jogador zerada = derrota. A faixa
  inteira toca em loop.
- **Modo teste** (laboratório): uma classe por vez, **sem tomar dano**, com todos
  os sigilos. O áudio toca **só o instrumento da classe escolhida** e as outras
  classes somem de verdade; "Nenhuma" (0) devolve o mix completo. Atalhos 1–6
  (ou um clique na faixa do topo) escolhem a classe. A tela mostra a intenção e o
  motivo de cada golpe, e avisa quando a música não tem aquele instrumento. A classe assinatura da música aparece com ★ (e vira elite
  no jogo normal).

## Tela

- **Faixas no topo**, uma por instrumento, sempre fora da área de jogo: as próximas
  batidas (1,6 s) deslizam até a linha de acerto, a barra mostra a intensidade e a
  faixa acende na batida. "Não toca" = a música não tem o instrumento.
- **Mapa da música** na borda superior, com as seções e o ponto atual. Na luta, a
  barra do chefe fica logo abaixo, marcada pelas fases.
- **Fundo**: um equalizador e uma corda por instrumento, na cor da classe.
- **Opções** (menu e pausa): volume da música, volume dos efeitos e **Reduzir
  clarões e tremor**, que já nasce ligada se o sistema pede menos movimento.
- O jogo pausa sozinho quando a janela perde o foco.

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
  **"Pular e ler por frequência"**.
- **A saída da IA é conferida** antes de valer: números inválidos, saturação, stems
  mudos ou soma que não tem nada a ver com a música são recusados e **nunca vão para
  a biblioteca**. O jogo tenta a GPU mais uma vez e, se não der, segue por frequência.
  Resultado só estranho é aceito, com um aviso no console.
- **A separação acontece uma vez por música** e é salva assim que termina. Trocar de
  modo usa a música que já está na memória e leva cerca de 0,1 s.
- **A CPU nunca entra sozinha**: são uns 20 minutos por música. Sem WebGPU, só começa
  se você pedir, no botão "IA" da música salva.
- **Batidas por instrumento:** cada stem é lido por fluxo espectral (quando entra
  uma nota nova), e não pelo volume, e cada batida é cravada no ataque.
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

- **Densidade**: `AIR_BUDGET` é o teto de projéteis inimigos na sala, contando os já
  prometidos por um aviso; `MOVE_SHOTS` diz quantos cada golpe solta. Com o ar
  cheio, o inimigo respira naquela batida em vez de sair do ritmo.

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
a música é salva com o arquivo original, e o botão "IA" separa depois, em estéreo e
com a mesma qualidade.
Músicas salvas por versões antigas continuam abrindo: na primeira vez os stems são
conferidos. As que ficaram sem instrumentos e sem o arquivo original pedem para você
soltar o arquivo de novo, uma vez. O áudio continua sem sair do computador.

Dá para **carregar várias músicas de uma vez**: escolha vários arquivos no
seletor (ou arraste todos juntos para a área de drop). Elas são decodificadas em
lote, com progresso ("Importando 2 de 5…"), e todas entram na biblioteca para
você escolher qual jogar em seguida (arquivos já salvos são pulados, sem apagar
os stems existentes). A separação por IA (Demucs) roda ao carregar um arquivo
individual; no lote a música entra sem stems e é separada na primeira vez que
você a abre (com WebGPU).

## Rodar

```powershell
cd projects\audiomancer
npm install
npm run dev      # desenvolvimento em http://localhost:5199
npm test         # núcleo puro (análise, stems, simulação)
npm run build    # typecheck + bundle estático em dist/
npm run preview  # serve o build (use -- --port 5200 se quiser outra porta)
npm run desktop  # build web + compila o Audiomancer.exe (app de desktop)
```

### Desktop (Windows)

`npm run desktop` gera o **Audiomancer.exe** (~380 KB) na raiz do projeto, junto
das DLLs do WebView2 (`Microsoft.Web.WebView2.Core.dll`,
`Microsoft.Web.WebView2.WinForms.dll`, `WebView2Loader.dll`) e do build web em
`dist/`. Dê dois cliques no exe para jogar — não abre navegador, não precisa de
Node nem de servidor rodando.

- O host é **WinForms + WebView2** (o motor Chromium do Edge que já vem no
  Windows 10/11): o jogo é exatamente o mesmo app web de `dist/`, servido por um
  host virtual `https://audiomancer.local` — canvas, Web Audio, IndexedDB,
  workers, WASM e **WebGPU (Demucs)** funcionam igual ao Edge, inclusive o
  arrastar-e-soltar arquivos do Explorer na janela.
- **F11** alterna tela cheia; `Esc` é o pause do jogo; fechar a janela encerra.
  Abrir o exe de novo com ele já aberto apenas foca a janela existente.
- A biblioteca de músicas e o cache do modelo ficam em
  `%LOCALAPPDATA%\Audiomancer\WebView2` (separados do perfil do navegador; para
  levar as músicas do navegador para o desktop, importe os arquivos de novo ou
  use o mesmo perfil via `AUDIOMANCER_WEBVIEW_DATA`).
- Requisitos: Windows 10/11 com o Runtime do WebView2 (já vem com o Edge; se
  faltar, o exe avisa e mostra o link). O SDK do WebView2 só é necessário para
  **compilar** — o `desktop/build.mjs` reaproveita o cache local do Soundpad ou
  baixa do NuGet uma vez em `desktop/host/.cache`.
- Para distribuir: copie `Audiomancer.exe`, as 3 DLLs do WebView2 e a pasta
  `dist/` juntos.
- Depuração: `AUDIOMANCER_DEVTOOLS=1` libera o devtools e
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9339"` expõe o
  CDP (mesmo esquema do Soundpad). O ícone é gerado por
  `node desktop/make-icon.mjs` (`desktop/audiomancer.ico`).

Na tela inicial escolha a aba (Metroidvania / Arena rítmica / Boss / Modo teste)
e clique em **Jogar faixa demo** (música sintetizada embutida; usa análise por
bandas) ou arraste um ou vários `.mp3/.wav/.ogg` (um arquivo usa Demucs quando
há WebGPU; vários entram na biblioteca em lote).

## Controles

| Ação | Tecla |
| --- | --- |
| Mover | `A/D` ou setas (plataforma) · `WASD` (arena) |
| Pular / planar | `W` / `Espaço` (segure no ar para planar) |
| Investida (dash) | `Shift` (ou `V`/botão direito) + direcional (8 direções; 190 px; volta ao tocar o chão) |
| Ataque básico (espada) | `X` (na direção em que olha; Metroidvania/Modo teste/Boss) |
| Explosão carregada | `C` com a barra cheia (rajada de projéteis na direção em que olha; atravessa a sala e estoura nas laterais) |
| Quicar no chefe | cair por cima do corpo (reseta investida e salto duplo) |
| Mirar | mouse |
| Golpear com a espada (Metroidvania/Modo teste/Boss) | botão esquerdo (na direção do cursor) |
| Atirar (Arena) | botão esquerdo (segure) |
| Escolher classe no Modo teste | clique na faixa do topo ou teclas `1`–`6` (`0` = nenhuma) |
| Pausar | `Esc` |

## Estrutura

```
src/core/     puro, testável no Node: FFT/análise, stems, timeline, RNG, simulações, demo
src/app/      navegador: decode/playback (mix + stems), input, render, HUD, telas
src/ml/       separação por IA: worker Demucs (ONNX Runtime Web), DSP/FFT (MIT, ChordWave)
public/ort/   wasm do ONNX Runtime servido pela própria origem
desktop/      host nativo Windows (WinForms + WebView2) que embala dist/: Program.cs, build.mjs, make-icon.mjs, audiomancer.ico
tests/        vitest do núcleo
```
