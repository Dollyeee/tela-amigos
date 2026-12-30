# Tela Amigos

Compartilhamento de tela entre amigos em 1080p60, direto de PC para PC.

## Instalar (amigos)
Baixe o `TelaAmigos-Setup-x.y.z.exe` da última versão em
https://github.com/Dollyeee/tela-amigos/releases/latest e abra. Instala só para o seu usuário (sem admin).
Depois disso o app **se atualiza sozinho** (ou clique em "Procurar atualização", no canto inferior esquerdo).

> O instalador não tem assinatura digital paga, então o Windows pode mostrar "O Windows protegeu o computador":
> clique em **Mais informações → Executar assim mesmo** (só na instalação).

## Usar
1. Todos na mesma rede do **Radmin VPN** (ou Hamachi/Tailscale/rede local).
2. Uma pessoa clica em **Hospedar sala**. A sala fica aberta em segundo plano: dá para fechar/reiniciar
   o app sem derrubar ninguém. **Fechar sala** encerra para todos.
3. Os outros veem a sala em **Salas abertas** e clicam em **Entrar** (ou digitam o IP `26.x.x.x`).
   A **estrela** na frente de cada sala a favorita (v1.0.70): as favoritas ficam no topo e continuam na lista mesmo
   fechadas, até tirar a estrela. Útil em mais de uma rede do Radmin, quando aparecem salas de vários grupos.
4. Na primeira vez, o Windows pergunta sobre o firewall para quem hospeda: marque **redes públicas e privadas**.

**Sem Radmin (sala online):** uma pessoa clica em **Criar sala online** e manda o código de 6 letras/números
(aparece no topo da sala, clique para copiar). Os outros digitam o código no campo de entrar. O vídeo vai
direto entre os PCs pela internet; só as mensagens de conexão passam pelo servidor.

**Assistir pelo celular (v1.0.78):** numa sala online, **Assistir no celular** (na lateral) copia o link
`https://dollyeee.github.io/tela-amigos/assistir/#CODIGO`. Quem abre no navegador do celular entra na sala só
para assistir, sem instalar nada: vê a tela e a câmera de quem transmite, ouve o som, usa o chat, os emotes e o
"todo mundo pronto?". Aparece na sala com 📱 no nome. A **economia de dados** vem ligada (540p, no máximo
~1,1 GB por hora); no Wi-Fi dá para trocar para a qualidade máxima. A página fica em `docs/assistir/` (GitHub Pages),
conversa com o mesmo servidor das salas online (que só aceita esse site, além do app) e usa as mesmas trocas
do app (`sdp.js` e `sfu.js` são copiados de `src/renderer` por `node scripts/web-sync.js`, que o release roda).
O link colado no campo de entrar do app também funciona (o app tira o código dele).

## Recursos
- **Captura nativa 60 fps** (H.264 na placa de vídeo) que se adapta à rede;
  "Nativa direta" para rede perfeita; "Chromium" para compatibilidade.
  Com o PC no limite (jogo pesado) por ~4 s, a adaptativa passa sozinha para a direta, que pesa menos. Opções → *Nativa direta
  se o PC apertar* desliga isso (v1.0.80; fica o modo leve), e quem volta em Ajustes não é trocado de novo na mesma transmissão.
  O registro diz o que acusou o limite: codificação de um amigo ou quadros descartados/atrasados no auxiliar.
  No Windows 11 captura com Windows Graphics Capture; no Windows 10 com DXGI Desktop Duplication,
  porque lá o WGC desenha uma **borda amarela** ao redor da tela transmitida que não dá para tirar
  (`TELA_CAPTURE=wgc` ou `=dxgi` força um dos dois).
