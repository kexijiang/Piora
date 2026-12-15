import { useId } from "react";
import type { IdentityTone } from "@/lib/identities/types";

const colors = {
  ocean: ["#bdf7ff", "#49cfff", "#1975ff", "#2933bb"],
  mint: ["#c3fff0", "#56e7bf", "#11af95", "#007889"],
  amber: ["#fff5a6", "#ffd052", "#ff8c21", "#ec481e"],
  iris: ["#f1d4ff", "#ce90ff", "#9057ff", "#5b35d0"],
  rose: ["#ffe9da", "#ff97b8", "#fc5684", "#cc2c6d"],
  graphite: ["#e5f4ff", "#a9bfd9", "#637b9c", "#37445e"],
} as const satisfies Record<IdentityTone, readonly string[]>;

export function IdentityDirectoryIcon({ size = 18 }: { size?: number }) {
  const id = useId();
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 64 64">
    <defs>
      <linearGradient id={id} x2=".22" y2="1">
        <stop stopColor="#5bdbff"/>
        <stop offset=".5" stopColor="#3089ff"/>
        <stop offset="1" stopColor="#5934e2"/>
      </linearGradient>
    </defs>
    {[16, 106, 196, 286].map(angle =>
      <path key={angle} transform={`rotate(${angle} 32 32)`} fill={`url(#${id})`} opacity=".9"
        d="M32 32C3 32 10 2 27 2 45 2 49 24 32 32Z"/>)}
    <path fill="white" d="M32 13Q35 29 51 32 35 35 32 51 29 35 13 32 29 29 32 13Z"/>
  </svg>;
}

// Keep a distinct silhouette for each saved tone, even at the sidebar's 20 px.
function Motif({ tone, shade }: { tone: IdentityTone; shade: string }) {
  switch (tone) {
    case "mint":
      return <>
        <path fill="white" d="M31 52Q32 32 50 17 36 33 35 52Z"/>
        <path d="M32 36C30 21 39 13 53 12 55 25 50 36 32 36ZM31 42Q11 45 9 21 32 21 31 42Z"/>
        <path fill="white" d="M33 45Q22 33 16 29 29 34 31 39 33 31 47 21 37 31 33 45Z"/>
      </>;
    case "amber":
      return <>
        <path fill="#fffdf1" d="M32 6C36 22 42 28 58 32 42 36 36 42 32 58 28 42 22 36 6 32 22 28 28 22 32 6Z"/>
        <path fill={shade} opacity=".56" d="M32 6V32H6Q27 27 32 6M32 58V32H58Q37 37 32 58"/>
      </>;
    case "iris":
      return <>
        <path d="M17 46Q14 36 20 27L24 28 22 24Q30 12 51 11 51 22 47 28L36 32 43 33Q36 45 20 45Z"/>
        <path fill={shade} d="M17 46Q37 34 45 18 36 43 22 44Z"/>
        <path fill="white" d="M11 53Q15 40 44 19 34 32 16 51Z"/>
      </>;
    case "rose":
      return <>
        {[0, 72, 144, 216, 288].map(angle =>
          <path key={angle} transform={`rotate(${angle} 32 32)`} opacity=".96" d="M32 33C9 20 22 5 33 8S47 25 32 33Z"/>)}
        <circle cx="32" cy="32" r="3.3" fill="white"/>
      </>;
    case "graphite":
      return <g transform="rotate(-33 32 32)">
        <circle cx="32" cy="32" r="17"/>
        <path fill="white" d="M15 26C-20 41 84 41 49 26C96 48-32 48 15 26Z"/>
      </g>;
    default:
      return <>
        <path d="M0 32C20 47 35 4 64 28Q68 38 60 48C47 14 19 60-1 40Z"/>
        <path fill={shade} d="M-1 40C26 56 35 15 65 41V67H-1Z"/>
        <path fill="white" d="M4 41C30 59 42 22 62 41 42 28 35 66 4 41Z"/>
      </>;
  }
}

export function IdentityAvatar({ tone, size = 44, shape = "circle" }: { tone: IdentityTone; size?: number; shape?: "circle" | "tile" }) {
  const id = useId();
  const [light, tint, base, deep] = colors[tone] ?? colors.ocean;
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 64 64" style={{ flex: "none", display: "block" }}>
    <defs>
      <linearGradient id={id + "bg"} x2=".8" y2="1">
        <stop stopColor={light}/>
        <stop offset=".33" stopColor={tint}/>
        <stop offset=".67" stopColor={base}/>
        <stop offset="1" stopColor={deep}/>
      </linearGradient>
      <linearGradient id={id + "light"} x2=".8" y2="1">
        <stop stopColor="white"/>
        <stop offset=".5" stopColor={light}/>
        <stop offset="1" stopColor={tint}/>
      </linearGradient>
      <linearGradient id={id + "shade"} y1=".25" x2=".88" y2="1">
        <stop stopColor={tint}/>
        <stop offset=".5" stopColor={base}/>
        <stop offset="1" stopColor={deep}/>
      </linearGradient>
      <clipPath id={id + "clip"}>
        {shape === "tile" ? <rect width="64" height="64" rx="21"/> : <circle cx="32" cy="32" r="31.7"/>}
      </clipPath>
    </defs>
    <g clipPath={`url(#${id}clip)`}>
      <rect width="64" height="64" fill={`url(#${id}bg)`}/>
      <g fill={`url(#${id}light)`}><Motif tone={tone} shade={`url(#${id}shade)`}/></g>
    </g>
  </svg>;
}
