// ── api-client.js v4 ──────────────────────────────────────────────
// Substitui o auth.js standalone. Toda lógica de dados vai para o backend.
// Configure SMM_API_URL antes de usar, ou deixe vazio para URL relativa.

// Cache local nunca é a fonte de verdade. Ele serve apenas como uma cópia
// auxiliar para abrir a tela mais rápido/offline e, por isso, toda leitura e
// escrita precisa ser tolerante a cache corrompido ou quota cheia. Em especial
// não guardamos fotos/documentos base64 no localStorage: no Safari/iOS isso
// esgota a quota e pode interromper o render da resposta recém-chegada do API.
// Sem espaço no navegador: a cópia fica na memória desta página, para a tela
// continuar com os dados que acabaram de chegar do servidor.
const _cacheMemoria = new Map();
function safeLocalStorageGet(key, fallback = null) {
  if (_cacheMemoria.has(key)) return _cacheMemoria.get(key);
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch (_) { return fallback; }
}

function safeLocalStorageGetJSON(key, fallback) {
  const raw = safeLocalStorageGet(key, null);
  if (raw === null || raw === '') return fallback;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

function _cacheSemBinarios(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    const out = value.map(item => _cacheSemBinarios(item, seen));
    seen.delete(value);
    return out;
  }
  const out = {};
  Object.keys(value).forEach(key => {
    const lower = key.toLowerCase();
    const item = value[key];
    // Campos usados pelos módulos para anexos/fotos/documentos e payloads
    // binários. Metadados (nome, hash, tipo, data) continuam no cache.
    if (['dataurl', 'data_url', 'base64', 'bytes'].includes(lower)) return;
    if (lower === 'data' && typeof item === 'string' && (item.length > 2048 || /^data:/i.test(item))) return;
    if (lower === 'content' && typeof item === 'string' && item.length > 2048) return;
    if ((lower === 'url' || lower === 'src') && typeof item === 'string' && /^data:/i.test(item)) return;
    out[key] = _cacheSemBinarios(item, seen);
  });
  seen.delete(value);
  return out;
}

function safeLocalStorageSet(key, value) {
  try { localStorage.setItem(key, String(value)); _cacheMemoria.delete(key); return true; }
  catch (_) {
    _cacheMemoria.set(key, String(value));
    // Remove somente a entrada que falhou; nunca deixe uma exceção de cache
    // impedir a atualização em memória ou a persistência no servidor.
    try { localStorage.removeItem(key); } catch (_) {}
    return false;
  }
}

function safeLocalStorageSetJSON(key, value, { stripBinaries = false } = {}) {
  try {
    const payload = stripBinaries ? _cacheSemBinarios(value) : value;
    return safeLocalStorageSet(key, JSON.stringify(payload));
  } catch (_) { return false; }
}

window.safeLocalStorageGet = safeLocalStorageGet;
window.safeLocalStorageGetJSON = safeLocalStorageGetJSON;
window.safeLocalStorageSet = safeLocalStorageSet;
window.safeLocalStorageSetJSON = safeLocalStorageSetJSON;

const SMM_API_URL = (() => {
  // 1. Variável global (pode ser definida antes deste script)
  if (typeof window.SMM_API !== 'undefined') return window.SMM_API;
  // 2. localStorage (configurado pelo admin na primeira abertura)
  const stored = localStorage.getItem('smm_api_url');
  if (stored) return stored;
  // 3. Mesmo origin (quando frontend é servido pelo backend)
  return '';
})();

const SESSION_KEY = 'smm_jwt';

// ── V03: fonte de imagem segura ───────────────────────────────────
// O sistema interpolava `<img src="${p.dataUrl}">` por concatenação. Um
// dataUrl gravado por outro usuário podia conter  x" onerror="..."  e
// executar script na sessão de quem abrisse o registro.
//
// Uma data-URL de imagem legítima NÃO contém aspas, < nem >. Validar o
// formato fecha a quebra do atributo src E a da string do onclick de uma
// vez. O servidor já recusa dataUrl inválida (validate.js), mas registros
// gravados ANTES da correção podem trazer conteúdo malicioso do banco —
// por isso a checagem também vive aqui.
const _RE_IMG = /^data:image\/(png|jpe?g|webp|gif|bmp|hei[cf]|avif|tiff?);base64,[A-Za-z0-9+/]+={0,2}$/i;
function imgSrc(dataUrl) { return _RE_IMG.test(String(dataUrl || '')) ? dataUrl : ''; }
window.imgSrc = imgSrc;

// Monta uma miniatura por DOM em vez de string: atribuir a PROPRIEDADE
// .src nunca injeta HTML, seja qual for o conteúdo.
function thumbImg(dataUrl, { alt = 'foto', style = '', onClick = null } = {}) {
  const img = document.createElement('img');
  img.src = imgSrc(dataUrl);
  img.alt = alt;
  if (style) img.style.cssText = style;
  if (onClick) img.addEventListener('click', onClick);
  return img;
}
window.thumbImg = thumbImg;

// ── Fase 2: carregador de arquivos fora do JSON (fotos/documentos/logo) ──
// Antes, cada foto/documento/logo vinha embutido em base64 dentro do JSON
// do registro. Agora o servidor guarda só a referência ({sha,prefixo,...})
// e os bytes são buscados sob demanda em GET /api/arquivos/:sha — que
// exige o Bearer token (por isso não dá para usar <img src> direto).
//
// Concorrência 2 (mesmo limite do servidor por usuário): baixar 50 fotos
// de uma vez trava a aba tanto quanto travava o servidor antes.
const ARQUIVO_MAX_CONCORRENTE = 2;
const ARQUIVO_CACHE_MAX = 120; // LRU de objectURL; acima disso, revoga o mais antigo
const _arquivoCacheUrls = new Map(); // sha -> objectURL
const _arquivoEmVoo = new Map();     // sha -> Promise (dedupe de pedidos simultâneos pelo mesmo sha)
const _arquivoFila = [];
let _arquivoAtivos = 0;

function _arquivoLruToque(sha, url) {
  _arquivoCacheUrls.delete(sha);
  _arquivoCacheUrls.set(sha, url); // reinsere no fim (mais recente)
  while (_arquivoCacheUrls.size > ARQUIVO_CACHE_MAX) {
    const [maisAntigo, urlAntiga] = _arquivoCacheUrls.entries().next().value;
    _arquivoCacheUrls.delete(maisAntigo);
    try { URL.revokeObjectURL(urlAntiga); } catch (_) {}
  }
}
function _arquivoProximaDaFila() {
  if (_arquivoAtivos >= ARQUIVO_MAX_CONCORRENTE || !_arquivoFila.length) return;
  const job = _arquivoFila.shift();
  _arquivoAtivos++;
  job().finally(() => { _arquivoAtivos--; _arquivoProximaDaFila(); });
}
async function _arquivoFetchBlob(sha) {
  const token = sessionStorage.getItem(SESSION_KEY);
  const headers = {};
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch(`${SMM_API_URL}/api/arquivos/${encodeURIComponent(sha)}`, { headers });
  if (!res.ok) {
    const e = new Error(res.status === 429 ? 'Muitos downloads simultâneos; tentando de novo.' : 'Não foi possível carregar o arquivo.');
    e.status = res.status; e.retryAfter = Number(res.headers.get('Retry-After')) || 1;
    throw e;
  }
  return res.blob();
}
// Baixa os bytes de um sha, com fila (concorrência 2) e retry único em 429.
function arquivoBytes(sha) {
  if (!sha) return Promise.reject(new Error('sha ausente'));
  if (_arquivoEmVoo.has(sha)) return _arquivoEmVoo.get(sha);
  const p = new Promise((resolve, reject) => {
    _arquivoFila.push(async () => {
      try { resolve(await _arquivoFetchBlob(sha)); }
      catch (e) {
        if (e.status === 429) {
          await new Promise(r => setTimeout(r, e.retryAfter * 1000));
          try { resolve(await _arquivoFetchBlob(sha)); return; } catch (e2) { reject(e2); return; }
        }
        reject(e);
      }
    });
    _arquivoProximaDaFila();
  }).finally(() => _arquivoEmVoo.delete(sha));
  _arquivoEmVoo.set(sha, p);
  return p;
}
// `ref` pode ser: {sha,prefixo,...} (Fase 2), uma dataUrl crua em string
// (foto ainda pendente no outbox local, ou registro legado não migrado),
// ou {dataUrl} (mesma ideia, como objeto). Sempre passa por imgSrc() antes
// de qualquer uso em <img src>, mesmo no caminho legado.
async function arquivoUrl(ref) {
  if (typeof ref === 'string') return imgSrc(ref) || '';
  if (!ref) return '';
  if (typeof ref.dataUrl === 'string') return imgSrc(ref.dataUrl) || '';
  const sha = ref.sha;
  if (!sha) return '';
  if (_arquivoCacheUrls.has(sha)) { const u = _arquivoCacheUrls.get(sha); _arquivoLruToque(sha, u); return u; }
  const blob = await arquivoBytes(sha);
  const url = URL.createObjectURL(blob);
  _arquivoLruToque(sha, url);
  return url;
}
window.arquivoBytes = arquivoBytes;
window.arquivoUrl = arquivoUrl;

// Miniatura com carregamento preguiçoso: cria o <img> na hora (placeholder
// vazio) e só busca os bytes quando o elemento entra na viewport. Evita
// baixar as fotos de um plano de preventiva inteiro (podem ser milhares)
// só porque a lista foi renderizada.
let _arquivoObserver = null;
function _arquivoObservar(img, ref) {
  if (!('IntersectionObserver' in window)) { _arquivoCarregarImg(img, ref); return; }
  if (!_arquivoObserver) {
    _arquivoObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        _arquivoObserver.unobserve(entry.target);
        _arquivoCarregarImg(entry.target, entry.target._arquivoRef);
      });
    }, { rootMargin: '200px' });
  }
  img._arquivoRef = ref;
  _arquivoObserver.observe(img);
}
function _arquivoCarregarImg(img, ref) {
  arquivoUrl(ref).then(url => { if (url) img.src = url; else img.classList.add('arquivo-indisponivel'); })
    .catch(() => img.classList.add('arquivo-indisponivel'));
}
function lazyThumb(ref, { alt = 'foto', style = '', onClick = null, className = '' } = {}) {
  const img = document.createElement('img');
  img.alt = alt;
  if (style) img.style.cssText = style;
  if (className) img.className = className;
  if (onClick) img.addEventListener('click', onClick);
  _arquivoObservar(img, ref);
  return img;
}
window.lazyThumb = lazyThumb;

// Converte um Blob em dataURL (usado só para o logo: jsPDF.addImage aceita
// dataURL/HTMLImageElement, não Blob/objectURL diretamente).
function _blobParaDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
// GET /config/prestadora devolve {logoSha,logoPrefixo,logoRatio} (Fase 2)
// ou, em registros ainda não migrados, {logo:<dataUrl>} (legado). Chame
// isto uma vez ao carregar a config da prestadora e guarde o resultado de
// volta em cfg.logo — assim drawPdfHeader (duplicado em várias páginas)
// continua funcionando sem nenhuma mudança, sempre recebendo uma dataURL
// pronta para doc.addImage(), como antes.
async function resolverLogoDataUrl(cfg) {
  if (!cfg) return '';
  if (cfg.logoSha) {
    try { return await _blobParaDataUrl(await arquivoBytes(cfg.logoSha)); }
    catch (_) { return ''; }
  }
  if (cfg.logo) return imgSrc(cfg.logo) || '';
  return '';
}
window.resolverLogoDataUrl = resolverLogoDataUrl;

// ── Adaptador para templates renderizados via innerHTML (o padrão
// predominante no projeto: `lista.map(...).join('')` + `el.innerHTML=`) ──
// Não dá para resolver uma URL assíncrona dentro de um template síncrono.
// Em vez de `<img src="${imgSrc(p.dataUrl)}">`, usar `<img ${fotoAttrs(p)}>`
// e chamar hidratarFotosDOM(container) logo depois do innerHTML=. Eager
// (não preguiçoso) — adequado para listas pequenas (até dezenas de fotos:
// chamados/registro/laudo/patrimônio, sempre ≤60). A tela de execução da
// preventiva usa lazyThumb (IntersectionObserver) por causa da escala
// (até milhares de fotos num plano grande).
function fotoAttrs(foto) {
  const ref = foto && typeof foto === 'object' ? foto : { dataUrl: foto };
  if (ref && typeof ref.dataUrl === 'string') return `src="${imgSrc(ref.dataUrl)}" data-arquivo-src="${encodeURIComponent(ref.dataUrl)}"`;
  if (ref && ref.sha) return `data-arquivo-sha="${ref.sha}"`;
  return '';
}
function hidratarFotosDOM(container) {
  if (!container) return;
  container.querySelectorAll('img[data-arquivo-sha]').forEach(img => {
    const sha = img.getAttribute('data-arquivo-sha');
    arquivoUrl({ sha }).then(url => { if (url) img.src = url; }).catch(() => {});
  });
}
window.fotoAttrs = fotoAttrs;
window.hidratarFotosDOM = hidratarFotosDOM;