- **Codec automático**: usa **H.265 (HEVC)** quando quem envia e quem recebe têm placa com suporte (mesma imagem com ~30-40% menos Mb/s); senão H.264. Dá para fixar em "Compartilhar".
- **Bitrate automático**: ao conectar com cada amigo, o app mede sozinho o seu envio até ele (~3 s) e ajusta o orçamento de upload e o teto daquele amigo (o controle "Qualidade" vira o máximo). O resultado aparece em Ajustes. O "Testar conexão" continua lá para uma medição completa (ida e volta).
- **H.265 também na "Nativa direta"** quando todos decodificam; se entrar alguém sem suporte, a transmissão volta sozinha para H.264.
- **Fim das travadas de ~3 s na "Nativa direta"** (v1.0.58): os quadros da placa viajam dentro de uma trilha "vazia" do Chromium. Essa trilha gerava um quadro-chave próprio ~3,5 vezes por segundo, e a cada um deles o Chromium jogava fora o que ainda esperava para sair: o quadro da placa sumia pela metade, sem perda de pacote aparente, e quem assistia ficava com a imagem parada até pedir um quadro completo (era a causa do "0 fps esperando imagem" com a rede boa). Agora a trilha vazia fica quase parada (não gera mais esses quadros-chave) e, quando o Chromium gera um mesmo assim, ele não leva nenhum quadro da placa. Vale também para a "Nativa direta" pelo servidor de vídeo. `node scripts/direct-test.js [H264|HEVC|AV1]` confere isso com a captura e o encoder de verdade (duas cópias escondidas, sem áudio): cruza quadro a quadro o que saiu com o que o receptor montou.
- **Menos banda com a tela calma**: o encoder da placa ganhou um piso de qualidade (QP 16; 18 no H.265). Sem ele, com a imagem quase parada, a taxa constante gastava 1,5 a 3 Mb/s refinando além do que se vê; agora a tela calma usa uma fração disso (medido: quadro típico de ~2,7 KB para ~0,3 KB em H.264), sem diferença visível. Em movimento nada muda. Sobra upload para o jogo de quem transmite e o limite mensal do servidor de vídeo rende mais.
- **Bitrate da "Nativa direta" por caminho**: cada amigo é avaliado sozinho, com o ping normal *dele*. Só corta com evidência de que a ida até ele está cheia (perda alta, ou duas "testemunhas" juntas: atraso, perda, a estimativa de banda do WebRTC, o amigo avisando que recebe menos do que você manda). Um pico de ping de um amigo não derruba mais a transmissão de todos; atraso que não melhora cortando (é da volta do caminho ou de outro tráfego dele) é ignorado. Depois de um corte, volta rápido até perto de onde estava. `node scripts/netctl-test.js` roda o controle numa rede simulada.
- **Mais quadros com jogo pesado**: quando o encoder da placa atrasa, o app espera ele liberar e manda o quadro na hora (antes descartava e esperava o próximo intervalo: de 30 quadros/s saíam 19). A captura pede prioridade alta na placa e, no Windows 11 24H2+, só captura os quadros que vai usar (em monitor de 144/240 Hz copiava todos).
- **H.265/AV1 pelo servidor de vídeo**: o app usa uma conexão para publicar e outra para puxar (numa só, quem transmitia e assistia ao mesmo tempo dava erro de codec). Com todos na versão nova, a "Nativa direta" pelo servidor usa H.265/AV1: mesma imagem com ~35% menos GB.
- **Limite do mês do servidor de vídeo**: o uso aparece ao lado da opção; ao atingir o limite a sala avisa e todos seguem pela conexão direta (antes só as sessões novas eram recusadas).
- **HDR → SDR automático**: quem joga com HDR ligado aparece com as cores certas para quem assiste.
- **Telas lisas enquanto joga**: com jogo pesado aberto, o app ganha prioridade alta na placa de vídeo e as telas dos amigos ganham ~0,15 s de buffer para não engasgar. Dica: limitar o FPS do jogo (ex.: 3 abaixo da taxa do monitor) deixa a placa com folga e ajuda muito.
- **Sala sobrevive à atualização**: o instalador fecha tudo que roda da pasta do app; se a sua sala estava aberta, ela reabre sozinha quando o app volta (os amigos reconectam sozinhos).
- **Zoom**: Ctrl + rodinha aproxima a tela de um amigo no ponto do mouse (até 600%); arraste para mover; ✕ ou Ctrl+0 volta.
- **Atraso por amigo**: botão de relógio na tela dele: *Automático* (mínimo, +0,15 s com jogo pesado), *Atraso mínimo* (jogar junto) ou *Imagem lisa* (+0,35 s, para rede instável). Fica salvo por amigo.
- **Vulkan + NVIDIA** (v1.0.76): com o jogo Vulkan na frente cobrindo a tela, o driver da NVIDIA ("apresentação
  nativa") manda a imagem direto ao monitor e nenhuma captura do Windows vê nada (o teste de captura do Doge, RDR2:
  tela, janela e com janela por cima, tudo congelado). Na 2ª travada com o jogo na frente e a captura numa NVIDIA, o
  app liga, só para o `.exe` do jogo, "Método de apresentação Vulkan/OpenGL" = "Preferir em camadas no DXGI"
  (NVAPI DRS, setting 0x20D690F8 = 1; no perfil do jogo, ou num perfil "Tela Amigos - <exe>"; `audio-helper/NvDrs.cs`)
  e avisa para reabrir o jogo. Se o driver pedir administrador, a pergunta do Windows só aparece quando o jogo sai da
  frente. Fica guardado (`nvFixed`) e aparece no diagnóstico. Para desfazer: Painel de Controle da NVIDIA > Gerenciar
  configurações 3D > o jogo > "Método de apresentação Vulkan/OpenGL" > Automático, ou
  `AudioHelper.exe --nv-present <exe> auto`. Ler sem mudar: `AudioHelper.exe --nv-present <exe> get`. O DXGI usa a
  `DuplicateOutput` antiga quando não é HDR (a `DuplicateOutput1` derrubava o auxiliar no PC do Doge).
- **Teste de captura com jogo** (v1.0.75): no 🩺 de um amigo, **Testar a captura com jogo** (ou, para o próprio PC,
  **Testar captura com jogo** na lateral). Para quando a transmissão congela assim que a pessoa clica no jogo e volta no
  Alt+Tab. Ela aceita, clica no jogo, e o auxiliar tenta 5 s cada: a tela pelo Windows (WGC), só a janela do jogo, a
  tela com uma janelinha quase invisível do app num canto por cima do jogo, a tela com uma janela transparente
  cobrindo o jogo, e o DXGI. Se com a janela por cima anda e sem ela congela, é a otimização do Windows que manda a
  imagem do jogo direto ao monitor. Cada passo roda num processo à parte (`AudioHelper.exe --captest-step`): se um cair,
  o teste segue e anota o registro de falha do Windows. Junta também MPO, agendamento de GPU, otimizações de jogos em
  janela, monitores (Hz, HDR) e programas conhecidos que mexem na imagem. O relatório volta pela sala e é salvo na Área
  de Trabalho de quem pediu (`TelaAmigos-diagnostico-teste-captura-<nome>-...txt`); nenhuma imagem sai do PC. Quando o
  auxiliar cai, o diagnóstico mostra o código em hexadecimal, as últimas linhas dele e a peça que falhou (eventos
  1000/1026 do Windows, lidos com o wevtutil).
- **Placa de captura** (v1.0.74): aba **Placa de captura** na janela de compartilhar. Para o Windows a placa (Elgato,
  AVerMedia, as genéricas USB) é uma câmera: a lista mostra as placas e câmeras do PC, sem miniatura (abrir a placa só
  para mostrar a imagem tiraria ela do OBS). Vai pela captura do Chromium, mesmo com "Nativa" escolhida, no melhor modo
  da placa que cabe na resolução/FPS escolhidos. O som vem da **entrada de som** da placa ("Entrada: ..." em Áudio,
  aberta pelo Chromium sem cancelar eco/ruído nem nivelar, e sem passar pelo mixer): escolher a placa já troca o Áudio
  para a entrada dela (mesmo aparelho para o Chromium, ou pelo nome) e a escolha fica guardada por placa; voltar para
  uma tela devolve o som de antes. Placa ocupada (OBS aberto com ela) ou desconectada: aviso claro e nada vai ao ar.
