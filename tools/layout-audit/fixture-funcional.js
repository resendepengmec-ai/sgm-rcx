'use strict';
// Fixture do Passo 0: unidade com 14 equipamentos e o checklist funcional
// (test/fixtures/checklist-funcional-linha-branca.xlsx, 22 itens C/NC/NA).
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..', '..');
const XLSX = require(path.join(RAIZ, 'vendor', 'xlsx.full.min.js'));
const C = require(path.join(RAIZ, '..', 'smm-backend-main', 'src', 'checklists.js'));

function itensDaPlanilha() {
  const wb = XLSX.read(fs.readFileSync(path.join(RAIZ, 'test', 'fixtures', 'checklist-funcional-linha-branca.xlsx')), { type: 'buffer' });
  const [cab, ...linhas] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const col = n => cab.indexOf(n);
  return linhas.filter(l => l[col('Item de verificação')]).map(l => ({
    familia: C.familiaInformada(l[col('Família')]), nivel: Number(String(l[col('Nível')]).replace(/\D/g, '')),
    item: l[col('Item de verificação')], tipo: 'cnc', fotoNC: /^s/i.test(l[col('Foto se NC')]), critico: /^s/i.test(l[col('Crítico')]),
    ...(l[col('Somente para')] ? { aplica: String(l[col('Somente para')]).split(/[,;]/) } : {}),
    info: l[col('Info')] }));
}
const ESTAB = 'EM Piloto';
const TIPOS = ['Geladeira', 'Geladeira', 'Geladeira', 'Freezer', 'Freezer', 'Bebedouro', 'Bebedouro', 'Purificador de água',
  'Fogão industrial', 'Fogão 4 bocas', 'Liquidificador', 'Liquidificador', 'Batedeira', 'Multiprocessador'];
const EQUIPS = TIPOS.map((tipo, i) => ({ tag: String(101 + i), tipo, marca: 'M' + i, estabelecimento: ESTAB, recinto: 'Cozinha', status: 'operante' }));
const CONTRATO = { id: 'cfun', numero: '8888', razao: 'Linha branca funcional', ativo: true, modeloCorretiva: 'franquia',
  checklistPadrao: 'familia', fotoPreventiva: 'estabelecimento', equipamentos: EQUIPS, servicos: [] };
function plano(itens = C.normalizarItens(itensDaPlanilha())) {
  return { id: 'PF1', client: '8888', period: '2026-12', level: 1, tech: 'tec@x', techEmail: 'tec@x', fotoPreventiva: 'estabelecimento',
    _version: 1, updatedAt: 1000, checklist: C.copiaParaPlano({ checklistItens: itens }),
    equipments: EQUIPS.map(e => ({ tag: e.tag, tipo: e.tipo, marca: e.marca, estabelecimento: ESTAB, recinto: e.recinto, checks: {}, photos: [], checklistFamilia: C.familiaChecklist(e) })) };
}
module.exports = { itensDaPlanilha, EQUIPS, CONTRATO, plano, ESTAB, C };
if (require.main === module) {
  const p = plano();
  console.log(p.checklist.modelo.length, 'itens;', p.equipments.map(e => e.tipo + '→' + e.checklistFamilia).join(', '));
  console.log('itens × TAG:', p.equipments.reduce((s, e) => s + C.itensDoEquipamento(p, e).length, 0),
    'críticos × TAG:', p.equipments.reduce((s, e) => s + C.itensDoEquipamento(p, e).filter(i => i.critico).length, 0));
}
