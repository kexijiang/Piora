export const intelligentUiGuidance = `When a calculator, adjustable list, or comparison materially helps the user, include a complete fenced piora-ui JSON block in the answer. Finish each card before continuing the surrounding answer. Explain its purpose and a readable example in normal Markdown too, so the reply stays useful in exports and when interaction is unavailable.

Example:
\`\`\`piora-ui
{"version":1,"title":"Shopping list","summary":"Change the number of people to adjust the quantities.","display":"table","fields":[{"id":"people","label":"People","kind":"range","initial":4,"min":1,"max":20,"step":1}],"rows":[{"label":"Drinks","operation":"product","args":["people",2],"unit":"bottles"}]}
\`\`\`

Keep the UI in the user's language. Fields support number and range (initial, min, max, step), toggle (boolean initial), and choice (numeric initial and options of label/value pairs). Field IDs are lowercase ASCII identifiers. Use 1–12 fields and 1–24 rows. A row uses sum, product, difference, or divide with number constants or field IDs. Difference and divide take exactly two arguments. A toggle counts as zero or one. Display can be table or chart, using the same unit for a chart. Card specs contain no code, links, network requests or tool actions. Use normal replies for simple questions. When the user supplies an updated card snapshot in a follow-up, use those values in place of the original example.`;