- **2ª tela**: transmitindo, clique em **+ 2ª tela** e escolha outra tela ou janela (30 fps). Ela aparece no canto da sua tela principal; cada amigo arrasta, troca com a principal (⇄ ou duplo clique) ou esconde (✕), e só recebe enquanto ela está à vista.
- **Resolução por amigo**: botão de resolução na tela dele: *Automático* (original; cai para 720p sozinho se o seu PC apertar), *Original*, 1080p, 720p ou 480p. Quem transmite reduz só para você (na *Nativa direta* o vídeo é o mesmo para todos).
- **Som de uma saída** (Sonar/Voicemeeter): em *Áudio*, as opções *Saída: ...* mandam todo o som de uma saída do PC, ex. o canal de jogo (*SteelSeries Sonar - Gaming*, *Voicemeeter Input*). Deixe o Tela Amigos e o Discord em outro canal, senão os amigos ouvem eco (o app avisa).
- **Resolução inteligente** (prioridade *Movimento*): quando a rede até um amigo não dá banda para a resolução atual (ex.: 1080p60 em 5 Mb/s, que fica todo quadriculado), a transmissão desce um degrau (1080p → 720p → 540p) só para ele e volta sozinha quando a rede melhora. Na *Nativa direta* vale para todos e a captura reinicia no novo tamanho (aviso na tela).
- **Foto da tela**: botão de câmera (ou tecla P na tela em foco) salva a imagem na resolução que está chegando em Imagens\Tela Amigos e copia para colar no Discord.
- **Histórico da qualidade**: botão de gráfico na tela do amigo mostra os últimos 10 min (fps, Mb/s, ping, travadas e a causa de cada momento ao passar o mouse). Também vai no diagnóstico.
- **Bandeja**: o ícone ganha uma bolinha vermelha quando você está ao vivo e verde quando um amigo está; o menu mostra quem está na sala e clicar num amigo ao vivo abre a tela dele.
- **AV1 na Nativa direta**: se você e todos os amigos tiverem placa que decodifica AV1 (RTX 30/40, RX 6000/7000, Intel Arc) e a sua codificar (RTX 40, RX 7000, Arc), a Nativa direta usa AV1 (mais qualidade pelo mesmo Mb/s); senão H.265 ou H.264.
- **Diagnóstico do amigo com um clique**: passe o mouse no nome dele na lista e clique em 🩺; o diagnóstico dele chega na sua Área de Trabalho.
- **Abrir com o Windows** e **Entrar sozinho na última sala** (Opções): o app abre só na bandeja e entra na sala de antes (quem hospeda reabre a própria).
- **Registro de problemas**: tudo fica em `%APPDATA%\Tela Amigos\logs`; se a tela do app cair, ela recarrega sozinha.
- **Ajustes** durante a transmissão: qualidade muda na hora; resolução/FPS/captura sem parar.
- Layouts **Grade** e **Foco** (miniaturas embaixo). Duplo clique foca/desfoca; **Esc** sai da tela cheia e do foco;
  arraste pela alça ⋮⋮ para reorganizar; picture-in-picture.
