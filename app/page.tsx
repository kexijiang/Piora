import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { I18nProvider } from "@/hooks/useI18n";

export default function Home() {
  return (
    <Suspense>
      <I18nProvider>
        <AppShell startInStudio={process.env.NODE_ENV === "development" && process.env.PIORA_STUDIO_HOME === "1"} />
      </I18nProvider>
    </Suspense>
  );
}
