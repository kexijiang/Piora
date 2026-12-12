import { useId } from "react";
import type { IdentityTone } from "@/lib/identities/types";

const colors = {
  ocean: ["#b6e9ff", "#569bec", "#385bcc", "#132d59"],
  mint: ["#baf6dc", "#51bda5", "#248382", "#114743"],
  amber: ["#fff1bb", "#ffb060", "#e3703e", "#6a351e"],
  iris: ["#e1d6ff", "#a28aeb", "#7250bd", "#382567"],
  rose: ["#ffe2eb", "#fc91ae", "#ce557f", "#712844"],
  graphite: ["#e7edf5", "#929eb1", "#495970", "#182232"],
} as const;

/** Small vector portraits stay sharp in both the directory and compact chat rows. */
export function IdentityAvatar({ tone, size = 44 }: { tone: IdentityTone; size?: number }) {
  const id = useId().replace(/:/g, "");
  const [light, base, shade, ink] = colors[tone] ?? colors.ocean;
  const happy = tone === "mint" || tone === "rose";
  const tilted = tone === "iris" || tone === "ocean";
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 64 64" style={{ flex: "none", display: "block" }}>
    <defs>
      <radialGradient id={id+"b"} cx=".3" cy=".08" r="1"><stop stopColor={light}/><stop offset=".64" stopColor={base}/><stop offset="1" stopColor={shade}/></radialGradient>
      <linearGradient id={id+"f"} x2=".15" y2="1"><stop stopColor="white"/><stop offset=".73" stopColor={light}/><stop offset="1" stopColor={base}/></linearGradient>
      <linearGradient id={id+"g"} x2=".24" y2="1"><stop stopColor={shade}/><stop offset=".74" stopColor={ink}/></linearGradient>
    </defs>
    <circle cx="32" cy="32" r="31.7" fill={`url(#${id}b)`}/>
    <g transform={`rotate(${tilted ? -9 : happy ? 8 : 0} 32 34)`}>
      {tone === "mint" ? <path fill={ink} d="M32 22C18 17 22 8 22 8c9 1 11 9 11 9s1-8 11-9c-1 9-5 12-12 14Z"/> :
        tone === "iris" || tone === "rose" ? <path fill={light} d="m13 30 2-16q1-4 4-1l10 9h6l10-9q3-3 4 1l2 16Z"/> :
        <><path stroke={ink} strokeWidth="2.7" d="M32 13v10"/><circle cx="32" cy="12.4" r="3.5" fill="white"/></>}
      <rect x="9" y="29" width="46" height="13" rx="6" fill={ink} opacity=".74"/>
      <rect x="12" y="20" width="40" height="34" rx="16" fill={shade} opacity=".45"/>
      <rect x="12" y="18" width="40" height="33" rx="15" fill={`url(#${id}f)`}/>
      <rect x="16" y="24" width="32" height="21" rx="10.5" fill={`url(#${id}g)`}/>
      <g fill="none" stroke="#fff" strokeWidth="3.7" strokeLinecap="round">
        {happy ? <path d="M22 35q3.5-6 7 0m6 0q3.5-6 7 0"/> : <path d="M25 32v4m14-4v4"/>}
      </g>
      {tone === "amber" && <g stroke={light} strokeWidth="1.5" fill="none"><circle cx="25" cy="34" r="6.3"/><circle cx="39" cy="34" r="6.3"/></g>}
      {tone === "graphite" && <path stroke={light} strokeWidth="1.5" d="m22 29 6 2m14-2-6 2"/>}
    </g>
  </svg>;
}
