"use client";

import { useId, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { acceptsValue, type CardField, type CardValue, type CardValues, type ReplyCard } from "@/lib/intelligent-ui/card";
import { ReplyCardSnapshot, replyFieldText } from "./ReplyCardSnapshot";
import { CardActions, type CardIdentity } from "./CardActions";
import { CardActivityView } from "./CardActivityView";

function ReplyField({ field, value, change }: {
  field: CardField;
  value: CardValue;
  change: (value: CardValue) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  if (field.kind === "toggle") {
    return <label htmlFor={id} className="reply-card-toggle">
      <input id={id} type="checkbox" checked={Boolean(value)} onChange={event => change(event.target.checked)} />
      <span>{field.label}</span>
    </label>;
  }
  if (field.kind === "choice") {
    return <label htmlFor={id}>{field.label}
      <select id={id} value={String(value)} onChange={event => change(Number(event.target.value))}>
        {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>;
  }
  return <label htmlFor={id}>
    <span>{field.label}{field.kind === "range" && <output htmlFor={id}>{value}</output>}</span>
    <input id={id} type={field.kind} value={draft ?? String(value)} required min={field.min} max={field.max} step={field.step}
      onBlur={() => { if (field.kind === "range") setDraft(null); }}
      onChange={event => {
        if (acceptsValue(field, event.target.valueAsNumber)) {
          setDraft(null);
          change(event.target.valueAsNumber);
        } else {
          setDraft(event.target.value);
        }
      }}
    />
  </label>;
}

export function InteractiveReplyCard({ card, values, update, insertFollowUp, identity }: {
  card: ReplyCard;
  identity?: CardIdentity;
  values: CardValues;
  update: (values: CardValues) => void;
  insertFollowUp?: (text: string) => void;
}) {
  const { t } = useI18n();
  const [resetVersion, setResetVersion] = useState(0);
  return <form className="reply-card-form" onSubmit={event => {
    event.preventDefault();
    if (!insertFollowUp) return;
    const fields = card.fields.map(field => `${field.label} = ${replyFieldText(field, values[field.id], String, t("intelligentUi.yes"), t("intelligentUi.no"))}`);
    insertFollowUp([t("intelligentUi.followUpContext", { title: card.title }), ...fields, ""].join("\n"));
  }}>
    <div className="reply-card-fields" key={resetVersion}>
      {card.fields.map(field => <ReplyField key={field.id} field={field} value={values[field.id]}
        change={value => update({ ...values, [field.id]: value })} />)}
    </div>
    <ReplyCardSnapshot card={card} values={values} />
    {card.activity && <CardActivityView key={"activity-" + resetVersion} activity={card.activity} speed={Number(values[card.activity.speed])} />}
    {card.actions && identity && <CardActions card={card} identity={identity} values={values}
      apply={next => { update(next); setResetVersion(previous => previous + 1); }} />}
    <div className="reply-card-actions">
      {insertFollowUp && <button type="submit">{t("intelligentUi.followUp")}</button>}
      <button type="button" onClick={() => {
        update(Object.fromEntries(card.fields.map(field => [field.id, field.initial])));
        setResetVersion(previous => previous + 1);
      }}>{t("intelligentUi.reset")}</button>
    </div>
  </form>;
}
