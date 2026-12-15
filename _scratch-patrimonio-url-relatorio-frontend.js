'use strict';
// patrimonio.html: o link do assistente abre o relatório de movimentações
// já filtrado (?contrato=&de=&ate=&tipos=&estab=). Extrai as funções reais
// do arquivo e roda num vm com um DOM mínimo: só preenche filtros válidos,
// ignora o resto, e sem esses parâmetros a página abre normalmente.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'patrimonio.html'), 'utf8');
function extraeFuncao(src, nome) {
  const m = new RegExp(`function ${nome}\\([^)]*\\)\\s*\\{`).exec(src);
  if (!m) throw new Error('função não encontrada em patrimonio.html: ' + nome);
  let i = m.index + m[0].length, depth = 1;
  while (depth > 0) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
  return src.slice(m.index, i);
}
const tipos = /const TIPOS_REL_URL = \[[^\]]*\];/.exec(html);
if (!tipos) throw new Error('TIPOS_REL_URL não encontrado');

let falhas = 0, total = 0;
const ok = (d, c) => { total++; if (c) console.log('  ✓', d); else { console.log('  ✗', d); falhas++; } };

function montar() {
  const el = id => (els[id] ||= { id, value: '' });
  const els = {};
  const sel = el('rel-contrato');
  sel.options = [];
  const checks = ['instalar', 'desmontar', 'baixar', 'adicionar'].map(v => ({ value: v, checked: true }));
  const chamadas = [];
  const sandbox = {
    URLSearchParams,
    location: { search: '' },
    relEstabelecimentos: new Set(),
    document: { getElementById: el, querySelectorAll: q => (q === '.rel-tipo' ? checks : []) },
    // A aba do relatório monta a lista de contratos que o usuário já tem.
    setMovTab: tab => { chamadas.push('tab:' + tab); sel.options = [{ value: '' }, { value: '100' }, { value: '200' }]; },
    atualizarFiltroEstabelecimentoRel: () => chamadas.push('estabs'),
    estabelecimentosDoContratoRel: n => (n === '100' ? ['Creche Sol', 'E.M. Caraíbas'] : []),
    renderEstabelecimentosRel: () => chamadas.push('render'),
    previewRelMov: () => chamadas.push('preview'),
  };
  vm.createContext(sandbox);
  vm.runInContext([tipos[0], 'dataDaUrl', 'filtrosRelDaUrl', 'abrirRelatorioDaUrl']
    .map(x => (x.startsWith('const') ? x : extraeFuncao(html, x))).join('\n') +
    '\nthis.abrir = abrirRelatorioDaUrl; this.filtros = filtrosRelDaUrl; this.data = dataDaUrl;', sandbox);
  return { sandbox, els, checks, chamadas };
}

console.log('── Validação dos parâmetros ──');
{
  const { sandbox: s } = montar();
  ok('data válida passa', s.data('2026-11-01') === '2026-11-01');
  ok('data impossível (31/02) é ignorada', s.data('2026-02-31') === '');
  ok('formato errado / script é ignorado', s.data('01/11/2026') === '' && s.data('<script>') === '' && s.data(null) === '');
  ok('sem de/ate/tipos/estab (só contrato, como "Ver equipamentos") → abre normal', s.filtros('?contrato=100&busca=escola') === null);
  ok('tipos fora da lista são descartados', JSON.stringify(s.filtros('?tipos=instalar,apagar,realocar,baixar').tipos) === '["instalar","baixar"]');
  ok('estab limitado a 120 caracteres', s.filtros('?estab=' + 'x'.repeat(500)).estab.length === 120);
}

console.log('── Abre o relatório já filtrado ──');
{
  const { sandbox: s, els, checks, chamadas } = montar();
  s.abrir('?contrato=100&de=2026-11-01&ate=2026-12-31&tipos=desmontar%2Cinstalar&estab=creche%20sol');
  ok('vai para a aba do relatório', chamadas[0] === 'tab:relatorio');
  ok('período preenchido', els['rel-de'].value === '2026-11-01' && els['rel-ate'].value === '2026-12-31');
  ok('contrato selecionado (existe na lista do usuário)', els['rel-contrato'].value === '100');
  ok('tipos marcados: só instalação e desmontagem', checks.filter(c => c.checked).map(c => c.value).join() === 'instalar,desmontar');
  ok('estabelecimento marcado pelo nome real (sem acento/caixa)', s.relEstabelecimentos.has('Creche Sol') && s.relEstabelecimentos.size === 1);
  ok('prévia atualizada no fim', chamadas[chamadas.length - 1] === 'preview');
}
{
  const { sandbox: s, els, checks } = montar();
  s.abrir('?contrato=999&de=2026-13-01&tipos=xpto&estab=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
  ok('contrato que o usuário não tem: ignorado', els['rel-contrato'].value === '');
  ok('mês 13: ignorado (fica o padrão da tela)', !(els['rel-de'] || {}).value);
  ok('tipos inválidos: todos continuam marcados', checks.every(c => c.checked));
  ok('estabelecimento que não existe (HTML): não é marcado', s.relEstabelecimentos.size === 0);
}
{
  const { sandbox: s, chamadas } = montar();
  s.abrir('');
  ok('sem parâmetros: nada muda', chamadas.length === 0);
  s.abrir('?contrato=100');
  ok('só contrato: nada muda (abertura normal)', chamadas.length === 0);
}
ok('patrimonio.html chama abrirRelatorioDaUrl só depois de carregar os dados, isolado num try próprio',
  /renderList\(\);\s*\/\/[^\n]*\n\s*try \{ abrirRelatorioDaUrl\(\); \} catch/.test(html));

console.log(`\n${total - falhas}/${total} OK`);
process.exit(falhas ? 1 : 0);
