'use strict';
// Contrato recém-cadastrado precisa aparecer na lista de TODAS as telas,
// mesmo quando o usuário (admin) tem no cadastro um vínculo antigo com outro
// contrato: o servidor já devolve só o que ele pode ver.
// Uso: node tools/layout-audit/smoke-contrato-novo-telas.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao, CONTRATOS } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };
const ESTAB = 'CMEI "Sol" D\'Ávila';
const NOVO = { id: 'c-novo', numero: '564_2022', razao: 'Novo', ativo: true, modeloCorretiva: 'franquia', checklistPadrao: 'familia', servicos: [],
  equipamentos: [
    { tag: '1', tipo: 'Geladeira', marca: 'A', estabelecimento: ESTAB, recinto: 'Cozinha', status: 'operante' },
    { tag: '2', tipo: 'Fogão', marca: 'B', estabelecimento: 'Escola B', recinto: 'Cozinha', status: 'operante' }] };
const TELAS = [['preventiva.html', '#f-client'], ['preventiva.html', '#f-contract'], ['chamados.html', '#f-client'], ['registro.html', '#f-client'],
  ['registro.html', '#os-filter-contract'], ['orcamento.html', '#f-client'], ['laudo.html', '#l-contract'], ['relatorio.html', '#f-contrato'],
  ['dashboard.html', '#f-contract'], ['qai.html', '#f-contrato']];

