import type { Bar, Figure } from "./insight-options.ts";

/** Both supported locales group digits by three. Keep accurate text for
 * large totals even when a chart coordinate has to be rounded. */
export function figureText(value: string) {
  const [whole,fraction] = value.split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,",") + (fraction ? "." + fraction : "");
}

function aligned(values: string[]) {
  const scale = values.reduce((n,s)=>Math.max(n,s.split(".")[1]?.length ?? 0),0);
  return values.map(text=>{
    const [head,fraction=""] = text.split(".");
    return BigInt(head+fraction.padEnd(scale,"0"));
  });
}

/** Use a shared zero line. Zero, missing, and a negative amount are
 * distinct. Do not lose a small difference because of Number overflow. */
export function chartPoints(series: Figure[]) {
  const values = aligned(series.map(s=>s.amount));
  const zero=BigInt(0);
  const high = values.reduce((a,b)=>a>b ? a : b,zero);
  const low = values.reduce((a,b)=>a<b ? a : b,zero);
  const span = high-low;
  const coordinate = (v:bigint)=>span===zero ? 0 : Number((v-low)*BigInt(100000)/span)/1000;
  const base = coordinate(zero);
  return {
    base,points:values.map(v=>{
      const end = coordinate(v);
      return { bottom:Math.min(base,end),height:Math.abs(base-end),negative:v<zero,zero:v===zero };
    }),
  };
}
export function targetProgress(value: string, target: string) {
  const [a,b]=aligned([value,target]);
  if (a<=BigInt(0) || b<=BigInt(0)) return {label:"0%",width:0};
  const tenths = a*BigInt(1000)/b;
  const label = tenths===BigInt(0) ? "<0.1%" : tenths>BigInt(99999) ? ">9,999%" : String(Number(tenths)/10)+"%";
  return {label,width:a>=b ? 100 : Number(tenths)/10};
}
export function intervalLabel(item: Bar, interval: "day" | "month" | "year") {
  const {start,end}=item;
  if (interval==="day") return start.slice(5);
  if (interval==="month") return start.slice(0,7);
  return start.slice(0,4) + (start.slice(0,4)===end.slice(0,4) ? "" : "–"+end.slice(0,4));
}
