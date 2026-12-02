'use strict';
// Auditoria de layout da visão por grupo (14 equipamentos, info longo, NC com
// foto) em chromium/firefox/webkit, larguras e aparelhos do alvo: sem
// sobreposição nem rolagem lateral, alvos ≥ 44 px nos controles novos e
// balão ⓘ sem cobrir as respostas do item.
// Uso: node tools/layout-audit/audit-preventiva-grupo.js [--quick]
const pw = require('playwright');
const F = require('./fixture-funcional');
const { abrirPlano } = require('./medir-preventiva-funcional');
const { detectar } = require('./detect');
const QUICK = process.argv.includes('--quick');
let falhas = 0; const ok = (d, c) => { if (!c) { console.log('  ✗', d); falhas++; } };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8yQAAAAASUVORK5CYII=';
const NOVOS = '.grp-visao button, .grp-barra button, .grp-head, .grp-funcionando, .grp-confirmar, .grp-chip, .info-btn, .folha button, .grp-desfazer button';

function plano() {
  const p = F.plano();
  p.checklist.modelo[0].info = 'Ligar o equipamento e verificar se executa sua função básica (aquece, refrigera, gira, bombeia, pesa) sem desligar sozinho; observar por pelo menos um ciclo completo e anotar qualquer comportamento estranho, ruído, cheiro ou aquecimento fora do normal antes de seguir para o próximo item.';
  const eq = p.equipments[0];
  eq.respostas = { 'refrigeracao-N1-1': { r: 'NC', obs: 'Não gela; termostato sem resposta' } };
  p.fotosNC = [{ id: 'ph-1', tag: eq.tag, itemId: 'refrigeracao-N1-1', dataUrl: PNG, capturedAt: 1 }];
  return p;
}
function matriz() {
  if (QUICK) return [390, 1366].map(w => ({ engine: 'chromium', w }));
  const m = [];
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    for (const w of [360, 390, 412, 768, 1024, 1366]) m.push({ engine, w });
    if (engine !== 'firefox') for (const device of ['iPhone SE', 'Pixel 7']) m.push({ engine, device });
  }
  return m;
}
const rotulo = c => `${c.engine} ${c.device || c.w + 'px'}`;

(async () => {
  const browsers = {};
  let casos = 0;
  for (const c of matriz()) {
    browsers[c.engine] = browsers[c.engine] || await pw[c.engine].launch();
    const ctx = c.device ? { ...pw.devices[c.device] } : { viewport: { width: c.w, height: 800 } };
    if (c.engine === 'firefox') delete ctx.isMobile;
    const { page, erros } = await abrirPlano(browsers[c.engine], plano(), { visao: 'grupo', ctx, host: c.engine === 'webkit' ? 'sgm.auditoria.local' : '127.0.0.1' });
    const mobile = (c.device ? pw.devices[c.device].viewport.width : c.w) <= 768;
    const conferir = async (etapa, cardSel) => {
      const occ = await page.evaluate(([fn, o]) => (0, eval)('(' + fn + ')')(o), [detectar.toString(), { cardSel, headerSel: '.app-header', mobile }]);
      const graves = occ.filter(o => o.critico);
      ok(`${rotulo(c)} ${etapa}: ${graves.map(o => o.tipo + ' ' + o.onde + ' ' + o.detalhe).join('; ')}`, !graves.length);
      const pequenos = await page.$$eval(NOVOS, l => l.filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44 ? `${e.className} ${Math.round(r.width)}×${Math.round(r.height)}` : null; }).filter(Boolean));
      ok(`${rotulo(c)} ${etapa}: alvos < 44 px: ${pequenos.join(', ')}`, !pequenos.length);
      casos++;
    };
    await conferir('grupo Geral aberto', '.grp, .grp-barra, .grp-visao');
    await page.click('.grp-head:has-text("Refrigeração")');
    await conferir('grupo com NC', '.grp, .grp-barra');
    // Balão/folha do ⓘ do item longo: nunca sobre as respostas do item.
    await page.click('.grp-head:has-text("Geral")');
    const bt = page.locator('.grp[data-aberto="1"] .info-btn').first();
    await bt.click();
    const caixa = await page.locator('.folha').boundingBox();
    const chips = await page.locator('.grp[data-aberto="1"] .grp-item').first().locator('.grp-chips').boundingBox();
    const vw = page.viewportSize().width;
    ok(`${rotulo(c)} ⓘ: ${mobile ? 'folha inferior' : 'balão'} dentro da tela e sem cobrir as respostas`, !!caixa && caixa.x >= -1 && caixa.x + caixa.width <= vw + 1 &&
      (mobile || caixa.y + caixa.height <= chips.y || caixa.y >= chips.y + chips.height));
    await conferir('balão ⓘ aberto', '.folha');
    await page.keyboard.press('Escape');
    await page.click('.grp-head:has-text("Refrigeração")');
    await page.locator('.grp[data-aberto="1"] .grp-chip').first().click();
    await conferir('folha da TAG com NC e foto', '.folha');
    ok(`${rotulo(c)} sem erro de JavaScript: ${erros[0] || ''}`, !erros.length);
    await page.context().close();
  }
  for (const b of Object.values(browsers)) await b.close();
  console.log(`${casos} telas auditadas em ${matriz().length} combinações de motor/largura/aparelho`);
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