- **Volume**: rodinha do mouse sobre a tela; vai até **300%** (acima de 100% fica laranja; duplo clique no controle volta a 100%); lembrado por amigo; as telas abrem mutadas.
- **Nivelar volume das telas** (Opções, ligado por padrão): aumenta sozinho quem está baixo (até 4x), sem abaixar ninguém; um limitador evita estourar.
- **Ocultar** a tela de alguém para de receber o vídeo/áudio dela.
- **Áudio**: "Todo o som do PC, exceto Discord" ou "Só: <app>". O som deste app nunca é reenviado. Programas de
  microfone (hoje o AmplificadorMic.exe do AMP//MIX, lista `VoiceApps` em `audio-helper/Program.cs`) ficam de fora como
  o Discord (v1.0.77): ele toca a voz tratada no "CABLE Input" e era capturado no "exceto Discord", e a voz ia para a
  transmissão. Nem ele nem uma árvore que o contenha (o explorer.exe que o abriu) são capturados, e ele não aparece no
  "Só: ...". Escolher uma saída "CABLE Input" em Áudio mostra um aviso. Conferir sem capturar nada:
  `AudioHelper.exe --audio-roots <pid do app>` (no PC de verdade) e `--selftest-audio-roots` (árvores de mentira).
  Os clipes (áudio do PC inteiro) ainda incluem o programa de microfone.
- Sala resistente a quedas: reconecta sozinha sem derrubar as telas.
- **Câmera** estilo streamer: com tela + câmera, a câmera fica no canto da imagem.
- **Sobreposição**: janelinha da tela de um amigo sempre por cima do jogo; "Travar" deixa o mouse atravessar.
- **Chat**, **reações** com emoji e **mãozinha**: segure o botão direito sobre a tela de alguém e mova;
  clique esquerdo (ou clique rápido com o direito) "aperta"; Shift desenha um rastro. Quem transmite vê a mãozinha,
  os desenhos e os emotes no próprio monitor, sem aparecer na transmissão (cada um com sua opção em Opções).
- A **câmera** de cada amigo pode ser arrastada e redimensionada (rodinha) na tela dele; fica salvo por amigo.
- **Clipes**: ligue o replay numa tela e salve os últimos 30 s em MP4 (Vídeos\Tela Amigos).
  No meio de um jogo a pasta não abre: um som curto confirma que salvou (v1.0.82).
- **Gravação longa**: botão de câmera de vídeo na tela grava sem limite de tempo (com a câmera do amigo e o
  mesmo áudio dos clipes). Clique de novo para parar; o arquivo fica em Vídeos\Tela Amigos e continua
  aproveitável mesmo se o app fechar no meio.
- **Status nas telas**: fps e ping no canto de cada tela e, quando piora, de quem é o problema
  ("rede", "PC do Fulano" ou "seu PC").
- **Testar conexão**: mede ping e velocidade com cada amigo pelo Radmin e sugere a qualidade (botão "Usar sugestão").
- **Escolher área**: no "Compartilhar", depois de escolher uma tela, transmita só um pedaço dela (mapa do jogo,
  metade de um ultrawide...). Só na captura nativa.
- **Bloquear sons** (v1.0.80): com *Todo o som do PC*, o botão ao lado de *Compartilhar* (e em Ajustes, no ar) lista os programas com som; os
  marcados deixam de ser capturados na hora e ficam guardados pelo nome do .exe. Bloquear um programa não cala o que ele abriu (Steam e
  o jogo). Ao contrário, a captura do Windows leva a árvore inteira: quem abriu um bloqueado sai junto, e a janela avisa. Programas com
  WebView2 (WhatsApp, Teams) aparecem pelo nome deles. Não vale para *Só: ...*, *Saída: ...* nem para os clipes (som do PC inteiro).
- **Mixer**: em Ajustes, durante a transmissão, o volume de cada app no som que os amigos ouvem (fica salvo).
- **Assistir junto**: botão ⏯ na tela de um amigo pede play/pausa no vídeo dele (ele precisa ligar
  "Amigos controlam play/pausa" nas Opções). "Todo mundo pronto?" faz cada um confirmar e conta 3, 2, 1;
  no "já" o vídeo de quem está em foco começa sozinho.
- **Caneta**: botão de lápis numa tela; arraste com o botão esquerdo para desenhar. Os traços ficam ~8 s para
  todos (e no monitor de quem transmite) e depois somem; "Apagar" tira os seus na hora; Esc desliga.
- Qualidade de cada tela (bolinha verde/amarela/vermelha), **modo leve** automático quando o PC está no limite,
  prévia escondida automaticamente ao jogar em tela cheia, notificações, ícone na bandeja.
- **Aviso de placa sem codificar** (v1.0.67): na captura adaptativa quem codifica é o Chromium; se a placa de vídeo para
  de codificar (ela pode travar com um jogo pesado) e o processador assume, o app avisa e diz o que fazer (no app, por
  notificação do Windows se estiver jogando, e de novo ao voltar para o app). Também avisa quando a placa não dá conta
  de uma cópia para cada amigo ou quando o codec escolhido (AV1, VP9, VP8) sai pelo processador. Os amigos veem o
  motivo no indicador da tela. Sinais: o nome do encoder de cada saída (o Chromium só informa com uma captura dele
  ativa) e `app.getGPUFeatureStatus().video_encode`. Teste com a placa desligada no Chromium:
  `TELA_TEST_ARGS=--disable-accelerated-video-encode node scripts/lifecycle-test.js`.
- **Replay sem a placa** (v1.0.67): o clipe pedia a placa (`prefer-hardware`), que o Chromium sem ela recusa como
  obrigatória, e o replay ficava vazio; agora cai para `no-preference` (processador). E se o codificador parar no meio
  (placa travou), o replay começa outro sozinho; a gravação longa termina, como antes (não dá para trocar de
  codificador no meio do arquivo).
- Atalhos globais: **Ctrl+Shift+S** transmitir/parar · **M** mutar todos · **O** destravar sobreposição · **C** salvar clipe.
  Só valem dentro de uma sala: fora dela as teclas ficam livres para os outros programas (v1.0.82).
- **Enviar diagnóstico**: gera um .txt na Área de Trabalho com tudo o que ajuda a achar problemas.
- **Estatísticas** (S): FPS, bitrate, ping, buffer, travadas, perdas, rota, encoder.
- **Rota por amigo** (menu de resolução na tela dele → "Conexão"): *Automática* troca sozinha para a internet direta quando o Radmin trava (ping alto/perdas por ~30 s) e volta se não conectar em 15 s; *Pelo Radmin/VPN* ou *Internet direta* fixam. Fica salvo por amigo.
- **Freio na "Nativa direta"**: quando o ping começa a subir (fila se formando no caminho) o bitrate cai na hora e volta devagar; quedas seguidas do mesmo amigo não disparam uma enxurrada de quadros-chave para todos.
- **Servidor de vídeo quando precisar (beta, sala online)** (só quando precisa desde a v1.0.64): a tela começa indo
  direto para cada amigo e passa para o servidor (você manda uma cópia só e ele repassa para cada um) quando o seu
  upload não dá conta: com dois ou mais amigos vendo em tamanho cheio, a qualidade por amigo fica abaixo do que o
  servidor entregaria e a rede reclama em dois caminhos ao mesmo tempo, por 10 s. Também passa quando alguém que
  assiste está há mais de 8 s sem conexão direta (caiu, ou nunca fechou: na sala online, quem tem a rede fechada fica
  "conectando" com quase todos; v1.0.65) e, na captura adaptativa, quando o PC não dá conta de codificar uma cópia
  para cada amigo (modo leve, ou o encoder limitado pelo processador; v1.0.65). No servidor fica até o fim da
  transmissão (a não ser que sobre um amigo só assistindo, com conexão direta).
  Antes, com a opção ligada, tudo ia sempre pelo servidor e o limite grátis do mês acabava antes do fim do mês.
  Na *Nativa direta* vai a imagem da placa de vídeo (H.264/H.265/AV1, uma qualidade, como o Discord): o bitrate
  segue a sua conexão até o servidor e o amigo mais fraco. Na *Nativa adaptativa* o Chromium manda 3 qualidades
  e cada amigo recebe a que a rede dele aguenta (o app baixa para a média por um tempo quando há perda).
- **Versão leve na "Nativa direta"** (v1.0.64): o helper codifica também uma versão menor da tela (960x540, 30 fps,
  num segundo encoder da placa). Recebem a leve: quem vê a sua tela em miniatura, quem escolheu 540p ou menos, e quem
  está com a rede fraca enquanto a dos outros está boa (fica 1 min na leve e tenta a cheia de novo; se cair outra vez
  logo, espera 2, 4, até 8 min). O bitrate da cheia passa a seguir só quem está nela; o da leve, a pior rede entre quem
  está nela. Se a placa não abrir o segundo encoder, tudo segue só com a cheia, como antes. Desde a v1.0.79 esse segundo
  encoder só abre quando alguém precisa da leve (quem já assiste continua na cheia até ele ficar pronto) e fica até o fim
  da transmissão: desligar encoder no meio do jogo já travou a placa de um amigo.
- **Memória da placa de vídeo (VRAM)** (v1.0.79): o helper caiu de 344 para 93 MB capturando uma janela 4K em 1080p, e de
  133 para 46 MB com a janela em 1080p (sem a leve ligada; medido em 2026-12-26 numa RTX 4060 com um jogo aberto), com a mesma imagem e o mesmo ritmo. O que
  mudou: a imagem capturada é convertida na hora para o tamanho da transmissão, sem guardar uma cópia da tela inteira
  (se a placa recusar, volta sozinho ao jeito antigo; `TELA_KEEP_FRAMES=1` força); a leve reduz essa mesma imagem em vez
  de abrir outra captura; a fila do Windows tem 1 cópia em vez de 3 (`TELA_TEST_POOL` muda, para comparar); a do encoder começa com 3 texturas e só cresce (até
  6) se ele atrasar (`textures` no diagnóstico). Ao parar de transmitir, a memória volta para a placa (antes ficava presa
  até fechar o app, e crescia a cada transmissão); o Windows ainda segura uma textura do tamanho da tela por captura de janela.
  O app inteiro (janela + helper) transmitindo em AV1 1080p com jogo aberto: 296 -> 175 MB. No modo adaptativo cada amigo
  que assiste custa mais uns 30 a 55 MB (um encoder por amigo); na "Nativa direta" o custo não muda com o número de amigos.
  Tentado e sem efeito na memória da janela: deixá-la "dormir" minimizada e `--force-gpu-mem-available-mb`.
- **Uso do PC** (v1.0.79): em Opções, liga um quadrinho na sala (`uso.js`) com processador, memória, placa e VRAM da
  transmissão (o helper), do app e do PC inteiro. Quem mede é o helper (`Usage.cs`, contadores do Windows), a cada 2 s e
  só com o quadrinho à vista; cada leitura leva uns 5 ms. A última leitura vai no diagnóstico.
- **Enviar erros e uso** (v1.0.81): o app pergunta uma vez se pode mandar os erros e como ele é usado; depois a chave fica em Opções.
  Sem o "sim", nada é juntado nem enviado, e desligar apaga o que ainda estava no PC. Vai, com o apelido: erros e avisos do registro
  (iguais contam juntos), versão, peças do PC, jogo aberto, o que foi usado no app e o tempo, os quadros e as travadas das
  transmissões. Nunca vai: imagem, som, chat, IP, código da sala, nomes de janelas e de pastas (`src/reports.js` limpa o texto
  antes do envio). O apelido de um amigo só aparece se ele também aceitou. A página junta (`relatos.js`) e manda de 10 em 10
  minutos; o que não foi porque o app fechou ou caiu vai na próxima vez. Quem recebe é a sala online (`online-server/src/relatos.js`),
  num banco D1 separado das salas, e cada relatório some depois de 45 dias.
- **Prévia só quando alguém a usa** (v1.0.79): na "Nativa direta", com a janela minimizada, o jogo aberto ou a sua tela
  escondida, o decodificador da prévia fecha (em AV1 devolve uns 40 MB; em H.264 quase nada). O replay, a gravação e a janelinha da sua própria tela mantêm a prévia
  ligada (antes, com o jogo aberto, eles ficavam sem imagem).
- **Barra de cada tela mais simples** (v1.0.64): à vista só volume, caneta, salvar clipe, focar (desenho próprio, antes
  igual ao de tela cheia) e tela cheia, mais a 2ª tela quando o amigo tem. O resto mora no "⋯", em grupos (Assistir,
  Gravar e salvar, Mais) e com nomes curtos. No Terminal a lista escrita continua como era.
- **Quadros-chave raros** (a cada 30 s, ou na hora quando alguém entra/perde a imagem): antes a imagem "respirava"
  a cada 4 s.
- **Reconexão automática com o servidor de vídeo**: se a conexão com o servidor cair ou travar, quem transmite volta a mandar direto na hora (sem tela preta) e em ~1,5 s tudo é refeito numa conexão nova. Se nada chegar do servidor por 6 s, quem assiste passa a receber direto sozinho. Caiu 3 vezes em 3 minutos: fica 5 minutos só na conexão direta.
- **Tela do amigo travada em 0 fps se arruma sozinha**: se ele está mandando imagem e nada aparece aqui, o app pede um quadro completo (3 s), refaz o caminho do vídeo (9 s) e, se ainda não voltou, refaz a conexão só com esse amigo (20 s), o mesmo que sair e entrar na sala. Tela parada de verdade (nada mudando) não conta.
- **Captura travada com jogo aberto** (v1.0.74): se a captura de quem transmite ficar em 0 fps com um jogo aberto (placa de vídeo reiniciou, jogo em tela cheia exclusiva), o app refaz **só a captura** em 6 s, com o codificador da placa ligado (desligar e religar o codificador às vezes travava a placa); se travar de novo em até 3 min, refaz pelo outro método do Windows (captura do Windows <-> duplicação da área de trabalho); na 3ª, passa para a captura do Chromium e sugere colocar o jogo em "Tela cheia sem bordas". Se a captura começar e não mandar nenhuma imagem em 10 s (só o som), faz o mesmo. Steam, WhatsApp e parecidos em tela cheia não contam como jogo.
- **Placa de vídeo certa** (v1.0.74): a captura e o codificador rodam na placa em que o monitor transmitido está ligado, quando ela é dedicada. Num PC com o vídeo do processador ligado (ex.: Ryzen 7600 + RTX), o codificador da integrada aparecia primeiro na lista do Windows e a captura ia para ela. O diagnóstico mostra a placa (`placa=`) e o método da captura (`captura=`); quando a primeira tentativa falha, o aviso traz o motivo de cada uma.
- **Codificador parado** (v1.0.74): a captura chega e o codificador não entrega nada por 6 s (a tela fica parada para todo mundo): o app reinicia a transmissão; de novo em até 3 min, captura do Chromium. A conversão da imagem que falhava ao mudar o tamanho da tela (a causa mais provável disso) agora tenta de novo a cada meio segundo e avisa; desligar um codificador preso no driver não trava mais a captura: depois de 7 s ele fica para trás e o próximo começa normal, sem reiniciar o app. Testes do auxiliar com o padrão de teste: `TELA_TEST_VPFAIL=n`, `TELA_TEST_HANGSTOP=1` e `AudioHelper.exe --selftest-order` (a ordem das placas em casos de mentira).
- **Revisão geral (v1.0.59)**, o que muda para quem usa:
  - *Privacidade*: "Parar" ou "Sair" enquanto a captura ainda abria não deixa mais a transmissão voltar sozinha (nem ficar ligada escondida e ir ao ar na próxima sala); escolher **só uma área** da tela nunca mais vira a tela inteira quando a captura nativa falha; uma **janela** que o Windows não deixa capturar só vira "monitor inteiro" se ela ocupa o monitor todo (e avisa na tela); no Windows 10, janela minimizada fica na última imagem em vez de mostrar o que está atrás; "Aplicar" nos Ajustes não troca mais o som de "só o jogo" para "todo o som do PC".
  - *Travamento*: trocar de codec (entrou alguém sem H.265/AV1) no meio de outro reinício da transmissão travava a interface de vez.
  - *Som pelo servidor de vídeo* chegava em **mono**; agora chega em estéreo.
  - *Clipes e gravações* seguem a tela quando a transmissão reinicia ou passa da conexão direta para o servidor (antes paravam sem avisar e o clipe salvo era o de antes da troca); o som do clipe não sai mais até 1 s atrasado; com a tela quase parada o replay não fica mais vazio.
  - **Entrar sozinho na última sala** nunca funcionou (condição invertida desde a v1.0.30): agora funciona para quem deixou a opção marcada.
  - *Avisos falsos*: tela parada ou filme a 24/30 fps não acusam mais "PC de fulano no limite"; pausar um vídeo em tela cheia (navegador/player) não reinicia mais a captura nem joga a transmissão para a captura do Chromium.
  - *Atraso*: sair da "Imagem lisa" devolve o som ao atraso normal (ficava +0,35 s para sempre); o modo guardado por amigo vale também em conexões novas.
  - *Servidor de vídeo*: uma tela não é mais puxada em dobro depois de a conexão com o amigo ser refeita (gastava o limite do mês em dobro); as estatísticas (S) mostram as telas que vêm por ele.
  - Menores: caneta/rastro voltam a desenhar depois de a tela sair e voltar; a câmera não fica ligada com dois cliques seguidos; a interface que recarrega no meio de uma transmissão manda o auxiliar parar a captura; clipes, fotos e diagnósticos saem com a data e a hora do PC (iam em UTC); traços e mãozinhas de um amigo têm ritmo máximo; cursor no lugar certo e monitor com escala (125%, 150%) na resolução certa na captura do Windows 10; o H.265/AV1 só fica bloqueado para enviar num PC quando a interface cai de verdade transmitindo nele (falta de memória não conta mais); se o auxiliar de captura fechar com a captura do Chromium, o app avisa que o som parou.
- **Temas (v1.0.60)**: dez visuais novos para o app, além do de sempre (**Clássico**, que continua sendo o padrão): **Arena**, **Varanda** (dia e noite), **Neon**, **Galeria** (dia e noite; a da noite desde a v1.0.66), **Caderno**, **Planta**, **Terminal**, **Sessão**, **Fliperama** e **Toca-fitas**; na v1.0.69 vieram **Cyberpunk**, **Gibi**, **Taverna** e **Disquete** (15 no total, contando dia e noite como um). Escolha em **Opções → Aparência → Tema** ou no rodapé da tela de entrada: clicar na lista abre a tela **Escolher tema** (`tema-escolha.js`), com a prévia de todos, 3 linhas de 5 (Varanda e Galeria num cartão só, com "dia | noite"); troca na hora, fica salvo e vale só no seu PC (cada amigo usa o que quiser; ninguém vê o tema do outro).
  - Cada tema tem as próprias cores, letras e arrumação da entrada, da sala e do "Compartilhar". O que cada botão faz não muda; em alguns temas parte dos botões de cada tela fica no "⋯".
  - **Versões de noite** (Varanda e Galeria): o mesmo tema com outras cores. Ficam no mesmo arquivo do tema (`themes/varanda.css`, `themes/galeria.css`): as regras valem para as duas (`[data-theme^="galeria"]`) e só o bloco de cores muda; no `themes.js` as duas dividem a arrumação (`VARANDA`, `GALERIA`); o resto (emotes, instalação, vida, janelas) reconhece a versão pelo nome.
  - **Emotes, mãozinha e riscos por tema**: os seis emotes são os mesmos para todos, com um desenho por tema. Desde a v1.0.71 cada emote, mãozinha e risco aparece para todos no tema de **quem fez** (a mensagem leva o tema, `th`; de versão antiga não vem e vale o de quem vê), inclusive no monitor de quem transmite. No `fx.css` cada peça segue a própria marca `data-fx` (o tema-base de quem fez), não o tema da página.
  - **Também com tema** (v1.0.64): a janelinha da sobreposição, a de escolher a área da tela e as cores do gráfico do
    histórico (`tema-janelas.css`: cores e letras de cada tema para essas telas).
  - **Tema se instalando (v1.0.62)**: ao escolher um tema (na lista ou na galeria das novidades), ele "se instala" com uma animação no estilo dele, em menos de 2 s: Clássico abre num círculo a partir de onde você clicou, Arena passa uma faixa vermelha, Varanda desce o toldo, Neon acende piscando, Galeria monta a exposição, Caderno vira a página, Planta é desenhada pelo plotter, Terminal digita a instalação, Sessão fecha e abre as cortinas, Fliperama carrega em blocos e Toca-fitas troca a fita. As telas dos amigos continuam passando durante a animação. Com as animações do Windows desligadas, a troca é na hora.
  - **Temas com vida (v1.0.63)**: no uso, cada tema reage quando alguém entra, sai, começa a transmitir ou manda mensagem, e alguns têm detalhes que se mexem sozinhos. Fliperama: estrelas piscando, bonequinhos de quem está ao vivo andando no lugar, o de quem chega pula, "JOGADOR 2 ENTROU!" ao lado da contagem e mensagens letra por letra. Toca-fitas: bobinas girando na fita de quem está ao vivo e o ponteiro acompanhando o som da tela (só com o som ligado). Sessão: as luzes da sala apagam quando alguém entra no ar e as lâmpadas do "Compartilhar tela" correm. Varanda: folhas balançando, festões do toldo balançando quando o mouse chega no cartão da entrada e, à noite, vaga-lumes. Neon: o letreiro pisca quando alguém entra e o "AO VIVO" pulsa. Terminal: cursor piscando e mensagens digitadas. Caderno: o "ao vivo!" é circulado e as mensagens chegam como bilhetes. Planta: a linha de quem chega é traçada e as medidas da tela nova crescem. Arena: o placar de pessoas vira. Galeria e Clássico, mais discretos. **Tudo para** com jogo em tela cheia, no modo leve, com a janela minimizada ou escondida e com as animações do Windows desligadas; o que se mexe sem parar só roda com a janela em uso.
  - **Fliperama legível (v1.0.61)**: a letra de pixel do desenho fechava a abertura do "c" e do "C" em letra pequena e em negrito ("Tuca" saía "Tuoa"). Ela ficou só no texto corrido e nos nomes, sem negrito e em tamanhos que ficam legíveis de 100% a 200% de escala; botões, rótulos e avisos usam a letra dos títulos. Medido com as ferramentas `letras-*` do catálogo (fora do repositório).
- **Novidades (v1.0.61)**: depois de cada atualização o app abre **uma vez** uma tela contando o que mudou naquela versão (a primeira mostra os temas, com as miniaturas: clicar numa troca o tema na hora). Fechou ("Entendi", Esc ou clicando fora), não aparece mais até a próxima atualização; quem pulou versões vê todas as que perdeu. Para rever quando quiser: **Novidades**, no rodapé da tela de entrada. Quem acabou de instalar o app não vê nada (não há "o que mudou").
- **Foto de perfil (v1.0.72)**: a bolinha ao lado do nome, na tela de entrada, ou **Opções → Foto de perfil** escolhe uma imagem do PC (também dá para arrastar uma imagem para cima da bolinha; botão direito tira). Ela é cortada no meio e reduzida a 160x160 em WebP (uns 6 KB, `foto.js`) e vai para cada amigo pela sala (mensagem `photo`, quando a conexão começa e quando muda; o que não for foto de verdade é ignorado). Aparece no lugar da inicial em todo avatar da pessoa. Os temas que não mostram a bolinha põem a foto em outro lugar do desenho deles: a linha da pessoa, a mensagem do chat e o nome da tela ganham `--photo` (Arena: no lugar do número da escalação; Planta: no círculo do número; Sessão: no lugar da poltrona; Neon, Galeria, Terminal e Toca-fitas: antes do nome; Fliperama: em pixels, com `--photo-px`, a foto em 12x12). As fotos dos amigos ficam lembradas pelo nome (as 40 mais recentes) para a lista de salas da entrada. Amigo em versão antiga não manda nem vê fotos.
- **Tamanho da interface (v1.0.72)**: **Opções → Tamanho da interface**, ou na janela "Escolher tema": de 80% a 150%. É o zoom só da janela principal (`webContents.setZoomFactor`; a sobreposição e as janelinhas por cima do monitor ficam em 100%), guardado em `interface.json`, na pasta de dados do app, para a janela já abrir no tamanho certo. A faixa dos botões do Windows e o tamanho mínimo da janela acompanham (a página tem sempre pelo menos 900x560). Fora de 100%, o topo de todos os temas abre o espaço certo para os botões do Windows (`html.zoom-x`).
- **Tour da primeira vez (v1.0.72)**: balõezinhos que mostram onde fica cada coisa (`tour.js`), um tour na tela de entrada e outro na primeira sala. Só aparecem sozinhos em instalação nova (nenhum nome guardado quando o app abriu) e nunca nas cópias de teste. Para rever: **Como usar**, no rodapé da entrada, e **Opções → Tour do app**, na sala. Cada passo procura o primeiro alvo visível (os temas mudam peças de lugar); as cores e as letras vêm do `tema-janelas.css`.
- **Quem só chega pelo servidor de vídeo (v1.0.72)**: amigo sem conexão direta (ex.: Cloudflare WARP ligado, que não deixa a conexão direta fechar) só tem o servidor como caminho. A pausa de 5 min do servidor instável (3 quedas em 3 min) agora só vale para quem tem conexão direta (`sfuPaused(onlyPath)`, `state.sfuPauseSoft`; a pausa do limite do mês continua valendo para todos); sem conexão direta o app não desiste depois de 3 tentativas (tenta a cada 30 s, `sfuPullWant`) e, se alguém assim assiste a minha tela, ela volta para o servidor durante a pausa. Conexão direta parada em "new" (nenhuma oferta nem candidato; o vigia de tela travada ignora esse estado): 20 s negocia de novo, 45 s refaz dos dois lados (`newWatch`, no máx. 2 vezes por amigo). Visto no diagnóstico da sala de 2026-11-14 (a tela do Nuke preta para o dono do app).

## Desenvolver
```
npm install
npm start                 # roda o app (sem atualização automática)
npm run build             # gera dist/TelaAmigos-Setup-x.y.z.exe localmente
npm run release           # sobe a versão, compila e publica no GitHub -> amigos atualizam sozinhos
```
Requer Node.js, .NET 10 SDK e `gh` logado.

**Antes de cada `npm run release`**: contar o que mudou numa entrada nova no topo de `src/renderer/changelog.js`, com o
número que a versão vai ter e em linguagem de quem usa o app. É o que a tela de novidades mostra aos amigos; sem ela o
release para logo no começo (`--no-notes` publica assim mesmo: nessa versão a tela não abre).
O mesmo texto vira a descrição da versão na página de Releases do GitHub (`scripts/release-notes.js`; `node scripts/release-notes.js --atualizar` reescreve as versões antigas que têm Novidades). A página inicial do
repositório é o `README.md` (em inglês; em português: `README.pt-BR.md`), com as imagens em `docs/img` (`capa.png` é a imagem de prévia do link, que se põe à mão
em Settings → Social preview).

Testes (todos sem som; duas cópias escondidas do app na porta 47911, um de cada vez):
- `npm test` – teste automático geral (roda sozinho no `npm run release`, junto com `scripts/netctl-test.js` e
  `scripts/news-test.js`);
- `node scripts/news-test.js` – a tela de novidades sem abrir o app: os textos de cada versão e a regra de abrir uma
  vez depois de atualizar (o resto dela, com a janela de verdade, está no `lifecycle-test.js`);
- `node scripts/lifecycle-test.js` – parar/sair no meio do início, área da tela, reinícios automáticos, troca
  de codec, clipes seguindo a tela (captura falsa: não usa a placa de vídeo);
- `node scripts/news-prints.js <versão>` – os prints do passo a passo das Novidades (campo `how` do changelog.js), com as cenas de
  `scripts/news-prints/<versão>.js`: sala e programas de mentira, tema Clássico, o lugar de clicar marcado;
- `node scripts/audio-roots-test.js` – quem entra e quem fica fora do som transmitido, com programas de mentira (menos de 1 s);
- `node scripts/relatos-test.js` – envio de erros e uso: o que nunca pode sair no texto, o servidor e uma cópia escondida do app, sem vídeo (uns 10 s; roda no release);
- `node scripts/card-test.js` – a aba "Placa de captura" de ponta a ponta com a placa e a entrada de som de mentira do
  Chromium (`TELA_TEST_FAKECAM`, nenhum aparelho de verdade é aberto, cópias mudas): lista, som da entrada, o amigo
  recebendo imagem e som, reinício em 1080p e parar soltando a placa;
- `node scripts/captest-test.js` – o teste de captura com jogo no auxiliar, sem jogo e sem capturar a tela: uma
  janelinha de teste no canto faz o papel do jogo (`--captest-fakegame`), os passos "da tela" capturam só ela
  (`TELA_CAPTEST_NOMONITOR=1`), o DXGI "cai" de mentira (`TELA_CAPTEST_CRASH=dxgi`); confere também a leitura do
  registro de falhas do Windows com um XML de exemplo;
- `node scripts/direct-test.js [H264|HEVC|AV1]` – "Nativa direta" com o helper de verdade, quadro a quadro; no fim
  confere a versão leve (o segundo encoder, que só pode abrir quando alguém precisa), a volta para a cheia e a própria
  prévia desligando e voltando. Com `TELA_TEST_PATTERN=2` usa um desenho em vez de capturar a tela.
- `node scripts/web-test.js` – a página "Assistir no celular" de ponta a ponta: um servidor de sala de mentira (as mesmas
  regras do servidor de verdade, inclusive quais sites podem entrar), o site num servidor local, uma cópia do app
  transmitindo uma tela sintética e a página aberta num Electron sem o app (`scripts/web-phone.js`, janela escondida
  do tamanho de um celular, som mudo). Confere entrar pelo link, economia de dados, qualidade máxima, chat, emote,
  "todo mundo pronto?", diagnóstico, refazer a conexão, segundo plano e sair. `TELA_WEB_SHOTS=<pasta>` tira fotos
  da página em cada etapa.
- `node scripts/theme-shots.js [tema ...]` – fotografa os temas no app de verdade com a janela escondida: uma sala de
  mentira com três "amigos" (sem vídeo, som nem placa de vídeo), cerca de 20 cenas por tema, em `design/capturas/`
  (`--size=900x560` muda o tamanho da janela). `node_modules/electron/dist/electron.exe scripts/fx-shots.js [tema ...]`
  faz o mesmo com a mãozinha, os riscos e os emotes que aparecem no monitor de quem transmite, sem mostrar nada na tela.

- `src/main.js` – processo principal (janela, sala em segundo plano, procura de salas, atualização)
- `src/room-server.js`, `src/signaling.js` – servidor da sala (processo próprio, sobrevive ao app)
- `src/helper-host.js` – processo que roda o AudioHelper e fala direto com a interface
- `src/renderer/` – interface, WebRTC, `native-video.js` (vídeo nativo no WebRTC)
- `src/renderer/themes.js` – os temas (lista, troca e o que cada um muda de lugar ou de texto); `themes/<id>.css` – o
  visual de cada um, todo sob `html[data-theme="<id>"]` (o Clássico é o próprio `style.css`); `fx.js` e `fx.css` –
  emotes, mãozinha e riscos de cada tema; `fonts/` – as letras dos temas, dentro do app (licenças em `fonts/licencas`).
  `tema-instala.css` – a animação de cada tema se instalando: `Themes.pick()` usa a transição de tela do Chromium
  (View Transitions); `Themes.set()` troca na hora (testes e capturas).
  `vida.js` + `tema-vida.css` – a vida dos temas no uso: o `vida.js` decide quando pode animar (`html.vivo`; o que se
  mexe sem parar, só com `html.foco`) e marca o que acabou de acontecer (`data-ev` na pessoa da lista, na tela, na
  mensagem, na contagem e no `#anuncio`); o desenho de cada tema fica todo no `tema-vida.css`. Nas cópias de teste fica
  parado (as capturas não mudam); `Vida.force(true)` liga para prévias e testes.
  Os `.css` dos temas (menos o `arena.css`) são gerados de moldes com `node design/catalogo-temas/app-css.js <tema>`;
  a pasta `design/` (catálogo, moldes e capturas) fica fora do repositório.
- `src/renderer/changelog.js` – as novidades de cada versão; `news.js` – a tela que mostra (abre sozinha uma vez por
  atualização; guarda a última versão vista no `localStorage`); `news/tema-<id>.jpg` – miniaturas dos temas, refeitas
  com `node scripts/theme-shots.js --size=1040x650 --prefix=mini- --cenas=2-sala-foco` e depois
  `node_modules/electron/dist/electron.exe scripts/news-thumbs.js` quando um tema muda de cara.
- `audio-helper/` – `VideoStreamer.cs` (captura + encoder), `HdrToneMapper.cs`, `Program.cs` (áudio por app)
- `online-server/` – sala online (Cloudflare Worker + Durable Object; mesmo protocolo de `signaling.js`).
  Os relatórios de erros e uso ficam num banco D1 que o `wrangler deploy` cria sozinho (`[[d1_databases]]` no `wrangler.toml`).
  Publicar: `cd online-server && npx wrangler login && npx wrangler deploy`; depois pôr a URL `wss://...`
  em `ONLINE_SERVER_DEFAULT` (`src/renderer/app.js`). TURN opcional: `npx wrangler secret put TURN_KEY_ID`
  e `TURN_KEY_API_TOKEN` (chave TURN do Cloudflare Realtime).
  Servidor de vídeo (opção "Servidor de vídeo quando precisar (beta)"): criar um app de SFU em Cloudflare Realtime e
  `npx wrangler secret put SFU_APP_ID` / `SFU_APP_TOKEN`. O servidor da sala soma os GB do mês e recusa
  novas sessões acima de `SFU_MONTHLY_GB` (padrão 900, abaixo dos 1.000 GB grátis).
