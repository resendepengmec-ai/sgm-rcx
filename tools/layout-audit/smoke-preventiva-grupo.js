'use strict';
// Visão por grupo da preventiva (plano só de funcionamento): grupo inteiro de
// uma vez, desfazer, crítico com confirmação, NC com descrição e foto pela
// folha da TAG, troca de visão sem perda, fila sem conexão, balão ⓘ e
// layout (alvos ≥ 44 px, sem rolagem lateral, sem sobreposição).
// Uso: node tools/layout-audit/smoke-preventiva-grupo.js
const pw = require('playwright');
const F = require('./fixture-funcional'), C = F.C;
const { abrirPlano, concluidos } = require('./medir-preventiva-funcional');
let falhas = 0; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8yQAAAAASUVORK5CYII=', 'base64');
const lotes = env => env.filter(b => Array.isArray(b.itens));
const sem = env => env.filter(b => Array.isArray(b.respostas));

(async () => {
  const b = await pw.chromium.launch();
  const erros = [];

  console.log('── Grupo inteiro de uma vez e desfazer ──');
  let PLANO = F.plano();
  let { page, erros: e1, enviados } = await abrirPlano(b, PLANO, { visao: null });
  ok('abre na visão por grupo (padrão)', await page.isVisible('.grp-visao button[aria-pressed="true"]:has-text("Por grupo")'));
  ok('um grupo aberto por vez; Geral primeiro', await page.$$eval('.grp[data-aberto="1"]', l => l.length) === 1 &&
    /Geral \(todos os equipamentos\)/.test(await page.textContent('.grp[data-aberto="1"] .grp-nome')));
  ok('5 grupos: Geral + 4 famílias', await page.$$eval('.grp', l => l.length) === 5);
  ok('nenhum campo numérico ou de data na visão', !(await page.$$('#exec-list input[type=text], #exec-list input[type=date], #exec-list input[type=number]')).length);
  ok('aviso de críticos uma vez por grupo', await page.$$eval('.grp-aviso', l => l.length) === 1);
  await page.click('button.grp-funcionando');
  await page.waitForTimeout(300);
  let l = lotes(enviados);
  ok('Grupo funcionando: uma chamada com 3 itens × 14 TAGs, sem críticos', l.length === 1 && l[0].itens.length === 42 &&
    l[0].itens.every(x => x.lote && x.r === 'C') && !l[0].itens.some(x => x.itemId === 'geral-N1-3'));
  ok('aviso com Desfazer', /42 respostas marcadas/.test(await page.textContent('.grp-desfazer')));
  await page.click('.grp-desfazer button');
  await page.waitForTimeout(300);
  l = lotes(enviados);
  ok('Desfazer: limpa as mesmas 42 respostas em lote', l.length === 2 && l[1].itens.length === 42 && l[1].itens.every(x => x.r === null && x.lote));
  ok('chips voltam a pendente', await page.$$eval('.grp[data-aberto="1"] .grp-chip.c', x => x.length) === 0);
  await page.click('button.grp-funcionando');
  await page.waitForTimeout(300);

  console.log('── Item crítico ──');
  await page.click('button.grp-confirmar');
  const dlg = await page.waitForSelector('dialog[open]');
  ok('confirmação explícita com item e quantidade', /Confirmo que verifiquei “Cabo, plugue e tomada sem dano” em 14 equipamentos/.test(await dlg.textContent()));
  await page.click('dialog[open] .btn-primary');
  await page.waitForTimeout(300);
  l = lotes(enviados);
  ok('crítico enviado com confirmadoCritico', l[3]?.itens.length === 14 && l[3].itens.every(x => x.confirmadoCritico && x.lote));

  console.log('── NC pela folha da TAG ──');
  await page.click('.grp-head:has-text("Refrigeração")').catch(() => {});
  if (!await page.$('.grp[data-aberto="1"] .grp-head:has-text("Refrigeração")')) await page.click('.grp-head:has-text("Refrigeração")');
  const chip = page.locator('.grp[data-aberto="1"] .grp-chip').first();
  await chip.click();
  ok('folha da TAG abre como diálogo', await page.isVisible('.folha[role="dialog"]') && /TAG 101/.test(await page.textContent('.folha')));
  await page.click('.folha button:has-text("Não conforme")');
  ok('descrição obrigatória', !!(await page.$('.folha textarea')));
  await page.click('.folha button:has-text("Salvar não conformidade")');
  ok('sem descrição: não envia', sem(enviados).length === 0);
  await page.fill('.folha textarea', 'Porta não veda');
  await page.click('.folha button:has-text("Salvar não conformidade")');
  await page.waitForTimeout(300);
  ok('NC enviada pela rota por TAG', sem(enviados).some(x => x.tag === '101' && x.respostas[0].r === 'NC' && x.respostas[0].obs === 'Porta não veda'));
  ok('folha continua aberta pedindo a foto obrigatória', /obrigatória/.test(await page.textContent('.folha')));
  await page.setInputFiles('.folha input[type=file]', { name: 'f.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForTimeout(1200);
  ok('foto da NC enviada', !!PLANO.fotosNC?.some(p => p.tag === '101'));
  await page.keyboard.press('Escape');
  ok('Esc fecha e devolve o foco à TAG', !(await page.$('.folha')) && await page.evaluate(() => document.activeElement?.classList.contains('grp-chip')));
  ok('chip mostra NC', /✗/.test(await page.textContent('.grp[data-aberto="1"] .grp-chip')));
  await page.click('button.grp-funcionando');
  await page.waitForTimeout(300);
  ok('Grupo funcionando não sobrescreve a NC', PLANO.equipments.find(e => e.tag === '101').respostas['refrigeracao-N1-1']?.r === 'NC' &&
    !lotes(enviados).at(-1).itens.some(x => x.tag === '101' && x.itemId === 'refrigeracao-N1-1'));

  console.log('── Troca de visão no meio ──');
  await page.click('.grp-visao button:has-text("Por equipamento")');
  await page.waitForTimeout(200);
  ok('visão por equipamento mostra as mesmas respostas', /1 NC/.test(await page.textContent('#exec-card-0')));
  ok('preferência guardada', await page.evaluate(() => localStorage.getItem('smm_prev_visao')) === 'equipamento');
  await page.click('.grp-visao button:has-text("Por grupo")');
  ok('volta à visão por grupo', !!(await page.$('.grp')));
  await page.click('.grp-barra button:has-text("Próximo pendente")');
  ok('Próximo pendente foca uma TAG sem resposta', await page.evaluate(() => document.activeElement?.classList.contains('grp-chip') && /—/.test(document.activeElement.textContent)));
  erros.push(...e1);
  await page.context().close();

  console.log('── Fixture completa: 14 equipamentos concluídos ──');
  PLANO = F.plano();
  ({ page, erros: e1 } = await abrirPlano(b, PLANO, { visao: 'grupo' }));
  const { medirPorGrupo } = require('./medir-preventiva-funcional');
  const m = await medirPorGrupo(page);
  ok(`tudo conforme em ${m.toques} toques (por equipamento: 49)`, m.toques <= 17 && await concluidos(page) === 14);
  erros.push(...e1);
  await page.context().close();

  console.log('── Sem conexão ──');
  let semRede = true;
  PLANO = F.plano();
  ({ page, erros: e1 } = await abrirPlano(b, PLANO, { visao: 'grupo', offline: () => semRede }));
  await page.click('button.grp-funcionando');
  await page.waitForTimeout(1200);
  await page.evaluate(id => openPlan(id), PLANO.id);
  await page.waitForTimeout(800);
  ok('respostas em lote guardadas seguem na tela ao reabrir o plano', await page.$$eval('.grp[data-aberto="1"] .grp-chip.c', x => x.length) === 42);
  semRede = false;
  erros.push(...e1);
  await page.context().close();

  console.log('── Balão ⓘ ──');
  // O servidor já tira < e >; aqui o texto vai cru, para provar o escape da tela.
  const comXss = F.plano();
  comXss.checklist.modelo[0].info = '<img src=x onerror=window.__xss=1> ligar';
  ({ page, erros: e1 } = await abrirPlano(b, comXss, { visao: 'grupo' }));
  let bt = page.locator('.grp[data-aberto="1"] .info-btn').nth(2);
  ok('ⓘ com rótulo do item e alvo ≥ 44 px', /^Detalhes: Cabo, plugue e tomada sem dano$/.test(await bt.getAttribute('aria-label')) &&
    (await bt.boundingBox()).width >= 44 && (await bt.boundingBox()).height >= 44);
  await bt.click();
  ok('celular: folha inferior com o como verificar, crítico e foto', await page.isVisible('.folha:not(.balao)') &&
    /Sem emenda, corte/.test(await page.textContent('.folha')) && /Item crítico: não conforme abre O.S./.test(await page.textContent('.folha')) && await bt.getAttribute('aria-expanded') === 'true');
  await page.mouse.click(10, 10);
  ok('toque fora fecha', !(await page.$('.folha')) && await bt.getAttribute('aria-expanded') === 'false');
  await page.locator('.grp[data-aberto="1"] .info-btn').first().click();
  ok('info com marcação aparece como texto', /<img src=x/.test(await page.textContent('.folha')) && !(await page.evaluate(() => window.__xss)));
  await page.keyboard.press('Escape');
  ok('Esc fecha e o foco volta ao ⓘ', await page.evaluate(() => document.activeElement?.classList.contains('info-btn')));
  await page.click('.grp-visao button:has-text("Por equipamento")');
  ok('visão por equipamento: ⓘ nos itens, sem o aviso repetido por nível', (await page.$$('#exec-card-0 .info-btn')).length > 0 && !/respondidos um a um/.test(await page.textContent('#exec-list')));
  erros.push(...e1);
  await page.context().close();
  for (const width of [1024, 1440]) {
    ({ page, erros: e1 } = await abrirPlano(b, F.plano(), { visao: 'grupo', viewport: { width, height: 900 } }));
    bt = page.locator('.grp[data-aberto="1"] .info-btn').nth(1);
    await bt.click();
    const bal = await page.$('.folha.balao');
    const caixa = bal && await bal.boundingBox(), chips = await page.locator('.grp[data-aberto="1"] .grp-item').nth(1).locator('.grp-chips').boundingBox();
    ok(`${width}px: balão ancorado, dentro da tela, sem cobrir as respostas do item`, !!caixa && caixa.x >= 0 && caixa.x + caixa.width <= width &&
      (caixa.y + caixa.height <= chips.y || caixa.y >= chips.y + chips.height));
    await page.keyboard.press('Escape');
    erros.push(...e1);
    await page.context().close();
  }

  console.log('── Plano com item de medição ──');
  const itens = C.normalizarItens([...F.itensDaPlanilha(), { familia: 'Água', nivel: 1, item: 'Temperatura da água', tipo: 'valor', unidade: '°C' }]);
  ({ page, erros: e1 } = await abrirPlano(b, F.plano(itens), { visao: 'grupo' }));
  ok('abre na visão por equipamento com a nota', !(await page.$('.grp')) && /itens de medição — preenchimento por equipamento/.test(await page.textContent('#exec-list')));
  erros.push(...e1);
  await page.context().close();

  ok('sem erro de JavaScript' + (erros.length ? ' — ' + erros[0] : ''), !erros.length);
  await b.close();
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
