// Novidades de cada versão, a mais nova primeiro. É o que a tela "Novidades" mostra (ver news.js): ela abre
// sozinha uma vez depois de cada atualização e fica no rodapé da tela de entrada para quem quiser rever.
//
// A CADA VERSÃO PUBLICADA: pôr uma entrada nova no topo, com o número que a versão vai ter (o `npm run release`
// confere e não publica sem ela). Escrever para os amigos, em linguagem simples: o que mudou para quem usa,
// não o que mudou no código.
// TODA entrada termina com o item 'toddy bucha' (pedido do dono do app em 2026-11-13; o news-test, que roda no
// release, não deixa publicar sem).
//   v      número da versão (igual ao do package.json depois do release)
//   title  a novidade principal, numa frase curta
//   text   (opcional) um parágrafo de apresentação
//   themes (opcional) true mostra a galeria de temas, com clique para trocar
//   items  (opcional) lista de frases; **assim** fica em negrito
//   how    passo a passo com prints de como chegar no que mudou (pedido do dono do app em 2026-12-28): um por mecânica,
//          { title, steps: [{ img, text }] }, com img = nome do arquivo em news/ sem o .jpg. Os prints saem do
//          `node scripts/news-prints.js <versão>`. Versão sem nada para a pessoa acessar (só consertos): how: []
const CHANGELOG = [
  {
    v: '1.0.82',
    title: 'Revisão geral: conexão mais firme e menos travadas',
    items: [
      '**Sala que cai e volta:** todos se reconectam em poucos segundos, e a tela de cada amigo volta com o mesmo volume, em tela cheia e com o replay ligado, como estava.',
      '**Placa de vídeo travada:** a tela ficava congelada para todos sem aviso. Agora o app percebe e recomeça a transmissão sozinho.',
      '**Imagem:** a qualidade volta a subir depois de um aperto da internet, e quem tem internet fraca recebe uma versão mais leve quando precisa.',
      '**Privacidade:** transmitindo só uma janela, o monitor inteiro podia aparecer por um instante quando a captura recomeçava. Corrigido.',
      '**Som:** em "Só: programa", continua quando o jogo é fechado e aberto de novo.',
      '**Clipes no meio do jogo:** a pasta não abre mais por cima. Um som curto avisa que salvou.',
      '**Gravação:** se parar no meio, o app avisa e salva o que já tinha gravado.',
      '**Atalhos (Ctrl+Shift+S, M, O e C):** agora só funcionam dentro de uma sala. Fora dela, as teclas ficam livres para os outros programas.',
      'toddy bucha',
    ],
    how: [],
  },
  {
    v: '1.0.81',
    title: 'O app pode avisar sozinho quando algo dá errado',
    items: [
      '**Enviar erros e uso:** o app pergunta uma vez se pode mandar os erros e como ele roda no seu PC. Assim os problemas são consertados sem precisar pedir diagnóstico para cada um. Quem não quiser usa o app igual.',
      '**Vai, com o seu apelido:** erros e quedas, versão do app, peças do PC, jogo aberto, o que você usa no app e o tempo e a qualidade das transmissões.',
      '**Nunca vai:** imagem, som, chat, IP, código da sala, nomes de janelas e de pastas.',
      '**Conserto:** com uns amigos recebendo pelo servidor de vídeo e outros direto, a qualidade às vezes parava de se ajustar à internet.',
      'O registro de erros agora guarda o motivo das falhas de conexão. Antes, uma parte delas ficava sem explicação.',
      'toddy bucha',
    ],
    how: [
      {
        title: 'Como escolher (e mudar depois) o envio de erros',
        steps: [
          { img: '1.0.81-relatos-1', text: 'Quando o app perguntar, clique em **Pode enviar** ou **Não enviar**.' },
          { img: '1.0.81-relatos-2', text: 'Para mudar depois, abra **Opções** na sala.' },
          { img: '1.0.81-relatos-3', text: 'Em Geral, ligue ou desligue **Enviar erros e uso**.' },
        ],
      },
    ],
  },
  {
    v: '1.0.80',
    title: 'Escolha os sons que não vão na transmissão',
    items: [
      '**Bloquear sons:** na hora de compartilhar, com "Todo o som do PC", o botão novo mostra os programas com som e você liga a chave dos que os amigos não devem ouvir (navegador, música, outro chat...). O Discord continua sempre de fora.',
      'Dá para mudar com a transmissão no ar, em **Ajustes**, e vale na hora. A lista fica guardada para as próximas.',
      '**O app não insiste mais em trocar para a Nativa direta.** Quando o PC aperta com um jogo pesado, ele passa sozinho para a Nativa direta, que pesa menos. Se você voltar em Ajustes, agora ele respeita até o fim da transmissão. Antes trocava de novo em segundos.',
      '**Dá para desligar essa troca** em Opções → Nativa direta se o PC apertar. Desligada, a captura escolhida fica e, no aperto, a imagem baixa para 30 fps e até 720p.',
      'Mexer na qualidade em Ajustes depois dessa troca não deixa mais a Nativa direta salva como se você tivesse escolhido.',
      '**As novidades agora vêm com passo a passo em prints**, como os daqui de baixo.',
      'toddy bucha',
    ],
    how: [
      {
        title: 'Como bloquear o som de um programa',
        steps: [
          { img: '1.0.80-sons-1', text: 'Na sala, clique em **Compartilhar tela**.' },
          { img: '1.0.80-sons-2', text: 'Em Áudio, deixe **Todo o som do PC** e clique em **Bloquear sons**.' },
          { img: '1.0.80-sons-3', text: 'Ligue a chave do programa que os amigos não devem ouvir e clique em **Pronto**.' },
          { img: '1.0.80-sons-4', text: 'Já está transmitindo? O mesmo botão fica em **Ajustes**.' },
        ],
      },
      {
        title: 'Como desligar a troca para a Nativa direta',
        steps: [
          { img: '1.0.80-direta-1', text: 'Na sala, abra **Opções**.' },
          { img: '1.0.80-direta-2', text: 'Em Minha transmissão, desligue **Nativa direta se o PC apertar**.' },
        ],
      },
    ],
  },
  {
    v: '1.0.79',
    title: 'Transmitir pesa bem menos na placa de vídeo',
    items: [
      '**A captura da tela usa cerca de um terço da memória da placa de vídeo** que usava: nos testes com jogo aberto, de 133 para 46 MB em 1080p e de 344 para 93 MB em 4K. A imagem e os quadros por segundo continuam os mesmos. Sobra mais para o jogo.',
      '**Uso do PC**: em Opções → Uso do PC, um quadrinho na sala mostra quanto a sua transmissão e o app estão usando de processador, memória e placa de vídeo. Arraste para onde quiser.',
      '**Parou de transmitir, a memória volta para a placa.** Antes ela ficava presa até fechar o app, e aumentava a cada vez que você transmitia de novo.',
      'A versão leve da sua tela (a das miniaturas e de quem está com a internet fraca) só liga quando alguém precisa dela, e ficou um pouco mais nítida.',
      '**Replay e gravação da sua própria tela durante o jogo**: na Nativa direta, a imagem parava quando a prévia era escondida. Agora continua gravando.',
      'Se a versão leve falhar no meio da transmissão, quem estava nela passa para a tela cheia, em vez de ficar com a imagem congelada.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.78',
    title: 'Assistir pelo celular',
    items: [
      '**Amigo sem PC por perto pode assistir pelo celular**, sem instalar nada: numa sala online, clique em **Assistir no celular** na lateral e mande o link copiado. Ele abre no navegador do celular, digita o nome e entra só para assistir.',
      'No celular dá para ver a tela e a câmera de quem transmite, ouvir o som, conversar no chat, mandar emote e responder ao "todo mundo pronto?". Ele aparece na sala com um 📱 no nome.',
      'A **economia de dados** já vem ligada no celular: a imagem chega em 540p, gastando no máximo 1,1 GB por hora. No Wi-Fi dá para trocar para a qualidade máxima.',
      'Funciona só nas **salas online** (as do código de 6 letras). O celular não transmite: para mostrar a sua tela, continua sendo pelo app no PC.',
      'Dica: no celular, use **Adicionar à tela inicial** no menu do navegador para abrir como um app.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.77',
    title: 'Sua voz não vaza mais na transmissão',
    items: [
      '**Quem usa um programa de microfone** (como o AMP//MIX, que trata a voz e manda para o Discord por um cabo virtual): no áudio **"Todo o som do PC, exceto Discord"**, esse programa era capturado junto e os amigos ouviam a sua voz duas vezes, pelo Discord e atrasada pela transmissão. Agora ele fica de fora, igual ao Discord.',
      'Ele também não aparece mais como opção "Só: ..." no Áudio (seria transmitir só a sua voz).',
      'Se você escolher como Áudio uma saída **"CABLE Input"** (cabo virtual de microfone), o app avisa que a sua voz iria junto.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.76',
    title: 'Jogo Vulkan na placa NVIDIA sem tela congelada',
    items: [
      '**A transmissão congelava ao clicar no jogo e voltava no Alt+Tab?** Em jogo Vulkan (como o Red Dead Redemption 2) com placa NVIDIA, o driver manda a imagem do jogo direto para o monitor, e o Windows não consegue capturar. Agora o app percebe e muda sozinho esse ajuste da placa (o "Método de apresentação Vulkan/OpenGL"), só para aquele jogo. **Feche o jogo e abra de novo** depois do aviso, e pronto.',
      'Se o Windows pedir permissão para o Tela Amigos ajustar a placa, ela aparece só quando você sair do jogo, nunca no meio da partida.',
      'O "outro jeito de capturar" (usado quando a imagem trava) usa agora outra função do Windows: a de antes fechava o app no PC de um amigo.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.75',
    title: 'Teste de captura com jogo',
    items: [
      '**A sua transmissão congela quando você clica no jogo?** Agora dá para testar: no 🩺 ao lado do nome de um amigo, escolha **Testar a captura com jogo**. Ele clica em **Começar**, depois no jogo, e joga uns 40 segundos. O app tenta cada jeito de capturar e o resultado chega sozinho na sua Área de Trabalho. Para testar o seu PC, use **Testar captura com jogo** na lateral da sala.',
      'O teste não manda nenhuma imagem da tela: só quantas imagens chegaram e o nome de algumas configurações do Windows.',
      '**Quando o app para de capturar sem motivo,** o diagnóstico agora mostra o que o Windows anotou sobre a queda (antes vinha só um número).',
      'Se o "outro jeito de capturar" derrubar o app com um jogo, ele não é mais usado com aquele jogo.',
      'Publicar uma versão nova não dá mais erro de download para quem abre o app bem na hora.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.74',
    title: 'Placa de captura sem OBS e tela preta no jogo resolvida',
    items: [
      '**Placa de captura** (console, outro PC): a janela de compartilhar ganhou a aba **Placa de captura**. Escolha a placa e ela vai ao ar como uma tela, sem precisar abrir o OBS. O som da placa vai junto: o app já escolhe a entrada de som dela em **Áudio** (se não acertar, escolha "Entrada: nome da placa"). Feche o OBS antes, porque muita placa só funciona num programa por vez.',
      '**PC com vídeo do processador e placa de vídeo** (como Ryzen 7600 + RTX): o app às vezes capturava pela placa do processador, que é fraca e não pega jogo em tela cheia. Agora ele usa a placa em que o monitor está ligado.',
      '**A imagem sumiu ao entrar no jogo:** o app refaz só a captura, sem desligar o codificador da placa (era desligar e religar o codificador que às vezes travava a placa e só voltava reiniciando o app). Se não voltar, tenta o outro jeito de capturar do Windows. Só depois disso vai para a captura de reserva, que dá tela preta em muito jogo.',
      '**Se a placa travar mesmo assim,** o app abre um codificador novo e a captura pela placa volta sozinha, sem precisar reiniciar o app.',
      '**Tela parada para os amigos sem aviso:** a captura chegava e o codificador não entregava nada. Agora o app percebe em poucos segundos e religa sozinho.',
      'O Steam e o WhatsApp em tela cheia não contam mais como jogo (faziam o app reiniciar a captura à toa).',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.73',
    title: 'Botão Opções sem falhar',
    items: [
      'Nos temas **Taverna**, **Gibi**, **Cyberpunk** e **Disquete**, o botão **Opções** lá em cima às vezes não abria nada (um clique sim, outro não). Agora ele abre e fecha a lista de opções sempre.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.72',
    title: 'Foto de perfil, tamanho da interface e um tour',
    items: [
      '**Foto de perfil:** clique na bolinha ao lado do seu nome, na tela de entrada (ou em **Opções → Foto de perfil**), e escolha uma imagem. Ela aparece para os amigos no lugar da bolinha com a inicial, na lista de quem está na sala (e, em vários temas, também no chat e no nome das telas). Cada tema mostra do seu jeito: figurinha na Arena, retrato na Sessão, adesivo no Toca-fitas, pixels no Fliperama... Botão direito na bolinha tira a foto.',
      '**Tamanho da interface:** em **Opções** (ou na janela de escolher tema) dá para deixar tudo maior ou menor, de 80% a 150%. Bom para monitor grande ou tela de notebook. Vale só no seu PC.',
      '**Tour:** quem instala o app pela primeira vez ganha uns balõezinhos mostrando onde fica cada coisa. Para ver: **Como usar**, no rodapé da tela de entrada, ou **Opções → Tour do app**, na sala.',
      'Amigo que ainda não atualizou não vê as fotos até atualizar.',
      '**Correção:** amigo sem conexão direta com você (por exemplo, com uma VPN como o Cloudflare WARP ligada) só chega pelo servidor de vídeo. Quando o servidor ficava instável, o app pausava ele por 5 minutos e a tela desse amigo ficava preta. Agora quem só chega pelo servidor continua nele. E a conexão com um amigo que ficava parada sem nem começar agora se refaz sozinha.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.71',
    title: 'Seus emotes no seu tema',
    items: [
      'Agora os **emotes**, a **mãozinha** e os **riscos da caneta** que você põe na tela de um amigo aparecem para todos no **seu** tema, não importa o tema de quem vê. Mandou um emote no Gibi? Todo mundo vê o estouro de quadrinho.',
      'Vale também no monitor de quem transmite, por cima do jogo.',
      'Quem ainda não atualizou continua vendo no tema dele até atualizar.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.70',
    title: 'Salas favoritas',
    items: [
      'Na lista de salas da tela de entrada, clique na **estrela** de uma sala para favoritar: as favoritas ficam no topo e continuam na lista mesmo fechadas, prontas para entrar quando abrirem.',
      'Ajuda quem está em mais de uma rede do Radmin (ou num grupo grande) e vê várias salas ao mesmo tempo. Para tirar, é só clicar na estrela de novo.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.69',
    title: 'Quatro temas novos e a tela de escolher tema',
    text: 'Chegaram o Cyberpunk, o Gibi, a Taverna e o Disquete. E agora, ao clicar em "Tema", abre esta tela com a prévia de todos: clique num para experimentar.',
    themes: true,
    items: [
      '**Cyberpunk:** cantos cortados, verde-limão elétrico, e tudo chega tremendo.',
      '**Gibi:** história em quadrinhos, com as mensagens em balões de fala e um "POW!" na troca de tema.',
      '**Taverna:** RPG medieval, com pergaminho, selo de cera no "ao vivo" e luz de vela.',
      '**Disquete:** o computador de antigamente, com janelas cinza, barra de título azul e a seta do mouse.',
      'A Varanda e a Galeria aparecem uma vez só na tela de temas, com "dia | noite" no cartão.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.68',
    title: 'toddy bucha',
    text: 'A partir de agora, toda novidade termina assim.',
    items: [
      'toddy bucha',
    ],
  },
  {
    v: '1.0.67',
    title: 'Aviso quando a placa de vídeo para de codificar',
    items: [
      'Se a sua placa de vídeo para de codificar a transmissão (ela pode travar com um jogo pesado) e o processador assume, a sua tela engasga para todo mundo. Agora o app avisa e diz o que fazer: fechar e abrir o Tela Amigos e, se continuar, reiniciar o PC e atualizar o driver da placa. Jogando em tela cheia, o aviso chega como notificação do Windows e aparece de novo quando você volta para o app.',
      'Quem assiste vê o motivo certo no indicador da sua tela ("a placa de vídeo de Fulano parou de codificar"), em vez de só "PC no limite".',
      'Também avisa quando a placa não dá conta de uma cópia da tela para cada amigo, ou quando o codec escolhido (AV1, VP9 ou VP8) sai pelo processador.',
      '**Conserto do replay:** com a placa de vídeo fora do ar, o "Salvar clipe" não guardava nada, e se ela travava no meio o replay parava sem avisar. Agora ele grava pelo processador quando precisa e volta sozinho se a placa travar.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.66',
    title: 'Tema novo: Galeria (noite)',
    text: 'A Galeria ganhou uma versão escura, como a Varanda tem a dela: a mesma exposição, com a parede cor de carvão, molduras claras e a bolinha vermelha de sempre. Clique nela aqui embaixo para experimentar.',
    themes: true,
    items: [
      'A janelinha da sobreposição, a de escolher a área da tela e o gráfico do histórico também ficam escuros nela.',
      'Para trocar depois: **Opções → Aparência → Tema**, ou "Tema" no rodapé da tela de entrada.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.65',
    title: 'Conserto: servidor de vídeo quando a conexão direta não fecha',
    items: [
      'Na 1.0.64, com "Servidor de vídeo quando precisar" ligado, quem tem a rede fechada para conexões diretas transmitia e parte da sala não via nada (a conexão ficava "conectando" para sempre). Agora, se alguém que assiste está há mais de 8 segundos sem conexão direta com você, sua tela vai pelo servidor.',
      'Também vai pelo servidor quando o seu PC não dá conta de codificar a tela uma vez para cada amigo (jogo pesado na captura adaptativa): pelo servidor ela é codificada uma vez só.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.64',
    title: 'Transmissão mais esperta e barra das telas mais simples',
    items: [
      '**Barra de cada tela mais simples:** ficam à vista só volume, caneta, salvar clipe, focar e tela cheia (o de focar ganhou um desenho próprio, antes era igual ao de tela cheia). O resto está no "⋯", organizado em grupos.',
      '**Versão leve na "Nativa direta":** quem vê a sua tela em miniatura, ou está com a rede fraca, recebe uma versão mais leve (960x540, 30 fps). Os outros continuam no máximo: um amigo com rede ruim não puxa mais a qualidade de todo mundo para baixo.',
      '**Servidor de vídeo só quando precisa:** com a opção ligada (sala online), a tela vai direto para os amigos e só passa pelo servidor quando o seu upload não dá conta de mandar para todos, ou quando a conexão direta com alguém cai. O limite grátis do mês dura bem mais.',
      '**Tema em tudo:** a janelinha da sobreposição, a de escolher a área da tela e o gráfico do histórico agora seguem o tema escolhido.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.63',
    title: 'Os temas ganharam vida',
    text: 'Agora cada tema reage ao que acontece na sala: quando alguém entra, começa a transmitir ou manda mensagem. E alguns têm detalhes que se mexem sozinhos. Escolha um tema aqui embaixo e entre numa sala para ver.',
    themes: true,
    items: [
      '**Fliperama:** as estrelas piscam, o bonequinho de quem chega pula e aparece "JOGADOR 2 ENTROU!" no alto; as mensagens surgem letra por letra.',
      '**Toca-fitas:** as bobinas giram na fita de quem está ao vivo e o ponteiro acompanha o som da tela.',
      '**Sessão:** as luzes da sala apagam quando alguém começa a transmitir, e as lâmpadas do "Compartilhar tela" correm.',
      '**Varanda:** as folhas balançam com a brisa, os festões do toldo balançam quando o mouse passa e, à noite, aparecem vaga-lumes.',
      'Nos outros: o **Neon** pisca o letreiro quando alguém entra, o **Terminal** digita as mensagens, o **Caderno** circula o "ao vivo!", a **Planta** desenha as medidas da tela nova, a **Arena** vira o placar, e a **Galeria** e o **Clássico** fazem tudo de um jeito mais discreto.',
      'Tudo para sozinho quando você está jogando em tela cheia, no modo leve ou com a janela minimizada. Quem desligou as animações do Windows não vê nada se mexendo.',
      '**Consertos:** no Varanda (dia e noite), transmitindo no modo Grade ou sozinho, o "Parar" caía em cima do "Trocar tela" e a Câmera e as Estatísticas sumiam. No Clássico, a barra de cima ficava espremida, com os botões quebrando em duas linhas; agora, quando falta espaço, os botões de apoio viram só o ícone.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.62',
    title: 'Cada tema se instala do seu jeito',
    text: 'Agora, quando você troca de tema, ele se instala com uma animação no estilo dele: o toldo da Varanda desce, o Neon acende piscando, as cortinas da Sessão abrem, o Fliperama carrega em blocos… Clique num tema aqui embaixo para ver.',
    themes: true,
    items: [
      'Cada um tem a sua: o Clássico abre num círculo, o Arena passa uma faixa vermelha, a Galeria monta a exposição, o Caderno vira a página, a Planta é desenhada pelo plotter, o Terminal digita a instalação e o Toca-fitas troca a fita.',
      'Leva menos de 2 segundos, e as telas dos amigos continuam passando durante a animação.',
      'Quem desligou as animações do Windows vê a troca na hora, como antes.',
      'toddy bucha',
    ],
  },
  {
    v: '1.0.61',
    title: 'Temas: escolha a cara do app',
    text: 'São dez visuais novos, além do Clássico. Clique em um para experimentar agora: muda só para você e dá para trocar quando quiser.',
    themes: true,
    items: [
      'Cada tema tem os próprios **emotes**, **mãozinha** e **riscos da caneta**.',
      'Cada um usa o seu: ninguém vê o tema do outro.',
      'Para trocar depois: **Opções → Aparência → Tema**, ou "Tema" no rodapé da tela de entrada.',
      '**Novo: esta tela de novidades.** Ela aparece uma vez depois de cada atualização, contando o que mudou.',
      '**Fliperama mais legível:** a letra de pixel deixava o "c" igual ao "o" ("Tuca" virava "Tuoa"). Agora botões, rótulos e avisos usam a letra dos títulos, e os nomes saem com o acento certo.',
      'Outros consertos nos temas: botão "Parar" fora do lugar ao trocar do Fliperama para outro tema; tela de entrada do Toca-fitas cortada com a janela pequena.',
      'toddy bucha',
    ],
  },
];

// (no app é uma lista global; o script de release e o teste leem o mesmo arquivo pelo Node)
if (typeof module !== 'undefined' && module.exports) module.exports = CHANGELOG;
else window.CHANGELOG = CHANGELOG;
