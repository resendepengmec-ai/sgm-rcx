'use strict';
// Passo 0 / Entrega: controles na tela e toques mínimos para concluir tudo
// conforme a unidade da fixture funcional (14 equipamentos, 22 itens, N1).
// Uso: node tools/layout-audit/medir-preventiva-funcional.js [equipamento|grupo]
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao, CONTRATOS } = require('./fixtures');
const F = require('./fixture-funcional'), C = F.C;
const API = 'https://smm-backend-a8a4.onrender.com';
const VISAO = process.argv[2] || 'equipamento';

async function abrirPlano(b, PLANO, { viewport = { width: 390, height: 844 }, visao = VISAO, offline = () => false, host = '127.0.0.1', ctx = { viewport } } = {}) {
  const page = await (await b.newContext(ctx)).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.stack || e.message));
  await page.addInitScript(([jwt, visao]) => { sessionStorage.setItem('smm_jwt', jwt); if (visao) localStorage.setItem('smm_prev_visao', visao); }, [sessao('admin'), visao]);
  const eqSrv = t => PLANO.equipments.find(e => e.tag === t);
  const resp = (route, status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status < 400 ? { ok: true, data } : { ok: false, error: data }) });
  const enviados = [];
  function aplicar(bd, lote) {
    const eq = eqSrv(bd.tag), itens = C.itensDoEquipamento(PLANO, eq); eq.respostas = { ...(eq.respostas || {}) };
    for (const r of bd.respostas) {
      const it = itens.find(i => i.id === r.itemId), v = C.avaliarResposta(it, r);
      if (v) eq.respostas[r.itemId] = { ...v, ...(lote ? { emLote: true } : {}) }; else delete eq.respostas[r.itemId];
    }
    eq.checks = { 1: C.nivelCompleto(PLANO, eq, 1) };
    return eq;
  }
  await page.route('**/*', async route => {
    const rq = route.request(), u = rq.url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, '');
      if (offline() && rq.method() === 'POST') return route.abort();
      if (p === '/contratos' && rq.method() === 'GET') return resp(route, 200, [...CONTRATOS, F.CONTRATO]);
      if (p === '/preventiva' && rq.method() === 'GET') return resp(route, 200, [{ ...PLANO, checklist: undefined, porItem: true }]);
      if (p === '/preventiva/' + PLANO.id && rq.method() === 'GET') return resp(route, 200, PLANO);
      if (p === `/preventiva/${PLANO.id}/respostas`) {
        const bd = rq.postDataJSON(); enviados.push(bd);
        try { const eq = aplicar(bd); return resp(route, 200, { saved: PLANO.id, tag: bd.tag, respostas: eq.respostas, checks: eq.checks, version: ++PLANO._version }); }
        catch (e) { return resp(route, 400, e.message); }
      }
      if (p === `/preventiva/${PLANO.id}/respostas-lote`) {
        const bd = rq.postDataJSON(); enviados.push(bd);
        const porTag = new Map();
        bd.itens.forEach(i => porTag.set(i.tag, [...(porTag.get(i.tag) || []), i]));
        try {
          const equipamentos = [...porTag].map(([tag, l]) => { const eq = aplicar({ tag, respostas: l }, l[0].lote); return { tag, respostas: eq.respostas, checks: eq.checks }; });
          return resp(route, 200, { saved: PLANO.id, equipamentos, version: ++PLANO._version });
        } catch (e) { return resp(route, 400, e.message); }
      }
      if (p === `/preventiva/${PLANO.id}/foto-nc`) {
        const bd = rq.postDataJSON(), eq = eqSrv(bd.tag);
        const photo = { ...bd.photo, tag: bd.tag, itemId: bd.itemId, sig: { by: 'X', at: Date.now(), hash: 'abc' } };
        PLANO.fotosNC = [...(PLANO.fotosNC || []), photo]; eq.checks = { 1: C.nivelCompleto(PLANO, eq, 1) };
        return resp(route, 200, { saved: PLANO.id, photo, tag: bd.tag, checks: eq.checks, version: ++PLANO._version });
      }
      return responder(route, 'admin');
    }
    if (new URL(u).hostname === host) {
      const full = path.join(RAIZ, decodeURIComponent(new URL(u).pathname));
      if (!fs.existsSync(full)) return route.fulfill({ status: 404, body: '' });
      const t = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(full)] || 'application/octet-stream';
      return route.fulfill({ status: 200, contentType: t, body: fs.readFileSync(full) });
    }
    return route.abort();
  });
  await page.goto(`http://${host}${host === '127.0.0.1' ? ':8099' : ''}/preventiva.html`);
  await page.waitForFunction(id => typeof openPlan === 'function' && plans.some(p => p.id === id), PLANO.id, { timeout: 15000 });
  await page.evaluate(id => openPlan(id), PLANO.id);
  await page.waitForFunction(() => document.querySelectorAll('#exec-list button').length > 3, null, { timeout: 8000 });
  await page.waitForTimeout(300);
  return { page, erros, enviados };
}
const controles = page => page.$$eval('#exec-list button, #exec-list input, #exec-list select, #exec-list textarea', l => l.filter(e => e.offsetParent).length);
const concluidos = page => page.evaluate(() => Number(document.getElementById('exec-done').textContent));

