'use strict';
// "Editar usuário" → categoria "Ferramenta de CHAT BOT":
// - equipe (admin master ou admin_cliente): botão "Assistente de IA (chat)"
//   no estilo dos módulos; salvar manda `chat` no POST /whitelist;
// - Admin Cliente (só o admin master): liga o assistente da empresa e define
//   a cota; salvar manda PATCH /chat/empresa.
// Uso: node tools/layout-audit/smoke-chat-editar-usuario.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const pw = require('playwright');
const { responder, sessao } = require('./fixtures');
const API = 'https://smm-backend-a8a4.onrender.com';
let falhas = 0; let EMPRESA = {}; const ok = (d, c) => { console.log(c ? '  ✓' : '  ✗', d); if (!c) falhas++; };

const AC = 'franquia.cliente.com.nome.longo@empresa-cliente-exemplo.com.br';
const STAFF = 'paulo.vinicius.da.silva.resende.albuquerque@exemplo-de-dominio-longo.com.br';
const USERS = [
  { id: 'u1', name: 'Técnico Teste', email: STAFF, role: 'tecnico', active: true, contract: '1020' },
  { id: 'u4', name: 'Técnico do Master', email: 'tec.master@exemplo.com.br', role: 'tecnico', active: true, contract: '1020' },
  { id: 'u3', name: 'Cliente Teste', email: AC, role: 'admin_cliente', active: true },
  { id: 1, name: 'Master', email: 'auditoria@exemplo.com.br', role: 'admin', active: true },
];
const WL = [
  { email: STAFF, role: 'tecnico', name: 'Técnico Teste', contract: '1020', chat_bloqueado: null, chat_status: 'empresa' },
  // Contrato gerido direto pelo master (sem empresa dona): sem chat até liberar.
  { email: 'tec.master@exemplo.com.br', role: 'tecnico', name: 'Técnico do Master', contract: '1020', chat_bloqueado: null, chat_status: 'sem_empresa' },
  // Linha antiga da whitelist com o e-mail do master: não pode restringir nada.
  { email: 'auditoria@exemplo.com.br', role: 'diretor', name: 'Master', contract: '1020' },
  { email: AC, name: 'Cliente Teste', role: 'admin_cliente', contract: '1020', cnpj: '12.345.678/0001-90', franquia_fotos_mes: 300, limite_contratos: 5, plano: 'premium' },
];

