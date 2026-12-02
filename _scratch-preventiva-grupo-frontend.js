'use strict';
// Checklist funcional por grupo: coluna Info da planilha, balão ⓘ e as
// funções puras da visão por grupo (api-client.js).
const fs = require('fs'), path = require('path'), vm = require('vm');
let falhas = 0;
function assert(desc, cond) { if (cond) console.log('  ✓', desc); else { console.log('  ✗', desc); falhas++; } }
const apiClient = fs.readFileSync(path.join(__dirname, 'api-client.js'), 'utf8');
const regiao = (txt, nome) => txt.match(new RegExp(`// <${nome}>([\\s\\S]*?)// </${nome}>`))[1];
const contratos = fs.readFileSync(path.join(__dirname, 'contratos.html'), 'utf8');
const ini = contratos.indexOf('function lerPlanilhaChecklist('), fim = contratos.indexOf('function importarChecklist(');
const ctx = { familiaDoTipo: () => '' };
vm.createContext(ctx);
vm.runInContext(regiao(apiClient, 'checklist-familia') + '\n' + regiao(apiClient, 'checklist-grupo') + '\n' +
  contratos.match(/const _normImport = .*\n/)[0] + contratos.slice(ini, fim) +
  '\nthis.ler = lerPlanilhaChecklist; this.info = infoDoItem; this.G = typeof agruparPorGrupo === "function" ? { planoSoFuncionamento, agruparPorGrupo, aplicarGrupoFuncionando, proximoPendente, progressoGrupo } : null;', ctx);

console.log('── Planilha: coluna Info ──');
const cab = ['Família', 'Nível', 'Item de verificação', 'Resposta', 'Crítico'];
let r = ctx.ler([{ nome: 'C', linhas: [[...cab, 'Como verificar'], ['Geral', 'N1', 'Liga', 'Conforme / Não conforme / N.A.', 'Não', '  Ligar e   ver  '], ['Água', 'N1', 'Sem vazamento', '', 'Sim', 'x'.repeat(450)]] }]);
assert('apelido "Como verificar" lido, espaços compactados', !r.erros.length && r.itens[0].info === 'Ligar e ver');
assert('Info limitado a 400', r.itens[1].info.length === 400);
r = ctx.ler([{ nome: 'C', linhas: [cab, ['Geral', 'N1', 'Liga', '', 'Não']] }]);
assert('planilha sem Info: item sem o campo', !r.erros.length && !('info' in r.itens[0]));
r = ctx.ler([{ nome: 'C', linhas: [[...cab, 'Detalhes'], ['Geral', 'N1', 'Liga', '', 'Não', '']] }]);
assert('Info vazio não grava o campo', !('info' in r.itens[0]));

console.log('── Balão ⓘ: infoDoItem ──');
assert('usa o info do contrato', JSON.stringify(ctx.info({ item: 'Liga (teste)', info: 'Ligar' })) === '["Ligar"]');
assert('sem info: texto entre parênteses', ctx.info({ item: 'Temperatura interna do refrigerador (0 a 5 °C)' })[0] === '0 a 5 °C');
assert('sem info: texto depois de " — "', ctx.info({ item: 'Porta — fecha e veda' })[0] === 'fecha e veda');
assert('crítico e foto entram no balão', JSON.stringify(ctx.info({ item: 'Mangueira', critico: true, fotoNC: true })) ===
  '["Item crítico: não conforme abre O.S.","Foto obrigatória em não conforme"]');
assert('item simples sem nada: balão vazio', ctx.info({ item: 'Liga' }).length === 0);
const xss = ctx.info({ item: 'x', info: '<img src=x onerror=alert(1)>' })[0];
assert('info é devolvido como texto (a tela escapa com esc)', xss === '<img src=x onerror=alert(1)>');

console.log('── Visão por grupo: funções puras ──');
const G = ctx.G;
const modelo = [
  { id: 'g1', familia: 'geral', nivel: 1, item: 'Liga', tipo: 'cnc', fotoNC: true },
  { id: 'g2', familia: 'geral', nivel: 1, item: 'Cabo', tipo: 'cnc', fotoNC: true, critico: true },
  { id: 'r1', familia: 'refrigeracao', nivel: 1, item: 'Refrigera', tipo: 'cnc', fotoNC: true },
  { id: 'r2', familia: 'refrigeracao', nivel: 1, item: 'Só freezer', tipo: 'cnc', aplica: ['FREEZER'] },
  { id: 'a1', familia: 'agua', nivel: 1, item: 'Gela', tipo: 'cnc', exceto: ['GALAO'] },
  { id: 'n2', familia: 'geral', nivel: 2, item: 'N2', tipo: 'cnc' },
];
const eq = (tag, tipo, fam, est = 'E1', extra = {}) => ({ tag, tipo, checklistFamilia: fam, estabelecimento: est, ...extra });
const plan = { level: 1, checklist: { modelo }, fotosNC: [], equipments: [
  eq('10', 'Geladeira', 'refrigeracao'), eq('2', 'Freezer', 'refrigeracao'), eq('3', 'Bebedouro galão', 'agua'),
  eq('4', 'Bebedouro', 'agua'), eq('5', 'Coifa', 'geral'), eq('6', 'Geladeira', 'refrigeracao', 'E2'), eq('7', 'Freezer', 'refrigeracao', 'E1', { inoperante: true })] };
