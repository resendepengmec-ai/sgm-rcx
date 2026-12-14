'use strict';
// Assistente na index.html: botão (fechado) e painel (aberto), com 1 e com
// 3 contratos, no celular e no desktop. Confere sobreposição com cards,
// a11y-bar, toast e menu do avatar; alvos ≥ 44 px; input ≥ 16 px; resposta
// escapada; só links de páginas conhecidas; ESC devolve o foco ao botão.
// Uso: node tools/layout-audit/smoke-chat.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
const OUT = path.join(__dirname, 'out');
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

const C = n => ({ id: String(n), numero: String(n), contratante: 'Prefeitura Municipal de Exemplo com Nome Bem Comprido ' + n });
const RESPOSTA = {
  resposta: 'Há 3 chamados abertos. <img src=x onerror="window.__xss=1">',
  links: [{ rotulo: 'Chamados', href: 'chamados.html?contrato=100' }, { rotulo: 'Mau', href: 'javascript:alert(1)' }, { rotulo: 'Fora', href: 'https://exemplo.com/x' }],
  ferramentas: ['chamados_situacao'],
};
const sobrepoe = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function abrir(b, { contratos, viewport }) {
  const ctx = await b.newContext({ viewport });
  const page = await ctx.newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  const enviados = [];
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('gestor'));
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (p === '/auth/me') return json({ role: 'gestor', contract: contratos.map(c => c.id).join(','), active: true, modulosDoPlano: null, modulosPermitidos: null,
        name: 'Gestor de Teste', email: 'auditoria@exemplo.com.br', chatHabilitado: true });
      if (p === '/chat/contexto') return json({ habilitado: true, contratos, sugestoes: ['Quantos chamados estão em aberto?', 'O que já foi feito este mês?', 'Como está a preventiva deste mês?'] });
      if (p === '/chat/mensagem') { enviados.push(JSON.parse(route.request().postData())); return json(RESPOSTA); }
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
  return { page, ctx, erros, enviados };
}