async function abrir(b, role) {
  const page = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const erros = []; page.on('pageerror', e => erros.push(e.message));
  const enviados = [];
  await page.addInitScript(jwt => sessionStorage.setItem('smm_jwt', jwt), sessao(role));
  await page.route('**/*', async route => {
    const u = route.request().url();
    if (u.startsWith(API)) {
      const p = new URL(u).pathname.replace(/^\/api/, ''), m = route.request().method();
      const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
      if (m !== 'GET') enviados.push({ m, p, body: JSON.parse(route.request().postData() || '{}') });
      if (p === '/users' && m === 'GET') return json(USERS);
      if (p === '/whitelist' && m === 'GET') return json(WL);
      if (p === '/chat/empresa' && m === 'GET') return json({ habilitado: false, cotaMensal: 1500, cotaPersonalizada: null, mes: '2026-12', uso: { mensagens: 12, custoEstimadoUSD: 0.004 }, servidorLigado: true, contratos: ['1020'], ...EMPRESA });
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
  await page.goto('http://127.0.0.1:8099/index.html');
  await page.waitForSelector('.module-card');
  return { page, erros, enviados };
}

(async () => {
  const b = await pw.chromium.launch();
  console.log('── admin master ──');
  {
    const { page, erros, enviados } = await abrir(b, 'admin');
    await page.evaluate(e => editUser('u1', e), STAFF);
    await page.waitForSelector('#save-user-btn');
    ok('equipe: categoria "Ferramenta de CHAT BOT"', (await page.textContent('body')).includes('Ferramenta de CHAT BOT'));
    const chip = page.locator('button[data-chat]');
    ok('equipe: assistente liberado por padrão', (await chip.getAttribute('data-sel')) === '1');
    const box = await chip.boundingBox();
    ok('botão com alvo ≥ 44 px de altura', box && box.height >= 44);
    await chip.click();
    await page.click('#save-user-btn');
    await page.waitForFunction(() => !document.getElementById('save-user-btn'));
    const wl = enviados.find(x => x.p === '/whitelist');
    ok('salvar manda chat:false no POST /whitelist', wl && wl.body.chat === false);

    await page.evaluate(e => editUser('u3', e), AC);
    await page.waitForSelector('#edit-ac-chat[data-carregado]');
    ok('Admin Cliente: liga a empresa e mostra o uso', (await page.textContent('#edit-ac-chat')).includes('12 de 1500'));
    ok('Admin Cliente: mostra em quais contratos aparece', (await page.textContent('#edit-ac-chat')).includes('Aparece nos contratos: 1020'));
    await page.check('#edit-ac-chat-on');
    await page.fill('#edit-ac-chat-cota', '200');
    await page.click('#save-user-btn');
    await page.waitForFunction(() => !document.getElementById('save-user-btn'));
    const pt = enviados.find(x => x.p === '/chat/empresa');
    ok('salvar manda PATCH /chat/empresa com empresa, habilitado e cota', pt && pt.m === 'PATCH' && pt.body.email === AC
      && pt.body.cnpj === '12.345.678/0001-90' && pt.body.habilitado === true && pt.body.cotaMensal === 200);
    // Próprio perfil do master: sem seletor de contratos, salvar não toca a whitelist.
    const antes = enviados.length;
    await page.evaluate(() => editUser(1, 'auditoria@exemplo.com.br'));
    await page.waitForSelector('#save-user-btn');
    ok('master: aviso "todos os contratos", sem seletor', !!(await page.$('#edit-admin-todos'))
      && (await page.locator('button[data-num]').count()) === 0 && (await page.locator('button[data-mod]').count()) === 0);
    await page.click('#save-user-btn');
    await page.waitForFunction(() => !document.getElementById('save-user-btn'));
    ok('master: salvar não manda POST /whitelist', !enviados.slice(antes).some(x => x.p === '/whitelist'));
    // Técnico em contrato sem empresa dona: botão desmarcado (situação real);
    // o master marca → POST /whitelist com chat:true.
    await page.evaluate(() => editUser('u4', 'tec.master@exemplo.com.br'));
    await page.waitForSelector('#save-user-btn');
    ok('sem_empresa: botão desmarcado e dica de liberar pelo master', (await page.locator('button[data-chat]').getAttribute('data-sel')) === '0'
      && (await page.textContent('#edit-chat-dica')).includes('Marque para liberar mesmo assim'));
    await page.click('button[data-chat]');
    const antes2 = enviados.length;
    await page.click('#save-user-btn');
    await page.waitForFunction(() => !document.getElementById('save-user-btn'));
    ok('master libera: POST /whitelist com chat:true', enviados.slice(antes2).find(x => x.p === '/whitelist')?.body.chat === true);
    ok('sem erros de página', !erros.length || (console.log(erros), false));
  }
  console.log('── admin_cliente ──');
  {
    const { page, erros, enviados } = await abrir(b, 'admin_cliente');
    await page.evaluate(e => editUser('u1', e), STAFF);
    await page.waitForSelector('#save-user-btn');
    ok('equipe: categoria disponível para o admin_cliente', (await page.locator('button[data-chat]').count()) === 1);
    ok('sem a seção de empresa (só admin master)', !(await page.$('#edit-ac-chat')));
    await page.click('#save-user-btn');
    await page.waitForFunction(() => !document.getElementById('save-user-btn'));
    ok('salvar sem mexer não manda o campo chat (preserva)', !('chat' in (enviados.find(x => x.p === '/whitelist')?.body || { chat: 1 })));
    // Minha Empresa: o bloco do assistente nunca some em silêncio.
    const minhaEmpresa = async () => page.evaluate(async () => {
      let d = document.getElementById('t-mye'); if (!d) { d = document.createElement('div'); d.id = 't-mye'; document.body.appendChild(d); }
      renderMinhaEmpresaTab(d);
      for (let i = 0; i < 50 && /Carregando/.test(document.getElementById('mye-chat').textContent); i++) await new Promise(r => setTimeout(r, 50));
      return document.getElementById('mye-chat').textContent;
    });
    let t = await minhaEmpresa();
    ok('Minha Empresa: botão "Liberar o assistente" visível', t.includes('Liberar o assistente') && !!(await page.$('#mye-chat-on')));
    EMPRESA = { contratos: [] };
    t = await minhaEmpresa();
    ok('Minha Empresa: sem contrato vinculado → aviso', t.includes('ainda não tem contrato vinculado'));
    EMPRESA = { servidorLigado: false };
    t = await minhaEmpresa();
    ok('Minha Empresa: servidor desligado → aviso (não some)', t.includes('desligado no sistema'));
    EMPRESA = {};
    ok('sem erros de página', !erros.length || (console.log(erros), false));
  }
  await b.close();
  console.log(falhas ? falhas + ' falha(s)' : 'Todos passaram'); process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
