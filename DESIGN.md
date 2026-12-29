# Audiomancer — design

Jogo de arena onde **qualquer música vira a fase**. Cada classe de monstro se move
no ritmo do seu canal de instrumento na música; o jogador é livre.

## Pilares

1. **Você lê a música pra ler o inimigo.** Riff de baixo = Bassers vindo; guitarra
   calada = Guiters inertes; ataque de bateria = Drummer reposiciona.
2. **O jogador não está preso ao beat.** Move, mira, atira e dá dash livremente
   (sem QTE rítmico). O ritmo é do mundo, não é uma obrigação.
3. **A música esculpe a fase.** Seções viram o ritmo da arena, energia (RMS) vira
   intensidade/lotação/luz, canais ativos decidem o que nasce e quando.
4. **Cada classe tem assinatura visual e sonora.** Cor, silhueta e comportamento
   próprios; a barra de canais no HUD mostra quem está vivo na mixagem.

## Classes (canais de frequência)

Um MP3 é uma mistura; na v1 o "instrumento" é a energia de uma banda de
frequências (DSP próprio, funciona com qualquer música). O contrato do jogo é
`ChannelActivity`: plugar stems reais (Demucs) depois não muda o resto do código.

| Classe | Banda | Ativa quando | Movimento | Ataque |
| --- | --- | --- | --- | --- |
| Drummer | transientes (fluxo espectral) | onset | rápido, reposiciona | investida no golpe de percussão |
| Basser | 30–200 Hz | envelope baixo | lento, tank | pancada de área curta ao encostar |
| Guiter | 200–800 Hz | envelope médio | médio | dispara rajadas nos acentos |
| Synth | 800–2500 Hz | envelope médio-agudo | flutua em volta | atira projéteis |
| Vox | 2500–9000 Hz | envelope agudo | errático (zigzag) | arrancada em picos |

Regra geral: **canal inativo = mob congela** (e leva dano normalmente); canal
ativo = move com velocidade proporcional à intensidade da banda; ataques
disparam em onsets da banda.

## Pipeline de áudio

```
MP3/WAV/OGG ──decode──► Float32 mono 32 kHz
                          │
                          ├─ pré-análise offline (passada única, FFT própria)
                          │   frames de ~93 Hz: RMS, energia por banda,
                          │   centroide espectral, onset por banda, seções
                          │
                          ├─ Timeline (cores puros, testável no Node)
                          │   seções → fases da arena; RMS → pressão de spawn,
                          │   luz e tamanho; banda dominante → mix de classes
                          │
                          └─ Web Audio (playback) + simulação determinística
                              com o relógio da música (mesma seed = mesma run)
```

- **Análise antes de tocar:** o timeline inteiro existe antes do jogo começar.
  Nada pesado durante o gameplay; o jogo só consulta o instante atual.
- **Núcleo puro:** `src/core` não conhece DOM nem Web Audio (roda em testes).
- **Navegador:** `src/app` cuida de decode, playback, input, render e HUD.
- **Faixa demo:** um synth puro gera uma música de ~55 s com seções e os cinco
  canais bem separados, para testar e jogar sem arquivo.

## Run (MVP)

- Uma arena circular/quadrada, câmera fixa; a música inteira é a run.
- Spawn nas bordas guiado pela energia da música e pelos canais ativos.
- Jogador: WASD/setas, mira com mouse, atira com botão, dash com Espaço/Shift.
- Fim da música → vitória com pontuação; vida zero → game over.
- HUD: vida, score, kills, tempo, seção atual, 5 barras de canal que acendem
  quando estão ativas e no instante dos onsets.

## Objetivo do autor (definido comigo)

Jogo bom de jogar + aprendizado absorvido + peça de portfólio explicável.
O que o projeto exercita: DSP/FFT/onsets, análise offline e timeline,
arquitetura de simulação determinística testável, geração guiada por sinal,
game feel/rendering, TypeScript estrito.

## Visão original vs modo atual

A ideia original do autor é um **jogo de plataforma estilo Metroidvania** com a mesma
regra: cada classe de monstro se move no ritmo do seu instrumento e a música esculpe
o mapa. Durante a discussão, a **arena rítmica** (este MVP) ficou boa e **é para
manter** — não é descartável. Plano:

