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

if (typeof module !== 'undefined') module.exports = { ctx, assert };
if (require.main === module) { console.log(falhas ? `\n${falhas} FALHA(S)` : '\nOK'); process.exit(falhas ? 1 : 0); }
