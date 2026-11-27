'use strict';
// Preventiva por unidade num contrato com franquia (linha branca simulada):
// plano em lote lista também o inoperante; execução mostra o inoperante só
// leitura, fotos do estabelecimento e o aviso ao finalizar; formulário do
// contrato tem "Fotos da preventiva".
// Uso: node tools/layout-audit/smoke-preventiva-unidade.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao, CONTRATOS } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

const EQ = [
  { tag: '101', tipo: 'Geladeira', marca: 'A', estabelecimento: 'Escola F', recinto: 'Cozinha', status: 'operante' },
  { tag: '102', tipo: 'Freezer', marca: 'B', estabelecimento: 'Escola F', recinto: 'Cozinha', status: 'operante' },
  { tag: '103', tipo: 'Fogão', marca: 'C', estabelecimento: 'Escola F', recinto: 'Cozinha', status: 'baixado' },
  { tag: '201', tipo: 'Geladeira', marca: 'D', estabelecimento: 'Escola <G>', recinto: 'Copa', status: 'operante' },
];
const FRANQ = { id: 'cf', numero: '7777', razao: 'Linha branca', ativo: true, modeloCorretiva: 'franquia', fotoPreventiva: 'estabelecimento', equipamentos: EQ };
const PLANO = { id: 'PV1', client: '7777', period: '2026-10', level: 1, tech: 'tec@x', techEmail: 'tec@x', fotoPreventiva: 'estabelecimento', _version: 3,
  updatedAt: Date.now() + 60000,
  equipments: [
    { tag: '101', marca: 'A', tipo: 'Geladeira', estabelecimento: 'Escola F', recinto: 'Cozinha', checks: { 1: true }, photos: [] },
    { tag: '102', marca: 'B', tipo: 'Freezer', estabelecimento: 'Escola F', recinto: 'Cozinha', checks: {}, photos: [] },
    { tag: '103', marca: 'C', tipo: 'Fogão', estabelecimento: 'Escola F', recinto: 'Cozinha', checks: {}, photos: [], inoperante: true },
  ] };