// Abre a lightbox (imagem em tela cheia) a partir de um <img> já hidratado
// pelos dois helpers acima — reaproveita o objectURL já resolvido em vez
// de buscar os bytes de novo. `onImg` é o elemento <img> clicado.
function abrirLightboxDeImg(onImg, abrir) {
  if (onImg && onImg.src && !onImg.src.startsWith('data:,')) { abrir(onImg.src); return; }
  const sha = onImg && onImg.getAttribute('data-arquivo-sha');
  if (sha) { arquivoUrl({ sha }).then(abrir).catch(() => {}); return; }
  const raw = onImg && onImg.getAttribute('data-arquivo-src');
  if (raw) abrir(decodeURIComponent(raw));
}
window.abrirLightboxDeImg = abrirLightboxDeImg;

// fotoParaDataUrlPdf removida na Fase 3: os geradores de PDF usam
// pdf-seguro.js (prepararFotoPdf), que já cobre foto pendente sem sha,
// foto por sha e reduz o tamanho antes de desenhar.

// Abre/baixa um documento de contrato (ou qualquer outro arquivo) sob
// demanda pelo endpoint novo, em vez de já carregar os bytes no JSON da
// listagem. `ref` é {sha,...}; `nome` é usado como nome do download.
async function abrirDocumento(ref, nome) {
  if (!ref || !ref.sha) { showToast && showToast('Documento sem referência disponível.'); return; }
  try {
    const blob = await arquivoBytes(ref.sha);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = nome || ref.name || 'documento';
    a.target = '_blank'; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    if (typeof showToast === 'function') showToast('Não foi possível abrir o documento: ' + (e.message || e));
  }
}
window.abrirDocumento = abrirDocumento;

// Escapa texto de usuário antes de inserir em innerHTML — sem isso, um nome,
// descrição ou observação contendo tags/script poderia rodar código na tela
// de outra pessoa que visualizasse aquele dado (XSS armazenado).
function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Trilha de assinaturas (_signatures) — modelo padrão pra tela e PDF ──
// Fonte única: antes, a mesma função (_sigTrail) existia copiada e colada
// em 6 arquivos (patrimonio/chamados/orcamento/contratos ativos; registro/
// preventiva mortos, nunca chamados), cada um com seu próprio mapa de
// papéis — incompleto (faltava Diretor/Supervisor/Admin Cliente, caía no
// nome bruto do papel). Daqui pra frente, qualquer tela ou PDF que precise
// mostrar "quem fez o quê, quando, com qual HMAC" usa isto.
//
// Ações conhecidas (ver auditoria do trail): a maioria é um literal fixo,
// mas duas famílias são geradas dinamicamente — "status:<valor>" (chamados/
// orçamentos) e "nivel_<N>_concluido|reaberto" (checklist da preventiva) —
// tratadas por padrão de texto em vez de enumeradas uma a uma.
const _ACAO_FIXA = {
  criado:            { icone: '✅', rotulo: 'Criado' },
  editado:           { icone: '✏️', rotulo: 'Editado' },
  excluido:          { icone: '🗑️', rotulo: 'Excluído' },
  aprovado:          { icone: '✔️', rotulo: 'Aprovado' },
  rejeitado:         { icone: '✕', rotulo: 'Rejeitado' },
  executado:         { icone: '⚙️', rotulo: 'Executado' },
  concluido:         { icone: '🏁', rotulo: 'Concluído' },
  iniciado:          { icone: '▶️', rotulo: 'Iniciado' },
  cancelada:         { icone: '✕', rotulo: 'Cancelada' },
  resolvido:         { icone: '🏁', rotulo: 'Resolvido' },
  recusado:          { icone: '✕', rotulo: 'Recusado' },
  foto:              { icone: '📷', rotulo: 'Foto assinada' },
  cadastro_campo:    { icone: '✅', rotulo: 'Cadastrado em campo' },
  equivalencias_salvas:  { icone: '✏️', rotulo: 'Equivalências salvas' },
  solicitou_assinatura:  { icone: '✍️', rotulo: 'Assinatura solicitada' },
  aprovou_assinatura:    { icone: '✔️', rotulo: 'Assinatura aprovada' },
  rejeitou_assinatura:   { icone: '✕', rotulo: 'Assinatura recusada' },
  aceite_cliente:        { icone: '✍️', rotulo: 'Aceite do cliente' },
  aceite_anulado:        { icone: '✕', rotulo: 'Aceite anulado (assinatura rejeitada)' },
  cancelou_assinatura:   { icone: '✕', rotulo: 'Pedido de assinatura cancelado' },
};
const _ACAO_STATUS = {
  aberto: 'Aberto', andamento: 'Em andamento', resolvido: 'Resolvido', cancelado: 'Cancelado',
  sent: 'Enviado', approved: 'Aprovado', approved_partial: 'Aprovado parcial',
  rejected: 'Rejeitado', executed: 'Executado', executed_partial: 'Executado parcial', pending: 'Pendente',
};
function _acaoInfo(action) {
  if (_ACAO_FIXA[action]) return _ACAO_FIXA[action];
  const st = /^status:(.+)$/.exec(action || '');
  if (st) return { icone: '🔔', rotulo: _ACAO_STATUS[st[1]] || ('Status: ' + st[1]) };
  const nv = /^nivel_(\d+)_(concluido|reaberto)$/.exec(action || '');
  if (nv) return { icone: nv[2] === 'concluido' ? '🏁' : '↩️', rotulo: `Nível ${nv[1]} ${nv[2] === 'concluido' ? 'concluído' : 'reaberto'}` };
  return { icone: '•', rotulo: action || '?' };
}
// Papel: usa o rótulo canônico de ROLES (Diretor/Supervisor/Admin Cliente
// inclusos) em vez de um mapa próprio — é a mesma fonte usada no resto do
// painel admin.
function _sigPapel(role) { return ROLES[role]?.label || role || '?'; }