- **Arena (atual):** jogável, autocontida, serve de laboratório e peça de portfólio.
- **Metroidvania (evolução):** reaproveita `src/core/analysis.ts` (timeline, canais,
  onsets, seções), `demo-track`, `enemies` (conceito/estatísticas) e o gating por canal;
  troca a simulação de arena por física de plataforma 2D (gravidade, chão/parede,
  salas conectadas) e gera salas/rotas a partir das seções da música.
- O núcleo puro e testável continua sendo a fronteira: análise e regras de canal não
  dependem de arena nem de plataforma.

## Decisões em aberto

- Salas/seções como arenas separadas (roguelike leve) ou arena única por música?
  v1: arena única com fases de pressão pelas seções.
- Bônus opcional de timing pro jogador (por ora: nenhum).
- Stems reais via Demucs (por ora: bandas de frequência).
- Nomes alternativos de classe (Guiter vs Guitarer) e do jogo.

## Estado atual (v2) — decisões implementadas

- **Plataforma Metroidvania** é o modo padrão: a música inteira toca em loop gapless
  e cada seção vira uma sala (3–8 salas, câmera horizontal, vãos, plataformas, sigilos
  dash/salto duplo/planar e portais). A **Arena rítmica** continua como modo alternativo.
- **Movesets v2**: cada classe tem movimento + ataques próprios (hops, rols, slams com
  onda de choque, voo híbrido do Basser, saltos/cortes do Guiter, fly-by do Synth,
  botes/curvas do Vocal, glissando/arpejo do Piano). Tudo sincronizado ao canal:
  canal inativo congela timers; ativo executa; impulsos persistem com atrito.
- **Espada do jogador** (Metroidvania/Modo teste/Boss): arco de 86 px, 24 de dano, empurrão
  curto, corta projéteis inimigos no arco; a Arena mantém o tiro. `X` golpeia na
  direção em que o jogador olha (`facing`, ângulo 0/π, guardado em `p.swingAng`
  para o render); o botão esquerdo continua mirando no cursor.
- **Investida (dash) direcional**: `Shift` usa o vetor unitário das direcionais
  apertadas (`A/D/W/S` ou setas → 8 direções, inclusive cima/baixo/diagonal, com
  colisão nos dois eixos); sem direcional, investe para o `facing`. Avanço
  rápido de **distância fixa** `P_DASH_DIST` = 190 px em `P_DASH_TIME` = 0,12 s
  (`P_DASH_SPEED` = 190/0,12 ≈ 1583 px/s; no último passo parcial a velocidade é
  escalada para fechar a distância exata), invulnerável 0,24 s. **Não há recarga
  por tempo**: `p.dashReady` volta sempre que o jogador toca o chão (`onGround`,
  inclusive plataformas e ao pousar de um dash vertical/descendente), ao quicar
  no chefe e ao renascer de um vão; no ar é uma investida por salto.
  `dashDirX/dashDirY`.
- **Explosão carregada (C)**: `p.charge` (0..1) enche em `P_CHARGE_TIME` (2,5 s).
  Cheia, `C` zera a barra e dispara um **leque de projéteis** (`P_BLAST_COUNT` = 9,
  `state.blastShots`) na direção do `facing`: cada projétil mira um ponto
  distribuído pela parede lateral (`P_BLAST_FAN_TOP` = 84 até
  `P_BLAST_FAN_BOTTOM` = `GROUND_Y - 64`), viaja em linha reta a
  `P_BLAST_SPEED` = 1500 px/s e **só estoura ao bater na lateral** (limite da
  sala `x = 0`/`room.width`, sólido ou portal trancado) — evento `blastBurst`
  no impacto. No caminho cada projétil atravessa e fere cada inimigo uma vez
  (`P_BLAST_DAMAGE` = 24 por projétil, com empurrão), fere o chefe uma vez por
  projétil e apaga projéteis inimigos e orbes do Vocal (`updateBlastShots`).
  O HUD (`hud.ts`) mostra a barra com a tecla `C` e o jogador tem um anel
  de carga ao redor (brilha quando cheia).
