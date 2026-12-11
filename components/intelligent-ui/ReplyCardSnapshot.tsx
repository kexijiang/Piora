"use client";

import { useI18n } from "@/hooks/useI18n";
import { cardResults, type CardField, type CardValues, type CardValue, type ReplyCard } from "@/lib/intelligent-ui/card";

export function replyFieldText(field: CardField, value: CardValue, format: (n: number) => string, yes: string, no: string): string {
  if (field.kind === "choice") return field.options.find(option => option.value === value)?.label ?? String(value);
  if (typeof value === "boolean") return value ? yes : no;
  return format(value);
}

export function ReplyCardSnapshot({ card, values, showInputs = false }: {
  card: ReplyCard;
  values: CardValues;
  showInputs?: boolean;
}) {
  const { locale, t } = useI18n();
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format;
  const results = cardResults(card, values);
  const chart = card.display === "chart" && results.every(row => row.value !== null && row.value >= 0 && row.unit === results[0]?.unit);
  const max = chart ? Math.max(1, ...results.map(row => row.value ?? 0)) : 1;
  return <>
    {showInputs && <dl className="reply-card-inputs">{card.fields.map(field => <div key={field.id}>
      <dt>{field.label}</dt>
      <dd>{replyFieldText(field, values[field.id], format, t("intelligentUi.yes"), t("intelligentUi.no"))}</dd>
    </div>)}</dl>}
    <table>
      <tbody>{results.map((row, index) => <tr key={index}>
        <th scope="row">{row.label}</th>
        <td>{row.value === null ? t("intelligentUi.unavailableValue") : [format(row.value), row.unit].filter(Boolean).join(" ")}
          {chart && row.value !== null && <meter aria-hidden="true" value={row.value} min={0} max={max} />}
        </td>
      </tr>)}</tbody>
    </table>
  </>;
}
