import { describe, expect, it } from 'vitest';
import {
  aggregateMultiLocation,
  getFilledMetricCounts,
  getMultiLocationFacetCounts,
  getNumericMetricCounts,
  hasNumericMetric,
  listMultiLocationRecords,
  parseMultiLocationMatrix,
} from './multi-location';

const matrix = [
  ['ID', 'FEID', 'Entity name', 'Location', '(GER) Name', 'FEID', '(OBS) Name', 'Plot name', 'Block', 'VIG', 'ALT'],
  [1, 101, 'Ensaio 1', 'Local A', ' GEN 1 ', 201, 'AA', '1001', '', '5', 10],
  [2, 102, 'Ensaio 2', 'Local B', 'GEN 1', 202, 'BB', '1002', '', 7, ''],
  [3, 103, 'Ensaio 2', 'Local B', 'GEN 2', 203, 'AA', '1003', 2, 'texto', 20],
  [4, 104, 'Ensaio 1', 'Local A', 'GEN 1', 204, 'BB', '1004', '', '6,0', 14],
];

describe('parseMultiLocationMatrix', () => {
  it('importa os cabeçalhos reais dos templates PRYT em inglês e português com o mesmo resultado', () => {
    const english = ['ID', 'FEID', 'Observation id', 'Type', 'Entity name', 'Site', 'Location', 'GID', '(GER) Name', 'Pedigree', '(OBS) Name', 'Plot name', 'Block', 'YIELD.KG', 'CS', 'VIG', 'LOD', 'HD', 'HEIGHT.CM', 'XANT', 'TS', 'FHB', 'PM', 'OBS'];
    const portuguese = ['ID', 'FEID', 'ID de observação', 'Tipo', 'Nome da entidade', 'Unidade', 'Localização', 'GID', '(GER) Nome', 'Pedigree', '(OBS) Nome', 'Nome do gráfico', 'Block', 'YIELD.KG', 'CS', 'VIG', 'LOD', 'HD', 'HEIGHT.CM', 'XANT', 'TS', 'FHB', 'PM', 'OBS'];
    const row = [1, 101, 201, 'OBS', 'Ensaio 1', 'Unidade A', 'Local A', 301, 'GEN 1', '', 'AA', 'P1001', 2, 0, '', 5];
    const parsed = parseMultiLocationMatrix([portuguese, row]);

    expect(parsed).toEqual(parseMultiLocationMatrix([english, row]));
    expect(parsed.records[0]).toMatchObject({ plot: 'P1001', block: '2', metrics: { 'YIELD.KG': 0, VIG: 5 } });
    expect(parsed.metricNames).toEqual(english.slice(13));
  });

  it('ignora colunas anteriores a Block, aceita FEID duplicado e Block vazio', () => {
    const parsed = parseMultiLocationMatrix(matrix);

    expect(parsed.metricNames).toEqual(['VIG', 'ALT']);
    expect(parsed.records).toHaveLength(4);
    expect(parsed.records[0]).toMatchObject({
      entity: 'Ensaio 1',
      location: 'Local A',
      genotype: 'GEN 1',
      entryCode: '',
      observer: 'AA',
      plot: '1001',
      block: '',
    });
  });

  it('reconhece Entry code em inglês e português sem tornar a coluna obrigatória', () => {
    const english = parseMultiLocationMatrix([
      ['Entity name', 'Location', '(GER) Name', '(OBS) Name', 'Entry code', 'Plot name', 'Block', 'VIG'],
      ['E1', 'L1', 'G1', 'O1', '17', 'P1', '1', 5],
    ]);
    const portuguese = parseMultiLocationMatrix([
      ['Nome da entidade', 'Localização', '(GER) Nome', '(OBS) Nome', 'Código de entrada', 'Nome da parcela', 'Bloco', 'VIG'],
      ['E1', 'L1', 'G1', 'O1', '17', 'P1', '1', 5],
    ]);

    expect(english.records[0].entryCode).toBe('17');
    expect(portuguese.records[0].entryCode).toBe('17');
    expect(parseMultiLocationMatrix([
      ['Entity name', 'Location', '(GER) Name', '(OBS) Name', 'Plot name', 'Block', 'VIG'],
      ['E1', 'L1', 'G1', 'O1', 'P1', '1', 5],
    ]).records[0].entryCode).toBe('');
  });

  it('reconhece aliases sem diferenciar acentos, caixa ou espaços extras', () => {
    const parsed = parseMultiLocationMatrix([
      ['Nome do Ensaio', 'LOCALIDADE', ' Genótipo ', 'Avaliador', 'Parcela', 'Repetição', 'VIG'],
      ['E1', 'L1', 'G1', 'AB', 'P1', '', '4,5'],
    ]);

    expect(parsed.records[0]).toMatchObject({ entity: 'E1', location: 'L1', genotype: 'G1', observer: 'AB' });
    expect(parsed.metricNames).toEqual(['VIG']);
  });

  it('reconhece o template multi-location em português', () => {
    const parsed = parseMultiLocationMatrix([
      ['ID', 'FEID', 'Nome da entidade', 'Localização', 'Nome (GER)', 'FEID', 'Nome (OBS)', 'Nome da parcela', 'Bloco', 'VIG', 'ALT'],
      [1, 101, 'Ensaio 1', 'Local A', 'GEN 1', 201, 'AA', '1001', '', '5', 10],
    ]);

    expect(parsed.records[0]).toMatchObject({
      entity: 'Ensaio 1',
      location: 'Local A',
      genotype: 'GEN 1',
      observer: 'AA',
      plot: '1001',
      block: '',
    });
    expect(parsed.metricNames).toEqual(['VIG', 'ALT']);
  });

  it('bloqueia variáveis duplicadas depois de Block', () => {
    expect(() => parseMultiLocationMatrix([
      ['Entity name', 'Location', '(GER) Name', '(OBS) Name', 'Plot name', 'Block', 'VIG', 'vig'],
      ['E1', 'L1', 'G1', 'AA', 'P1', '', 5, 6],
    ])).toThrow(/variáveis duplicadas/i);
  });
});