- **Quicar no chefe**: caindo sobre a parte de cima do círculo do corpo
  (`vy > 0`, zona superior), o jogador leva impulso (`P_STOMP_V` = 760) e
  **reseta a investida (`dashReady`) e o salto duplo** (`airJumps`); quem está subindo na zona
  superior não leva dano de contato. Evento `stomp` + SFX.
- **Input robusto**: `keyId()` em `src/app/input.ts` normaliza `KeyboardEvent`
  com `e.code` vazio usando `e.key` e `e.keyCode`/`e.which` (ambientes embutidos
  entregam `Shift` com `code: ""`; antes o dash nunca disparava). Os listeners de
  teclado usam fase de captura (`true`) e o primeiro `keydown` é aceito mesmo se
  vier marcado como `repeat`. Alternativas de investida: `V` e botão direito do
  mouse. Coberto em `tests/input.test.ts`.
- **Carregamento em lote**: o seletor (`multiple`) e o drop aceitam vários
  arquivos; `openFiles()` manda 1 arquivo para o fluxo normal (Demucs quando há
  WebGPU) e vários para `importFiles()`, que decodifica e salva cada um na
  biblioteca com progresso e resumo, pulando IDs já existentes para não apagar
  stems salvos.
- **Classe assinatura** (`signatureOf`): voz sintetizada em destaque (≥ ~1/3 da faixa
  ativa) vira a assinatura; senão, o canal mais presente. A assinatura nasce elite
  (×1,65 vida, escala 1,12, dano ×1,2, leques maiores) e tem peso ×2,4 no spawner.
- **Seis classes = seis stems do Demucs**: Drummer=drums, Basser=bass, Guiter=guitar,
  Synth=other, Vocal=vocals, Piano=piano (adicionado; só existe com separação por IA).
- **Separação por IA local**: worker `src/ml/demucsWorker.ts` (Demucs v4 htdemucs_6s
  fp32 via ONNX Runtime Web + WebGPU, modelo 116 MB em cache no navegador). Timeline
  dos canais vem de `src/core/stemAnalysis.ts` (RMS por frame de cada stem com piso
  absoluto para stems mudos não virarem classes fantasmas). Sem WebGPU/demo: análise
  por bandas de frequência e isolamento por filtros.
- **Modo teste**: uma classe por vez, invulnerável, todos os sigilos; classe escolhida
  age no ritmo real (ou metrônomo de 0,5 s no fallback por bandas); no áudio com stems
  toca só o stem da classe ("Nenhuma" = mix completo). Com IA não há metrônomo: se a
  música não tem o instrumento, o stem é silencioso e a classe fica parada.

## Leitura rítmica, relógio e tela (v3)

