import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "playwright-report/**",
      "test-results/**",
      "coverage/**",
      "public/worklets/**",
      "public/workers/**",
      "next-env.d.ts",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@anthropic-ai/*", "anthropic", "anthropic/*"],
              message:
                "Guitar Home AI policy prohibits Anthropic/Claude packages. Use OpenAI, Google Gemini, xAI/Grok, or open/local models.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "react",
                "react/*",
                "react-dom",
                "react-dom/*",
                "next",
                "next/*",
                "node:*",
                "@anthropic-ai/*",
                "anthropic",
                "anthropic/*",
              ],
              message:
                "src/core/ must remain pure TypeScript with zero React, Next.js, DOM, or Node-only dependencies.",
            },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        {
          name: "window",
          message: "src/core/ must not access browser DOM globals.",
        },
        {
          name: "document",
          message: "src/core/ must not access browser DOM globals.",
        },
        {
          name: "navigator",
          message: "src/core/ must not access browser DOM globals.",
        },
        {
          name: "localStorage",
          message: "src/core/ must not access browser storage globals.",
        },
      ],
    },
  },
];

export default eslintConfig;