(async () => {
  const b = await pw.chromium.launch();
  const erros = [], enviados = [];
  let contratosFalham = false, saveStatus = 200;
  async function abrir(tela, antes) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => erros.push(tela + ': ' + (e.stack || e.message)));
    await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('admin'));
    if (antes) await page.addInitScript(antes);
    await page.route('**/*', async route => {
      const rq = route.request(), u = rq.url();
      if (u.startsWith(API)) {
        const p = new URL(u).pathname.replace(/^\/api/, '');
        const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status < 400 ? { ok: true, data } : { ok: false, error: data }) });
        if (p === '/auth/me') return json({ id: 'u-admin', email: 'a@x', name: 'Adm', role: 'admin', active: 1, contract: 'ANTIGO-1' });
        if (p === '/contratos' && rq.method() === 'GET') {
          if (contratosFalham) return json('instável', 503);
          await new Promise(r => setTimeout(r, 250));   // /auth/me chega antes
          return json([...CONTRATOS, NOVO]);
        }
        if (p === '/contratos' && rq.method() === 'POST') { enviados.push(rq.postDataJSON().contrato); return saveStatus === 200 ? json({ saved: 'x', _signatures: [] }) : json('Contrato recusado', saveStatus); }
        if (p === '/technicians') return json([{ email: 'tec@x', name: 'Téc', role: 'tecnico', contratos: ['ANTIGO-1'] }]);
        if (p === '/ordens-servico') return json([{ id: 'os-n', numero: 'OS-NOVA', status: 'aberta', contrato: '564_2022', tag: '1', criadoEm: Date.now() }]);
        if (p === '/preventiva' && rq.method() === 'POST') { const rec = rq.postDataJSON().record; enviados.push(rec); return json({ saved: rec.id, record: { ...rec, _version: 1 } }); }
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
    await page.goto('http://127.0.0.1:8099/' + tela);
    return page;
  }
  const opcoes = (page, sel) => page.$$eval(sel + ' option', os => os.map(o => o.value)).catch(() => []);

  console.log('── Contrato novo em todas as telas (admin com vínculo antigo) ──');
  for (const [tela, sel] of TELAS) {
    const page = await abrir(tela);
    await page.waitForFunction(s => [...document.querySelectorAll(s + ' option')].some(o => o.value === '564_2022'), sel, { timeout: 5000 }).catch(() => {});
    ok(`${tela} ${sel} lista o contrato novo`, (await opcoes(page, sel)).includes('564_2022'));
    if (sel === '#os-filter-contract') {
      await page.waitForTimeout(600);
      await page.evaluate(() => renderOSList());
      ok('registro.html mostra a O.S. do contrato novo', (await page.textContent('#os-list')).includes('OS-NOVA'));
    }
    await page.context().close();
  }

  console.log('── Criar plano do contrato novo ──');
  let page = await abrir('preventiva.html');
  await page.waitForFunction(() => typeof startNew === 'function' && _contratosFrescos.length > 0, null, { timeout: 8000 });
  await page.evaluate(() => startNew());
  await page.waitForTimeout(700);
  await page.selectOption('#f-client', '564_2022', { timeout: 2000 }).catch(() => {});
  ok('painel mostra os 2 estabelecimentos', (await page.$$('#batch-panel [onclick*="setBatchLevel"]')).length === 8);
  await page.locator('#batch-panel > div', { hasText: 'Sol' }).locator('button', { hasText: 'N1' }).first().click({ timeout: 2000 }).catch(() => {});
  ok('nível do estabelecimento com aspas no nome é marcado ao clicar', await page.evaluate(n => batchAssignments[n] === 1, ESTAB));
  await page.selectOption('#f-tech', 'tec@x', { timeout: 2000 }).catch(() => {});
  enviados.length = 0;
  const salvando = page.evaluate(() => saveBatchPlans(document.getElementById('save-batch-btn')));
  const dlg = await page.waitForSelector('dialog[open]', { timeout: 3000 }).catch(() => null);
  ok('avisa que o técnico não tem acesso ao contrato', !!dlg && (await dlg.textContent()).includes('564_2022'));
  if (dlg) await page.click('dialog[open] .btn-primary');
  await salvando;
  ok('plano do contrato novo enviado', enviados.some(r => r.client === '564_2022' && r.equipments?.length === 1));
  await page.context().close();

  console.log('── Espaço do navegador cheio ──');
  page = await abrir('preventiva.html', () => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (k === 'smm_contracts') throw new DOMException('cheio', 'QuotaExceededError'); return real.call(this, k, v); };
  });
  await page.waitForFunction(() => typeof _contratosFrescos !== 'undefined' && _contratosFrescos.length > 0, null, { timeout: 8000 });
  ok('equipamentos do contrato disponíveis mesmo sem espaço no cache', await page.evaluate(() => (getEffDB()['564_2022'] || []).length) === 2);
  await page.context().close();

  console.log('── Servidor fora do ar ──');
  contratosFalham = true;
  for (const tela of ['preventiva.html', 'chamados.html', 'registro.html', 'orcamento.html']) {
    page = await abrir(tela, () => localStorage.setItem('smm_contracts', JSON.stringify([{ id: 'k', numero: 'CACHE-9', equipamentos: [] }])));
    await page.waitForFunction(() => [...document.querySelectorAll('#f-client option')].some(o => o.value === 'CACHE-9'), null, { timeout: 4000 }).catch(() => {});
    ok(`${tela}: usa a última lista guardada`, (await opcoes(page, '#f-client')).includes('CACHE-9'));
    ok(`${tela}: avisa a falha`, /contratos/i.test(await page.textContent('#toast')));
    await page.context().close();
  }
  contratosFalham = false;

  console.log('── Salvar contrato recusado ──');
  page = await abrir('contratos.html');
  await page.waitForTimeout(1200);
  await page.evaluate(() => { editId = null; pendingEquip = []; pendingDocs = []; document.getElementById('f-numero').value = 'FANT-1'; document.getElementById('f-razao').value = 'Fantasma'; });
  saveStatus = 409; enviados.length = 0;
  await page.evaluate(() => saveContract(null));
  await page.waitForTimeout(300);
  ok('contrato recusado não entra na lista nem no cache', !(await page.evaluate(() => contracts.some(c => c.numero === 'FANT-1') || (localStorage.getItem('smm_contracts') || '').includes('FANT-1'))));
  saveStatus = 200;
  await page.evaluate(() => saveContract(null));
  await page.waitForTimeout(300);
  ok('corrigir e salvar de novo: um único contrato na lista', await page.evaluate(() => contracts.filter(c => c.numero === 'FANT-1').length) === 1);
  await page.evaluate(() => { editId = contracts.find(c => c.numero === 'FANT-1').id; document.getElementById('f-razao').value = 'Edição recusada'; });
  saveStatus = 400; await page.evaluate(() => saveContract(null)); await page.waitForTimeout(300);
  ok('edição recusada não muda a lista', await page.evaluate(() => contracts.find(c => c.numero === 'FANT-1')?.razao) === 'Fantasma');
  saveStatus = 200; enviados.length = 0;
  await page.evaluate(() => { document.getElementById('f-razao').value = 'Edição corrigida'; });
  await page.evaluate(() => saveContract(null)); await page.waitForTimeout(300);
  ok('edição corrigida após recusa chega ao servidor', enviados.length === 1 && enviados[0].razao === 'Edição corrigida');
  await page.context().close();

  console.log('── Salvar contrato sem resposta do servidor ──');
  page = await abrir('contratos.html');
  await page.waitForTimeout(1200);
  await page.evaluate(() => { editId = null; pendingEquip = []; pendingDocs = []; document.getElementById('f-numero').value = 'REDE-1'; document.getElementById('f-razao').value = 'Rede'; });
  saveStatus = 503; enviados.length = 0;
  await page.evaluate(() => saveContract(null)); await page.waitForTimeout(300);
  saveStatus = 200;
  await page.evaluate(() => saveContract(null)); await page.waitForTimeout(500);
  ok('tentar de novo usa o mesmo contrato (não cria outro)', new Set(enviados.map(c => c.id)).size === 1);
  await page.context().close();

  ok('sem erro de JavaScript' + (erros.length ? ' — ' + erros[0] : ''), !erros.length);
  await b.close();
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
