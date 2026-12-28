// Relatórios de erros e uso do app (POST /relatos): só de quem aceitou no próprio app (src/renderer/relatos.js).
// - Ficam num banco D1 (env.DB), de propósito fora dos Durable Objects: o limite diário deles é o das salas.
// - Uma linha por vez que o app foi aberto ("sessão"); cada envio traz o total até ali e troca a linha. Por isso repetir
//   um envio não conta nada duas vezes.
// - O app já manda tudo limpo (sem pastas, IP nem código de sala). Aqui só entra o que está na lista abaixo, com tamanho
//   limitado; o resto é jogado fora. O IP de quem envia não é lido nem guardado.
// - Some sozinho depois de DIAS dias.
export const DIAS = 45;
const POR_DIA = 200;        // sessões novas por dia, somando todo mundo (segura o banco se alguém abusar do endereço)
const MAX = 48 * 1024;      // tamanho de um relatório
const PAUSA = 20000;        // a mesma sessão não grava de novo antes disso
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const txt = (v, n) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u0009\u000b-\u001f]+/g, ' ').trim().slice(0, n);
const num = (v, max = 1e7) => (Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v * 10) / 10)) : 0);
const lista = (v, n, f) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').slice(0, n).map(f);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// { nome curto: número } (o que a pessoa usou, as opções ligadas)
const contas = (v) => Object.fromEntries(Object.entries(obj(v)).slice(0, 30)
  .filter(([k, n]) => /^[a-z0-9]{1,20}$/i.test(k) && Number.isFinite(n)).map(([k, n]) => [k, num(n)]));

// devolve só os campos conhecidos, com tipo e tamanho certos (null = não é um relatório)
export function validar(d) {
  if (!d || typeof d !== 'object' || d.v !== 1 || !ID.test(d.inst) || !ID.test(d.ses)) return null;
  const nome = txt(d.nome, 40), app = txt(d.app, 20);
  if (!nome || !/^\d+\.\d+\.\d+$/.test(app)) return null;
  const pc = obj(d.pc), uso = obj(d.uso);
  return {
    inst: d.inst, ses: d.ses, nome, app, ini: num(d.ini, 9e12), fim: num(d.fim, 9e12),
    como: ['aberto', 'normal', 'caiu'].includes(d.como) ? d.como : 'aberto',
    pc: {
      win: txt(pc.win, 30), cpu: txt(pc.cpu, 80), nucleos: num(pc.nucleos, 1024), ram: num(pc.ram, 4096),
      placas: lista(pc.placas, 4, (p) => ({ nome: txt(p.nome, 80), driver: txt(p.driver, 30) })),
      telas: (Array.isArray(pc.telas) ? pc.telas : []).slice(0, 6).map((t) => txt(t, 40)),
    },
    uso: Object.fromEntries(['aberto', 'online', 'radmin', 'transm', 'assist', 'amigos'].map((k) => [k, num(uso[k])])),
    tela: lista(d.tela, 12, (t) => ({
      modo: txt(t.modo, 30), via: txt(t.via, 20), res: txt(t.res, 20), pede: num(t.pede, 1000), cod: txt(t.cod, 12), enc: txt(t.enc, 60),
      placa: txt(t.placa, 80), cap: txt(t.cap, 20), jogo: txt(t.jogo, 60), s: num(t.s), fps: num(t.fps, 1000), fpsMin: num(t.fpsMin, 1000),
      mbps: num(t.mbps, 1000), perdidos: num(t.perdidos),
    })),
    viu: lista(d.viu, 12, (t) => ({
      quem: txt(t.quem, 40), via: txt(t.via, 20), s: num(t.s), fps: num(t.fps, 1000), trav: num(t.trav), perda: num(t.perda, 100),
      ping: num(t.ping, 60000), alt: num(t.alt, 10000), ruim: num(t.ruim, 100), mot: txt(t.mot, 200),
    })),
    fez: contas(d.fez), op: { ...contas(d.op), tema: txt(obj(d.op).tema, 30) },
    erros: lista(d.erros, 40, (e) => ({
      nv: e.nv === 'erro' ? 'erro' : 'aviso', t: txt(e.t, 500), n: num(e.n), p: num(e.p, 9e12), u: num(e.u, 9e12), q: txt(e.q, 120),
    })).filter((e) => e.t),
    mais: num(d.mais),
  };
}

let pronto = false; // as tabelas já existem (por cópia do Worker no ar)
export async function tabelas(db) {
  if (pronto) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS relatos (ses TEXT PRIMARY KEY, inst TEXT NOT NULL, nome TEXT, app TEXT, rec INTEGER, dados TEXT) WITHOUT ROWID'),
    db.prepare('CREATE TABLE IF NOT EXISTS dias (d TEXT PRIMARY KEY, n INTEGER) WITHOUT ROWID'),
  ]);
  pronto = true;
}

export async function receberRelato(req, env, ctx) {
  if (req.method !== 'POST') return json({ error: 'não encontrado' }, 404);
  const origin = req.headers.get('Origin'); // o app manda sem Origin; site nenhum entrega relatório
  if (origin && origin !== 'file://' && origin !== 'null') return json({ error: 'proibido' }, 403);
  if (Number(req.headers.get('Content-Length') || 0) > MAX) return json({ error: 'grande demais' }, 413);
  if (!env.DB) return json({ error: 'sem banco' }, 503);
  const raw = await req.text();
  if (raw.length > MAX) return json({ error: 'grande demais' }, 413);
  let d = null;
  try { d = validar(JSON.parse(raw)); } catch {}
  if (!d) return json({ error: 'relatório inválido' }, 400);
  const agora = Date.now(), dia = new Date(agora).toISOString().slice(0, 10);
  try {
    await tabelas(env.DB);
    const antes = await env.DB.prepare('SELECT inst, rec FROM relatos WHERE ses = ?').bind(d.ses).first();
    if (antes && antes.inst !== d.inst) return json({ error: 'proibido' }, 403);
    if (antes && agora - antes.rec < PAUSA) return json({ error: 'espere um pouco' }, 429);
    if (!antes) {
      const hoje = await env.DB.prepare('SELECT n FROM dias WHERE d = ?').bind(dia).first();
      if (hoje && hoje.n >= POR_DIA) return json({ error: 'limite do dia' }, 429);
      await env.DB.prepare('INSERT INTO dias (d, n) VALUES (?, 1) ON CONFLICT(d) DO UPDATE SET n = n + 1').bind(dia).run();
      if (!hoje) { // primeiro relatório do dia: joga fora os vencidos
        const vence = agora - DIAS * 86400000;
        ctx.waitUntil(env.DB.batch([
          env.DB.prepare('DELETE FROM relatos WHERE rec < ?').bind(vence),
          env.DB.prepare('DELETE FROM dias WHERE d < ?').bind(new Date(vence).toISOString().slice(0, 10)),
        ]).catch(() => {}));
      }
    }
    const { inst, ses, nome, app, ...dados } = d;
    await env.DB.prepare('INSERT INTO relatos (ses, inst, nome, app, rec, dados) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(ses) DO UPDATE SET nome = excluded.nome, app = excluded.app, rec = excluded.rec, dados = excluded.dados WHERE relatos.inst = excluded.inst')
      .bind(ses, inst, nome, app, agora, JSON.stringify(dados)).run();
  } catch (e) {
    console.error('relatos:', e && e.message);
    return json({ error: 'o banco não respondeu' }, 503); // o app guarda e tenta mais tarde
  }
  return json({ ok: true });
}