(async () => {
  const b = await pw.chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.stack || e.message));
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('admin'));
  const enviados = [], fotosUnidade = [];
  let sincronizou = 0;
  await page.route('**/*', async route => {
    const rq = route.request(), u = rq.url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (p === '/contratos' && rq.method() === 'GET') return json([...CONTRATOS, FRANQ]);
      if (/tecnic/.test(p)) return json([{ email: 'tec@x', name: 'Técnico X', role: 'tecnico' }]);
      if (p === '/preventiva' && rq.method() === 'GET') return json([PLANO]);
      if (p === '/preventiva' && rq.method() === 'POST') { const rec = rq.postDataJSON().record; enviados.push(rec); return json({ saved: rec.id, record: { ...rec, _version: 1 } }); }
      if (p === '/preventiva/PV1' && rq.method() === 'GET') return json(PLANO);
      if (p === '/preventiva/PV1/foto-unidade') { const bd = rq.postDataJSON(); fotosUnidade.push(bd); return json({ saved: 'PV1', photo: { ...bd.photo, estabelecimento: bd.estabelecimento, sig: { by: 'X', at: Date.now(), hash: 'abc' } }, version: 4, count: 1 }); }
      if (p === '/preventiva/PV1/sincronizar-equipamentos') { sincronizou++; return json({ saved: 'PV1', adicionados: ['104'], marcados: [], liberados: [], record: { ...PLANO, equipments: [...PLANO.equipments, { tag: '104', marca: 'E', tipo: 'Lavadora', estabelecimento: 'Escola F', recinto: 'Lav', checks: {}, photos: [] }] } }); }
      return responder(route, 'admin');
    }
    if (new URL(u).hostname === '127.0.0.1') {
      const full = path.join(RAIZ, decodeURIComponent(new URL(u).pathname));
      if (!fs.existsSync(full)) return route.fulfill({ status: 404, body: '' });
      const t = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(full)] || 'application/octet-stream';
      return route.fulfill({ status: 200, contentType: t, body: fs.readFileSync(full) });
    }
    return route.abort();
  });

  console.log('── Criação em lote (franquia) ──');
  await page.goto('http://127.0.0.1:8099/preventiva.html');
  await page.waitForFunction(() => _contratosFrescos.some(c => c.numero === '7777'), null, { timeout: 15000 });
  await page.evaluate(() => startNew());
  await page.selectOption('#f-client', '7777');
  await page.evaluate(() => onContractChange());
  const painel = await page.textContent('#batch-panel');
  ok('painel do lote conta o inoperante da unidade', painel.includes('3 equipamento(s)') && painel.includes('1 inoperante'));
  ok('nome do estabelecimento escapado no painel', (await page.innerHTML('#batch-panel')).includes('Escola &lt;G&gt;'));
  await page.evaluate(() => { document.getElementById('f-tech').innerHTML = '<option value="tec@x" data-name="Técnico X">X</option>'; document.getElementById('f-tech').value = 'tec@x'; setBatchLevel('Escola F', 1); });
  await page.evaluate(() => saveBatchPlans(document.getElementById('save-batch-btn')));
  await page.waitForFunction(() => true);
  await page.waitForTimeout(500);
  const plano = enviados[0];
  ok('plano enviado com os 3 equipamentos da unidade, inoperante marcado', plano && plano.equipments.length === 3 && plano.equipments.find(e => e.tag === '103')?.inoperante === true);

  console.log('── Execução ──');
  await page.evaluate(p => { window.__PLANO = p; plans = plans.filter(x => x.id !== 'PV1'); plans.unshift(p); openPlan('PV1'); }, PLANO);
  await page.waitForSelector('#estab-fotos-0');
  const lista = await page.textContent('#exec-list');
  ok('inoperante aparece só leitura', lista.includes('Inoperante — não executado'));
  ok('total sem o inoperante (2) e 1 concluído', (await page.textContent('#exec-total')) === '2' && (await page.textContent('#exec-done')) === '1');
  ok('bloco de fotos do estabelecimento, sem botão de foto por equipamento', lista.includes('Fotos do estabelecimento') && !(await page.$('#photo-input-0')));
  ok('botão de incluir equipamentos novos (franquia)', lista.includes('Incluir equipamentos novos do cadastro'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8yQAAAAASUVORK5CYII=', 'base64');
  await page.setInputFiles('#estab-input-0', { name: 'f.png', mimeType: 'image/png', buffer: png });
  await page.waitForFunction(() => (plans.find(p => p.id === 'PV1').fotosUnidade || []).some(f => f.sig), null, { timeout: 15000 });
  ok('foto do estabelecimento enviada pela rota própria', fotosUnidade.length === 1 && fotosUnidade[0].estabelecimento === 'Escola F' && /^data:image\/jpeg/.test(fotosUnidade[0].photo.dataUrl));
  ok('contador do bloco atualizado', (await page.textContent('#estab-fotos-0')).includes('1/10'));
  await page.click('button:has-text("Incluir equipamentos novos")');
  await page.waitForFunction(() => plans.find(p => p.id === 'PV1').equipments.length === 4, null, { timeout: 8000 });
  ok('sincronizar acrescenta a TAG nova e mantém a foto do estabelecimento', sincronizou === 1 && (await page.evaluate(() => (plans.find(p => p.id === 'PV1').fotosUnidade || []).length)) === 1);

  console.log('── Finalizar: aviso de foto ──');
  let dialogo = '';
  page.on('dialog', d => { dialogo += d.message() + ' | '; d.dismiss(); });
  await page.evaluate(() => { const p = plans.find(x => x.id === 'PV1'); p.fotosUnidade = []; p.equipments.forEach(e => { if (!e.inoperante) e.checks = { 1: true }; }); });
  await page.evaluate(() => { window.assertPlanConfirmed = async () => {}; });
  await page.evaluate(() => finalizePlan(document.querySelector('.btn-success')));
  await page.waitForTimeout(300);
  ok('avisa o estabelecimento sem foto ao finalizar', dialogo.includes('Estabelecimento(s) sem foto: Escola F'));

  console.log('── PDF ──');
  const pdfPlano = await page.evaluate(async () => {
    const p = JSON.parse(JSON.stringify(plans.find(x => x.id === 'PV1')));
    p.fotosUnidade = [{ id: 'a', estabelecimento: 'Escola F' }];
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    const sessao = { cancelada: false, processarFoto: async () => ({ falhou: true }), desenharFotoIndisponivel: () => {} };
    await generatePlanPDF(p, doc, sessao, { falhas: 0 });
    return { pags: doc.getNumberOfPages(), txt: doc.output() };
  });
  ok('PDF do plano: inoperante na tabela, página de fotos do estabelecimento, sem página para o inoperante',
    pdfPlano.txt.includes('Inoperante') && pdfPlano.txt.includes('Fotos do estabelecimento') && pdfPlano.txt.includes('Inoperantes \\(n') && pdfPlano.pags === 5 && !pdfPlano.txt.includes('TAG 103'));
  await page.goto('http://127.0.0.1:8099/relatorio.html');
  await page.waitForFunction(() => typeof renderPreventivaPlanDetail === 'function');
  const pdfRel = await page.evaluate(async p => {
    p.fotosUnidade = [];
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    const sessao = { cancelada: false, processarFoto: async () => ({ falhou: true }), desenharFotoIndisponivel: () => {} };
    await renderPreventivaPlanDetail(doc, p, sessao);
    return { pags: doc.getNumberOfPages(), txt: doc.output(), prog: prevProgress(p) };
  }, PLANO);
  ok('relatório: progresso sem o inoperante (1/2)', pdfRel.prog.done === 1 && pdfRel.prog.total === 2);
  ok('relatório PDF: inoperante listado, "sem foto do estabelecimento", sem página do inoperante',
    pdfRel.txt.includes('Inoperante') && pdfRel.txt.includes('Sem foto do estabelecimento') && pdfRel.pags === 4 && !pdfRel.txt.includes('TAG 103'));

  console.log('── Formulário do contrato ──');
  await page.goto('http://127.0.0.1:8099/contratos.html');
  await page.waitForSelector('#f-foto-preventiva', { state: 'attached' });
  const opcoes = await page.$$eval('#f-foto-preventiva option', os => os.map(o => o.textContent.trim()));
  ok('campo "Fotos da preventiva" com por equipamento e por estabelecimento', opcoes.join('|') === 'Por equipamento|Por estabelecimento');
  ok('sem erros de página', erros.length === 0 || (console.log(erros), false));
  await b.close();
  console.log(falhas ? falhas + ' falha(s)' : 'Todos passaram'); process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
