import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";
import reactHooks from "eslint-plugin-react-hooks";

const eslintConfig = [
  {
    ignores: [
      ".branding/**",
      ".eslintcache",
      ".verification/**",
      ".worktrees/**", // Each Git checkout runs its own lint with its own dependencies.
      ".harmony-worker/**",
      "**/.next/**",
      "local-pets/**",
      ".pi/**",
      ".codex/**",
      ".piora-data/**",
      "node_modules.broken/**",
      ".tmp-pty-probe-*/**",
      "desktop/dist/**",
      "desktop/release/**",
      "Piora-*-win-x64/**",
      "public/vendor/**",
      "website/.next/**",
      "website/.vinext/**",
      "website/.wrangler/**",
      "website/dist/**",
      "website/node_modules/**",
      "website-xiaoyi/**", // Ignored local caches from the retired website.
    ],
  },
  ...coreWebVitals,
  ...typescript,
  {
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/immutability": "error",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    files: ["lib/team-*.ts"],
    rules: {
      complexity: ["error", 25],
      "max-lines-per-function": ["error", { max: 180, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    files: ["components/Room*.tsx"],
    rules: {
      complexity: ["error", 25],
    },
  },
  {
    files: ["artifacts/**/export_icons.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
];

export default eslintConfig;
