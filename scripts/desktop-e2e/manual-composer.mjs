/** Test-only profile setup. Chat fixtures that own one held model stream
 * opt into prediction explicitly when they exercise it, independently of
 * the product defaults for predictions and suggested replies. */
export async function prepareManualComposer(page) {
  await page.evaluate(() => {
    localStorage.setItem("piora-input-prediction-v2", JSON.stringify({
      enabled: false, model: null, timeoutMs: 30000, maxCharacters: 50, prompt: "",
    }));
    localStorage.setItem("piora-reply-suggestions-settings-v1", JSON.stringify({
      version: 1, enabled: false, model: null, systemPrompt: "Disabled in this isolated test.",
    }));
  });
  await page.reload();
}
