// Prints do passo a passo da 1.0.81 (ver scripts/news-prints.js). Roda dentro da página, numa sala com amigos de mentira.
[
  {
    file: '1.0.81-relatos-1', mark: ['#relatos-no', '#relatos-yes'], w: 600, at: ['#relatos-modal .modal-card'],
    go: async (P) => { window.Relatos.open(); await P.wait(400); },
  },
  {
    file: '1.0.81-relatos-2', mark: '#side-opts > summary', w: 460,
    go: async (P) => { $('#relatos-modal').classList.add('hidden'); $('#side-opts').open = false; await P.wait(200); },
  },
  {
    file: '1.0.81-relatos-3', mark: () => $('#opt-relatos').closest('label'), w: 460,
    go: async (P) => { $('#side-opts').open = true; $('#opt-relatos').checked = true; $('#opt-relatos').closest('label').scrollIntoView({ block: 'center' }); await P.wait(300); },
  },
]
