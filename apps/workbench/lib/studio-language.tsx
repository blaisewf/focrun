"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import en from "@/locales/en.json";

const dictionaries: Record<string, typeof en> = { en };
export const defaultLanguage = "en";

function preferredLanguage(languages: readonly string[]) {
  for (const tag of languages) {
    try {
      const { baseName, language } = new Intl.Locale(tag);
      if (Object.hasOwn(dictionaries, baseName)) return baseName;
      if (Object.hasOwn(dictionaries, language)) return language;
    } catch {
      // Ignore an invalid language tag and try the next preference.
    }
  }
  return defaultLanguage;
}

const Messages = createContext(en);

export function StudioLanguage({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(defaultLanguage);
  useEffect(() => {
    function update() {
      const matching = preferredLanguage(navigator.languages.length ? navigator.languages : [navigator.language]);
      document.documentElement.lang = matching;
      setLanguage(matching);
    }

    update();
    window.addEventListener("languagechange", update);
    return () => window.removeEventListener("languagechange", update);
  }, []);

  return <Messages.Provider value={dictionaries[language]}>{children}</Messages.Provider>;
}

export function useStudioMessages() {
  return useContext(Messages);
}