assert('só funcionamento: nível 1 todo C/NC/NA', G.planoSoFuncionamento(plan));
assert('item de medição acima do nível do plano não conta', G.planoSoFuncionamento({ ...plan, checklist: { modelo: [...modelo, { id: 'v', familia: 'geral', nivel: 2, item: 'T', tipo: 'valor' }] } }));
assert('item de medição no nível → visão por equipamento', !G.planoSoFuncionamento({ ...plan, checklist: { modelo: [...modelo, { id: 'v', familia: 'agua', nivel: 1, item: 'T', tipo: 'valor' }] } }));
assert('plano sem checklist por família → não', !G.planoSoFuncionamento({ level: 1, equipments: [] }));
const grupos = G.agruparPorGrupo(plan, 'E1');
assert('Geral primeiro, depois famílias presentes na ordem', grupos.map(g => g.familia).join() === 'geral,refrigeracao,agua');
assert('Geral uma vez só, com todas as TAGs do estabelecimento (sem inoperante, sem outra unidade)',
  grupos[0].itens.map(x => x.item.id).join() === 'g1,g2' && grupos[0].eis.map(ei => plan.equipments[ei].tag).join() === '2,3,4,5,10');
assert('TAGs em ordem numérica', grupos[1].itens[0].eis.map(ei => plan.equipments[ei].tag).join() === '2,10');
assert('aplica: item só nas TAGs a que se aplica', grupos[1].itens.find(x => x.item.id === 'r2').eis.map(ei => plan.equipments[ei].tag).join() === '2');
assert('exceto: galão fora do item', grupos[2].itens[0].eis.map(ei => plan.equipments[ei].tag).join() === '4');
assert('nível 2 fora do plano N1', !grupos.some(g => g.itens.some(x => x.item.id === 'n2')));
assert('outro estabelecimento separado', G.agruparPorGrupo(plan, 'E2').map(g => g.familia).join() === 'geral,refrigeracao');
plan.equipments[0].respostas = { g1: { r: 'NC', obs: 'x' }, r1: { r: 'NA' } };
let lote = G.aplicarGrupoFuncionando(plan, grupos[0]);
assert('Grupo funcionando: ignora crítico e não sobrescreve NC', lote.length === 4 && lote.every(x => x.itemId === 'g1' && x.r === 'C' && x.lote) && !lote.some(x => x.tag === '10'));
lote = G.aplicarGrupoFuncionando(plan, grupos[1]);
assert('Grupo funcionando: não sobrescreve N.A.', lote.length === 2 && !lote.some(x => x.tag === '10' && x.itemId === 'r1'));
let p = G.progressoGrupo(plan, grupos[0]);
assert('progresso do grupo: feitos/total, NC e NC sem foto', p.feitos === 1 && p.total === 10 && p.nc === 1 && p.semFoto === 1);
assert('próximo pendente: primeira célula sem resposta', JSON.stringify(G.proximoPendente(plan, grupos)) === JSON.stringify({ grupo: 0, itemId: 'g1', ei: 1 }));
grupos.forEach(g => g.itens.forEach(({ item, eis }) => eis.forEach(ei => { const e = plan.equipments[ei]; e.respostas = { ...(e.respostas || {}), [item.id]: e.respostas?.[item.id] || { r: 'C' } }; })));
assert('próximo pendente: NC sem foto exigida', JSON.stringify(G.proximoPendente(plan, grupos)) === JSON.stringify({ grupo: 0, itemId: 'g1', ei: 0 }));
plan.fotosNC = [{ tag: '10', itemId: 'g1' }];
assert('tudo respondido e com foto → nada pendente', G.proximoPendente(plan, grupos) === null && G.progressoGrupo(plan, grupos[0]).semFoto === 0);

if (typeof module !== 'undefined') module.exports = { ctx, assert };
if (require.main === module) { console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK'); process.exit(falhas ? 1 : 0); }
