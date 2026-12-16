'use strict';
// Laudo: só as palavras-chave bastam; o assistente sugere o assunto
// (editável) junto com o texto. Uso: node tools/layout-audit/smoke-laudo-assunto.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao, CONTRATOS } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
const OUT = path.join(__dirname, 'out');
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await pw.chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 375, height: 800 } })).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  const pedidos = []; let n = 0;
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('gestor'));
  await page.route('**/*', async route => {
    const rq = route.request(), u = rq.url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      if (p === '/laudo/gerar-texto') {
        const body = JSON.parse(rq.postData()); pedidos.push(body); n++;
        const data = { texto: 'Corpo ' + n, assunto: body.assunto || 'Assunto sugerido ' + n + ' <b>x</b>', fonte: 'ia' };
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      }
      return responder(route, 'gestor');
    }
    if (new URL(u).hostname === '127.0.0.1') {
      const full = path.join(RAIZ, decodeURIComponent(new URL(u).pathname));
      if (!fs.existsSync(full)) return route.fulfill({ status: 404, body: '' });
      const t = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(full)] || 'application/octet-stream';
      return route.fulfill({ status: 200, contentType: t, body: fs.readFileSync(full) });
    }
    return route.abort();
  });
  try {
    await page.goto('http://127.0.0.1:8099/laudo.html');
    await page.waitForSelector('#l-kw');
    const contrato = await page.$eval('#l-contract', s => [...s.options].map(o => o.value).find(Boolean));
    ok('há contrato para escolher no fixture', !!contrato || console.log(CONTRATOS.length));
    ok('assunto não é mais obrigatório nem marcado com *', await page.$eval('#l-assunto', i => !i.required && !i.labels[0].textContent.includes('*')));
    const pos = await page.evaluate(() => ['l-kw', 'l-assunto', 'l-texto'].map(id => document.getElementById(id).getBoundingClientRect().top));
    ok('assunto fica abaixo das palavras-chave e logo acima do texto', pos[0] < pos[1] && pos[1] < pos[2] &&
      await page.$eval('#l-assunto', i => i.closest('.card') === document.getElementById('l-texto').closest('.card')));
    ok('antes de gerar: assunto desabilitado', await page.$eval('#l-assunto', i => i.disabled));
    await page.fill('#l-kw', 'vazamento no dreno');
    await page.click('text=Gerar assunto e texto técnico');
    await page.waitForTimeout(300);
    ok('sem contrato: não gera', pedidos.length === 0);
    await page.selectOption('#l-contract', contrato);
    await page.click('text=Gerar assunto e texto técnico');
    await page.waitForFunction(() => document.getElementById('l-texto').value === 'Corpo 1');
    ok('só palavras-chave: pedido sai sem assunto', pedidos[0].assunto === '' && pedidos[0].palavrasChave === 'vazamento no dreno');
    ok('depois de gerar: assunto liberado para edição', await page.$eval('#l-assunto', i => !i.disabled));
    ok('assunto sugerido preenche o campo (texto literal)', await page.inputValue('#l-assunto') === 'Assunto sugerido 1 <b>x</b>');
    await page.click('text=Gerar assunto e texto técnico');
    await page.waitForFunction(() => document.getElementById('l-texto').value === 'Corpo 2');
    ok('gerar de novo sem editar: sugere outro assunto', pedidos[1].assunto === '' && await page.inputValue('#l-assunto') === 'Assunto sugerido 2 <b>x</b>');
    await page.fill('#l-assunto', 'Assunto meu');
    await page.click('text=Gerar assunto e texto técnico');
    await page.waitForFunction(() => document.getElementById('l-texto').value === 'Corpo 3');
    ok('assunto editado pelo usuário: vai no pedido e fica', pedidos[2].assunto === 'Assunto meu' && await page.inputValue('#l-assunto') === 'Assunto meu');
    await page.evaluate(() => novoLaudo(true));
    ok('novo laudo: assunto limpo e desabilitado de novo', await page.$eval('#l-assunto', i => i.disabled && i.value === ''));
    ok('texto continua editável', await page.$eval('#l-texto', t => !t.readOnly && !t.disabled));
    // shortcut: mede só o cartão "Problema"; o botão "＋ Novo" da página já estoura em 375 px desde antes.
    ok('cartão Problema cabe na tela', await page.$eval('#l-assunto', i => [...i.closest('.card').querySelectorAll('*')].every(e => e.getBoundingClientRect().right <= innerWidth + 1)));
    ok('sem erro de JavaScript', erros.length === 0 || (console.log(erros), false));
    await page.$eval('#l-assunto', e => e.scrollIntoView());
    await page.screenshot({ path: path.join(OUT, 'laudo-assunto-celular.png') });
  } finally { await b.close(); }
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTodos OK');
  process.exit(falhas ? 1 : 0);
})();
