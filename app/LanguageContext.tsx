'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { translate, translateError, type Language } from './translations';

const LanguageContext = createContext({ language: 'pt' as Language, setLanguage: (_language: Language) => {} });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>('pt');
  useEffect(() => {
    try {
      const saved = localStorage.getItem('phenome-language');
      if (saved === 'pt' || saved === 'es') setLanguage(saved);
    } catch { /* The language selector also works when browser storage is disabled. */ }
  }, []);
  useEffect(() => {
    document.documentElement.lang = language === 'pt' ? 'pt-BR' : 'es';
  }, [language]);
  function changeLanguage(next: Language) {
    setLanguage(next);
    try { localStorage.setItem('phenome-language', next); } catch { /* Keep the in-memory choice. */ }
  }
  return <LanguageContext.Provider value={{ language, setLanguage: changeLanguage }}>
    <title>{`GDM · Phenome OBS — ${translate(language, 'Organizador de notas de parcelas')}`}</title>
    {children}
  </LanguageContext.Provider>;
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  return { ...context, t: (text: string, values?: Record<string, string | number>) => translate(context.language, text, values), errorText: (message: string) => translateError(context.language, message) };
}

export function LanguageSwitch() {
  const { language, setLanguage } = useLanguage();
  return <div className="language-switch" role="group" aria-label="Idioma">
    <button type="button" lang="pt-BR" aria-pressed={language === 'pt'} onClick={() => setLanguage('pt')}>Português</button>
    <button type="button" lang="es" aria-pressed={language === 'es'} onClick={() => setLanguage('es')}>Español</button>
  </div>;
}
