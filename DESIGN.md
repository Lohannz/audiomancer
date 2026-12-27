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
- **Espada do jogador** (Metroidvania/Modo teste): arco de 86 px, 24 de dano, empurrão
  curto, corta projéteis inimigos no arco; a Arena mantém o tiro.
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

## Modo BOSS — "A Música" (v3)

- Arena única de uma tela (1280 px, duas plataformas laterais); jogador com dash, salto duplo, planar e espada.
- O chefe é a música: corpo central com rosto + 6 orbes (um por instrumento/canal). Fases = seções da faixa (transição invulgar/invulnerável de 0,9 s que limpa os tiros e segura os ataques).
- Ataques guiados pelo sinal do canal, sem padrões inventados nem cooldown: cada onset (batida) de um canal ativo dispara o ataque daquele instrumento; a força = mistura de intensidade do canal (0,65) e força do acento (0,35), escalando quantidade/tamanho/velocidade/dano continuamente. Formas: Drummer ondas rasteiras nos dois sentidos; Basser orbes mirados (1–3); Guiter crescente na altura do jogador (+2º corte em power > 0,65); Synth notas miradas (1–4); Vocal vibrato (2–5); Piano teclas caindo (1–5).
- Corpo, movimento, expressão e orbes seguem a energia (RMS) e a intensidade de cada canal (alto = maior/mais agitado/mais alto; baixo = menor/lento/mais baixo).
- Ajustes em `BOSS_TUNING` e `bossAttack` (`src/core/platformSim.ts`). Testes em `tests/platformSim.test.ts` (modo BOSS e sinal da música).
