import { useCallback } from "react";
import { useI18n } from "@/hooks/useI18n";
import { identityLabels } from "@/lib/i18n/messages/identities";

export function useIdentityText() {
  const { locale } = useI18n();
  return useCallback(
    (key: keyof typeof identityLabels, params?: Record<string, string | number>) => {
      const template = identityLabels[key][locale === "zh-CN" ? 0 : 1];
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (match, name: string) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
      );
    },
    [locale],
  );
}
