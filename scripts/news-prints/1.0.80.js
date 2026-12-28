// Prints do passo a passo da 1.0.80 (ver scripts/news-prints.js). Roda dentro da página, numa sala com amigos de mentira.
[
  {
    file: '1.0.80-sons-1', mark: '#btn-share', w: 460,
  },
  {
    file: '1.0.80-sons-2', mark: '#btn-block', w: 740, at: ['#opt-audio', '#btn-block'],
    go: async (P) => { await P.openShare(); },
  },
  {
    file: '1.0.80-sons-3', mark: '#block-list .block-row:first-child input', w: 580, at: ['#block-modal .modal-head', '#block-list'],
    go: async (P) => {
      P.fakeSounds([['chrome.exe', 'Google Chrome'], ['jogo.exe', 'Jogo'], ['spotify.exe', 'Spotify'], ['discord.exe', 'Discord', true]], ['chrome.exe']);
      window.SoundBlock.open();
      await P.wait(400);
    },
  },
  {
    file: '1.0.80-sons-4', mark: ['#btn-adjust', '#adj-block'], w: 670, at: ['#btn-adjust', '#adjust-panel'],
    go: async (P) => { window.SoundBlock.close(); $('#share-modal').classList.add('hidden'); await P.openAdjust([['Jogo', 1], ['Spotify', 0.6]]); },
  },
  {
    file: '1.0.80-direta-1', mark: '#side-opts > summary', w: 460,
    go: async () => { $('#adjust-panel').classList.add('hidden'); $('#side-opts').open = false; },
  },
  {
    file: '1.0.80-direta-2', mark: () => $('#opt-autodirect').closest('label'), w: 460,
    go: async (P) => { $('#side-opts').open = true; $('#opt-autodirect').checked = false; $('#opt-autodirect').closest('label').scrollIntoView({ block: 'center' }); await P.wait(300); },
  },
]