- **Batida = nota nova, não volume** (`src/core/onsets.ts`). Num baixo de 41 Hz um ciclo dura mais que um frame, então o volume sobe e desce com a própria onda e "bate" sem parar. O fluxo espectral por stem, com limiar adaptativo e intervalo mínimo por instrumento, só reage quando entra uma nota. O instante é cravado comparando a energia antes e depois (erro típico de 1 a 4 ms na música sintética de teste).
- **Vazamento**: um ataque fraco que coincide com um forte em outro stem é resto da separação e sai (`stemAnalysis.ts`).
- **"Ativo" = em frase** (`phrasesOf`): o canal fica aceso do primeiro ao último ataque de uma frase, mais a cauda da nota. Não pisca entre batidas (piscar cancelava o aviso) nem fica aceso por um pad parado.
- **Andamento** (`tempo.ts`): autocorrelação dos ataques. Serve para subdivisões e efeitos; **nenhum golpe do chefe nasce da grade**, só de notas reais (`noteRun`).
- **Relógio** (`musicClock.ts`): a simulação anda em passos fixos de 1/60 s e o relógio persegue a posição que se OUVE (descontada a latência de saída). Desvio pequeno é corrigido aos poucos; laço, pausa longa e salto ressincronizam e cancelam avisos órfãos.
- **Por que não há hitstop**: congelar a simulação no impacto atrasa o golpe seguinte em relação à música. O impacto vem de um soco de câmera, partículas e número de dano.
- **Teto de projéteis** (`AIR_BUDGET`): com batidas mais fiéis, um piano corrido com 5 inimigos passava de 60 projéteis na tela. Com o ar cheio o inimigo usa o respiro da frase.
- **Conferência da IA** (`src/ml/stemCheck.ts`): o resíduo da soma dos stems fica entre -25 e -32 dB em música real e perto de -5 dB em timbre sintético difícil. Só é recusado o que é lixo com certeza (valores inválidos, tudo mudo, resíduo acima de +3 dB); o resto passa com aviso. Recusar por engano custa muito mais ao jogador que aceitar algo estranho.
- **Sem CPU automática** (`demucsClient.ts`): são ~20 min por música. A GPU tem duas tentativas e o jogo segue por frequência; a CPU só roda a pedido.
- **Separar sempre do arquivo original**: a biblioteca guarda o arquivo (`file`), porque `samples` é mono a 32 kHz. Uma versão chegou a separar dessa cópia mandando o mesmo vetor nos dois canais; o worker normalizava duas vezes e a saída vinha estragada.
- **Música na memória** (`playLoaded` em `main.ts`): trocar de modo não decodifica, separa nem analisa de novo.
- **Limitador só nos efeitos** (`audio.ts`): na música, ele subia o volume uns 3 dB e achatava os trechos altos.
- **Biblioteca**: mesmo banco (v1), só com campos opcionais novos (`stemsChecked`, `gains`, `file`, `hasFile`, `aiSkipped`). Não há migração nem perda: uma versão antiga ainda abre o que a nova gravou. `gains` guarda o ganho de stems acima de 0 dB, que antes eram cortados.
- **Análise em Workers** (`src/app/analysisClient.ts`): um por instrumento, em paralelo. Uma música salva de 3:32 abre em ~3 s, sem congelar a tela.
- **HUD** (`hud.ts`, `channelStrip.ts`): as faixas mostram o futuro (1,6 s), porque ver a batida só quando ela acontece não ajuda a reagir. O HUD mede a própria altura e empurra o palco para baixo (`setTopInset`), então nunca cobre a área de jogo.
- **Fundo** (`instrumentBays.ts`): seis equalizadores com história curta (cada barra é 45 ms mais antiga que a do centro) e uma corda que vibra na batida.

## Modo BOSS - "A Música" (v5)