async function caso(b, nome, contratos, viewport) {
  console.log(`── ${nome} ──`);
  const { page, ctx, erros, enviados } = await abrir(b, { contratos, viewport });
  const fab = await page.$eval('#sgm-chat-fab', e => e.getBoundingClientRect().toJSON());
  ok('botão 56×56 no canto inferior esquerdo', Math.round(fab.width) === 56 && Math.round(fab.height) === 56 && fab.x <= 16 && fab.y + fab.height >= viewport.height - 16);
  ok('botão com aria-label', (await page.getAttribute('#sgm-chat-fab', 'aria-label')) === 'Abrir assistente');
  const a11y = await page.$eval('#a11y-bar', e => e.getBoundingClientRect().toJSON());
  ok('não sobrepõe a barra de acessibilidade', !sobrepoe(fab, a11y));
  // Rolado até o fim, o último card não fica embaixo do botão.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const cards = await page.$$eval('.module-card, .activity-card, .section-title', els => els.map(e => e.getBoundingClientRect().toJSON()));
  ok('não cobre cards no fim da página', !cards.some(c => sobrepoe(fab, c)));
  await page.evaluate(() => showToast('Mensagem de teste para o toast com um texto longo o bastante'));
  await page.waitForTimeout(400);
  const toast = await page.$eval('#toast', e => e.getBoundingClientRect().toJSON());
  ok('toast acima do botão', !sobrepoe(fab, toast));
  // Menu do avatar aberto continua acessível (não fica atrás do botão).
  const menuBtn = await page.$('[onclick*="toggleUserMenu"]');
  if (menuBtn) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await menuBtn.click();
    const menu = await page.$eval('.user-menu', e => e.getBoundingClientRect().toJSON()).catch(() => null);
    ok('menu do avatar não sobrepõe o botão', !sobrepoe(fab, menu));
    await page.evaluate(() => toggleUserMenu());
  }
  await page.screenshot({ path: path.join(OUT, `index-chat-fechado-${nome}.png`) });

  await page.click('#sgm-chat-fab');
  await page.waitForSelector('.sgm-chat');
  ok('botão some com o painel aberto', !(await page.isVisible('#sgm-chat-fab')));
  const pn = await page.$eval('.sgm-chat', e => e.getBoundingClientRect().toJSON());
  if (viewport.width <= 768) ok('celular: bottom sheet ~85% da altura', Math.abs(pn.height - viewport.height * 0.85) < 4 && Math.round(pn.width) === viewport.width);
  else ok('desktop: 380×560 no canto inferior esquerdo', Math.round(pn.width) === 380 && Math.round(pn.height) === 560 && pn.x <= 16);
  if (contratos.length > 1) {
    await page.waitForSelector('.sgm-chat-opcoes button');
    ok('3 contratos: botões de escolha', (await page.$$('.sgm-chat-opcoes button')).length === 3);
    await page.click('.sgm-chat-opcoes button >> nth=1');
  }
  await page.waitForSelector('.sgm-chat-form:not([hidden])');
  const chip = await page.textContent('.sgm-chat-chip span');
  ok('chip com o contrato escolhido', chip.includes(contratos[contratos.length > 1 ? 1 : 0].numero));
  ok('"Trocar" só com mais de 1 contrato', (await page.isVisible('[data-trocar]')) === contratos.length > 1);
  ok('input ≥ 16 px', parseFloat(await page.$eval('#sgm-chat-texto', e => getComputedStyle(e).fontSize)) >= 16);
  ok('chips de sugestão', (await page.$$('.sgm-chat-sugs button')).length === 3);
  await page.evaluate(() => showToast('Toast com o painel aberto'));
  await page.waitForTimeout(400);
  const t2 = await page.$eval('#toast', e => e.getBoundingClientRect().toJSON());
  const campo = await page.$eval('.sgm-chat-form', e => e.getBoundingClientRect().toJSON());
  const rod = await page.$eval('.sgm-chat-rodape', e => e.getBoundingClientRect().toJSON());
  ok('toast não cobre o campo de pergunta', !sobrepoe(t2, campo));
  ok('a11y-bar não cobre o campo nem o rodapé', !(await page.isVisible('#a11y-bar'))
    || ![campo, rod].some(r => sobrepoe(r, a11y)));
  await page.screenshot({ path: path.join(OUT, `index-chat-aberto-${nome}.png`) });

  await page.fill('#sgm-chat-texto', 'Quantos chamados?');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.sgm-chat-msg.ia a');
  ok('mensagem enviada com o contrato escolhido', enviados[0]?.contratoId === contratos[contratos.length > 1 ? 1 : 0].id && enviados[0]?.texto === 'Quantos chamados?');
  ok('resposta escapada (sem <img> e sem XSS)', !(await page.$('.sgm-chat-msg img')) && !(await page.evaluate(() => window.__xss)));
  const hrefs = await page.$$eval('.sgm-chat-msg a', as => as.map(a => a.getAttribute('href')));
  ok('só o link de página conhecida', JSON.stringify(hrefs) === '["chamados.html?contrato=100"]');
  const pequenos = await page.$$eval('.sgm-chat button, .sgm-chat a, .sgm-chat textarea', els => els.filter(e => e.offsetParent)
    .map(e => e.getBoundingClientRect()).filter(r => r.width < 44 || r.height < 44).length);
  ok('alvos ≥ 44 px', pequenos === 0);
  await page.fill('#sgm-chat-texto', 'segunda');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.sgm-chat-msg.ia a').length >= 2);
  ok('histórico enviado só como texto (user/assistant)', enviados[1]?.historico?.length === 2 && enviados[1].historico.every(h => ['user', 'assistant'].includes(h.papel)));
  await page.keyboard.press('Escape');
  ok('ESC fecha', !(await page.$('.sgm-chat')));
  ok('foco volta ao botão', await page.evaluate(() => document.activeElement?.id === 'sgm-chat-fab'));
  ok('sem erros de página', !erros.length || (console.log(erros), false));
  await ctx.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await pw.chromium.launch();
  const cel = { width: 390, height: 844 }, desk = { width: 1280, height: 800 };
  await caso(b, '1-contrato-celular', [C(100)], cel);
  await caso(b, '3-contratos-celular', [C(100), C(101), C(102)], cel);
  await caso(b, '1-contrato-desktop', [C(100)], desk);
  await caso(b, '3-contratos-desktop', [C(100), C(101), C(102)], desk);
  await b.close();
  console.log(falhas ? falhas + ' falha(s)' : 'Todos passaram'); process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
