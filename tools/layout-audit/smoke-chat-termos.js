'use strict';
// Assistente — "Você quis dizer:" e curadoria de termos. Confere: opções
// escapadas, alvos ≥ 44 px, quebra de linha sem rolagem horizontal, toque
// reenvia a MESMA pergunta com { escolha: {campo, id} }, "Nenhum destes",
// "Considerei: …" discreto e escapado; em Minha Empresa, a lista de termos
// (escapada) manda sinônimo/ignorar/remover com os campos certos.
// Uso: node tools/layout-audit/smoke-chat-termos.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
const OUT = path.join(__dirname, 'out');
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

const XSS = '<img src=x onerror="window.__xss=1">';
const LONGO = 'Escola Municipal de Educação Infantil Professora Maria Aparecida dos Santos Bela Vista do Norte';
const OPCOES = { resposta: 'Encontrei mais de um estabelecimento parecido. Você quis dizer:', links: [], ferramentas: ['contar_equipamentos'], aviso: 'ambiguo',
  opcoes: { campo: 'estabelecimento', itens: [{ id: 'EMEI Jardim América', rotulo: 'EMEI Jardim América' }, { id: LONGO, rotulo: LONGO }, { id: 'x', rotulo: 'EMEI ' + XSS }] } };
const FINAL = { resposta: 'São 3 equipamentos.', links: [], ferramentas: ['contar_equipamentos'], interpretado: [{ campo: 'estabelecimento', rotulo: 'EMEI Jardim América' }, { campo: 'familia', rotulo: 'Clima' + XSS }] };
const TERMOS = {
  termos: [{ contrato: '100', campo: 'estabelecimento', termo: 'escola bosque ' + XSS, ocorrencias: 3, ultimoEm: 1 },
    { contrato: '100', campo: 'status', termo: 'meio parado', ocorrencias: 1, ultimoEm: 1 }],
  alvos: { '100|estabelecimento': [{ id: 'Creche Sol', rotulo: 'Creche Sol' }, { id: 'y', rotulo: 'Esc ' + XSS }], '100|status': [{ id: 'inoperante', rotulo: 'inoperante' }] },
  sinonimos: [{ campo: 'estabelecimento', termo: 'predio ' + XSS, alvo: 'Creche Sol', rotulo: 'Creche Sol' }],
};