- Arena única de uma tela (1280 px, duas plataformas laterais); jogador com dash, salto duplo, planar e espada.
- O chefe é a música: corpo central com rosto + 6 orbes (um por instrumento/canal). Fases = seções da faixa (transição invulnerável de 0,9 s que limpa avisos/golpes/orbes e segura os ataques).
- **Agendamento por batida do canal (v5)**: cada golpe é marcado e disparado numa **batida real do próprio canal** (`beatsOf`: onset > 0,24), sem carga lenta. Com `act === null`, o chefe olha as próximas batidas de cada canal entre `minLead` (0,34 s, telegrafo mínimo para ler e reagir) e `maxLead` (0,95 s), só as batidas em que o canal está de fato tocando (`frameAt(beat).active` — canal calado não ataca nem com transiente solto) e ignora as que o instrumento pulou (`nextBeatAt`). Entre os candidatos escolhe pela fila `(0,2 + min(4, espera desde o último ataque do canal)) * (0,45 + 0,55*intensidade na batida) * (0,7 + 0,6*acento)` (`queue*` em `BOSS_TUNING`). O escolhido cria os hazards com `delay = lead` (o aviso aparece na hora e dispara quando o delay zera, exatamente na batida), ocupa `act` (windup + `tail`) e pula 1 batida própria depois de um golpe forte (`power >= 0,55`) ou 2 depois de um fraco (`strongPower`). Por cima disso há **frases**: depois de alguns golpes vem um respiro, cujo tamanho depende da seção. A força = `0,65*intensidade + 0,35*acento` (`bossPower`), escalando tamanho, velocidade, quantidade e dano continuamente. Um golpe por vez; no `Forget.mp3` real isso dá ~1,1 golpes/s (190 golpes em 168 s, erro 0 em relação à batida do canal, os 6 instrumentos participando, respiro final quase sem golpes). O Vocal respeita `orbCap` (5 orbes vivos).
- **Movesets por instrumento** (`BOSS_MOVE_KIND`, `beginBossMove`, `updateBossHazards`):
  - Drummer → `shock`: anel de choque rasteiro no chão (vira `PShock` em `state.shocks`), `maxR = 150+190*power`, dano 7–14; pule ou saia da área.
  - Basser → `column`: coluna de grave no X do jogador travado no aviso, `hw = 34+46*power`, dano 9–16, clarão de 0,24 s; saia para o lado.
  - Guiter → `lane`: faixa horizontal atravessando a arena na altura do jogador travada no aviso, `hh = 10+16*power`, viva 0,16 s, dano 8–14; suba/desça da faixa.
  - Synth → `chord`: 2–4 pilares de equalizador em 7 faixas fixas, offsets `[0,+2,-2,+3]` a partir da faixa do jogador (a dele primeiro, vizinhas seguras), cada pilar numa nota real seguinte do canal, `hw = 42+14*power`, dano 7–13; corra para faixa segura.
  - Piano → `key`: 3–6 teclas caindo em cascata (espaçamento `104+26*power` a partir do X do jogador, com wrap-around), cada tecla aterrissando numa nota real, queda `760+280*power` px/s, dano 7–13; passe pelos vãos.
  - Vocal → `orb`: 1–3 orbes de vibrato homing lentos (`85+65*power` px/s, vida 4,5 s, dano 9–14), nascem da boca do chefe, perseguem o jogador e **são cortáveis pela espada** (`updatePlayer`).
- **Telegrafo**: `drawBossHazards` desenha o aviso e o golpe vivo de cada tipo (anel tracejado + setas "pule"; coluna com setas caindo; faixa com chevrons; equalizador subindo; guia vertical + tecla fantasma + marcador no chão; boca brilhando). Os orbes do chefe pulsam a cada onset do próprio canal (anel de batida) e o instrumento que está devendo o golpe ganha halo durante o aviso.
- Eventos `bossStrike` (efeitos/partículas em `platformRender` e SFX em `main.ts`).
- **IA de movimento do corpo (`src/core/bossMotion.ts`, `BOSS_MOTION`)**: pura e determinística, roda em `updateBoss` a cada passo (`stepBossMotion(b.motion, dt, { energy, playerX, width })`). Analisa o RMS em dois envelopes — `fast` (τ 0,09 s: ataques/crescendos) e `slow` (τ 0,85 s: tendência) — e o `rise = fast - slow` escolhe o modo como um diretor de cena: `drift` (calmo, `slow < 0,30`: flutua devagar e baixo perto do centro), `glide` (médio: arcos amplos alternando lados/alturas, bojo para cima/baixo, passa perto do jogador e cruza para o lado oposto), `figure8` (energia sustentada `slow >= 0,62` com histerese 0,54: dois laços largos no alto, alterna o sentido e dá um arco de respiro a cada 6,5 s), `sweep` (crescendo `rise >= 0,12`: investida rápida em arco baixo na direção do jogador, recarga 0,85 s) e `dive` (pico `rise >= 0,24`: sobe, **avisa** 0,32 s com coluna-alvo no chão (mira no jogador limitada a `diveReach` 300 px), desce até perto do chão e volta a subir, recarga 1,2 s). Altura base = `baseY + (0,5 - slow) * baseLift`: música forte = mais alto na tela. Limites `yMin 432`..`yMax 580`, margem lateral 68 px. O render (`drawBoss`) desenha o rastro (`trail`), o aviso do mergulho, a sombra que encolhe quando o corpo sobe e um rótulo discreto do modo.
- O movimento do corpo é só reação à energia — quem dispara ataques é o agendador por batida. Contato fere só perto do corpo (continua valendo inclusive no mergulho).
- Ajustes em `BOSS_TUNING`, `BOSS_MOTION`, `BOSS_MOVE_KIND` e `beginBossMove` (`src/core/platformSim.ts`, `src/core/bossMotion.ts`). Testes em `tests/platformSim.test.ts` (modo BOSS: movesets guiados pelo canal, batida do próprio canal, música densa sem metralhadora, canal calado, desvio por tipo, transição de fase, espada, energia) e `tests/bossMotion.test.ts` (deriva, arcos, figura-8, investida, mergulho, alvo limitado ao alcance, determinismo, limites/NaN).

