'use strict';
// Aba Indicadores de orçamentos: gestor (sem permissão de preço) recebe só
// contagens do servidor — a tela não pode mostrar "R$" nem NaN; supervisor
// continua com os cards em R$.
// Uso: node tools/layout-audit/smoke-orcamento-indicadores.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

const BASE = { porStatus: { sent: 2, approved: 1 }, taxaConversaoQtd: 0.33,
  diagnostico: { importados: 0, agregados: 0, tagInativa: 0, semVinculo: 0, comDivergenciaTotal: 0 } };
const COM_VALOR = { ...BASE, valorEmAberto: 1500, valorAprovado: 900, valorExecutado: 0, valorRecusado: 0, taxaConversaoValor: 0.4,
  porEstabelecimento: [{ estabelecimento: 'Escola A', valorTotal: 1500 }], porMes: [{ mes: '2026-12', valorTotal: 1500, valorExecutado: 0 }] };

async function abrir(b, role, payload) {
  const page = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao(role));
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u.startsWith(API)) {
      if (new URL(u).pathname === '/api/orcamentos/indicadores')
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: payload }) });
      return responder(route, role);
    }
    if (new URL(u).hostname === '127.0.0.1') {
      const full = path.join(RAIZ, decodeURIComponent(new URL(u).pathname));
      if (!fs.existsSync(full)) return route.fulfill({ status: 404, body: '' });
      const t = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(full)] || 'application/octet-stream';
      return route.fulfill({ status: 200, contentType: t, body: fs.readFileSync(full) });
    }
    return route.abort();
  });
  await page.goto('http://127.0.0.1:8099/orcamento.html');
  await page.waitForSelector('.app-header');
  await page.evaluate(() => switchTab('indicadores'));
  await page.waitForFunction(() => document.querySelectorAll('#ind-contrato option').length > 1);
  await page.evaluate(() => { const s = document.getElementById('ind-contrato'); s.value = s.options[1].value; return renderIndicadores(); });
  await page.waitForSelector('#ind-conteudo .kpi');
  return { page, erros, texto: await page.textContent('#ind-conteudo') };
}

(async () => {
  const b = await pw.chromium.launch();
  {
    const { texto, erros, page } = await abrir(b, 'gestor', BASE);
    ok('gestor: sem "R$" na aba', !texto.includes('R$'));
    ok('gestor: sem NaN/undefined', !/NaN|undefined/.test(texto));
    ok('gestor: card Em aberto com a contagem (enviados + aprovados = 3)', /Em aberto\s*3/.test(texto.replace(/\s+/g, ' ')));
    ok('gestor: sem gráfico de evolução e sem tabela por estabelecimento', !(await page.$('#ind-chart-evolucao')) && !texto.includes('Por estabelecimento'));
    ok('gestor: sem erros de página', !erros.length || (console.log(erros), false));
  }
  {
    const { texto, erros, page } = await abrir(b, 'supervisor', COM_VALOR);
    ok('supervisor: cards em R$', texto.includes('R$ 1.500,00') && texto.includes('R$ 900,00'));
    ok('supervisor: gráfico de evolução e tabela por estabelecimento', !!(await page.$('#ind-chart-evolucao')) && texto.includes('Escola A'));
    ok('supervisor: sem erros de página', !erros.length || (console.log(erros), false));
  }
  await b.close();
  console.log(falhas ? falhas + ' falha(s)' : 'Todos passaram'); process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
