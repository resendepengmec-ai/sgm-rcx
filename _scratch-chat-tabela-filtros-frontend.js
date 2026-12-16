'use strict';
// Etapa 5 do assistente: tabela curta no balão (chat.js) sempre escapada e
// limitada; links do chat preenchem filtros de chamados/registro e o
// histórico da TAG no patrimônio — só com valores que a página já oferece.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let falhas = 0, total = 0;
const ok = (d, c) => { total++; if (c) console.log('  ✓', d); else { console.log('  ✗', d); falhas++; } };
function extraeFuncao(src, nome) {
  const m = new RegExp(`function ${nome}\\([^)]*\\)\\s*\\{`).exec(src);
  if (!m) throw new Error('função não encontrada: ' + nome);
  let i = m.index + m[0].length, depth = 1;
  while (depth > 0) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
  return src.slice(m.index, i);
}
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

console.log('── chat.js: tabelaHtml ──');
{
  const src = fs.readFileSync(path.join(__dirname, 'chat.js'), 'utf8');
  const sb = { esc };
  vm.createContext(sb);
  vm.runInContext(extraeFuncao(src, 'tabelaHtml') + '\nthis.t = tabelaHtml;', sb);
  const h = sb.t({ colunas: ['Data', '<b>x</b>'], linhas: [['2026-11-01', '<img src=x onerror=alert(1)>'], [3, null]] });
  ok('cabeçalho e células escapados (sem tag injetada)', !/<img|<b>/.test(h) && h.includes('&lt;img src=x') && h.includes('&lt;b&gt;'));
  ok('número e nulo viram texto', h.includes('<td>3</td><td></td>'));
  const muitas = sb.t({ colunas: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], linhas: Array.from({ length: 50 }, (_, i) => [i]) });
  ok('no máximo 20 linhas e 6 colunas', (muitas.match(/<tr>/g) || []).length === 21 && (muitas.match(/<th>/g) || []).length === 6);
  ok('sem tabela / tabela vazia / formato errado → nada', sb.t(null) === '' && sb.t({ colunas: ['a'], linhas: [] }) === '' && sb.t({ colunas: 'x', linhas: 'y' }) === '');
  ok('região rolável com rótulo acessível', /role="region" aria-label="Tabela da resposta"/.test(h));
}

console.log('── chamados/registro: filtroDaUrl ──');
for (const arq of ['chamados.html', 'registro.html']) {
  const html = fs.readFileSync(path.join(__dirname, arq), 'utf8');
  const sel = (id, vals) => ({ id, value: '', options: ['', ...vals].map(value => ({ value })) });
  const els = { 'f-filter-contract': sel('f-filter-contract', ['100', '101']), 'f-filter-month': sel('f-filter-month', ['2026-11']) };
  if (arq === 'chamados.html') els['f-filter-status'] = sel('f-filter-status', ['aberto', 'resolvido']);
  let aplicou = 0;
  const sb = { URLSearchParams, location: { search: '' }, document: { getElementById: id => els[id] || null }, applyFilters: () => aplicou++ };
  vm.createContext(sb);
  vm.runInContext(extraeFuncao(html, 'filtroDaUrl') + '\nthis.f = filtroDaUrl;', sb);
  sb.location.search = '?contrato=101&mes=2026-11&status=aberto&tag=0001';
  sb.f();
  ok(`${arq}: contrato e mês válidos preenchidos, filtro aplicado uma vez`, els['f-filter-contract'].value === '101' && els['f-filter-month'].value === '2026-11' && aplicou === 1);
  if (els['f-filter-status']) ok(`${arq}: status válido preenchido`, els['f-filter-status'].value === 'aberto');
  Object.values(els).forEach(e => { e.value = ''; }); aplicou = 0;
  sb.location.search = '?contrato=999&mes=<script>&status=apagar';
  sb.f();
  ok(`${arq}: valor fora do seletor é ignorado e nada é reaplicado`, Object.values(els).every(e => e.value === '') && aplicou === 0);
  sb.location.search = '';
  sb.f();
  ok(`${arq}: sem parâmetros a página abre normal`, aplicou === 0);
  ok(`${arq}: chamado depois de carregar os contratos`, /\.then\(.*filtroDaUrl/.test(html));
}

console.log('── patrimonio: abrirHistoricoDaUrl ──');
{
  const html = fs.readFileSync(path.join(__dirname, 'patrimonio.html'), 'utf8');
  const montar = () => {
    const els = { 'hist-contrato': { value: '', options: [{ value: '' }, { value: '100' }] }, 'hist-tag': { value: '' } };
    const log = [];
    const sb = { URLSearchParams, location: { search: '' }, document: { getElementById: id => els[id] },
      setMovTab: t => log.push('tab:' + t), loadHistTags: () => log.push('tags'), openEquipHistory: () => log.push('abrir'),
      tagCanonicaPat: v => String(v).padStart(4, '0') };
    vm.createContext(sb);
    vm.runInContext(extraeFuncao(html, 'abrirHistoricoDaUrl') + '\nthis.a = abrirHistoricoDaUrl;', sb);
    return { sb, els, log };
  };
  let m = montar();
  m.sb.a('?contrato=100&tag=12');
  ok('TAG e contrato válidos → aba Histórico, TAG canônica e abre o histórico', m.log.join() === 'tab:historico,tags,abrir' && m.els['hist-tag'].value === '0012' && m.els['hist-contrato'].value === '100');
  m = montar();
  m.sb.a('?contrato=999&tag=12');
  ok('contrato fora do seletor: preenche a TAG mas não abre', m.log.join() === 'tab:historico' && m.els['hist-contrato'].value === '');
  m = montar();
  m.sb.a('?contrato=100&tag=<img>');
  ok('TAG inválida → nada muda', m.log.length === 0 && m.els['hist-tag'].value === '');
  m = montar();
  m.sb.a('?contrato=100');
  ok('sem TAG (outros links) → abre normal', m.log.length === 0);
}

console.log(`\n${total - falhas}/${total} passaram`);
process.exit(falhas ? 1 : 0);