async function medirPorEquipamento(page) {
  let toques = 0, maxControles = await controles(page);
  const n = await page.$$eval('[id^="exec-card-"]', l => l.length);
  for (let k = 0; k < n; k++) {
    const card = page.locator('[id^="exec-card-"]').nth(k);
    if (!await card.locator('.exec-body.open').count()) { await card.locator('.exec-header').click(); toques++; await page.waitForTimeout(80); }
    const tudo = card.locator('button', { hasText: 'Tudo conforme' });
    if (await tudo.count()) { await tudo.first().click(); toques++; await page.waitForTimeout(120); }
    for (;;) {
      const crit = page.locator('[id^="exec-card-"]').nth(k).locator('.pfi', { has: page.locator('.chk-critico') }).locator('button[aria-pressed="false"]', { hasText: /^Conforme$/ });
      if (!await crit.count()) break;
      await crit.first().click(); toques++; await page.waitForTimeout(120);
    }
    maxControles = Math.max(maxControles, await controles(page));
  }
  return { toques, maxControles };
}
async function medirPorGrupo(page) {
  let toques = 0, maxControles = await controles(page);
  for (let guarda = 0; guarda < 60; guarda++) {
    const fechado = page.locator('.grp-head[aria-expanded="false"]');
    const aberto = page.locator('.grp[data-aberto="1"]');
    const func = aberto.locator('button.grp-funcionando');
    if (await func.count()) { await func.click(); toques++; await page.waitForTimeout(150); continue; }
    const conf = aberto.locator('button.grp-confirmar');
    if (await conf.count()) {
      await conf.first().click(); toques++;
      await page.waitForSelector('dialog[open]'); await page.click('dialog[open] .btn-primary'); toques++;
      await page.waitForTimeout(150); continue;
    }
    maxControles = Math.max(maxControles, await controles(page));
    const prox = page.locator('.grp-head[aria-expanded="false"]', { has: page.locator('.grp-pend') });
    if (!await prox.count()) break;
    await prox.first().click(); toques++; await page.waitForTimeout(100);
  }
  return { toques, maxControles };
}
module.exports = { abrirPlano, controles, concluidos, medirPorGrupo };
if (require.main === module) (async () => {
  const b = await pw.chromium.launch();
  const PLANO = F.plano();
  const { page, erros } = await abrirPlano(b, PLANO);
  const r = VISAO === 'grupo' ? await medirPorGrupo(page) : await medirPorEquipamento(page);
  await page.waitForTimeout(400);
  console.log(`Visão ${VISAO}: ${r.toques} toques; até ${r.maxControles} controles visíveis; concluídos ${await concluidos(page)}/14` + (erros.length ? '; ERRO JS: ' + erros[0] : ''));
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
