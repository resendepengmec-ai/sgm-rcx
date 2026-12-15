'use strict';
// Patrimônio — link do assistente abre o relatório de movimentações já
// filtrado (?contrato=&de=&ate=&tipos=&estab=). Navegador real: confere
// filtros preenchidos, prévia só com o que bate, abertura normal sem os
// parâmetros, parâmetro malicioso ignorado, sem rolagem horizontal no celular.
// Uso: node tools/layout-audit/smoke-patrimonio-url.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

const T = (m, d) => new Date(2026, m - 1, d, 12).getTime();
const CONTRATOS = [{ id: 'c-100', numero: '100', razao: 'Prefeitura', ativo: true, equipamentos: [
  { tag: '3', tipo: 'Split Hi-Wall', estabelecimento: 'Creche Sol', recinto: 'Sala 1' },
  { tag: '1', tipo: 'Split Hi-Wall', estabelecimento: 'E.M. Caraíbas', recinto: 'Sala 2' }], _signatures: [] },
  { id: 'c-200', numero: '200', razao: 'Outro', ativo: true, equipamentos: [], _signatures: [] }];
const mov = (id, tipo, estab, criadoEm, extra) => ({ id, contrato: '100', tipo, status: 'executada', criadoEm, executadoEm: criadoEm,
  novaTag: tipo === 'instalar' ? '9' + id.slice(-1) : '', tag: tipo === 'instalar' ? '' : '3', estabelecimentoDestino: estab, recintoDestino: 'Sala',
  solicitanteNome: 'Ges', solicitanteEmail: 'ges@exemplo.com.br', tipoEquip: 'Split Hi-Wall', fotos: [], _signatures: [], ...extra });
const MOVS = [mov('m1', 'instalar', 'Creche Sol', T(11, 10)), mov('m2', 'instalar', 'E.M. Caraíbas', T(12, 2)),
  mov('m3', 'desmontar', 'Creche Sol', T(11, 20)), mov('m4', 'baixar', 'Creche Sol', T(10, 5))];

async function abrir(b, url, viewport = { width: 1280, height: 900 }) {
  const ctx = await b.newContext({ viewport });
  const page = await ctx.newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  page.on('dialog', d => { erros.push('dialog:' + d.message()); d.dismiss(); });
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao('gestor'));
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (p === '/movimentacoes') return json(MOVS);
      if (p === '/contratos') return json(CONTRATOS);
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
  await page.goto('http://127.0.0.1:8099/' + url);
  await page.waitForFunction(() => document.getElementById('auth-overlay')?.style.display === 'none', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  return { ctx, page, erros };
}

(async () => {
  const b = await pw.chromium.launch();
  try {
    console.log('── Link do assistente: troca na Creche Sol em nov–dez ──');
    {
      const { ctx, page, erros } = await abrir(b, 'patrimonio.html?contrato=100&de=2026-11-01&ate=2026-12-31&tipos=desmontar%2Cinstalar&estab=creche%20sol');
      ok('relatório aberto (lista escondida)', await page.isVisible('#rel-mov-box') && !(await page.isVisible('#mov-list')));
      ok('período preenchido', await page.inputValue('#rel-de') === '2026-11-01' && await page.inputValue('#rel-ate') === '2026-12-31');
      ok('contrato 100 selecionado', await page.inputValue('#rel-contrato') === '100');
      const tipos = await page.$$eval('.rel-tipo', l => l.filter(c => c.checked).map(c => c.value).join());
      ok('tipos: instalação e desmontagem', tipos === 'instalar,desmontar');
      const estabs = await page.$$eval('#rel-estabelecimento input:checked', l => l.map(c => c.value));
      ok('estabelecimento "Creche Sol" marcado (nome real)', JSON.stringify(estabs) === '["Creche Sol"]');
      const prev = (await page.textContent('#rel-preview')).replace(/\s+/g, ' ');
      ok('prévia com as 2 da Creche Sol (instalação nov + desmontagem nov), sem a da E.M. Caraíbas nem a baixa',
        /2 de 2 movimenta/.test(prev) && /1 instalação · 1 desmontagem/.test(prev) && /TAG 91/.test(prev) && !/TAG 92/.test(prev));
      ok('sem erro de script nem diálogo', !erros.length);
      await ctx.close();
    }
    console.log('── Abertura normal (só ?contrato=, como "Ver equipamentos") ──');
    {
      const { ctx, page, erros } = await abrir(b, 'patrimonio.html?contrato=100&busca=escola');
      ok('lista de movimentações, relatório fechado', !(await page.isVisible('#rel-mov-box')) && !erros.length);
      await ctx.close();
    }
    console.log('── Parâmetros forjados ──');
    {
      const { ctx, page, erros } = await abrir(b, 'patrimonio.html?contrato=999&de=2026-02-31&ate=%3Cscript%3E&tipos=apagar&estab=%3Cimg%20src%3Dx%20onerror%3D%22window.__xss%3D1%22%3E');
      ok('relatório abre com os padrões (estab inválido)', await page.isVisible('#rel-mov-box'));
      ok('contrato fora da lista ignorado; datas inválidas → padrão do mês', await page.inputValue('#rel-contrato') === '' && /^\d{4}-\d{2}-01$/.test(await page.inputValue('#rel-de')));
      ok('tipos inválidos: todos continuam marcados', (await page.$$eval('.rel-tipo:checked', l => l.length)) === 4);
      ok('nada executado a partir da URL', !(await page.evaluate(() => window.__xss)) && !erros.length);
      await ctx.close();
    }
    console.log('── Celular (390 px) ──');
    {
      const { ctx, page, erros } = await abrir(b, 'patrimonio.html?contrato=100&de=2026-11-01&ate=2026-12-31&tipos=instalar', { width: 390, height: 844 });
      const larg = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(`sem rolagem horizontal (${larg} px)`, larg <= 1);
      ok('relatório aberto no celular', await page.isVisible('#rel-mov-box') && !erros.length);
      await page.screenshot({ path: path.join(__dirname, 'out', 'patrimonio-url-390.png'), fullPage: false });
      await ctx.close();
    }
  } finally { await b.close(); }
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