// Rótulo de data/hora de um instante (epoch ms) fixo em America/Sao_Paulo —
// o relógio do dispositivo de quem está OLHANDO a tela não deve mudar o
// horário mostrado de uma assinatura ou foto: duas pessoas em fusos
// diferentes têm que ver exatamente o mesmo horário de Brasília.
function fmtDataHoraBR(epochMs, opts) {
  return new Date(epochMs).toLocaleString('pt-BR',
    { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', ...opts });
}

// Pra tela — mesmo HTML/visual de sempre, só que escapado (nome/papel vêm
// do usuário autenticado no momento de assinar, nunca de entrada livre de
// terceiros, mas escapar custa nada e fecha a brecha por padrão).
function sigTrailHtml(sigs) {
  if (!sigs || !sigs.length) return '';
  const anulados = _aceitesAnulados(sigs);
  const entries = sigs.map((s, i) => {
    const { icone } = _acaoInfo(s.action);
    const dt = fmtDataHoraBR(s.at);
    const hashCurto = (s.hash || '').slice(0, 6) || 'não verif.';
    return `${icone} <strong>${esc(s.by_name || s.by || '?')}</strong>${anulados.has(i) ? ' <strong style="color:#b91c1c">(aceite anulado)</strong>' : ''} · ${esc(_sigPapel(s.role))} · ${dt} `
      + `<code style="font-family:monospace;font-size:10px;background:#fff;border:1px solid #e2e8f0;border-radius:3px;padding:0 3px;color:#94a3b8">[${esc(hashCurto)}]</code>`;
  });
  return `<div style="font-size:11px;color:#94a3b8;margin-top:8px;padding:6px 10px;background:#f5f6fa;border-radius:6px;border-left:3px solid #e2e8f0;line-height:1.8;text-align:left">${entries.join(' <span style="color:#e2e8f0;padding:0 4px">|</span> ')}</div>`;
}

// Versão para card de lista (.card-trail do shared.css): uma entrada por
// linha, só a mais recente visível e "+N" para abrir as demais. O clique e
// as teclas dentro da trilha não chegam ao card (que abre o detalhe).
function sigTrailCardHtml(sigs) {
  if (!sigs || !sigs.length) return '';
  const anulados = _aceitesAnulados(sigs);
  const linha = (s, i, extra = '') => {
    const { icone } = _acaoInfo(s.action);
    const nome = s.by_name || s.by || '?';
    const hashCurto = (s.hash || '').slice(0, 6) || 'não verif.';
    return `<div class="trail-row"><span aria-hidden="true">${icone}</span><strong title="${esc(nome)}">${esc(nome)}</strong>`
      + (anulados.has(i) ? '<strong style="color:#b91c1c">(aceite anulado)</strong>' : '')
      + `<span>${esc(_sigPapel(s.role))}</span><span>${fmtDataHoraBR(s.at)}</span><code>[${esc(hashCurto)}]</code>${extra}</div>`;
  };
  const ult = sigs.length - 1;
  if (!ult) return `<div class="card-trail">${linha(sigs[0], 0)}</div>`;
  const anteriores = sigs.slice(0, ult).map((s, i) => linha(s, i)).reverse().join('');
  return `<details class="card-trail" onclick="event.stopPropagation()" onkeydown="event.stopPropagation()">`
    + `<summary title="Ver as ${ult + 1} assinaturas">${linha(sigs[ult], ult, `<span class="trail-mais">+${ult}</span>`)}</summary>${anteriores}</details>`;
}

// Pra PDF — texto puro, sem ícone: nenhuma biblioteca de PDF deste projeto
// embute fonte com emoji (só a Helvetica padrão), então o ícone vira um
// rótulo entre colchetes. Mesmo conteúdo (nome, papel, data, HMAC) da
// versão de tela — só o estilo de apresentação muda. Devolve uma linha de
// texto por assinatura; quem chama decide como quebrar/paginar.
// ── Validação do aceite (registro.html e preventiva.html) ──────────
// Evidências do aceite e alertas vindos do servidor (GET /pendentes): sem
// isto quem valida não tinha como notar o técnico assinando no lugar do
// tomador. Quem solicitou não aprova o próprio pedido (o servidor também
// recusa); para ele só aparece Rejeitar.
function valEvidenciaHtml(a) {
  const ev = a.evidencia || {};
  const alertas = (ev.alertas || []).map(t => `<div style="color:#b45309;font-weight:600">⚠ ${esc(t)}</div>`).join('');
  const geo = ev.geo && Number.isFinite(ev.geo.lat)
    ? `${ev.geo.lat.toFixed(5)}, ${ev.geo.lon.toFixed(5)} (${ev.geoSource === 'gps' ? 'GPS' : 'aproximada pelo IP'})` : 'não informada';
  const ua = String(ev.ua || '—');
  return `<div style="font-size:11px;color:var(--text-3);margin-top:8px;padding:8px;border-radius:8px;background:var(--bg);line-height:1.6">
      ${alertas}
      <div>IP do aceite: <code>${esc(ev.ip || '—')}</code> · Localização: ${esc(geo)}</div>
      <div title="${esc(ua)}">Aparelho: ${esc(ua.length > 90 ? ua.slice(0, 90) + '…' : ua)}</div>
    </div>`;
}
// Confirmação por WhatsApp (beta sem custo, auditoria 2026-11): só aparece
// quando o contrato tem um número cadastrado (ver aba Contratos). Sem API
// do WhatsApp — o supervisor abre o próprio WhatsApp, confere a mensagem
// do tomador contra o código mostrado aqui, e só então confirma.
function valWhatsappHtml(a) {
  const w = a.confirmacaoWhatsapp;
  if (!w) return '';
  if (w.confirmado) {
    return `<div style="font-size:12px;color:#16a34a;font-weight:600;margin-top:8px">✓ WhatsApp confirmado${w.confirmadoPor?.nome ? ' por ' + esc(w.confirmadoPor.nome) : ''}</div>`;
  }
  return `<div style="font-size:12px;margin-top:8px;padding:8px;border-radius:8px;background:#fffbeb;color:#92400e">
      Aguardando o código <strong>${esc(w.codigo)}</strong> no WhatsApp ${esc(w.numero)}.
      <button onclick="_valConfirmarWhatsapp('${esc(a.id)}')" style="margin-left:6px;padding:4px 10px;border:none;border-radius:6px;background:#92400e;color:#fff;font-weight:700;cursor:pointer;font-size:11px">Confirmar recebida</button>
    </div>`;
}
function valBotoesHtml(a) {
  const id = esc(a.id);
  const whatsappPendente = a.confirmacaoWhatsapp && !a.confirmacaoWhatsapp.confirmado;
  const aprovar = a.solicitadoPorVoce
    ? `<div style="flex:1;padding:10px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-3);text-align:center">Você solicitou: outro supervisor aprova</div>`
    : whatsappPendente
    ? `<div style="flex:1;padding:10px;border:1px dashed var(--border);border-radius:8px;font-size:12px;color:var(--text-3);text-align:center">Confirme o WhatsApp antes de aprovar</div>`
    : `<button onclick="_valAprovar('${id}')" style="flex:1;padding:10px;border:none;border-radius:8px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer">✓ Aprovar (travar)</button>`;
  return `<div style="display:flex;gap:8px;margin-top:10px">${aprovar}
        <button onclick="_valRejeitar('${id}')" style="flex:1;padding:10px;border:none;border-radius:8px;background:#dc2626;color:#fff;font-weight:700;cursor:pointer">✗ Rejeitar (reabrir)</button>
      </div>`;
}
window.valEvidenciaHtml = valEvidenciaHtml;
window.valWhatsappHtml = valWhatsappHtml;
window.valBotoesHtml = valBotoesHtml;

// Um "Aceite do cliente" seguido de "Aceite anulado" (antes de um novo
// aceite) foi rejeitado pelo supervisor: o PDF marca como ANULADO, para
// não parecer que o cliente aceitou um serviço que foi reaberto.
function _aceitesAnulados(sigs) {
  const anulados = new Set();
  let ultimo = -1;
  [...sigs].map((s, i) => ({ s, i })).sort((a, b) => (a.s.at || 0) - (b.s.at || 0)).forEach(({ s, i }) => {
    if (s.action === 'aceite_cliente') ultimo = i;
    else if (s.action === 'aceite_anulado' && ultimo >= 0) { anulados.add(ultimo); ultimo = -1; }
  });
  return anulados;
}
function sigTrailPdfLines(sigs) {
  if (!sigs || !sigs.length) return [];
  const anulados = _aceitesAnulados(sigs);
  return sigs.map((s, i) => {
    const { rotulo } = _acaoInfo(s.action);
    const dt = fmtDataHoraBR(s.at);
    const hash = (s.hash || '').slice(0, 8) || 'não verificado';
    return `[${rotulo}${anulados.has(i) ? ' — ANULADO' : ''}] ${s.by_name || s.by || '?'} · ${_sigPapel(s.role)} · ${dt} · HMAC ${hash}`;
  });
}

// ── Estado padrão de ações assíncronas ─────────────────────────────
// Bloqueia cliques duplicados, sinaliza aria-busy e restaura o rótulo original.
function setActionBusy(button, busy, label = 'Enviando…') {
  const btn = typeof button === 'string' ? document.querySelector(button) : button;
  if (!btn) return () => {};
  if (!busy) {
    const original = btn.dataset.busyOriginalHtml;
    if (original !== undefined) btn.innerHTML = original;
    if (btn.dataset.busyOriginalDisabled !== undefined)
      btn.disabled = btn.dataset.busyOriginalDisabled === '1';
    delete btn.dataset.busyOriginalHtml;
    delete btn.dataset.busyOriginalDisabled;
    delete btn.dataset.busy;
    btn.removeAttribute('aria-busy');
    btn.classList.remove('is-busy');
    return () => {};
  }
  if (btn.dataset.busy === '1') return () => setActionBusy(btn, false);
  btn.dataset.busy = '1';
  btn.dataset.busyOriginalHtml = btn.innerHTML;
  btn.dataset.busyOriginalDisabled = btn.disabled ? '1' : '0';
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.classList.add('is-busy');
  btn.replaceChildren();
  const spinner = document.createElement('span');
  spinner.className = 'action-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  btn.append(spinner, text);
  return () => setActionBusy(btn, false);
}

async function withActionBusy(button, label, task) {
  const restore = setActionBusy(button, true, label);
  try { return await task(); } finally { restore(); }
}

// Estado visual e semântico de abas; preserva a classe legada active.
function setTabSelected(button, selected) {
  const btn = typeof button === 'string' ? document.querySelector(button) : button;
  if (!btn) return;
  btn.classList.toggle('active', !!selected);
  btn.setAttribute('aria-selected', selected ? 'true' : 'false');
  btn.tabIndex = selected ? 0 : -1;
}
window.setActionBusy = setActionBusy;
window.withActionBusy = withActionBusy;
window.setTabSelected = setTabSelected;
function selectTab(container, activeTab) {
  const root = typeof container === 'string' ? document.querySelector(container) : container;
  if (!root) return;
  root.querySelectorAll('[role="tab"], .tab, .stab, .filter-pill, .scope-tab, .admin-tab, .period-pill').forEach(btn => {
    const key = btn.dataset.tab || btn.dataset.value || btn.getAttribute('data-tab');
    const selected = key ? key === activeTab : false;
    // Abas legadas sem data-tab usam o texto/posição; as páginas novas passam
    // data-tab e obtêm seleção semântica completa.
    if (key) setTabSelected(btn, selected);
  });
}
window.selectTab = selectTab;
const ROLES = {
  admin:       { label:'Administrador', icon:'👑', color:'#7c3aed',
                 modules:['chamados','registro','orcamento','relatorios','laudo','admin','preventiva','contratos','patrimonio','dashboard','qai','recebimento'],
                 canCreate:true, canEdit:true, canDelete:true, canViewPrices:true,
                 canApprove:true, canManageUsers:true },

  // SaaS: administra, dentro do(s) próprio(s) contrato(s), o que hoje só
  // o admin master faz — cadastra contrato e concede acesso aos papéis
  // abaixo (nunca a outro admin/admin_cliente; isso é exclusivo do master).
  admin_cliente: { label:'Admin Cliente', icon:'🗂️', color:'#9333ea',
                 modules:['chamados','registro','orcamento','relatorios','laudo','admin','preventiva','contratos','patrimonio','dashboard','qai','recebimento'],
                 canCreate:true, canEdit:true, canDelete:true, canViewPrices:true,
                 canApprove:true, canManageUsers:true },

  diretor:     { label:'Diretor',       icon:'🏢', color:'#0369a1',
                 modules:['chamados','registro','orcamento','relatorios','laudo','preventiva','contratos','patrimonio','dashboard','qai','recebimento'],
                 canCreate:true, canEdit:true, canDelete:true, canViewPrices:true,
                 canApprove:true, canManageUsers:false },

  supervisor:  { label:'Supervisor',    icon:'📌', color:'#0891b2',
                 modules:['chamados','registro','orcamento','relatorios','laudo','preventiva','contratos','patrimonio','dashboard','qai','recebimento'],
                 canCreate:true, canEdit:true, canDelete:true, canViewPrices:true,
                 canApprove:true, canManageUsers:false },

  gestor:      { label:'Gestor',        icon:'📊', color:'#0284c7',
                 modules:['chamados','registro','orcamento','relatorios','laudo','preventiva','contratos','patrimonio','dashboard','qai','recebimento'],
                 canCreate:false, canEdit:false, canDelete:false, canViewPrices:false,
                 canApprove:false, canManageUsers:false },

  tecnico:     { label:'Técnico',       icon:'🔧', color:'#059669',
                 modules:['chamados','registro','orcamento','preventiva','contratos','patrimonio','recebimento'],
                 canCreate:true, canEdit:false, canDelete:false, canViewPrices:false,
                 canApprove:false, canManageUsers:false },

  solicitante: { label:'Solicitante',   icon:'📋', color:'#d97706',
                 modules:['chamados'],
                 canCreate:true, canEdit:false, canDelete:false, canViewPrices:false,
                 canApprove:false, canManageUsers:false },
};

// Plano de módulos do tenant (SaaS — admin_cliente). A lista de módulos
// por plano é decidida e devolvida pelo SERVIDOR (ver GET /auth/me →
// modulosDoPlano, e MODULOS_DO_PLANO em authz.js no backend) — aqui é só
// uma CÓPIA pra UI (seletor + alerta de downgrade), nunca a fonte da
// restrição real. Se um módulo for adicionado a um plano no backend sem
// espelhar aqui, o pior caso é o alerta de downgrade ficar incompleto —
// a rota continua bloqueada do mesmo jeito, porque isso é decidido no
// servidor a cada request.
const ROTULO_MODULO_PLANO = {
  contratos: 'Contratos', chamados: 'Chamados', registro: 'Registro', preventiva: 'Preventiva',
  patrimonio: 'Patrimônio', relatorios: 'Relatórios', laudo: 'Laudo', orcamento: 'Orçamento',
  dashboard: 'Dashboard', qai: 'QAI', recebimento: 'Recebimento de Serviços',
};
const MODULOS_BASICA_UI   = ['contratos', 'chamados', 'registro', 'preventiva', 'patrimonio', 'relatorios'];
const MODULOS_AVANCADA_UI = [...MODULOS_BASICA_UI, 'laudo', 'orcamento', 'recebimento'];
const MODULOS_PREMIUM_UI  = [...MODULOS_AVANCADA_UI, 'dashboard', 'qai'];
const PLANOS = {
  basica:   { label: 'Básica',   modulos: MODULOS_BASICA_UI },
  avancada: { label: 'Avançada', modulos: MODULOS_AVANCADA_UI },
  premium:  { label: 'Premium',  modulos: MODULOS_PREMIUM_UI },
};
for (const p of Object.values(PLANOS)) p.modulosTexto = p.modulos.map(m => ROTULO_MODULO_PLANO[m]).join(', ');

// Módulos que o papel permite, intersectados com o que o PLANO do tenant
// libera (devolvido por GET /auth/me, já atualizado em user.modulosDoPlano
// por refreshCurrentUser/guardaDeModulo) — `null` em modulosDoPlano
// significa irrestrito (admin master, ou staff sob contrato sem dono
// admin_cliente), e aí só o papel decide, como sempre foi.
function modulosEfetivos(user) {
  let efetivo = ROLES[user?.role]?.modules || [];
  if (!user) return efetivo;
  if (user.modulosDoPlano != null) efetivo = efetivo.filter(m => user.modulosDoPlano.includes(m));
  // 3ª camada: módulos permitidos por USUÁRIO (ver GET /auth/me →
  // modulosPermitidos) — nunca amplia o que papel+plano já liberam, só
  // pode restringir mais. null = sem restrição extra (admin/admin_cliente,
  // ou staff sem override definido — igual sempre foi).
  if (user.modulosPermitidos != null) efetivo = efetivo.filter(m => user.modulosPermitidos.includes(m));
  return efetivo;
}

// ── HTTP client ───────────────────────────────────────────────────
async function _call(method, path, body, options = {}) {
  const token   = sessionStorage.getItem(SESSION_KEY);
  const headers = { 'Content-Type':'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options.operationId) headers['Idempotency-Key'] = options.operationId;
  // Timeout: em rede de campo instável, o fetch pode travar sem resolver
  // nem rejeitar. O AbortController garante que a chamada sempre termina.
  const ctrl = new AbortController();
  const abortExternal=()=>ctrl.abort();
  options.signal?.addEventListener('abort',abortExternal,{once:true});
  if(options.signal?.aborted)ctrl.abort();
  // 60s serve para tudo, MENOS leitura de PDF por IA: um pedido com muitas
  // páginas leva mais que isso, e abortar no meio desperdiça uma chamada
  // paga que já estava quase pronta. Só esta rota tem folga maior.
  const TIMEOUT_MS = path.startsWith('/orcamentos/importar-pdf') ? 180000 : 60000;
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${SMM_API_URL}/api${path}`, {
      method, headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  let json;
  try {
    json = await res.json();
  } catch(e) {
    // O servidor não devolveu JSON (erro interno, instabilidade do
    // serviço, etc.) — mensagem clara em vez do erro de parse cru.
    if (ctrl.signal.aborted) throw e;
    throw Object.assign(new Error(`O servidor não respondeu corretamente (status ${res.status}). Tente novamente em instantes.`), {status:res.status, code:'INVALID_RESPONSE', transient:res.status >= 500 || res.status === 429});
  }
  if (!res.ok || !json.ok) {
    const e = new Error(json.error || `Erro ${res.status}`);
    e.status = res.status;
    e.code = json.code || 'HTTP_ERROR'; e.ref = json.ref;
    const retry = res.headers.get('Retry-After');
    e.retryAfter = retry ? (Number.isFinite(Number(retry)) ? Number(retry)*1000 : Math.max(0,Date.parse(retry)-Date.now())) : 0;
    e.transient = res.status >= 500 || [408,429].includes(res.status);
    throw e;
  }

  // ── Avisos do servidor ────────────────────────────────────────────
  // Canal genérico: qualquer rota pode devolver `data._avisos` e a
  // mensagem aparece na tela, em QUALQUER módulo, sem que cada um
  // precise tratar. Hoje serve à detecção de foto repetida; amanhã
  // serve a outro aviso sem exigir mexer em cinco arquivos.
  //
  // É aviso, não erro: a gravação já aconteceu e a promessa resolve
  // normalmente. Só informa.
  try {
    const avisos = json.data && json.data._avisos;
    if (Array.isArray(avisos) && avisos.length && typeof showToast === 'function') {
      avisos.forEach((a, i) => {
        // Espaça as mensagens: dois toasts simultâneos se sobrepõem e o
        // segundo apaga o primeiro antes de ser lido.
        setTimeout(() => showToast('⚠️ ' + (a.texto || 'Aviso do servidor'), 9000), i * 600);
      });
      if (console && console.info) console.info('Avisos do servidor:', avisos);
    }
  } catch (e) { /* aviso nunca pode quebrar a chamada que já deu certo */ }

  return options.envelope ? json : json.data;
  } catch (e) {
    if (e.status) throw e;
    const timeout = ctrl.signal.aborted;
    throw Object.assign(new Error(timeout
      ? 'Tempo esgotado ao falar com o servidor. O envio não foi confirmado; tente novamente.'
      : 'Sem conexão com o servidor. Verifique a internet e tente de novo.'),
      {code:timeout?'TIMEOUT':'NETWORK_ERROR',transient:true});
  } finally { clearTimeout(timer); options.signal?.removeEventListener('abort',abortExternal); }
}
const API = {
  get:    p     => _call('GET',    p),
  post:   (p,b) => _call('POST',   p, b),
  patch:  (p,b) => _call('PATCH',  p, b),
  delete: p     => _call('DELETE', p),
};

let _outboxReady;
function getOutbox() {
  if (!_outboxReady) _outboxReady = new Promise((resolve,reject)=>{
    const init=()=>resolve(window.SGMOutbox.create({user:getCurrentUser,call:_call,api:SMM_API_URL,notify:showOutboxStatus}));
    if (window.SGMOutbox) {init();return;}
    const script=document.createElement('script'); script.src='outbox.js?v=20260929.2';
    script.onload=init; script.onerror=()=>{_outboxReady=null;reject(new Error('Não foi possível preparar os envios. Recarregue a página.'));};
    document.head.appendChild(script);
  });
  return _outboxReady;
}
function showOutboxStatus(event) {
  if (!getCurrentUser()) return;
  let button=document.getElementById('sgm-outbox-status');
  if (!button) {
    button=document.createElement('button');button.id='sgm-outbox-status';button.type='button';
    button.style.cssText='position:fixed;top:72px;right:8px;z-index:10010;max-width:85vw;padding:8px 12px;border:1px solid #94a3b8;border-radius:12px;background:white;color:#0f172a;font:12px sans-serif;box-shadow:0 2px 8px #0002';
    button.onclick=openPendingSends; document.body.appendChild(button);
  }
  button.hidden=false;
  button.textContent=event.state==='confirmed'?'✓ Confirmado no servidor':'Envios pendentes — '+(event.state==='sending'?'enviando…':'verificar');
  button.title=event.message||'';
  clearTimeout(button._hide);
  if(event.state==='confirmed') button._hide=setTimeout(async()=>{if(!(await (await getOutbox()).list()).length)button.hidden=true;},4000);
}
async function openPendingSends() {
  const outbox=await getOutbox(); const rows=await outbox.list();
  document.getElementById('sgm-pending-panel')?.remove();
  const panel=document.createElement('div');panel.id='sgm-pending-panel';
  panel.style.cssText='position:fixed;inset:10%;z-index:11000;background:white;color:#0f172a;padding:20px;border:2px solid #0369a1;border-radius:12px;overflow:auto;box-shadow:0 0 0 100vmax #0007;font:14px sans-serif';
  const title=document.createElement('h2');title.textContent='Envios pendentes neste aparelho';panel.appendChild(title);
  const help=document.createElement('p');help.textContent='Não limpe os dados do navegador. A pendência só é removida após a confirmação. Conflitos precisam ser comparados com a versão atual do servidor.';panel.appendChild(help);
  for (const row of rows) {
    const item=document.createElement('div');item.style.cssText='border-top:1px solid #ddd;padding:12px 0';
    const label=document.createElement('p'); label.textContent=row.entity+' — '+(row.error||row.state);item.appendChild(label);
    const exportButton=document.createElement('button');exportButton.textContent='Baixar cópia para revisão';exportButton.onclick=()=>{
      const url=URL.createObjectURL(new Blob([JSON.stringify(row.body,null,2)],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='pendencia-'+row.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
    }; item.appendChild(exportButton);
    if(row.state==='review' && row.entity.startsWith('preventiva:')) {
      const compare=document.createElement('button');compare.textContent='Comparar com servidor';
      compare.onclick=async()=>{
        compare.disabled=true;
        try {
          const current=await DB.getPreventiva(row.entity.slice('preventiva:'.length));
          const report={operacao:row.id,erro:row.error,pendencia:row.body,servidor:current};
          const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
          const a=document.createElement('a');a.href=url;a.download='comparacao-'+row.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
          label.textContent=row.entity+' — Versão local: '+(row.body?.record?._version??'operação incremental')+'; servidor: '+(current._version??0)+'. Cópias baixadas para revisão. Nada foi sobrescrito.';
        } catch(e){label.textContent='Não foi possível consultar o servidor: '+e.message;}
        finally {compare.disabled=false;}
      };
      item.appendChild(compare);
    }
    const remove=document.createElement('button');remove.textContent='Descartar pendência';remove.onclick=async()=>{
      if(confirm('Descartar definitivamente o trabalho não sincronizado deste item? Não pode ser desfeito. Isso não desfaz algo já gravado no servidor. Baixe uma cópia antes.')) {
        try {await outbox.discard(row.id);item.remove();} catch(e){label.textContent=e.message;}
      }
    };item.appendChild(remove);panel.appendChild(item);
  }
  const retry=document.createElement('button');retry.textContent='Reenviar itens sem conflito';retry.onclick=async()=>{retry.disabled=true;try{await outbox.retry(true);await openPendingSends();}finally{retry.disabled=false;}};
  const close=document.createElement('button');close.textContent='Fechar';close.onclick=()=>panel.remove();panel.append(retry,close);document.body.appendChild(panel);
}
async function reliableWrite(method,path,body,entity) {
  return (await getOutbox()).submit(method,path,body,entity);
}
function restoreLocalBytes(remote, local) {
  if (!remote || typeof remote!=='object') return remote;
  if (Array.isArray(remote)) return remote.map((item,i)=>restoreLocalBytes(item,local?.find?.(x=>x?.id && x.id===item?.id)||local?.[i]));
  const result={...remote};
  if (!result.dataUrl && local?.dataUrl && (!remote.id || remote.id===local.id)) result.dataUrl=local.dataUrl;
  for(const key of Object.keys(result)) if(result[key] && typeof result[key]==='object')result[key]=restoreLocalBytes(result[key],local?.[key]);
  return result;
}
async function retryPendingSends() {
  if(!getCurrentUser())return;
  try {const box=await getOutbox();const rows=await box.list();if(rows.length){showOutboxStatus({state:'pending'});await box.retry();}}
  catch(e){console.warn('Pendências:',e.message);}
}
window.addEventListener('online',retryPendingSends);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')retryPendingSends();});
setTimeout(retryPendingSends,1500);
setInterval(retryPendingSends,30000);

// ── Session ───────────────────────────────────────────────────────
let _currentUser = null;

function _decodeJWT(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    if (Date.now()/1000 > payload.exp) return null;
    return { id:payload.id, email:payload.email, role:payload.role,
             name:payload.name, picture:payload.picture };
  } catch { return null; }
}

function getCurrentUser() {
  if (_currentUser) return _currentUser;
  const token = sessionStorage.getItem(SESSION_KEY);
  if (!token) return null;
  _currentUser = _decodeJWT(token);
  return _currentUser;
}

// Bug corrigido aqui (vazamento entre empresas do SaaS): o dispositivo
// guarda os caches de registro/preventiva/chamados/etc. em localStorage
// (CACHES_DE_SESSAO), que SOBREVIVE ao fechar a aba — só era limpo no
// logout explícito (clique em "Sair"). Quem fecha a aba sem clicar em
// Sair (a maioria) e depois loga como OUTRA pessoa no MESMO navegador —
// um admin_cliente diferente, ou o próprio master testando uma conta
// nova — herdava, por um instante que podia parecer permanente, o que
// a pessoa anterior tinha deixado em cache, até algum fetch fresco
// sobrescrever. Agora compara com o e-mail da ÚLTIMA sessão: se for
// outra pessoa, limpa ANTES de guardar a nova sessão — nunca mostra um
// resquício de outra empresa na tela, mesmo por um instante.
const _ULTIMO_EMAIL_KEY = 'smm_last_logged_email';
function saveSession(token, user) {
  try {
    const ultimo = localStorage.getItem(_ULTIMO_EMAIL_KEY);
    const atual  = String(user?.email || '').toLowerCase();
    if (ultimo && atual && ultimo !== atual) limparCachesLocais();
    if (atual) localStorage.setItem(_ULTIMO_EMAIL_KEY, atual);
  } catch(e) {}
  sessionStorage.setItem(SESSION_KEY, token);
  _currentUser = user;
}

// Busca o papel/contrato atuais no servidor e atualiza a sessão em memória,
// sem exigir logout — o token (JWT) guarda o papel/contrato só do momento
// do login, e o backend já revalida a cada chamada, mas a TELA (menus,
// filtros por contrato) usava o valor congelado do token até isso existir.
// ── V13: guarda de página com confirmação no servidor ─────────────
// As guardas de cada página liam o JWT com _decodeJWT (atob puro, SEM
// verificar assinatura). Bastava editar sessionStorage com um token
// montado à mão para desbloquear a interface inteira, inclusive o painel
// admin. Isoladamente isso é cosmético — o requireAuth do backend relê o
// papel do banco — mas era o multiplicador das rotas que não checavam
// papel no servidor (corrigidas em V05/V06/V07/V21/V22).
//
// Uso nas páginas:  guardaDeModulo('registro').then(u => { if (u) iniciar(u); });
async function guardaDeModulo(modulo, destino = 'index.html') {
  const local = getCurrentUser();
  if (!local) { window.location.href = destino; return null; }
  let u = local;
  try {
    const servidor = await refreshCurrentUser();   // GET /auth/me
    if (servidor) u = servidor;
    // Se a rede falhar, segue com o papel local: o servidor continua
    // sendo a barreira real em cada chamada de API.
  } catch (e) {
    if ([401,403].includes(e.status)) { window.location.href = destino; return null; }
  }
  if (!u || !modulosEfetivos(u).includes(modulo)) {
    window.location.href = destino; return null;
  }
  return u;
}
window.guardaDeModulo = guardaDeModulo;


async function refreshCurrentUser() {
  try {
    const fresh = await API.get('/auth/me');
    if (fresh && _currentUser) {
      _currentUser = { ..._currentUser, role: fresh.role, contract: fresh.contract, active: fresh.active,
        modulosDoPlano: fresh.modulosDoPlano, modulosPermitidos: fresh.modulosPermitidos,
        empresaAtivaCnpj: fresh.empresaAtivaCnpj || '', empresasDisponiveis: fresh.empresasDisponiveis || [],
        chatHabilitado: !!fresh.chatHabilitado };
    }
    return _currentUser;
  } catch(e) {
    if ([401,403].includes(e.status)) { _currentUser = null; sessionStorage.removeItem(SESSION_KEY); throw e; }
    return _currentUser;
  }
}

// Troca a empresa ativa da sessão SEM logout — reemite o token já com o
// escopo (contract) da empresa escolhida (ver POST /auth/trocar-empresa).
// Reaproveita saveSession, mesma função usada no login — garante o mesmo
// tratamento de "e-mail diferente do último → limpa caches" (aqui nunca
// dispara, é o mesmo e-mail, só a empresa ativa muda).
async function trocarEmpresa(cnpj) {
  const data = await API.post('/auth/trocar-empresa', { cnpj: cnpj || '' });
  saveSession(data.token, data.user);
  return data.user;
}

// V20: o logout removia APENAS o token. Ficavam no localStorage os
// contratos (com preços e documentos), os registros com fotos, a lista de
// chamados, o cache de usuários e a whitelist inteira — com e-mails e
// papéis de toda a equipe. Em tablet compartilhado entre técnicos, cenário
// comum em campo, o próximo usuário lia tudo pelo DevTools.
//
// `smm_api_url` e `smm_client_id` são preservados: são configuração do
// dispositivo, não dado de usuário.
const CACHES_DE_SESSAO = [
  'smm_contracts', 'chamados_list', 'registro_records', 'prev_plans',
  'orcamento_quotes', 'smm_movimentacoes', 'smm_ordens_servico',
  'smm_users_cache', 'smm_whitelist_cache', 'sgm_chat_contrato',
];
function limparCachesLocais() {
  _cacheMemoria.clear();
  CACHES_DE_SESSAO.forEach(k => { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch(e) {} });
  try {
    Object.keys(localStorage)
      .filter(k => k.endsWith('_settings') || k.startsWith('smm_cache_'))
      .forEach(k => localStorage.removeItem(k));
  } catch(e) {}
}
window.limparCachesLocais = limparCachesLocais;

async function logout() {
  try {
    const pending=await (await getOutbox()).list();
    if(pending.length && !confirm(`Existem ${pending.length} envios pendentes. Eles continuarão neste aparelho e só serão reenviados ao entrar com esta mesma conta. Deseja sair?`))return;
  } catch(e) { if(!confirm('Não foi possível verificar os envios pendentes. Sair mesmo assim?'))return; }
  try { await DB.logout(); } catch(e) {}
  sessionStorage.removeItem(SESSION_KEY);
  limparCachesLocais();                 // V20
  _currentUser = null;
  window.location.href = 'index.html';
}

function can(p)         { const u=getCurrentUser(); return u ? !!(ROLES[u.role]||{})[p] : false; }
function hasModule(mod) { const u=getCurrentUser(); return u ? (ROLES[u.role]?.modules||[]).includes(mod) : false; }

// ── Google OAuth ──────────────────────────────────────────────────
// Client ID é configurado pelo admin e salvo no localStorage
const CLIENT_ID_KEY = 'smm_client_id';

// `empresaCnpj`: só usado quando o e-mail é Admin Cliente de mais de uma
// empresa (CNPJ diferente) — o servidor responde escolherEmpresa:true
// (sem token) na 1ª chamada sem isto; a tela de login reenvia com o CNPJ
// escolhido. Pra quem só tem 1 empresa (a grande maioria), nunca aparece.
async function loginWithGoogleToken(googleToken, empresaCnpj) {
  const data = await API.post('/auth/google', { googleToken, ...(empresaCnpj ? { empresaCnpj } : {}) });
  if (data.escolherEmpresa) return { escolherEmpresa: true, empresas: data.empresas || [] };
  saveSession(data.token, data.user);
  return data.user;
}

async function startGoogleLogin() {
  // ── O Client ID vem SEMPRE do servidor ───────────────────────────
  // O cache local é apenas fallback para rede indisponível — nunca a
  // fonte de verdade.
  //
  // Por que mudou: antes o cache era permanente ("se já existe, não
  // busca"). Isso era inofensivo enquanto o backend não validava o
  // audience do token. Com V01 corrigido, um Client ID antigo em cache
  // faria o Google emitir um token com `aud` errado e o servidor
  // recusaria o login — travando o usuário fora do sistema sem forma
  // óbvia de limpar (smm_client_id é preservado no logout de propósito,
  // justamente para servir de fallback offline).
  //
  // Trocar o Client ID no painel admin agora se propaga sozinho no
  // próximo login de cada dispositivo.
  let clientId = null;
  try {
    const res  = await fetch(`${SMM_API_URL}/api/auth/config/public`);
    const json = await res.json();
    if (json.ok && json.data.clientId) {
      clientId = json.data.clientId;
      localStorage.setItem(CLIENT_ID_KEY, clientId);
    }
  } catch(e) {
    // Rede fora: usa o último valor conhecido em vez de impedir o login.
    clientId = localStorage.getItem(CLIENT_ID_KEY);
  }
  if (!clientId) clientId = localStorage.getItem(CLIENT_ID_KEY);
  if (!clientId) {
    if (typeof showToast === 'function') showToast('Client ID nao disponivel. Contate o administrador.');
    return;
  }
  // Use standard OAuth2 implicit flow with token
  // Note: for new Google Cloud projects, ensure "Web application" type is selected
  // and the redirect URI is registered exactly as shown
  const base   = location.origin + location.pathname.replace(/\/[^/]*$/, '/');
  const redir  = base + 'auth-callback.html';
  const params = new URLSearchParams({
    client_id:              clientId,
    redirect_uri:           redir,
    response_type:          'token',
    scope:                  'openid email profile',
    include_granted_scopes: 'true',
    prompt:                 'select_account',
  });
  window.location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
}


const MS_CLIENT_ID_KEY = 'smm_ms_client_id';

async function loginWithMicrosoftToken(microsoftToken) {
  const data = await API.post('/auth/microsoft', { microsoftToken });
  saveSession(data.token, data.user);
  return data.user;
}

async function startMicrosoftLogin() {
  let msClientId = localStorage.getItem(MS_CLIENT_ID_KEY);
  if (!msClientId) {
    try {
      const res  = await fetch(`${SMM_API_URL}/api/auth/config/public`);
      const json = await res.json();
      if (json.ok && json.data.microsoftClientId) {
        msClientId = json.data.microsoftClientId;
        localStorage.setItem(MS_CLIENT_ID_KEY, msClientId);
      }
    } catch(e) {}
  }
  if (!msClientId) {
    if (typeof showToast === 'function') showToast('Login Microsoft nao configurado. Contate o administrador.');
    return;
  }
  const base  = location.origin + location.pathname.replace(/\/[^/]*$/, '/');
  const redir = base + 'auth-callback.html';
  // /common cobre contas pessoais (Hotmail/Outlook) e workspace (M365).
  // Fluxo implicito (token no fragmento), igual ao do Google. O state=ms
  // avisa o auth-callback qual provedor validar.
  const params = new URLSearchParams({
    client_id:     msClientId,
    response_type: 'token',
    redirect_uri:  redir,
    scope:         'User.Read',
    response_mode: 'fragment',
    prompt:        'select_account',
    state:         'ms',
  });
  window.location.href = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?' + params;
}

// Carrega Client IDs (Google e Microsoft) do backend silenciosamente ao iniciar
async function loadClientIdFromBackend() {
  // Sem atalho por cache: mantém o valor local alinhado ao do servidor.
  try {
    const res  = await fetch(`${SMM_API_URL}/api/auth/config/public`);
    const json = await res.json();
    if (json.ok && json.data) {
      if (json.data.clientId)          localStorage.setItem(CLIENT_ID_KEY, json.data.clientId);
      if (json.data.microsoftClientId) localStorage.setItem(MS_CLIENT_ID_KEY, json.data.microsoftClientId);
    }
  } catch(e) {}
}
// Executa ao carregar o script
loadClientIdFromBackend();

// Contato do admin (WhatsApp/e-mail) para quem não tem acesso pedir cadastro.
// Vem da rota PÚBLICA de config — não exige login. Cacheado em memória para
// não repetir a chamada. Retorna { whatsapp, email, nome } (campos podem vir
// vazios se o admin ainda não cadastrou).
let _adminContactCache = null;
async function getAdminContact() {
  if (_adminContactCache) return _adminContactCache;
  try {
    const res  = await fetch(`${SMM_API_URL}/api/auth/config/public`);
    const json = await res.json();
    if (json.ok && json.data && json.data.contact) {
      _adminContactCache = json.data.contact;
      return _adminContactCache;
    }
  } catch(e) {}
  return { whatsapp:'', email:'', nome:'' };
}

// ── Data API ──────────────────────────────────────────────────────
async function getCollectionPages(col, query = '') {
  const params = new URLSearchParams(query.replace(/^\?/, ''));
  // Chamadas explicitamente paginadas continuam devolvendo somente aquela página.
  if (params.has('limit') || params.has('offset') || !['chamados','registros','orcamentos','preventiva'].includes(col))
    return API.get(`/${col}${query || ''}`);
  params.set('limit', '100');
  const records = [], seen = new Set();
  let offset = 0, revision;
  for (;;) {
    params.set('offset', String(offset));
    const response = await _call('GET', `/${col}?${params}`, undefined, {envelope:true});
    if (!Array.isArray(response.data)) throw new Error('Lista inválida recebida do servidor.');
    if (offset === 0) revision = response.pagination?.revision;
    else if (revision !== undefined && revision !== response.pagination?.revision)
      throw new Error('Os dados foram atualizados durante a consulta. Recarregue a lista para obter todos os registros.');
    for (const record of response.data) {
      if (!seen.has(record.id)) { records.push(record); seen.add(record.id); }
    }
    const next = response.pagination?.nextOffset;
    if (response.pagination && next === null) return records;
    // Compatível com o backend anterior, que oferece limit/offset sem envelope.
    if (!response.pagination && response.data.length < 100) return records;
    const nextOffset = response.pagination ? next : offset + response.data.length;
    if (!Number.isInteger(nextOffset) || nextOffset <= offset || !response.data.length)
      throw new Error('Paginação inválida. Recarregue a lista.');
    offset = nextOffset;
  }
}
const DB = {
  // Coleções
  getAll:    (col, query='') => getCollectionPages(col, query),
  getRecord: (col, id) => API.get(`/${col}/${encodeURIComponent(id)}`),
  getPreventiva: id => API.get(`/preventiva/${encodeURIComponent(id)}`),
  setPreventivaCheck: (id,change) => reliableWrite('POST',`/preventiva/${encodeURIComponent(id)}/check`,change,'preventiva:'+id),
  save: async (col,r,effects) => {
    const response=await reliableWrite('POST',`/${col}?compact=1`,{record:r,...(effects?{effects}:{})},col+':'+r.id);
    if(response?.record) response.record=restoreLocalBytes(response.record,r);
    return response;
  },
  updateChamadoStatus: async (id, status) => {
    try { return await API.patch('/chamados/'+id+'/status', {status}); }
    catch(error) {
      if(!error.transient)throw error;
      try {
        const current=await API.get('/chamados/'+encodeURIComponent(id));
        if(current?.status===status)return {updated:true,chamado:current,reconciled:true};
      } catch(checkError) { console.warn('Não foi possível conferir o status do chamado:',checkError.message); }
      throw error;
    }
  },

  // Importação de pedido de orçamento em PDF. O servidor lê o arquivo com
  // IA e devolve um RASCUNHO conciliado com o catálogo do contrato — nada
  // é gravado nesta chamada.
  importarPedidoPdf: (contrato, pdf, respostas) =>
    API.post('/orcamentos/importar-pdf', { contrato, pdf, respostas }),
  // Etapa 4 (orçamentos v2): leitor de orçamentos PRONTOS. O TEXTO já foi
  // extraído no navegador (nunca o arquivo) — só chamado quando o parser
  // determinístico não reconheceu o documento.
  extrairOrcamentoTexto: (contratoId, nomeArquivo, texto) =>
    API.post('/orcamentos/extrair', { contratoId, nomeArquivo, texto }),
  // `itensAprovados` são os ÍNDICES dos itens aprovados, usados apenas na
  // aprovação parcial. Quem marca quais itens ficaram aprovados é o
  // servidor, a partir desses índices.
  updateOrcamentoStatus: (id, status, itensAprovados) =>
    API.patch(`/orcamentos/${id}/status`, { status, itensAprovados }),

  // Etapa 5 (orçamentos v2): importação em blocos. Nenhuma delas manda o
  // arquivo — só os orçamentos já lidos/revisados na grade da Etapa 4.
  iniciarImportacao: (contratoId, totalOrcamentos, totalItens, origem) =>
    API.post('/orcamentos/importar/iniciar', { contratoId, totalOrcamentos, totalItens, origem }),
  enviarBlocoImportacao: (loteId, indice, modo, orcamentos) =>
    API.post('/orcamentos/importar/bloco', { loteId, indice, modo, orcamentos }),
  concluirImportacao: (loteId) => API.post('/orcamentos/importar/concluir', { loteId }),
  cancelarImportacao: (loteId) => API.post('/orcamentos/importar/cancelar', { loteId }),
  listarImportacoes: (contrato) => API.get(`/orcamentos/importar?contrato=${encodeURIComponent(contrato)}`),
  desfazerImportacao: (loteId) => API.delete(`/orcamentos/importar/${encodeURIComponent(loteId)}`),
  getIndicadoresOrcamentos: (contrato, estabelecimento, de, ate) =>
    API.get(`/orcamentos/indicadores?contrato=${encodeURIComponent(contrato)}`
      + (estabelecimento ? `&estabelecimento=${encodeURIComponent(estabelecimento)}` : '')
      + (de ? `&de=${encodeURIComponent(de)}` : '')
      + (ate ? `&ate=${encodeURIComponent(ate)}` : '')),

  // Equivalências de termo → serviço(s) do catálogo, por contrato.
  // Gravam a decisão do usuário para a IA não repetir a pergunta.
  getEquivalencias:    (c)      => API.get(`/contratos/${encodeURIComponent(c)}/equivalencias`),
  saveEquivalencias:   (c, eq)  => API.post(`/contratos/${encodeURIComponent(c)}/equivalencias`, { equivalencias: eq }),
  removeEquivalencia:  (c, t)   => API.delete(`/contratos/${encodeURIComponent(c)}/equivalencias/${encodeURIComponent(t)}`),
  delete:    (col, id) => API.delete(`/${col}/${id}`),

  // Usuários e whitelist
  getUsers:           () => API.get('/users'),
  getTechnicians:     () => API.get('/technicians'),
  updateUserRole:     (id, role)  => API.patch(`/users/${id}/role`, { role }),
  setUserActive:      (id, active) => API.patch(`/users/${id}/active`, { active }),
  deactivateUser:     id          => API.delete(`/users/${id}`),
  getWhitelist:       ()          => API.get('/whitelist'),
  // `extra` carrega limiteContratos/franquiaFotosMes — só usado quando r
  // é 'admin_cliente' (franquia de contratos/fotos, ver foto-cota.js no
  // backend); para os demais papéis o servidor exige `c` com ao menos 1
  // contrato, nunca aceitando "nenhum = todos" por omissão.
  addWhitelist:       (e,r,n,c,extra)   => API.post('/whitelist', { email:e, role:r, name:n, contract:c||null, ...(extra||{}) }),
  removeWhitelist:    email       => API.delete(`/whitelist/${encodeURIComponent(email)}`),

  // Contratos
  getContratos:       (query='') => API.get(`/contratos${query || ''}`),
  getContrato:        id => API.get(`/contratos/id/${encodeURIComponent(id)}`),
  saveContrato:       c     => reliableWrite('POST','/contratos',{contrato:c},'contratos:'+c.id),
  deleteContrato:     id    => API.delete(`/contratos/${id}`),

  // Responsáveis de estabelecimento (whitelist p/ assinatura do cliente)
  getResponsaveis:    ()    => API.get('/responsaveis'),
  saveResponsavel:    r     => API.post('/responsaveis', r),
  deleteResponsavel:  id    => API.delete(`/responsaveis/${id}`),

  // Assinatura do cliente por estabelecimento
  solicitarAssinaturaCliente: p  => API.post('/assinatura-cliente/solicitar', p),
  assinaturasCliente:         () => API.get('/assinatura-cliente'),
  assinaturasPendentes:       () => API.get('/assinatura-cliente/pendentes'),
  aprovarAssinatura:          id => API.post(`/assinatura-cliente/${id}/aprovar`, {}),
  rejeitarAssinatura:  (id,motivo) => API.post(`/assinatura-cliente/${id}/rejeitar`, { motivo }),
  cancelarAssinatura:  (id,motivo) => API.post(`/assinatura-cliente/${id}/cancelar`, { motivo }),
  confirmarWhatsapp:          id => API.post(`/assinatura-cliente/${id}/confirmar-whatsapp`, {}),

  // Laudos / relatórios de vistoria
  gerarLaudoTexto:    p     => API.post('/laudo/gerar-texto', p),
  getLaudos:          ()    => API.get('/laudos'),
  getLaudo:           id    => API.get(`/laudos/${id}`),
  saveLaudo: async l => restoreLocalBytes(await reliableWrite('POST','/laudos?compact=1',{laudo:l},'laudos:'+l.id),l),
  deleteLaudo:        id    => API.delete(`/laudos/${id}`),

  // Movimentações
  getMovimentacoes:   (query='') => API.get(`/movimentacoes${query || ''}`),
  getMovimentacao:    id => API.get('/movimentacoes/' + encodeURIComponent(id)),
  saveMovimentacao: async m => {const r=await reliableWrite('POST','/movimentacoes',{movimentacao:m},'movimentacoes:'+m.id);if(r?.movimentacao)r.movimentacao=restoreLocalBytes(r.movimentacao,m);return r;},
  updateMovimentacao: async m => {const r=await reliableWrite('PATCH','/movimentacoes/'+m.id,{movimentacao:m},'movimentacoes:'+m.id);if(r?.movimentacao)r.movimentacao=restoreLocalBytes(r.movimentacao,m);return r;},
  deleteMovimentacao: id    => API.delete('/movimentacoes/' + id),
  updateMovStatus:    (id, status, motivoRejeicao) =>
                              reliableWrite('PATCH',`/movimentacoes/${id}/status`, { status, motivoRejeicao },'movimentacoes:'+id),

  // Contagem de recorrência de manutenção no mês, por TAG+contrato (aviso
  // não bloqueante em registro.html). Chama `_call` direto, não `API.get`,
  // pra poder repassar `signal` e permitir cancelar a consulta anterior.
  recorrenciaRegistro: (contrato, tag, mes, excluirId, signal) => _call('GET',
    `/registros/recorrencia?contrato=${encodeURIComponent(contrato)}&tag=${encodeURIComponent(tag)}&mes=${encodeURIComponent(mes)}`
    + (excluirId ? `&excluirId=${encodeURIComponent(excluirId)}` : ''),
    undefined, { signal }),

  // Alerta não-bloqueante de duplicidade: chamado aberto e orçamento
  // aprovado pra mesma TAG podem gerar duas O.S. pro mesmo equipamento.
  conflitoTagOS: (contrato, tag, excluirId, signal) => _call('GET',
    `/ordens-servico/conflito-tag?contrato=${encodeURIComponent(contrato)}&tag=${encodeURIComponent(tag)}`
    + (excluirId ? `&excluirId=${encodeURIComponent(excluirId)}` : ''),
    undefined, { signal }),

  // Relógio do servidor (Etapa 3) — now (epoch) e hoje (YYYY-MM-DD,
  // America/Sao_Paulo). Fonte de verdade da data de execução do registro.
  getTempo:           ()    => API.get('/tempo'),

  // Textos padrão sugeridos pro campo descrição do chamado (Etapa 7).
  getTextosPadraoChamado:    (contrato) => API.get(`/textos-padrao-chamado?contrato=${encodeURIComponent(contrato)}`),
  getTextosPadraoPendentes:  (contrato) => API.get(`/textos-padrao-chamado?contrato=${encodeURIComponent(contrato)}&status=pendente`),
  proporTextoPadraoChamado:  (contrato, texto) => API.post('/textos-padrao-chamado', { contrato, texto }),
  aprovarTextoPadraoChamado: (id) => API.patch(`/textos-padrao-chamado/${id}/aprovar`, {}),
  rejeitarTextoPadraoChamado:(id) => API.patch(`/textos-padrao-chamado/${id}/rejeitar`, {}),

  // Ordens de serviço
  getOrdens:          ()    => API.get('/ordens-servico'),
  getOrdensByChamado: id    => API.get(`/ordens-servico/chamado/${id}`),
  saveOrdem:          o     => API.post('/ordens-servico', { ordem:o }),
  iniciarOrdem:       id    => API.patch(`/ordens-servico/${id}/iniciar`, {}),
  concluirOrdem:      (id, registroId) => reliableWrite('PATCH',`/ordens-servico/${id}/concluir`, { registroId },'ordens-servico:'+id),

  // Machine DB
  getMachineDB:       ()    => API.get('/machine-db'),
  saveMachineDB:      data  => API.post('/machine-db', { machineDb:data }),

  // Config e stats
  getConfig:          ()    => API.get('/config'),
  saveConfig:         cfg   => API.post('/config', { config:cfg }),
  getAdminContact:    ()    => API.get('/auth/admin-contact'),
  saveAdminContact:   c     => API.post('/auth/admin-contact', c),
  getPrestadoraConfig:()    => API.get('/config/prestadora'),
  // "Minha Empresa" (SaaS): dados da própria prestadora, só para admin_cliente
  // — o admin master continua usando getConfig/saveConfig (global, de sempre).
  // Prompt-base dos laudos: do sistema (admin) ou da empresa (admin_cliente).
  getLaudoPrompt:     ()    => API.get('/config/laudo-prompt'),
  saveLaudoPrompt:    prompt => API.post('/config/laudo-prompt', { prompt }),
  getMinhaEmpresa:    ()    => API.get('/config/minha-empresa'),
  saveMinhaEmpresa:   cfg   => API.post('/config/minha-empresa', { config:cfg }),
  // Assistente (chat): config por empresa e conversa. Admin master informa
  // email+cnpj da linha admin_cliente; admin_cliente vê a própria empresa.
  getChatEmpresa:     (email, cnpj) => API.get('/chat/empresa' + (email ? '?' + new URLSearchParams({ email, cnpj: cnpj || '' }) : '')),
  salvarChatEmpresa:  body  => API.patch('/chat/empresa', body),
  getChatContexto:    ()    => API.get('/chat/contexto'),
  enviarChatMensagem: body  => API.post('/chat/mensagem', body),
  // Curadoria de termos que o assistente não achou (admin da empresa).
  getChatTermos:      (email, cnpj) => API.get('/chat/termos' + (email ? '?' + new URLSearchParams({ email, cnpj: cnpj || '' }) : '')),
  salvarChatSinonimo: body  => API.post('/chat/sinonimos', body),
  removerChatSinonimo: body => API.post('/chat/sinonimos/remover', body),
  ignorarChatTermo:   body  => API.post('/chat/termos/ignorar', body),
  getStats:           ()    => API.get('/stats'),
  ping:               ()    => API.get('/../ping').then(()=>true).catch(()=>false),

  // Auditoria formal
  getAuditLog:        (filters={}) => API.get('/audit?' + new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([,v])=>v))).toString()),
  getAuditSummary:    ()           => API.get('/audit/summary'),
  verificarTrilha:    ()           => API.get('/audit/verificar'),
  getExpiredAccess:   (days=90)    => API.get(`/audit/expired-access?days=${days}`),
  revokeUserSession:  (userId)     => API.delete(`/users/${userId}/session`),
  logout:             ()           => API.post('/auth/logout', {}),
  trocarEmpresa:      (cnpj)       => trocarEmpresa(cnpj),

  // Assinaturas digitais
  sign:         (recordId, action, module) => API.post('/sign', { recordId, action, module }),
  getSignatures:(recordId)                 => API.get(`/sign/${recordId}`),
  verifySignatures:(recordId)              => API.get(`/sign/${recordId}/verify`),

  // Técnico dono/atribuído anexa foto (assinada) a um registro já criado
  addRegistroFoto: async (id,photo,local) => {
    const r=await reliableWrite('POST',`/registros/${id}/foto`,{photo},'registros:'+id);
    if(r?.record)r.record=restoreLocalBytes(r.record,{...(local||{}),photos:[...(local?.photos||[]),photo]});
    return r;
  },

  // Upload incremental de UMA foto de preventiva (por equipamento), sem
  // reenviar o plano inteiro
  addPreventivaFoto: async (id,ei,photo) => {const r=await reliableWrite('POST',`/preventiva/${id}/equip/${ei}/foto`,{photo},'preventiva:'+id);if(r?.photo)r.photo=restoreLocalBytes(r.photo,photo);return r;},

  // Remoção incremental e determinística de UMA foto de preventiva
  delPreventivaFoto: (id, ei, photoId) => reliableWrite('DELETE',`/preventiva/${id}/equip/${ei}/foto/${encodeURIComponent(photoId)}`,null,'preventiva:'+id),

  // Fotos do estabelecimento (plano com fotos por estabelecimento)
  addPreventivaFotoUnidade: async (id,estabelecimento,photo) => {const r=await reliableWrite('POST',`/preventiva/${id}/foto-unidade`,{estabelecimento,photo},'preventiva:'+id);if(r?.photo)r.photo=restoreLocalBytes(r.photo,photo);return r;},
  delPreventivaFotoUnidade: (id, photoId) => reliableWrite('DELETE',`/preventiva/${id}/foto-unidade/${encodeURIComponent(photoId)}`,null,'preventiva:'+id),
  // Inclui no plano os equipamentos novos do cadastro (contrato com franquia).
  // Direto, sem fila: só faz sentido com o servidor respondendo.
  // Checklist por família: respostas por item e foto da não conformidade.
  setPreventivaRespostas: (id, body) => reliableWrite('POST',`/preventiva/${encodeURIComponent(id)}/respostas`,body,'preventiva:'+id),
  // Visão por grupo: { itens:[{tag,itemId,r,obs?,lote?,confirmadoCritico?}], grupo? } — várias TAGs, uma gravação.
  salvarRespostasLote: (id, body) => reliableWrite('POST',`/preventiva/${encodeURIComponent(id)}/respostas-lote`,body,'preventiva:'+id),
  addPreventivaFotoNC: async (id,tag,itemId,photo) => {const r=await reliableWrite('POST',`/preventiva/${id}/foto-nc`,{tag,itemId,photo},'preventiva:'+id);if(r?.photo)r.photo=restoreLocalBytes(r.photo,photo);return r;},
  delPreventivaFotoNC: (id, photoId) => reliableWrite('DELETE',`/preventiva/${id}/foto-nc/${encodeURIComponent(photoId)}`,null,'preventiva:'+id),
  getChecklistPadrao: () => API.get('/checklists/padrao'),
  sincronizarPreventiva: id => API.post(`/preventiva/${id}/sincronizar-equipamentos`, {}),

  // ── QAI (Qualidade do Ar Interior) ────────────────────────────────
  // Rotas próprias em /api/qai, fora do CRUD genérico acima — RBAC do
  // backend já restringe tudo a gestor pra cima (authz.GESTOR_ACIMA).
  getSensoresQai:     (contrato) => API.get(`/qai/sensores${contrato ? '?contrato='+encodeURIComponent(contrato) : ''}`),
  getSensorQai:       id         => API.get(`/qai/sensores/${encodeURIComponent(id)}`),
  saveSensorQai:      dados      => API.post('/qai/sensores', dados),
  updateSensorQai:    (id,dados) => API.patch(`/qai/sensores/${encodeURIComponent(id)}`, dados),
  deleteSensorQai:    id         => API.delete(`/qai/sensores/${encodeURIComponent(id)}`),
  restaurarSensorQai: id         => API.post(`/qai/sensores/${encodeURIComponent(id)}/restaurar`, {}),
  testarConexaoQai:   id         => API.post(`/qai/sensores/${encodeURIComponent(id)}/testar-conexao`, {}),
  ativarSensorQai:    id         => API.post(`/qai/sensores/${encodeURIComponent(id)}/ativar`, {}),
  desativarSensorQai: id         => API.post(`/qai/sensores/${encodeURIComponent(id)}/desativar`, {}),
  sincronizarSensorQai: id       => API.post(`/qai/sensores/${encodeURIComponent(id)}/sincronizar`, {}),
  getLeiturasQai:     (id,q='')  => API.get(`/qai/sensores/${encodeURIComponent(id)}/leituras${q}`),
  // Fase 2/3 — Estatísticas: agregados já calculados no servidor (nunca
  // o histórico cru) + um recorte pequeno pro gráfico (serieTemporal).
  getEstatisticasQai: (id,q='')  => API.get(`/qai/sensores/${encodeURIComponent(id)}/estatisticas${q}`),
  // Fase 5 — comparação interno (sensor) x externo (clima): mesmos
  // parâmetros de inicio/fim/periodo de getEstatisticasQai.
  getComparacaoQai:   (id,q='')  => API.get(`/qai/sensores/${encodeURIComponent(id)}/comparacao${q}`),
  // Fase 4b — alerta de previsão: olha pra FRENTE (dias que ainda vão
  // acontecer), por isso não usa inicio/fim/periodo — só "dias" (padrão
  // do servidor: 3, teto: 7).
  getAlertaClimaQai:  (id,dias)   => API.get(`/qai/sensores/${encodeURIComponent(id)}/alerta-clima${dias ? '?dias='+encodeURIComponent(dias) : ''}`),
  getAparelhosQai:    id         => API.get(`/qai/sensores/${encodeURIComponent(id)}/aparelhos`),
  // opts.incluirExcluidos: abas Ativos/Inativos/Excluídos em qai.html
  // buscam tudo numa chamada só e filtram no cliente — sem o parâmetro,
  // comportamento idêntico a antes (sensor excluído nunca aparece).
  getDashboardQai:    (contrato, opts={}) => API.get(`/qai/dashboard${contrato ? '?contrato='+encodeURIComponent(contrato) : ''}${opts.incluirExcluidos ? (contrato?'&':'?')+'incluirExcluidos=1' : ''}`),
  getLocaisQai:       (contrato) => API.get(`/qai/locais?contrato=${encodeURIComponent(contrato)}`),
  // Configuração de local (Fase 1 — Estatísticas QAI): lat/long/fuso/
  // diurno-noturno por (contrato, estabelecimento). Escrita é POST
  // (upsert), sem verbo PUT no helper API — mesmo padrão de
  // restaurarSensorQai/ativarSensorQai acima.
  getConfigLocalQai:    (contrato, estabelecimento) => API.get(`/qai/config-local?contrato=${encodeURIComponent(contrato)}${estabelecimento ? '&estabelecimento='+encodeURIComponent(estabelecimento) : ''}`),
  salvarConfigLocalQai: dados => API.post('/qai/config-local', dados),

  // Cadastro complementar de recinto — recurso experimental por contrato
  // (ver contratos.html); contrato sem o recurso ligado devolve 422.
  getRecintosQai:    (contrato) => API.get(`/qai/recintos?contrato=${encodeURIComponent(contrato)}`),
  salvarRecintoQai:  dados      => API.post('/qai/recintos', dados),

  // Config com vigência (limites, tolerâncias, parâmetros) — Etapa 2.
  getConfigQai: (contrato, estabelecimento, recinto, instante) =>
    API.get(`/qai/config?contrato=${encodeURIComponent(contrato)}`
      + (estabelecimento ? `&estabelecimento=${encodeURIComponent(estabelecimento)}` : '')
      + (recinto ? `&recinto=${encodeURIComponent(recinto)}` : '')
      + (instante ? `&instante=${encodeURIComponent(instante)}` : '')),
  salvarConfigQai: dados => API.post('/qai/config', dados),
  getHistoricoConfigQai: (contrato, nivel, estabelecimento, recinto) =>
    API.get(`/qai/config/historico?contrato=${encodeURIComponent(contrato)}&nivel=${encodeURIComponent(nivel)}`
      + (estabelecimento ? `&estabelecimento=${encodeURIComponent(estabelecimento)}` : '')
      + (recinto ? `&recinto=${encodeURIComponent(recinto)}` : '')),

  // Clima externo efetivo agora (sensor > remoto > nenhum) — Etapa 3.
  getClimaExternoQai: (contrato, estabelecimento) =>
    API.get(`/qai/clima-externo?contrato=${encodeURIComponent(contrato)}&estabelecimento=${encodeURIComponent(estabelecimento)}`),

  // Modelo de referência e avaliação sob demanda — Etapa 4.
  getModeloQai: (contrato, estabelecimento, recinto, grandeza) =>
    API.get(`/qai/modelo?contrato=${encodeURIComponent(contrato)}&estabelecimento=${encodeURIComponent(estabelecimento)}&recinto=${encodeURIComponent(recinto)}&grandeza=${encodeURIComponent(grandeza)}`),
  recalcularModeloQai: dados => API.post('/qai/modelo/recalcular', dados),
  avaliarAnaliseQai: dados => API.post('/qai/analise/avaliar', dados),

  // Verificação de eficácia (Etapa 6) — roda o ciclo na hora, sem
  // esperar o timer de fundo.
  executarVerificacoesQai: () => API.post('/qai/verificacoes/executar', {}),

  // O.S. de melhoria estrutural (Etapa 7).
  getOsEstruturalQai: (contrato) => API.get(`/qai/os-estrutural?contrato=${encodeURIComponent(contrato)}`),
  avancarAnaliseOsEstruturalQai: id => API.post(`/qai/os-estrutural/${encodeURIComponent(id)}/avancar-analise`, {}),
  validarRtOsEstruturalQai: (id, dados) => API.post(`/qai/os-estrutural/${encodeURIComponent(id)}/validar-rt`, dados),
  iniciarOsEstruturalQai: id => API.post(`/qai/os-estrutural/${encodeURIComponent(id)}/iniciar`, {}),
  concluirOsEstruturalQai: id => API.post(`/qai/os-estrutural/${encodeURIComponent(id)}/concluir`, {}),
  encerrarOsEstruturalQai: id => API.post(`/qai/os-estrutural/${encodeURIComponent(id)}/encerrar`, {}),

};

// ── Inventário de equipamentos por contrato ────────────────────────
// Fonte única: contrato.equipamentos, vindo sempre fresco do backend
// via DB.getContratos() (ver populateContractDropdowns* de cada módulo),
// cacheado em smm_contracts. Nunca cai pro "banco de equipamentos"
// embutido/importado em lote (.xlsx) — removido na auditoria de 2026-10
// por ser um blob global sem dono/tenant, nunca purgado, que podia
// vazar equipamento de um contrato apagado/reaproveitado pra outro
// tenant (mesmo achado corrigido no backend em machine_db).
// Lista de contratos das telas. O servidor já devolve só o que o usuário pode
// ver: nunca refiltrar pelo vínculo do usuário aqui. Sem conexão, usa a última
// lista guardada neste aparelho, com aviso.
async function carregarContratosDaTela() {
  try {
    const contratos = await DB.getContratos();
    safeLocalStorageSetJSON('smm_contracts', contratos, { stripBinaries: true });
    return contratos;
  } catch (e) {
    const guardados = e.transient ? safeLocalStorageGetJSON('smm_contracts', []) : [];
    if (typeof showToast === 'function') showToast(`⚠️ Não foi possível carregar os contratos: ${e.message}${guardados.length ? ' Usando a última lista guardada neste aparelho.' : ''}`, 6000);
    return guardados;
  }
}
window.carregarContratosDaTela = carregarContratosDaTela;
function getEffDB() {
  const db = {};
  try {
    const contracts = safeLocalStorageGetJSON('smm_contracts', []);
    contracts.forEach(c => {
      if (c.numero && Array.isArray(c.equipamentos)) {
        db[c.numero] = c.equipamentos;
      }
    });
  } catch(e) {}
  return db;
}

// ── Ciclo de vida dos equipamentos ────────────────────────────────
// Compatibilidade com inventários antigos: ausência de status equivale a
// operante, exceto quando o legado trazia `_inativo`.
// TAG numérica canônica: zeros à esquerda não criam uma segunda identidade.
// O limite de quatro dígitos também é aplicado no campo de entrada.
function normalizarTagNumero(valor) {
  const digitos = String(valor ?? '').replace(/\D/g, '').slice(0, 4);
  return digitos.replace(/^0+(?=\d)/, '');
}
window.normalizarTagNumero = normalizarTagNumero;
function statusEquipamento(equipamento) {
  const informado = String(equipamento?.status || '').trim().toLowerCase();
  if (informado === 'operante') return 'operante';
  if (/^(baixad|inoper|inativ)/.test(informado)) return 'baixado/inoperante';
  if (/^(desmont|desinstal|realoc)/.test(informado)) return 'desmontado/inoperante';
  if (informado) return informado;
  return equipamento?._inativo ? 'baixado/inoperante' : 'operante';
}
function equipamentoOperante(equipamento) {
  return statusEquipamento(equipamento) === 'operante' && equipamento?._inativo !== true;
}
function encontrarEquipamento(contrato, tag) {
  const alvo = normalizarTagNumero(tag);
  if (!alvo) return null;
  return (getEffDB()[contrato] || []).find(e => normalizarTagNumero(e?.tag) === alvo) || null;
}
function textoStatusEquipamento(equipamento) {
  const status = statusEquipamento(equipamento);
  return status === 'operante' ? 'operante' : status;
}
window.statusEquipamento = statusEquipamento;
window.equipamentoOperante = equipamentoOperante;
window.encontrarEquipamento = encontrarEquipamento;
window.textoStatusEquipamento = textoStatusEquipamento;
// ── Família de equipamento (cópia de smm-backend src/familias.js) ──
// Só para avisos na prévia da importação: o servidor recalcula a família
// ao gravar. test/_scratch-familias.js (backend) compara as duas tabelas.
// <familias>
const _REGRAS_FAMILIA = [
  ['climatizacao', /\bSPLIT\b|HI ?-?WALL|PISO ?-?TETO|CASSETE|CORTINA DE AR|AR CONDICIONADO|\bACJ\b|JANELEIRO|\bVRF\b|FAN ?-?COIL|SELF ?-?CONTAINED|CHILLER|CLIMATIZADOR/],
  ['refrigeracao', /GELADEIRA|FREEZER|FRIGOBAR|REFRIGERADOR|EXPOSITOR|CAMARA FRIA|CONSERVADORA|BALCAO REFRIGERADO/],
  ['agua', /BEBEDOURO|PURIFICADOR|GELAGUA/],
  ['jardinagem', /SOPRADOR|CORTADOR DE GRAMA|ROCADEIRA|MOTOSSERRA|APARADOR DE GRAMA/],
  ['limpeza', /ENCERADEIRA|ALTA PRESSAO|LAVA ?-?JATO|ASPIRADOR|EXTRATORA|VAPORIZADOR/],
  ['lavanderia', /LAVAR ROUPA|LAVADORA DE ROUPA|TANQUINHO|LAVA ?-?LOUCA|SECADORA|CENTRIFUGA/],
  ['coccao_gas', /FOGAO|\bGAS\b/],
  ['coccao_eletrica', /FORNO|MICRO ?-?ONDAS|SANDUICHEIRA|PIPOQUEIRA|CAFETEIRA|ALGODAO DOCE|AIR ?FRYER|FRITADEIRA|CHAPA|GRILL|TORRADEIRA|CHALEIRA|ESTUFA/],
  ['processamento_alimentos', /LIQUIDIFICADOR|PICADOR|PROCESSADOR|EXTRATOR DE SUCO|SUQUEIRA|BATEDEIRA|TRITURADOR|MOEDOR|ESPREMEDOR|FATIADOR|AMASSADEIRA|DESCASCADOR/],
  ['pesagem', /BALANCA/],
];
function familiaDoTipo(tipo) {
  const t = String(tipo ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const regra = _REGRAS_FAMILIA.find(([, re]) => re.test(t));
  return regra ? regra[0] : 'outros';
}
// </familias>
window.familiaDoTipo = familiaDoTipo;
// ── Checklist por família (cópia de smm-backend src/checklists.js) ──
// Só para exibir: o servidor escolhe a lista, valida as respostas e conclui
// os níveis. test/_scratch-checklists.js (backend) compara as duas cópias.
// <checklist-familia>
const NOMES_CHECKLIST = { geral: 'Geral', refrigeracao: 'Refrigeração', agua: 'Água', coccao_gas: 'Cocção a gás',
  coccao_eletrica: 'Cocção elétrica', processamento_alimentos: 'Processamento de alimentos',
  lavanderia: 'Lavanderia', limpeza: 'Limpeza', pesagem: 'Pesagem', jardinagem: 'Jardinagem' };
const _tipoChecklist = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const _COCCAO_SO_ELETRICA = /MICRO ?-?ONDAS|SANDUICHEIRA|CAFETEIRA|AIR ?FRYER|TORRADEIRA|CHALEIRA/;
function familiaInformadaChecklist(v) {
  const t = _tipoChecklist(v).replace(/[^A-Z]+/g, ' ').trim();
  if (!t) return '';
  return Object.keys(NOMES_CHECKLIST).find(f => t === f.toUpperCase().replace(/_/g, ' ') || t === _tipoChecklist(NOMES_CHECKLIST[f])) || '';
}
function familiaChecklist(eq) {
  const manual = familiaInformadaChecklist(eq?.familiaChecklist);
  if (manual) return manual;
  const t = _tipoChecklist(eq?.tipo);
  const familia = familiaDoTipo(t);
  if (['coccao_gas', 'coccao_eletrica'].includes(familia) || /COOKTOP|BANHO ?-?MARIA/.test(t)) {
    const gas = /^(GLP|GN)$/.test(_tipoChecklist(eq?.gas)) || /\bGAS\b|\bGLP\b/.test(t);
    const eletrico = /ELETRIC|INDUCAO/.test(t.replace(/ACENDIMENTO \w*ELETRIC\w*/g, '')) || _COCCAO_SO_ELETRICA.test(t);
    // Indicação de gás vence; fogão é a gás, salvo se nomeado elétrico.
    if (gas) return 'coccao_gas';
    if (eletrico) return 'coccao_eletrica';
    return /FOGAO/.test(t) ? 'coccao_gas' : 'geral';
  }
  return NOMES_CHECKLIST[familia] ? familia : 'geral';
}
function itensDoEquipamento(plan, eq) {
  const modelo = plan?.checklist?.modelo;
  if (!Array.isArray(modelo)) return [];
  const tipo = _tipoChecklist(eq?.tipo);
  const casa = l => l.some(p => tipo.includes(p));
  return modelo.filter(i => i.nivel <= (Number(plan.level) || 1) &&
    (i.familia === 'geral' || i.familia === eq?.checklistFamilia) &&
    (!i.aplica || casa(i.aplica)) && (!i.exceto || !casa(i.exceto)));
}
function pendenciasChecklist(plan, eq, nivel) {
  const itens = itensDoEquipamento(plan, eq).filter(i => i.nivel === nivel);
  const resp = eq.respostas || {};
  return {
    total: itens.length,
    semResposta: itens.filter(i => !resp[i.id]).length,
    semFoto: itens.filter(i => i.fotoNC && resp[i.id]?.r === 'NC' &&
      !(plan.fotosNC || []).some(p => p && p.tag === eq.tag && p.itemId === i.id)).length,
  };
}
// </checklist-familia>
// <checklist-grupo>
// Conteúdo do balão ⓘ: o "como verificar" do contrato ou, sem ele, o que
// estiver entre parênteses/depois de " — " no texto; mais críticos e foto.
function infoDoItem(item) {
  const linhas = [];
  const m = String(item?.item || '').match(/ — (.+)$|\(([^)]+)\)/);
  if (item?.info) linhas.push(String(item.info));
  else if (m) linhas.push((m[1] || m[2]).trim());
  if (item?.critico) linhas.push('Item crítico: não conforme abre O.S.');
  if (item?.fotoNC) linhas.push('Foto obrigatória em não conforme');
  return linhas;
}
// Visão por grupo: só para plano em que todos os itens do nível são C/NC/NA.
function planoSoFuncionamento(plan) {
  const m = plan?.checklist?.modelo, nivel = Number(plan?.level) || 1;
  return Array.isArray(m) && m.length > 0 && m.filter(i => i.nivel <= nivel).every(i => i.tipo === 'cnc');
}
// Grupos de um estabelecimento: "Geral" (itens da família geral, para todas
// as TAGs, uma vez) e um por família presente. Cada item lista só as TAGs a
// que se aplica. Resultado: [{familia, nome, eis, itens:[{item, eis}]}].
function agruparPorGrupo(plan, estabelecimento) {
  const ordemItem = new Map((plan?.checklist?.modelo || []).map((i, n) => [i.id, n]));
  const tag = e => String(e.tag ?? '').trim();
  const eqs = (plan?.equipments || []).map((eq, ei) => ({ eq, ei }))
    .filter(({ eq }) => eq && eq.inoperante !== true && String(eq.estabelecimento || '') === estabelecimento)
    .sort((a, b) => tag(a.eq).localeCompare(tag(b.eq), 'pt-BR', { numeric: true }));
  const grupos = new Map();
  eqs.forEach(({ eq, ei }) => itensDoEquipamento(plan, eq).forEach(item => {
    if (!grupos.has(item.familia)) grupos.set(item.familia, { familia: item.familia,
      nome: item.familia === 'geral' ? 'Geral (todos os equipamentos)' : NOMES_CHECKLIST[item.familia] || item.familia, eis: [], itens: new Map() });
    const g = grupos.get(item.familia);
    if (!g.eis.includes(ei)) g.eis.push(ei);
    if (!g.itens.has(item.id)) g.itens.set(item.id, { item, eis: [] });
    g.itens.get(item.id).eis.push(ei);
  }));
  const familias = Object.keys(NOMES_CHECKLIST);
  return [...grupos.values()].sort((a, b) => familias.indexOf(a.familia) - familias.indexOf(b.familia))
    .map(g => ({ ...g, itens: [...g.itens.values()].sort((a, b) => ordemItem.get(a.item.id) - ordemItem.get(b.item.id)) }));
}
const _ncSemFoto = (plan, eq, item) => item.fotoNC && eq.respostas?.[item.id]?.r === 'NC' &&
  !(plan.fotosNC || []).some(p => p && p.tag === eq.tag && p.itemId === item.id);
function progressoGrupo(plan, grupo) {
  const p = { feitos: 0, total: 0, nc: 0, semFoto: 0 };
  grupo.itens.forEach(({ item, eis }) => eis.forEach(ei => {
    const eq = plan.equipments[ei], r = eq.respostas?.[item.id];
    p.total++;
    if (r) p.feitos++;
    if (r?.r === 'NC') p.nc++;
    if (_ncSemFoto(plan, eq, item)) p.semFoto++;
  }));
  return p;
}
// "Grupo funcionando": C para os itens não críticos ainda sem resposta.
function aplicarGrupoFuncionando(plan, grupo) {
  return grupo.itens.filter(({ item }) => !item.critico).flatMap(({ item, eis }) => eis
    .filter(ei => !plan.equipments[ei].respostas?.[item.id])
    .map(ei => ({ tag: plan.equipments[ei].tag, itemId: item.id, r: 'C', lote: true })));
}
// Primeira célula sem resposta (ou NC sem a foto exigida): {grupo, itemId, ei}.
function proximoPendente(plan, grupos) {
  for (let g = 0; g < grupos.length; g++) for (const { item, eis } of grupos[g].itens) for (const ei of eis) {
    const eq = plan.equipments[ei];
    if (!eq.respostas?.[item.id] || _ncSemFoto(plan, eq, item)) return { grupo: g, itemId: item.id, ei };
  }
  return null;
}
// </checklist-grupo>
function textoRespostaChecklist(item, r) {
  if (!r) return 'sem resposta';
  const valor = r.valor === undefined ? '' : item.tipo === 'data' ? String(r.valor).split('-').reverse().join('/')
    : String(r.valor).replace('.', ',') + (item.unidade ? ' ' + item.unidade : '');
  const estado = r.r === 'NA' ? 'N.A.' : r.r === 'NC' ? 'NÃO CONFORME' : valor ? '' : 'Conforme';
  return [valor, estado, r.obs].filter(Boolean).join(' · ');
}
// Linhas do PDF de um nível; null = plano sem checklist por família.
function linhasChecklistPdf(plan, eq, nivel) {
  if (!Array.isArray(plan?.checklist?.modelo)) return null;
  return itensDoEquipamento(plan, eq).filter(i => i.nivel === nivel)
    .map(i => `${i.critico ? '[crítico] ' : ''}${i.item}: ${textoRespostaChecklist(i, eq.respostas?.[i.id])}`);
}
// Fotos de NC do equipamento, agrupadas pelo item.
function gruposFotosNC(plan, eq) {
  return (plan?.checklist?.modelo || []).map(i => ({ item: i,
    fotos: (plan.fotosNC || []).filter(p => p && p.tag === eq.tag && p.itemId === i.id) })).filter(g => g.fotos.length);
}
// ── Custo de serviço do contrato ──────────────────────────────────
// Espelho de custoUnitario em smm-backend-main/src/custo.js — mesma
// fórmula, só pra mostrar a conta na tela sem ir ao servidor. O servidor
// é quem valida e grava de verdade; isto aqui é só exibição.
function round2Custo(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function custoUnitarioClient(servico, parametros, preco) {
  const precoNum = Number(preco) || 0;
  const insumos = round2Custo((servico?.fichaCusto?.insumos || [])
    .reduce((soma, i) => soma + (Number(i?.valor) || 0), 0));
  const percentuais = (Array.isArray(parametros) ? parametros : []).map(p => ({
    nome: p?.nome || '',
    pct: Number(p?.pct) || 0,
    valor: round2Custo(precoNum * (Number(p?.pct) || 0) / 100),
  }));
  const custoOperacional = round2Custo(insumos + percentuais.reduce((s, p) => s + p.valor, 0));
  const margemOperacional = round2Custo(precoNum - custoOperacional);
  return { insumos, percentuais, custoOperacional, margemOperacional };
}
window.custoUnitarioClient = custoUnitarioClient;
// ── Casamento de serviço por nome normalizado ──────────────────────
// Criada na Etapa 2 (importação de ficha de custo em contratos.html) pra
// casar coluna de planilha com serviço do catálogo; a Etapa 4 (leitor de
// orçamentos prontos em orcamento.html) precisa do mesmo casamento — em
// vez de duplicar, fica aqui como utilitário compartilhado.
function normalizarNomeServico(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/^TROCA D[AEO]\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
window.normalizarNomeServico = normalizarNomeServico;
// ── Assinaturas digitais ──────────────────────────────────────────
const SIG_ICONS = {
  criado:    '✅',
  editado:   '✏️',
  aprovado:  '✔️',
  rejeitado: '✕',
  executado: '⚙️',
  concluido: '🏁',
  gerado:    '📋',
  excluido:  '🗑️',
};

const SIG_ROLES = {
  admin:'Administrador', gestor:'Gestor',
  tecnico:'Técnico', solicitante:'Solicitante',
};

// Assina um registro e retorna a assinatura (para inserir no objeto antes de salvar)
async function signRecord(recordId, action, module) {
  try {
    return await DB.sign(recordId, action, module);
  } catch(e) {
    // Fallback local se backend offline
    const user = getCurrentUser();
    const ts   = Date.now();
    return {
      recordId, module, action,
      by:   user?.name  || '?',
      role: user?.role  || '?',
      email:user?.email || '?',
      at:   ts,
      hash: null,
      offline: true,
    };
  }
}

// Renderiza linha de assinaturas para exibir no card
function renderSignatures(sigs) {
  if (!sigs || !sigs.length) return '';
  return '<div class="sig-trail">' +
    sigs.map(s => {
      if(s.offline) return '<span class="sig-entry">⏳ Assinatura pendente de confirmação no servidor</span>';
      const icon = SIG_ICONS[s.action] || '•';
      const role = SIG_ROLES[s.role]   || s.role;
      const dt   = fmtDataHoraBR(s.at);
      const hash = (s.hash||'').slice(0,6);
      // V11: `by_name` vem de signatures.by_name — que, para aceites de
      // cliente, é o nome do responsável digitado por um técnico em campo.
      // Era o vetor de XSS armazenado mais direto do sistema.
      return `<span class="sig-entry">${icon} <strong>${esc(s.by_name||s.by||'?')}</strong> · ${esc(role)} · ${esc(dt)} <code class="sig-hash">[${esc(hash)}]</code></span>`;
    }).join('<span class="sig-sep">|</span>') +
  '</div>';
}

// Carrega e exibe assinaturas no elemento informado
async function loadAndRenderSigs(recordId, containerEl) {
  if (!containerEl) return;
  try {
    const sigs = await DB.getSignatures(recordId);
    containerEl.innerHTML = renderSignatures(sigs);
  } catch(e) {
    containerEl.innerHTML = '';
  }
}

// ── --header-h: altura real do cabeçalho fixo ─────────────────────
// Varia com safe area, quebra de linha e A+. Usada pelo shared.css em
// scroll-padding-top (foco/âncora não ficam escondidos) e nas barras
// sticky secundárias. O index monta o cabeçalho depois, por isso espera.
(function () {
  if (typeof ResizeObserver === 'undefined') return;
  const SEL = '.app-header:not(.app-subheader), .dash-topbar';
  const medir = (h) => {
    const ro = new ResizeObserver(() => {
      // O index refaz o HTML: o cabeçalho antigo sai do DOM e mede 0.
      if (!h.isConnected) { ro.disconnect(); iniciar(); return; }
      document.documentElement.style.setProperty('--header-h', h.offsetHeight + 'px');
    });
    ro.observe(h);
  };
  const iniciar = () => {
    const h = document.querySelector(SEL);
    if (h) return medir(h);
    const mo = new MutationObserver(() => {
      const achou = document.querySelector(SEL);
      if (achou) { mo.disconnect(); medir(achou); }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
