import { describe, expect, it } from 'vitest';
import { translate, translateError } from './translations';

describe('interface PT/ES', () => {
  it('usa termos de melhoramento e preserva nomes interpolados', () => {
    expect(translate('es', 'Ensaio')).toBe('Ensayo');
    expect(translate('es', '(OBS) Name · Tomador da nota')).toBe('(OBS) Name · Evaluador');
    expect(translate('es', 'Médias por genótipo')).toBe('Promedios por genotipo');
    expect(translate('es', 'Filtrar coluna {header}', { header: 'VIG (média)' })).toBe('Filtrar columna VIG (média)');
    expect(translate('pt', '{count} registros · aba {sheet}', { count: 12, sheet: 'Observations' })).toBe('12 registros · aba Observations');
  });
  it('traduz erros de importação preservando os cabeçalhos', () => {
    expect(translateError('es', 'Não encontrei as colunas obrigatórias: Plot name, Block. Confira os cabeçalhos da extração.')).toBe('No se encontraron las columnas obligatorias: Plot name, Block. Revise los encabezados del archivo.');
    expect(translateError('es', 'VIG precisa estar antes da coluna Block.')).toBe('VIG debe estar antes de la columna Block.');
    expect(translateError('es', 'A primeira aba da planilha está vazia.')).toBe('La primera hoja de la planilla está vacía.');
  });
});
