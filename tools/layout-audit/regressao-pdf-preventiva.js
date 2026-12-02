'use strict';
// Regressão: PDF do plano (preventiva.html) e do relatório (relatorio.html)
// idênticos antes (origin/main) × depois, para plano por nível (split) e por
// família com as mesmas respostas; e respostas dadas na visão por grupo
// (emLote) geram o mesmo PDF que as da visão por equipamento.
// Uso: node tools/layout-audit/regressao-pdf-preventiva.js
const path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const F = require('./fixture-funcional');
const API = 'https://smm-backend-a8a4.onrender.com';
const BASE = 'origin/main';
const ALTERADOS = ['preventiva.html', 'relatorio.html', 'api-client.js'];
const antes = Object.fromEntries(ALTERADOS.map(f => [f, execFileSync('git', ['-c', 'safe.directory=*', 'show', `${BASE}:${f}`], { cwd: RAIZ, maxBuffer: 64 << 20 })]));
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

// Plano por família com respostas variadas (C, NC com descrição, N.A., sem resposta).
function familiaRespondida(emLote) {
  const p = F.plano();
  p.equipments.forEach((eq, n) => {
    eq.respostas = {};
    F.C.itensDoEquipamento(p, eq).forEach((i, k) => {
      if (n === 13 && k > 1) return;   // sem resposta
      const r = n === 0 && k === 4 ? { r: 'NC', obs: 'Porta não veda' } : n === 5 && k === 2 ? { r: 'NA' } : { r: 'C' };
      eq.respostas[i.id] = { ...r, por: 'Téc', em: 1764676800000, ...(emLote && r.r === 'C' ? { emLote: true } : {}) };
    });
    eq.checks = { 1: n !== 13 && n !== 0 };
  });
  return p;
}
const SPLIT = { id: 'PS1', client: '8888', period: '2026-12', level: 2, tech: 'tec@x', techEmail: 'tec@x', _version: 1, updatedAt: 1000,
  equipments: F.EQUIPS.slice(0, 4).map((e, n) => ({ tag: e.tag, tipo: e.tipo, marca: e.marca, estabelecimento: F.ESTAB, recinto: e.recinto, checks: { 1: true, 2: n % 2 === 0 }, photos: [] })) };

(async () => {
  const b = await pw.chromium.launch();
  async function gerar(versao, tela, plano) {
    const page = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await page.clock.setFixedTime(new Date('2026-12-02T12:00:00-03:00'));
    await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('admin'));
    await page.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (route.request().url().startsWith(API)) {
        if (u.pathname.endsWith('/contratos')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: [F.CONTRATO] }) });
        return responder(route, 'admin');
      }
      if (u.hostname !== '127.0.0.1') return route.abort();
      const rel = decodeURIComponent(u.pathname).replace(/^\//, '');
      const body = versao === 'antes' && antes[rel] ? antes[rel] : fs.existsSync(path.join(RAIZ, rel)) ? fs.readFileSync(path.join(RAIZ, rel)) : null;
      if (!body) return route.fulfill({ status: 404, body: '' });
      const t = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(rel)] || 'application/octet-stream';
      return route.fulfill({ status: 200, contentType: t, body });
    });
    await page.goto('http://127.0.0.1:8099/' + tela);
    await page.waitForFunction(fn => typeof window[fn] === 'function', tela === 'preventiva.html' ? 'generatePlanPDF' : 'renderPreventivaPlanDetail', { timeout: 15000 });
    const out = await page.evaluate(async ([tela, p]) => {
      const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
      const s = { cancelada: false, processarFoto: async () => ({ falhou: true }), desenharFotoIndisponivel: () => {} };
      if (tela === 'preventiva.html') await generatePlanPDF(p, doc, s, { falhas: 0 }); else await renderPreventivaPlanDetail(doc, p, s);
      return doc.output();
    }, [tela, plano]);
    await page.context().close();
    // Data de criação e identificador do arquivo mudam a cada geração.
    return out.replace(/\/CreationDate \(.*?\)/g, '').replace(/\/ID \[.*?\]/g, '');
  }
  const planos = { 'por nível (split)': SPLIT, 'por família': familiaRespondida(false) };
  for (const tela of ['preventiva.html', 'relatorio.html']) {
    console.log(`── ${tela} ──`);
    for (const [nome, p] of Object.entries(planos)) {
      const a = await gerar('antes', tela, p), d = await gerar('depois', tela, p);
      ok(`plano ${nome}: PDF idêntico antes × depois (${a.length} bytes)`, a === d && a.length > 2000);
    }
    const grupo = await gerar('depois', tela, familiaRespondida(true)), equip = await gerar('depois', tela, familiaRespondida(false));
    ok('respostas da visão por grupo (emLote) = mesmo PDF da visão por equipamento', grupo === equip);
  }
  await b.close();
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