## Desktop (Windows) - o mesmo jogo, sem navegador

- **Reaproveita 100% do build web** (`dist/`): o jogo em si não é reescrito. O
  render (Canvas 2D/Skia), o Web Audio, o IndexedDB da biblioteca e o worker do
  Demucs (ONNX Runtime Web/WebGPU) rodam dentro do **WebView2**, o motor
  Chromium do Edge que já existe no Windows 10/11. Só o host é nativo.
- **Host (`desktop/host/Program.cs`, WinForms + WebView2, ~380 KB)**: janela
  própria 16:9 (1280×720 quando cabe, senão reduz mantendo a proporção), fundo
  `#03040a` (sem flash branco), ícone da marca (`desktop/make-icon.mjs` ->
  `desktop/audiomancer.ico`), instância única (mutex
  `Local\AudiomancerDesktopHost` + evento `Local\AudiomancerDesktopShow` reexibe
  a janela existente). `SetVirtualHostNameToFolderMapping("audiomancer.local",
  dist)` serve a pasta como `https://audiomancer.local` — origem segura
  (IndexedDB, workers, WASM, WebGPU, Cache Storage do modelo), **sem servidor
  HTTP e sem Node em runtime**. `NewWindowRequested` abre links no navegador do
  sistema; `PermissionRequested` nega pedidos (o app não usa câmera/mic).
  Dados em `%LOCALAPPDATA%\Audiomancer\WebView2` (sobrescrevível por
  `AUDIOMANCER_WEBVIEW_DATA`).
- **F11 em tela cheia sem tocar no app web**: o host injeta
  `AddScriptToExecuteOnDocumentCreatedAsync` que escuta `F11` e manda
  `{ type: 'fullscreen' }` por `window.chrome.webview.postMessage`; o host
  alterna `FormBorderStyle.None` + `Screen.Bounds` e restaura a janela anterior.
  `AreBrowserAcceleratorKeysEnabled=false`, `AreDevToolsEnabled` só com
  `AUDIOMANCER_DEVTOOLS=1`, `AllowExternalDrop=true` (arrastar músicas do
  Explorer). Flags anti-throttling e `--autoplay-policy=no-user-gesture-required`
  iguais às do Soundpad; `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` continua livre
  (ex.: `--remote-debugging-port=9339` para CDP).
- **Build (`desktop/build.mjs`)**: usa o `csc.exe` do .NET Framework 4.x
  (`/codepage:65001`, manifest com DPI PerMonitorV2) e o SDK do WebView2
  (`1.0.4443.33`) copiado do cache local do Soundpad ou baixado do NuGet para
  `desktop/host/.cache`. Saídas geradas (ignoradas no git):
  `Audiomancer.exe`, `Microsoft.Web.WebView2.*.dll`, `WebView2Loader.dll`.
  Scripts: `npm run desktop` (build web + host) e `npm run desktop:exe` (só o
  host). Distribuição = `Audiomancer.exe` + 3 DLLs + `dist/`.
- **Por que não C++/Electron**: o gargalo não é JS (render é Skia em C++; Demucs
  roda em ONNX nativo via WebGPU/WASM). Electron carregaria ~200 MB de Chromium;
  o host WebView2 tem 380 KB e usa o runtime do sistema. Um port C++ (SDL/Raylib)
  só compensaria para console/Steam sem WebView2 ou cargas muito maiores.
  Verificado no exe real via CDP: `https://audiomancer.local` seguro, WebGPU
  com adapter, demo rodando com canvas desenhado, F11 1280×720 ↔ 1920×1080 e
  restauração sem erros de console.
