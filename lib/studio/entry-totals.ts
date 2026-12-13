import type { StudioDb } from "./database.ts";
import { addAmount, amountMean, amountText, blankAmount, decimalValue } from "./decimal.ts";
import type { EntryPage } from "./types.ts";

/** The same field can be text in an earlier app version. SQLite total()
 * would count "10 copies" as 10. Never partially parse a historical value. */
export function entryTotals(db: StudioDb, from: string, where: string, args: (string|number)[], names: string[], category?: string) {
  const sums = new Map(names.map(name=>[name,{sum:blankAmount(),count:0,invalid:0}]));
  const groups: EntryPage["groups"]=[];
  const keys = category ? [...names,category] : names;
  // Group identical strings before decoding. A single scan covers totals
  // and badges. Historical long notes must not turn into category labels.
  const sql = "SELECT v.key AS name, CASE WHEN length(v.value)<=500 THEN v.value END AS amount,count(*) AS n FROM "+
    from+",json_each(e.data,'$.values') v WHERE "+where+" AND v.value<>'' AND v.key IN ("+
    keys.map(()=>"?").join(",")+") GROUP BY v.key,amount"+(category ? " ORDER BY n DESC,amount" : "");
  for (const row of db.prepare(sql).iterate(...args,...keys)) {
    const count=Number(row.n);
    if (row.name===category) {
      if (groups.length<40 && typeof row.amount==="string" && row.amount.length<=120 && !/[\r\n]/.test(row.amount))
        groups.push({label:row.amount,count});
      continue;
    }
    const result = sums.get(String(row.name))!;
    const amount = decimalValue(row.amount);
    if (amount) {
      addAmount(result.sum,amount,count);
      result.count+=count;
    } else result.invalid+=count;
  }
  const totals: EntryPage["totals"] = [],invalid: string[] = [];
  for (const [name,result] of sums) {
    if (result.invalid) invalid.push(name);
    if (result.count) {
      const text = amountText(result.sum);
      // Keep the numeric wire format for ordinary totals. Use literal text
      // when conversion to a JS/Excel number would drop precision.
      const simple = text.replace(/\D/g,"").length<=15 && String(Number(text))===text;
      totals.push(simple ? {name,count:result.count,sum:Number(text)} :
        {name,count:result.count,sum:text,mean:amountMean(result.sum,result.count)});
    }
  }
  return { groups,totals,...(invalid.length && {invalidTotals:invalid}) };
}
