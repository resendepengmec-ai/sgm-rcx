'use strict';
// Editor do prompt da IA dos laudos (Config do master e Minha Empresa).
// Uso: node tools/layout-audit/smoke-laudo-prompt.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
const OUT = path.join(__dirname, 'out');
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };
const XSS = '</textarea><img src=x onerror="window.__xss=1">';

async function caso(b, nome, { habilitado, viewport, render }) {
  console.log(`── ${nome} ──`);
  const page = await (await b.newContext({ viewport })).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  const salvos = [];
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('gestor'));
  await page.route('**/*', async route => {
    const rq = route.request(), u = rq.url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (p === '/config/laudo-prompt' && rq.method() === 'GET')
        return json({ escopo: 'empresa', habilitado, prompt: 'Laudos de elevadores ' + XSS, padrao: 'Padrão do sistema', max: 4000 });
      if (p === '/config/laudo-prompt') { const body = JSON.parse(rq.postData()); salvos.push(body); return json({ saved: true, prompt: body.prompt.trim() }); }
      if (p === '/config/minha-empresa') return json({ company: 'Elev', franquiaContratos: {}, franquiaFotos: {} });
      if (p === '/chat/empresa') return json(null);
      if (p === '/chat/termos') return json({ termos: [], sinonimos: [], alvos: {} });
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
  await page.goto('http://127.0.0.1:8099/index.html');
  await page.waitForFunction(() => typeof carregarPromptLaudo === 'function');
  await page.evaluate(r => { const d = document.createElement('div'); d.id = 'teste-cfg'; document.querySelector('main, body').prepend(d); window[r](d); }, render);
  await page.waitForSelector('#laudo-prompt-txt');
  const valor = await page.inputValue('#laudo-prompt-txt');
  ok('prompt salvo aparece literal e escapado (sem XSS)', valor.includes('</textarea><img') && !(await page.$('#teste-cfg img')) && !(await page.evaluate(() => window.__xss)));
  ok('campo com rótulo e fonte de 16 px', await page.$eval('#laudo-prompt-txt', t => !!t.labels.length && getComputedStyle(t).fontSize === '16px'));
  const desab = await page.$$eval('#laudo-prompt-txt, #laudo-prompt-salvar, #laudo-prompt-padrao', els => els.map(e => e.disabled));
  if (!habilitado) {
    ok('plano sem Laudos: campo e botões desabilitados', desab.every(Boolean));
    ok('mostra o motivo', (await page.textContent('#teste-cfg')).includes('não inclui o módulo Laudos'));
  } else {
    ok('campo e botões habilitados', desab.every(d => !d));
    ok('botões ≥ 44 px', await page.$$eval('#laudo-prompt-salvar, #laudo-prompt-padrao', bs => bs.every(x => x.getBoundingClientRect().height >= 44)));
    await page.click('#laudo-prompt-padrao');
    ok('"Copiar o padrão" põe o padrão no campo e atualiza o contador', await page.inputValue('#laudo-prompt-txt') === 'Padrão do sistema' &&
      (await page.textContent('#laudo-prompt-cont')).startsWith('17 de 4000'));
    await page.fill('#laudo-prompt-txt', '  Laudos de escadas rolantes  ');
    await page.click('#laudo-prompt-salvar');
    await page.waitForFunction(() => document.getElementById('laudo-prompt-txt').value === 'Laudos de escadas rolantes');
    ok('Salvar → POST com o texto', salvos.length === 1 && salvos[0].prompt === '  Laudos de escadas rolantes  ');
  }
  ok('sem rolagem horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('sem erro de JavaScript', erros.length === 0 || (console.log(erros), false));
  await page.$eval('#teste-cfg', e => e.scrollIntoView());
  await page.screenshot({ path: path.join(OUT, `laudo-prompt-${nome}.png`) });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await pw.chromium.launch();
  try {
    await caso(b, 'minha-empresa-desktop', { habilitado: true, viewport: { width: 1280, height: 900 }, render: 'renderMinhaEmpresaTab' });
    await caso(b, 'sem-laudos-celular', { habilitado: false, viewport: { width: 375, height: 800 }, render: 'renderMinhaEmpresaTab' });
    await caso(b, 'config-master-celular', { habilitado: true, viewport: { width: 375, height: 800 }, render: 'renderConfigTab' });
  } finally { await b.close(); }
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTodos OK');
  process.exit(falhas ? 1 : 0);
})();
