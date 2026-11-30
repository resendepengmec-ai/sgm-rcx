'use strict';
// Checklist por família: cobertura e planilha no contrato; execução item a
// item (tudo conforme, valor fora do limite, NC com foto, O.S.), recarga
// sem conexão e PDFs.
// Uso: node tools/layout-audit/smoke-checklist-familia.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao, CONTRATOS } = require('./fixtures');
const C = require(path.join(RAIZ, '..', 'smm-backend-main', 'src', 'checklists.js'));
const API = 'https://smm-backend-a8a4.onrender.com';
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };
const E = 'Escola F';
const EQ = [
  { tag: '1', tipo: 'Geladeira', marca: 'A', estabelecimento: E, recinto: 'Cozinha', status: 'operante' },
  { tag: '2', tipo: 'Forno', marca: 'B', estabelecimento: E, recinto: 'Cozinha', status: 'operante' },
  { tag: '3', tipo: 'Fogão a gás', marca: 'C', estabelecimento: E, recinto: 'Cozinha', status: 'operante' },
  { tag: '4', tipo: '<img src=x onerror=window.__xss=1>', marca: 'D', estabelecimento: E, recinto: 'Copa', status: 'operante' },
];
const FR = { id: 'cf', numero: '7777', razao: 'Linha branca', ativo: true, modeloCorretiva: 'franquia', checklistPadrao: 'familia', fotoPreventiva: 'estabelecimento', equipamentos: EQ, servicos: [] };
const PLANO = { id: 'PV1', client: '7777', period: '2026-10', level: 1, tech: 'tec@x', techEmail: 'tec@x', fotoPreventiva: 'estabelecimento', _version: 3, updatedAt: 1000,
  checklist: C.copiaParaPlano(null),
  equipments: EQ.map(e => ({ tag: e.tag, tipo: e.tipo, marca: e.marca, estabelecimento: E, recinto: e.recinto, checks: {}, photos: [], checklistFamilia: C.familiaChecklist(e) })) };
const RESUMO = { ...PLANO, checklist: undefined, porItem: true, equipments: PLANO.equipments.map(({ checklistFamilia, photos, ...e }) => e) };

