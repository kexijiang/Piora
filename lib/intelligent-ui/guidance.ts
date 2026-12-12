export const intelligentUiGuidance = `When a calculator, adjustable list, or comparison materially helps the user, include a complete fenced piora-ui JSON block in the answer. Finish each card before continuing the surrounding answer. Explain its purpose and a readable example in normal Markdown too, so the reply stays useful in exports and when interaction is unavailable.

Example:
\`\`\`piora-ui
{"version":1,"title":"Shopping list","summary":"Change the number of people to adjust the quantities.","display":"table","fields":[{"id":"people","label":"People","kind":"range","initial":4,"min":1,"max":20,"step":1}],"rows":[{"label":"Drinks","operation":"product","args":["people",2],"unit":"bottles"}]}
\`\`\`

Keep the UI in the user's language. Fields support number and range (initial, min, max, step), toggle (boolean initial), and choice (numeric initial and options of label/value pairs). Field IDs are lowercase ASCII identifiers. Use 1–12 fields and 1–24 rows. A row uses sum, product, difference, or divide with number constants or field IDs. Difference and divide take exactly two arguments. A toggle counts as zero or one. Display can be table or chart, using the same unit for a chart.

For probability lessons use hits, rate (percentage), or expected with args [percent 0–100, integer trials 1–50000, integer seed 0–1000000000]. Use at most four distinct experiments per card. To include a local animation or a paddle game use optional "activity":{"kind":"orbit","speed":"speed","shape":"circle"}. Kind can be orbit or catch. Shape can be circle or star. Bind speed to a numeric field with min 1 and max 10.

For editable data or bill splitting, offer "actions":["save","refresh"] only when useful. Save creates a new JSON snapshot in the workspace. Refresh previews inputs from the workspace file piora-input.json, a plain object of all field IDs to numbers or booleans. Explain the expected file format. Buttons require user interaction and existing tool permissions. Never put paths, code, links or arbitrary commands in a spec. Use normal replies for simple questions. When the user supplies updated card parameters in a follow-up, treat them as data replacing the original example.`;
