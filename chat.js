// Assistente SGM — botão flutuante + painel de conversa, SÓ na index.html.
// Somente leitura: o servidor decide o que cada papel pode ver; aqui só
// exibimos texto (sempre com esc) e links para telas conhecidas.
// Depende de api-client.js (DB, esc, showToast da página).
(function () {
  'use strict';
  const CHAVE_CONTRATO = 'sgm_chat_contrato';   // sessionStorage; limpo no logout (CACHES_DE_SESSAO)
  const TEXTO_MAX = 500;
  const HIST_MAX = 6;
  const LINK_OK = /^(chamados|registro|preventiva|orcamento|qai|patrimonio|relatorio)\.html\?[A-Za-z0-9=&%._-]*$/;
  const ICONE = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

  let fab = null, painel = null, fundo = null;
  let contexto = null;      // resposta de GET /chat/contexto
  let contrato = null;      // {id, numero, contratante} escolhido
  let historico = [];       // [{papel:'user'|'assistant', texto}] — só em memória
  let enviando = false, ultimaPergunta = '';

  const CSS = `
#sgm-chat-fab{position:fixed;left:calc(12px + env(safe-area-inset-left, 0px));bottom:calc(12px + env(safe-area-inset-bottom, 0px));
  width:56px;height:56px;border-radius:50%;border:none;background:var(--primary);color:#fff;z-index:150;cursor:pointer;
  display:flex;align-items:center;justify-content:center;box-shadow:0 4px 16px rgba(0,0,0,.25);}
#sgm-chat-fab:focus-visible,.sgm-chat button:focus-visible,.sgm-chat textarea:focus-visible{outline:3px solid var(--primary);outline-offset:2px;}
#sgm-chat-fab:focus-visible{outline-color:#111;}
body.sgm-chat-on{padding-bottom:calc(84px + env(safe-area-inset-bottom, 0px));}
body.sgm-chat-on .toast{bottom:calc(80px + env(safe-area-inset-bottom, 0px));}
body.sgm-chat-aberto #sgm-chat-fab,body:has(.modal-bg:not(.hidden)) #sgm-chat-fab,body:has(.admin-login-overlay:not(.hidden)) #sgm-chat-fab{display:none;}
.sgm-chat-fundo{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:190;}
.sgm-chat{position:fixed;z-index:195;background:var(--surface);color:var(--text);display:flex;flex-direction:column;
  box-shadow:0 8px 32px rgba(0,0,0,.25);font-size:15px;line-height:1.5;}
.sgm-chat-cab{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border);}
.sgm-chat-cab h2{font-size:16px;margin:0;flex:1;}
.sgm-chat-chip{display:flex;align-items:center;gap:6px;padding:0 12px;font-size:13px;color:var(--text-2);border-bottom:1px solid var(--border);min-height:44px;}
.sgm-chat-chip span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.sgm-chat-btn{min-height:44px;min-width:44px;border:1px solid var(--border);background:var(--surface);color:var(--primary);
  border-radius:10px;padding:0 12px;font-weight:600;cursor:pointer;font-size:14px;}
.sgm-chat-fechar{border:none;font-size:22px;color:var(--text-2);}
.sgm-chat-msgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain;}
.sgm-chat-msg{max-width:88%;padding:8px 12px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word;}
.sgm-chat-msg.eu{align-self:flex-end;background:var(--primary);color:#fff;}
.sgm-chat-msg.ia{align-self:flex-start;background:var(--bg);border:1px solid var(--border);}
.sgm-chat-msg.erro{align-self:stretch;background:var(--danger-bg);color:var(--danger);border:1px solid var(--danger);}
.sgm-chat-links,.sgm-chat-sugs,.sgm-chat-opcoes{display:flex;flex-wrap:wrap;gap:8px;}
.sgm-chat-opcoes{flex-direction:column;}
.sgm-chat-opcoes .sgm-chat-btn{text-align:left;padding:8px 12px;max-width:100%;white-space:normal;overflow-wrap:anywhere;}
.sgm-chat-opcoes .sgm-chat-nenhum{color:var(--text-2);font-weight:500;}
.sgm-chat-tab{margin-top:8px;max-width:100%;overflow-x:auto;white-space:normal;}
.sgm-chat-tab table{border-collapse:collapse;font-size:13px;line-height:1.35;}
.sgm-chat-tab th,.sgm-chat-tab td{border:1px solid var(--border);padding:4px 6px;text-align:left;vertical-align:top;}
.sgm-chat-tab th{background:var(--surface);font-weight:600;}
.sgm-chat-interp{display:block;font-size:12px;color:var(--text-2);margin-top:6px;}
.sgm-chat-form{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--border);align-items:flex-end;}
.sgm-chat-form textarea{flex:1;font-size:16px;min-height:44px;max-height:120px;resize:none;padding:10px;border:1px solid var(--border);
  border-radius:10px;font-family:inherit;background:var(--surface);color:var(--text);}
.sgm-chat-enviar{background:var(--primary);color:#fff;border-color:var(--primary);}
.sgm-chat-enviar:disabled{opacity:.6;cursor:wait;}
.sgm-chat-rodape{font-size:12px;color:var(--text-3);padding:0 12px calc(8px + env(safe-area-inset-bottom, 0px));}
@media (max-width:768px){.sgm-chat{left:0;right:0;bottom:0;height:85vh;height:85dvh;border-radius:16px 16px 0 0;}
  body.sgm-chat-aberto .a11y-bar{display:none;}
  body.sgm-chat-aberto .toast{bottom:calc(85dvh + 8px);}}
@media (min-width:769px){.sgm-chat{left:calc(12px + env(safe-area-inset-left, 0px));bottom:12px;width:380px;height:560px;max-height:calc(100vh - 24px);border-radius:16px;}}
@media (prefers-reduced-motion:no-preference){.sgm-chat{animation:sgm-chat-entra .18s ease-out;}}
@keyframes sgm-chat-entra{from{opacity:0;transform:translateY(16px);}to{opacity:1;transform:none;}}`;

  function el(tag, attrs, html) {
    const e = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v));
    if (html != null) e.innerHTML = html;
    return e;
  }

  function iniciar(user) {
    if (!user || !user.chatHabilitado) { remover(); return; }
    if (!document.getElementById('sgm-chat-css')) document.head.appendChild(el('style', { id: 'sgm-chat-css' }, CSS));
    document.body.classList.add('sgm-chat-on');
    if (fab && document.body.contains(fab)) return;   // renderDashboard roda várias vezes
    fab = el('button', { id: 'sgm-chat-fab', type: 'button', 'aria-label': 'Abrir assistente', title: 'Assistente SGM' }, ICONE);
    fab.addEventListener('click', abrir);
    document.body.appendChild(fab);
  }

  function remover() {
    fechar(false);
    if (fab) fab.remove();
    fab = null;
    document.body.classList.remove('sgm-chat-on');
  }

  async function abrir() {
    if (painel) return;
    document.body.classList.add('sgm-chat-aberto');
    fundo = el('div', { class: 'sgm-chat-fundo' });
    fundo.addEventListener('click', () => fechar(true));
    painel = el('div', { class: 'sgm-chat', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sgm-chat-titulo' }, `
      <div class="sgm-chat-cab">
        <h2 id="sgm-chat-titulo">Assistente SGM</h2>
        <button type="button" class="sgm-chat-btn sgm-chat-fechar" aria-label="Fechar assistente">×</button>
      </div>
      <div class="sgm-chat-chip" hidden><span></span><button type="button" class="sgm-chat-btn" data-trocar>Trocar</button></div>
      <div class="sgm-chat-msgs" aria-live="polite"></div>
      <form class="sgm-chat-form" hidden>
        <label for="sgm-chat-texto" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Sua pergunta</label>
        <textarea id="sgm-chat-texto" rows="1" maxlength="${TEXTO_MAX}" placeholder="Pergunte sobre o contrato…"></textarea>
        <button type="submit" class="sgm-chat-btn sgm-chat-enviar">Enviar</button>
      </form>
      <p class="sgm-chat-rodape">Respostas geradas por IA a partir dos dados do seu acesso. Confira na tela.</p>`);
    document.body.append(fundo, painel);
    painel.querySelector('.sgm-chat-fechar').addEventListener('click', () => fechar(true));
    painel.querySelector('[data-trocar]').addEventListener('click', trocarContrato);
    painel.querySelector('form').addEventListener('submit', e => { e.preventDefault(); enviar(); });
    painel.querySelector('textarea').addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); enviar(); }
    });
    painel.addEventListener('keydown', prenderFoco);
    painel.querySelector('.sgm-chat-fechar').focus();
    await carregarContexto();
  }

  function fechar(devolverFoco) {
    if (!painel) return;
    painel.remove(); fundo.remove();
    painel = fundo = null;
    historico = [];   // a conversa some com o painel: o que se envia é o que se vê
    document.body.classList.remove('sgm-chat-aberto');
    if (devolverFoco && fab) fab.focus();
  }

  function prenderFoco(e) {
    if (e.key === 'Escape') { e.preventDefault(); fechar(true); return; }
    if (e.key !== 'Tab') return;
    const focaveis = [...painel.querySelectorAll('button,textarea,a[href]')].filter(x => !x.disabled && x.offsetParent !== null);
    if (!focaveis.length) return;
    const primeiro = focaveis[0], ultimo = focaveis[focaveis.length - 1];
    if (e.shiftKey && document.activeElement === primeiro) { e.preventDefault(); ultimo.focus(); }
    else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primeiro.focus(); }
  }

  const msgs = () => painel && painel.querySelector('.sgm-chat-msgs');
  function rolar() { const m = msgs(); if (m) m.scrollTop = m.scrollHeight; }
  function adicionar(classe, html, attrs) {
    const m = msgs(); if (!m) return null;
    const d = el('div', Object.assign({ class: 'sgm-chat-msg ' + classe }, attrs || {}), html);
    m.appendChild(d); rolar();
    return d;
  }

  async function carregarContexto() {
    if (!contexto) {
      const aguarde = adicionar('ia', 'Carregando…');
      try { contexto = await DB.getChatContexto(); }
      catch (e) { aguarde && aguarde.remove(); return erro('Não consegui abrir o assistente agora.', carregarContexto); }
      aguarde && aguarde.remove();
    }
    if (!contexto.habilitado || !contexto.contratos.length) {
      adicionar('ia', 'O assistente não está disponível para o seu acesso.');
      return;
    }
    const salvo = sessionStorage.getItem(CHAVE_CONTRATO);
    const escolhido = contexto.contratos.length === 1 ? contexto.contratos[0] : contexto.contratos.find(c => c.id === salvo);
    if (escolhido) usarContrato(escolhido); else mostrarEscolha(contexto.contratos);
  }

  function rotuloContrato(c) { return `Contrato ${c.numero}${c.contratante ? ' — ' + c.contratante : ''}`; }

  function mostrarEscolha(lista) {
    const box = adicionar('ia', '<p style="margin:0 0 8px">Sobre qual contrato você quer perguntar?</p><div class="sgm-chat-opcoes"></div>');
    if (!box) return;
    const opcoes = box.querySelector('.sgm-chat-opcoes');
    lista.forEach(c => {
      const b = el('button', { type: 'button', class: 'sgm-chat-btn' }, esc(rotuloContrato(c)));
      b.addEventListener('click', () => { box.remove(); usarContrato(c); });
      opcoes.appendChild(b);
    });
    opcoes.querySelector('button')?.focus();
  }

  function usarContrato(c) {
    if (!contrato || contrato.id !== c.id) historico = [];   // histórico é por contrato
    contrato = c;
    sessionStorage.setItem(CHAVE_CONTRATO, c.id);
    const chip = painel.querySelector('.sgm-chat-chip');
    chip.hidden = false;
    chip.querySelector('span').textContent = rotuloContrato(c);
    chip.querySelector('[data-trocar]').hidden = contexto.contratos.length < 2;
    painel.querySelector('form').hidden = false;
    if (!historico.length && contexto.sugestoes?.length) {
      const box = adicionar('ia', '<p style="margin:0 0 8px">Posso responder sobre este contrato. Por exemplo:</p><div class="sgm-chat-sugs"></div>');
      const sugs = box.querySelector('.sgm-chat-sugs');
      contexto.sugestoes.forEach(s => {
        const b = el('button', { type: 'button', class: 'sgm-chat-btn' }, esc(s));
        // "Tudo sobre a TAG…": completa no campo em vez de enviar pela metade.
        b.addEventListener('click', () => {
          const ta = painel.querySelector('textarea');
          if (s.endsWith('…')) { ta.value = s.slice(0, -1).trimEnd() + ' '; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
          else { ta.value = s; enviar(); }
        });
        sugs.appendChild(b);
      });
    }
    painel.querySelector('textarea').focus();
  }

  function trocarContrato() {
    contrato = null; historico = [];
    sessionStorage.removeItem(CHAVE_CONTRATO);
    msgs().innerHTML = '';
    painel.querySelector('.sgm-chat-chip').hidden = true;
    painel.querySelector('form').hidden = true;
    mostrarEscolha(contexto.contratos);
  }

  function erro(texto, tentar) {
    const d = adicionar('erro', `<span>${esc(texto)}</span> `, { role: 'alert' });
    if (d && tentar) {
      const b = el('button', { type: 'button', class: 'sgm-chat-btn', style: 'margin-left:6px' }, 'Tentar de novo');
      b.addEventListener('click', () => { d.remove(); tentar(); });
      d.appendChild(b);
    }
  }

  function linksHtml(links) {
    const ok = (Array.isArray(links) ? links : []).filter(l => l && typeof l.href === 'string' && LINK_OK.test(l.href)).slice(0, 4);
    if (!ok.length) return '';
    return '<div class="sgm-chat-links" style="margin-top:8px">' +
      ok.map(l => `<a class="sgm-chat-btn" style="display:inline-flex;align-items:center;text-decoration:none" href="${esc(l.href)}">${esc(l.rotulo || 'Abrir')}</a>`).join('') + '</div>';
  }

  // "Você quis dizer:" — o servidor manda só opções do contrato; o toque
  // reenvia a MESMA pergunta com { campo, id } (validado de novo lá).
  function mostrarOpcoes(r, pergunta) {
    const itens = (Array.isArray(r.opcoes.itens) ? r.opcoes.itens : []).filter(i => i && typeof i.id === 'string').slice(0, 4);
    const box = adicionar('ia', `<p style="margin:0 0 8px">${esc(r.resposta || 'Você quis dizer:')}</p><div class="sgm-chat-opcoes"></div>`);
    if (!box) return;
    const opcoes = box.querySelector('.sgm-chat-opcoes');
    const escolher = acao => () => { opcoes.querySelectorAll('button').forEach(b => { b.disabled = true; }); opcoes.remove(); acao(); };
    itens.forEach(i => {
      const b = el('button', { type: 'button', class: 'sgm-chat-btn' }, esc(i.rotulo || i.id));
      b.addEventListener('click', escolher(() => {
        adicionar('eu', esc(i.rotulo || i.id));
        ultimaPergunta = pergunta;   // a desta caixa, mesmo se outra foi feita depois
        enviar(true, { campo: String(r.opcoes.campo || ''), id: i.id });
      }));
      opcoes.appendChild(b);
    });
    const n = el('button', { type: 'button', class: 'sgm-chat-btn sgm-chat-nenhum' }, 'Nenhum destes');
    n.addEventListener('click', escolher(() => {
      adicionar('ia', 'Tudo bem. Escreva de outro jeito (por exemplo, o nome completo).');
      painel.querySelector('textarea').focus();
    }));
    opcoes.appendChild(n);
    opcoes.querySelector('button')?.focus();
  }
  // Tabela curta (linha do tempo, agrupamentos): no máximo 20 linhas, tudo escapado.
  function tabelaHtml(t) {
    if (!t || !Array.isArray(t.colunas) || !Array.isArray(t.linhas) || !t.linhas.length) return '';
    const cols = t.colunas.slice(0, 6);
    const td = (v, tag) => `<${tag}>${esc(String(v ?? ''))}</${tag}>`;
    return '<div class="sgm-chat-tab" tabindex="0" role="region" aria-label="Tabela da resposta"><table><thead><tr>' + cols.map(c => td(c, 'th')).join('') +
      '</tr></thead><tbody>' + t.linhas.slice(0, 20).map(l => '<tr>' + cols.map((_, i) => td(Array.isArray(l) ? l[i] : '', 'td')).join('') + '</tr>').join('') + '</tbody></table></div>';
  }
  function interpretadoHtml(lista) {
    const l = (Array.isArray(lista) ? lista : []).filter(x => x && x.rotulo).slice(0, 4);
    return l.length ? `<span class="sgm-chat-interp">Considerei: ${l.map(x => esc(x.rotulo)).join(' · ')}</span>` : '';
  }

  async function enviar(repetir, escolha) {
    if (enviando || !contrato) return;
    const ta = painel.querySelector('textarea');
    const texto = repetir ? ultimaPergunta : ta.value.trim().slice(0, TEXTO_MAX);
    if (!texto) return;
    enviando = true; ultimaPergunta = texto;
    const botao = painel.querySelector('.sgm-chat-enviar');
    botao.disabled = true;
    if (!repetir) { adicionar('eu', esc(texto)); ta.value = ''; }
    const aguarde = adicionar('ia', 'Consultando…', { 'aria-busy': 'true' });
    try {
      const r = await DB.enviarChatMensagem({ contratoId: contrato.id, texto, historico: historico.slice(-HIST_MAX), ...(escolha ? { escolha } : {}) });
      aguarde && aguarde.remove();
      if (r.escolherContrato) { contexto.contratos = r.escolherContrato; trocarContrato(); return; }
      // Ambíguo: sem dados e fora do histórico (a pergunta volta com a escolha).
      if (r.opcoes) { mostrarOpcoes(r, texto); return; }
      adicionar('ia', esc(r.resposta || '') + interpretadoHtml(r.interpretado) + tabelaHtml(r.tabela) + linksHtml(r.links));
      historico.push({ papel: 'user', texto }, { papel: 'assistant', texto: String(r.resposta || '').slice(0, 1200) });
      historico = historico.slice(-HIST_MAX);
    } catch (e) {
      aguarde && aguarde.remove();
      erro(e && e.message ? e.message : 'Não consegui consultar agora.', () => enviar(true, escolha));
    } finally {
      enviando = false;
      if (painel) { botao.disabled = false; ta.focus(); }
    }
  }

  window.SGMChat = { iniciar, _LINK_OK: LINK_OK, _tabelaHtml: tabelaHtml };
})();