(async () => {
  const b = await pw.chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.stack || e.message));
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('admin'));
  const enviados = []; let salvo = null, offline = false;
  const eqSrv = t => PLANO.equipments.find(e => e.tag === t);
  await page.route('**/*', async route => {
    const rq = route.request(), u = rq.url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (offline) return route.abort();
      if (p === '/contratos' && rq.method() === 'GET') return json([...CONTRATOS, FR]);
      if (p === '/contratos' && rq.method() === 'POST') { salvo = rq.postDataJSON().contrato; return json({ saved: salvo.id }); }
      if (p === '/contratos/id/cf') return json(FR);
      if (p === '/checklists/padrao') return json({ itens: C.MODELO_PADRAO, nomes: C.NOMES });
      if (p === '/preventiva' && rq.method() === 'GET') return json([RESUMO]);
      if (p === '/preventiva/PV1' && rq.method() === 'GET') return json(PLANO);
      if (p === '/preventiva/PV1/respostas') {
        const bd = rq.postDataJSON(); enviados.push(bd);
        const eq = eqSrv(bd.tag), itens = C.itensDoEquipamento(PLANO, eq); eq.respostas = { ...(eq.respostas || {}) };
        let ordem;
        for (const r of bd.respostas) {
          const it = itens.find(i => i.id === r.itemId);
          try { eq.respostas[r.itemId] = C.avaliarResposta(it, r); } catch (e) { return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, error: e.message }) }); }
          if (it.critico && eq.respostas[r.itemId].r === 'NC') { eq.respostas[r.itemId].osId = 'os1'; ordem = { id: 'os1', numero: 'OS-PREV-1' }; }
        }
        eq.checks = { 1: C.nivelCompleto(PLANO, eq, 1) };
        return json({ saved: 'PV1', tag: bd.tag, respostas: eq.respostas, checks: eq.checks, ordem, version: ++PLANO._version });
      }
      if (p === '/preventiva/PV1/foto-nc') {
        const bd = rq.postDataJSON(), eq = eqSrv(bd.tag);
        const photo = { ...bd.photo, tag: bd.tag, itemId: bd.itemId, sig: { by: 'X', at: Date.now(), hash: 'abc' } };
        PLANO.fotosNC = [...(PLANO.fotosNC || []), photo]; eq.checks = { 1: C.nivelCompleto(PLANO, eq, 1) };
        return json({ saved: 'PV1', photo, tag: bd.tag, checks: eq.checks, version: ++PLANO._version });
      }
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

  console.log('── Contrato: cobertura e planilha ──');
  await page.goto('http://127.0.0.1:8099/contratos.html');
  await page.waitForFunction(() => typeof openEdit === 'function' && contracts.some(c => c.id === 'cf'), null, { timeout: 15000 });
  await page.evaluate(() => openEdit('cf'));
  await page.waitForFunction(() => /103 itens/.test(document.getElementById('checklist-familia-box').textContent));
  const box = () => page.textContent('#checklist-familia-box');
  ok('biblioteca padrão e aviso de só Geral (forno e tipo sem família)', /2 equipamento\(s\) recebem só a lista Geral/.test(await box()));
  ok('tipo com HTML escapado', !(await page.evaluate(() => window.__xss)) && (await page.innerHTML('#checklist-familia-box')).includes('&lt;img'));
  await page.screenshot({ path: path.join(__dirname, 'out', 'checklist-contrato.png'), fullPage: true });
  ok('sem rolagem horizontal no celular', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.selectOption('select[data-chave="FORNO|"]', 'coccao_gas');
  ok('definir a lista do tipo tira o alerta', /1 equipamento\(s\) recebem só/.test(await box()));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Baixar planilha')]);
  const arq = path.join(__dirname, 'out', 'checklist.xlsx'); await dl.saveAs(arq);
  await page.setInputFiles('#checklist-file', arq);
  await page.waitForFunction(() => Array.isArray(pendingChecklist));
  const iguais = await page.evaluate(padrao => {
    const limpa = l => JSON.stringify(l.map(({ id, ...i }) => Object.entries(i).sort((a, b) => a[0] < b[0] ? -1 : 1)));
    return limpa(pendingChecklist) === limpa(padrao);
  }, C.MODELO_PADRAO);
  ok('baixar e importar de volta dá os mesmos 103 itens', iguais);
  ok('resumo da importação', /103 itens, 11 críticos/.test(await box()));
  const csv = 'Família,Nível,Item de verificação,Resposta\nGeral,N1,Item A,Conforme / Não conforme / N.A.\nXYZ,N1,Item B,Valor\nGeral,N9,Item C,\n';
  await page.evaluate(() => usarBibliotecaPadrao());
  await page.setInputFiles('#checklist-file', { name: 'ruim.csv', mimeType: 'text/csv', buffer: Buffer.from('﻿' + csv) });
  await page.waitForFunction(() => /Nada foi importado/.test(document.getElementById('checklist-familia-box').textContent));
  ok('planilha com erro não aplica nada e aponta as linhas', /linha 3.*XYZ/.test(await box()) && /linha 4.*nível/.test(await box()) && (await page.evaluate(() => pendingChecklist === undefined)));
  const abas = await page.evaluate(() => lerPlanilhaChecklist([
    { nome: 'Geral (todas as famílias)', linhas: [['CHECKLISTS'], ['Nível', '#', 'Item de verificação', 'Resposta', 'Foto se NC', 'Crítico'], ['N1', 1, 'TAG', 'Conforme / Não conforme / N.A.', 'Sim', 'Não']] },
    { nome: 'Cocção a gás', linhas: [['Nível', '#', 'Item de verificação', 'Resposta', 'Foto se NC', 'Crítico'], ['N1', 1, 'Temp', 'Valor (°C)', 'Não', 'Sim']] }]));
  ok('aceita uma aba por família, no formato da planilha original', !abas.erros.length && abas.itens[1].familia === 'coccao_gas' && abas.itens[1].tipo === 'valor' && abas.itens[1].unidade === '°C' && abas.itens[1].critico && !abas.itens[1].fotoNC);
  await page.setInputFiles('#checklist-file', arq);
  await page.waitForFunction(() => Array.isArray(pendingChecklist));
  await page.evaluate(() => saveContract(document.createElement('button'))).catch(async () => {});
  await page.waitForTimeout(600);
  ok('salvar envia a lista e a correção da família', salvo && salvo.checklistItens?.length === 103 && salvo.equipamentos.find(e => e.tag === '2').familiaChecklist === 'coccao_gas');

  console.log('── Execução ──');
  await page.goto('http://127.0.0.1:8099/preventiva.html');
  await page.waitForFunction(() => plans.some(p => p.id === 'PV1'), null, { timeout: 15000 });
  await page.evaluate(() => { openPlan('PV1'); });
  await page.waitForFunction(() => porFamilia(plans.find(p => p.id === 'PV1')) && document.querySelector('#exec-body-0 .pfi'));
  const corpo = i => page.textContent(`#exec-body-${i}`);
  ok('geladeira: 13 itens N1, sem botão de nível', (await page.$$('#exec-body-0 .pfi')).length === 13 && !/Marcar nível/.test(await corpo(0)));
  ok('itens só entram na página com o cartão aberto', (await page.$$('.pfi')).length === 13);
  await page.evaluate(() => document.querySelectorAll('.pfi')[2].scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: path.join(__dirname, 'out', 'checklist-exec.png'), fullPage: false });
  await page.click('#exec-body-0 >> text=Tudo conforme');
  await page.waitForFunction(() => Object.keys(plans.find(p => p.id === 'PV1').equipments[0].respostas || {}).length === 10);
  for (let n = 0; !enviados.length && n < 100; n++) await page.waitForTimeout(50);
  ok('"Tudo conforme" deixa críticos e valor de fora (10 de 13)', enviados[0].respostas.length === 10 && !enviados[0].respostas.some(r => ['geral-N1-3', 'geral-N1-4', 'refrigeracao-N1-1'].includes(r.itemId)));
  for (const id of ['geral-N1-3', 'geral-N1-4']) await page.evaluate(i => responderItem(0, i, 'C'), id);
  await page.fill('#chk-val-0-refrigeracao-N1-1', '9,5'); await page.press('#chk-val-0-refrigeracao-N1-1', 'Tab');
  await page.waitForSelector('#exec-body-0 textarea');
  ok('valor fora do limite pede a descrição antes de enviar', !enviados.some(e => e.respostas.some(r => r.itemId === 'refrigeracao-N1-1')));
  await page.click('text=Salvar não conformidade');
  ok('sem descrição não salva', !enviados.some(e => e.respostas.some(r => r.r === 'NC')));
  await page.fill('#exec-body-0 textarea', 'não gela'); await page.click('text=Salvar não conformidade');
  await page.waitForFunction(() => /NC sem foto/.test(document.getElementById('exec-body-0').textContent));
  ok('NC sem foto não conclui', await page.evaluate(() => !plans.find(p => p.id === 'PV1').equipments[0].checks[1]));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8yQAAAAASUVORK5CYII=', 'base64');
  await page.setInputFiles('#nc-foto-0-refrigeracao-N1-1', { name: 'f.png', mimeType: 'image/png', buffer: png });
  await page.waitForFunction(() => plans.find(p => p.id === 'PV1').equipments[0].checks[1] === true && plans.find(p => p.id === 'PV1').fotosNC?.[0]?.sig, null, { timeout: 15000 });
  ok('foto da NC conclui o equipamento', (await page.textContent('#exec-done')) === '1');
  await page.evaluate(() => toggleExecBody(2));
  await page.waitForSelector('#exec-body-2 .pfi');
  await page.evaluate(() => responderItem(2, 'coccao_gas-N1-1', 'NC'));
  await page.fill('#exec-body-2 textarea', 'mangueira vencida');
  ok('avisa que o item crítico abre O.S.', /O\.S\. corretiva será aberta/.test(await corpo(2)));
  await page.click('#exec-body-2 >> text=Salvar não conformidade');
  await page.waitForFunction(() => /O\.S\. aberta/.test(document.getElementById('exec-body-2').textContent));
  ok('item mostra a O.S. aberta', true);

  console.log('── Sem conexão ──');
  offline = true;
  await page.evaluate(() => responderItem(2, 'coccao_gas-N1-4', 'C'));
  await page.waitForTimeout(800);
  ok('resposta fica guardada e na tela', await page.evaluate(() => plans.find(p => p.id === 'PV1').equipments[2].respostas['coccao_gas-N1-4']?.r === 'C'));
  await page.evaluate(() => { const p = plans.find(x => x.id === 'PV1'); plans = mergePlans(plans, [{ ...p, porItem: true, checklist: undefined, equipments: p.equipments.map(({ respostas, checklistFamilia, ...e }) => e) }]); });
  ok('atualizar a lista não apaga o checklist baixado', await page.evaluate(() => { const p = plans.find(x => x.id === 'PV1'); return porFamilia(p) && p.equipments[2].respostas['coccao_gas-N1-1'].r === 'NC' && p.equipments[2].checklistFamilia === 'coccao_gas'; }));
  ok('pendência reaparece ao reaplicar a fila sobre o plano do servidor', await page.evaluate(async srv => { const p = JSON.parse(JSON.stringify(srv)); await reaplicarPendentes(p); return p.equipments[2].respostas['coccao_gas-N1-4']?.r === 'C'; }, PLANO));
  offline = false;

  console.log('── PDF ──');
  const pdf = fn => page.evaluate(async ([fn, p]) => {
    const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    const sessao = { cancelada: false, processarFoto: async () => ({ falhou: true }), desenharFotoIndisponivel: () => {} };
    if (fn === 'plano') await generatePlanPDF(p, doc, sessao, { falhas: 0 }); else await renderPreventivaPlanDetail(doc, p, sessao);
    return doc.output();
  }, [fn, PLANO]);
  const contem = t => t.includes('9,5 ') && /MANGUEIRA|Mangueira/.test(t) && t.includes('mangueira vencida') && t.includes('sem resposta') && t.includes('NC: Temperatura');
  ok('PDF do plano: respostas, NC e foto da NC', contem(await pdf('plano')));
  await page.goto('http://127.0.0.1:8099/relatorio.html');
  await page.waitForFunction(() => typeof renderPreventivaPlanDetail === 'function');
  ok('PDF do relatório: respostas, NC e foto da NC', contem(await pdf('relatorio')));
  ok('sem erros de página', erros.length === 0 || (console.log(erros), false));
  await b.close();
  console.log(falhas ? falhas + ' falha(s)' : 'Todos passaram'); process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