describe('aggregateMultiLocation', () => {
  const parsed = parseMultiLocationMatrix(matrix);
  const allFilters = {
    entities: ['Ensaio 1', 'Ensaio 2'],
    locations: ['Local A', 'Local B'],
    observers: ['AA', 'BB'],
  };

  it('calcula médias por genótipo entre ensaios, locais e observadores', () => {
    const result = aggregateMultiLocation(parsed.records, allFilters, ['VIG', 'ALT']);

    expect(result.rows).toEqual([
      { '(GER) Name': 'GEN 1', 'VIG (média)': 6, 'ALT (média)': 12 },
      { '(GER) Name': 'GEN 2', 'VIG (média)': '', 'ALT (média)': 20 },
    ]);
    expect(result.filteredRecordCount).toBe(4);
    expect(result.numericValueCount).toBe(6);
  });

  it('aplica as três segmentações por interseção', () => {
    const result = aggregateMultiLocation(parsed.records, {
      entities: ['Ensaio 1'],
      locations: ['Local A'],
      observers: ['BB'],
    }, ['VIG', 'ALT']);

    expect(result.rows).toEqual([
      { '(GER) Name': 'GEN 1', 'VIG (média)': 6, 'ALT (média)': 14 },
    ]);
    expect(result.filteredRecordCount).toBe(1);
  });

  it('ignora textos e vazios e pode ocultar genótipos sem média', () => {
    const withValues = aggregateMultiLocation(parsed.records, allFilters, ['VIG'], true);
    const includingEmpty = aggregateMultiLocation(parsed.records, allFilters, ['VIG'], false);

    expect(withValues.rows).toHaveLength(1);
    expect(includingEmpty.rows).toHaveLength(2);
    expect(includingEmpty.rows[1]['VIG (média)']).toBe('');
  });

  it('calcula as quantidades usadas pela cascata apenas com registros que têm dados', () => {
    const recordsWithVig = parsed.records.filter((record) => hasNumericMetric(record, ['VIG']));
    const locationCounts = getMultiLocationFacetCounts(recordsWithVig, 'location');
    const recordsInLocalA = recordsWithVig.filter((record) => record.location === 'Local A');
    const entityCounts = getMultiLocationFacetCounts(recordsInLocalA, 'entity');

    expect(locationCounts.get('Local A')).toBe(2);
    expect(locationCounts.get('Local B')).toBe(1);
    expect(entityCounts.get('Ensaio 1')).toBe(2);
    expect(entityCounts.get('Ensaio 2')).toBeUndefined();
  });

  it('exibe Entry code nas médias sem alterar o agrupamento por nome', () => {
    const records = parsed.records.map((record, index) => ({
      ...record,
      entryCode: record.genotype === 'GEN 1' ? (index % 2 ? '2' : '1') : '9',
    }));
    const result = aggregateMultiLocation(records, allFilters, ['VIG']);

    expect(result.headers).toEqual(['Entry code', '(GER) Name', 'VIG (média)']);
    expect(result.rows[0]).toMatchObject({ 'Entry code': '1 | 2', '(GER) Name': 'GEN 1', 'VIG (média)': 6 });
  });

  it('lista uma linha por registro e mostra Block somente quando houver valor', () => {
    const result = listMultiLocationRecords(parsed.records, allFilters, ['VIG', 'ALT']);

    expect(result.headers).toEqual(['Location', 'Entity name', '(GER) Name', '(OBS) Name', 'Plot name', 'Block', 'VIG', 'ALT']);
    expect(result.rows).toHaveLength(4);
    expect(result.rows.find((row) => row['Plot name'] === '1003')).toMatchObject({
      '(GER) Name': 'GEN 2',
      Block: '2',
      VIG: 'texto',
    });

    const withoutBlock = listMultiLocationRecords(parsed.records.filter((record) => !record.block), allFilters, ['VIG']);
    expect(withoutBlock.headers).not.toContain('Block');
  });

  it('mostra Entry code no detalhamento por parcela quando estiver preenchido', () => {
    const records = parsed.records.map((record, index) => ({ ...record, entryCode: String(index + 1) }));
    const result = listMultiLocationRecords(records, allFilters, ['VIG']);

    expect(result.headers).toEqual(['Location', 'Entity name', 'Entry code', '(GER) Name', '(OBS) Name', 'Plot name', 'Block', 'VIG']);
    expect(result.rows[0]['Entry code']).toBeTruthy();
  });

  it('retém observações de texto em Parcelas, inclusive quando são a única variável selecionada', () => {
    const { records, metricNames } = parseMultiLocationMatrix([
      ['Entity name', 'Location', '(GER) Name', '(OBS) Name', 'Plot name', 'Block', 'CS', 'OBS'],
      ['Ensaio 1', 'Local A', 'GEN 1', 'AA', 'P1', 1, '', 'Acamamento na borda'],
      ['Ensaio 1', 'Local A', 'GEN 2', 'AA', 'P2', 1, 0, '  '],
    ]);

    expect(getFilledMetricCounts(records, metricNames).get('OBS')).toBe(1);
    expect(getNumericMetricCounts(records, metricNames).get('OBS')).toBe(0);
    const plots = listMultiLocationRecords(records, allFilters, ['OBS']);
    expect(plots.rows).toHaveLength(1);
    expect(plots.rows[0]).toMatchObject({ 'Plot name': 'P1', OBS: 'Acamamento na borda' });
    expect(plots.filledValueCount).toBe(1);
    expect(aggregateMultiLocation(records, allFilters, ['CS', 'OBS']).rows).toEqual([
      { '(GER) Name': 'GEN 2', 'CS (média)': 0, 'OBS (média)': '' },
    ]);
  });
});