async function caso(b, nome, viewport) {
  console.log(`── ${nome} ──`);
  const ctx = await b.newContext({ viewport });
  const page = await ctx.newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  const enviados = [], curadoria = [];
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('gestor'));
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (p === '/auth/me') return json({ role: 'gestor', contract: '100', active: true, modulosDoPlano: null, modulosPermitidos: null,
        name: 'Gestor de Teste', email: 'auditoria@exemplo.com.br', chatHabilitado: true });
      if (p === '/chat/contexto') return json({ habilitado: true, contratos: [{ id: '100', numero: '100', contratante: 'Prefeitura' }], sugestoes: [] });
      if (p === '/chat/mensagem') { const body = JSON.parse(route.request().postData()); enviados.push(body); return json(body.escolha ? FINAL : OPCOES); }
      if (p === '/chat/termos') return json(TERMOS);
      if (['/chat/sinonimos', '/chat/sinonimos/remover', '/chat/termos/ignorar'].includes(p)) { curadoria.push({ p, body: JSON.parse(route.request().postData()) }); return json(TERMOS); }
      if (p === '/chat/empresa') return json({ habilitado: true, cotaMensal: 1500, mes: '2026-12', uso: { mensagens: 1, custoEstimadoUSD: 0 }, servidorLigado: true, contratos: ['100'] });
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
  await page.waitForSelector('#sgm-chat-fab', { state: 'visible' });
  await page.click('#sgm-chat-fab');
  await page.waitForSelector('.sgm-chat-form:not([hidden])');

  await page.fill('#sgm-chat-texto', 'equipamentos na emei');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.sgm-chat-opcoes button');
  const botoes = await page.$$eval('.sgm-chat-opcoes button', bs => bs.map(b => b.textContent));
  ok('3 opções + "Nenhum destes"', botoes.length === 4 && botoes[3] === 'Nenhum destes');
  ok('opções escapadas (texto literal, sem <img>, sem XSS)', botoes[2].includes('<img') && !(await page.$('.sgm-chat img')) && !(await page.evaluate(() => window.__xss)));
  const medidas = await page.$$eval('.sgm-chat-opcoes button', bs => bs.map(b => b.getBoundingClientRect().toJSON()));
  ok('opções ≥ 44 px de altura', medidas.every(r => r.height >= 44));
  ok('nome longo quebra linha (sem rolagem horizontal)', await page.$eval('.sgm-chat-msgs', m => m.scrollWidth <= m.clientWidth + 1) && medidas[1].height > 44);
  await page.screenshot({ path: path.join(OUT, `chat-opcoes-${nome}.png`) });

  await page.click('.sgm-chat-opcoes button >> nth=0');
  await page.waitForSelector('.sgm-chat-interp');
  ok('toque reenvia a MESMA pergunta com escolha {campo, id}', enviados.length === 2 && enviados[1].texto === 'equipamentos na emei' &&
    JSON.stringify(enviados[1].escolha) === JSON.stringify({ campo: 'estabelecimento', id: 'EMEI Jardim América' }));
  ok('pergunta ambígua fica fora do histórico', (enviados[1].historico || []).length === 0);
  ok('opções somem depois do toque', !(await page.$('.sgm-chat-opcoes')));
  const interp = await page.textContent('.sgm-chat-interp');
  ok('"Considerei: …" discreto e escapado', interp.startsWith('Considerei: EMEI Jardim América') && interp.includes('<img') && !(await page.$('.sgm-chat img')));

  await page.fill('#sgm-chat-texto', 'equipamentos na emei de novo');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.sgm-chat-opcoes button');
  // Outra pergunta antes de tocar: a opção antiga reenvia a pergunta DELA.
  await page.fill('#sgm-chat-texto', 'outra pergunta');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.sgm-chat-opcoes').length >= 2);
  await page.click('.sgm-chat-opcoes >> nth=0 >> button >> nth=0');
  await page.waitForTimeout(400);
  ok('opção antiga reenvia a pergunta original', enviados[enviados.length - 1]?.texto === 'equipamentos na emei de novo' && !!enviados[enviados.length - 1].escolha);
  await page.click('.sgm-chat-nenhum');
  ok('"Nenhum destes": não reenvia e pede para escrever de outro jeito', enviados.length === 5 &&
    (await page.textContent('.sgm-chat-msgs')).includes('Escreva de outro jeito'));
  ok('foco volta ao campo de pergunta', await page.evaluate(() => document.activeElement?.id === 'sgm-chat-texto'));
  await page.keyboard.press('Escape');

  // Minha Empresa → "Termos não encontrados pelo assistente".
  await page.evaluate(() => { const d = document.createElement('div'); d.id = 'teste-mye'; document.querySelector('main, body').prepend(d); renderMinhaEmpresaTab(d); });
  await page.waitForSelector('[data-termo-add]');
  ok('curadoria: termos e sinônimos escapados', !(await page.$('#teste-mye img')) && !(await page.evaluate(() => window.__xss)) &&
    (await page.textContent('#mye-chat-termos')).includes('escola bosque <img'));
  const pequenos = await page.$$eval('#mye-chat-termos button, #mye-chat-termos select', els => els.filter(e => e.getBoundingClientRect().height < 44).length);
  ok('curadoria: botões e seleção ≥ 44 px', pequenos === 0);
  ok('curadoria: sem rolagem horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.click('[data-termo-add="0"]');
  ok('sem escolher o alvo: não envia', curadoria.length === 0);
  await page.selectOption('[data-termo-alvo="0"]', 'Creche Sol');
  await page.click('[data-termo-add="0"]');
  await page.waitForTimeout(300);
  ok('Adicionar → POST /chat/sinonimos com contrato, campo, termo e alvo', curadoria[0]?.p === '/chat/sinonimos' &&
    JSON.stringify(curadoria[0].body) === JSON.stringify({ contrato: '100', campo: 'estabelecimento', termo: TERMOS.termos[0].termo, alvo: 'Creche Sol' }));
  await page.click('[data-termo-ignorar="1"]');
  await page.waitForTimeout(300);
  ok('Ignorar → POST /chat/termos/ignorar', curadoria[1]?.p === '/chat/termos/ignorar' && curadoria[1].body.termo === 'meio parado' && curadoria[1].body.campo === 'status');
  await page.click('[data-sin-remover="0"]');
  await page.waitForTimeout(300);
  ok('Remover → POST /chat/sinonimos/remover', curadoria[2]?.p === '/chat/sinonimos/remover' && curadoria[2].body.termo === TERMOS.sinonimos[0].termo);
  await page.$eval('#mye-chat-termos', e => e.scrollIntoView());
  await page.screenshot({ path: path.join(OUT, `curadoria-termos-${nome}.png`) });
  ok('sem erros de página', !erros.length || (console.log(erros), false));
  await ctx.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await pw.chromium.launch();
  await caso(b, 'celular', { width: 390, height: 844 });
  await caso(b, 'desktop', { width: 1280, height: 800 });
  await b.close();
  console.log(falhas ? falhas + ' falha(s)' : 'Todos passaram'); process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
