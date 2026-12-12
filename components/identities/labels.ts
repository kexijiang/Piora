import { useCallback } from "react";
import { useI18n } from "@/hooks/useI18n";
import { identityLabels } from "@/lib/i18n/messages/identities";

export function useIdentityText() {
  const { locale } = useI18n();
  return useCallback((key: keyof typeof identityLabels) => identityLabels[key][locale === "zh-CN" ? 0 : 1], [locale]);
}
