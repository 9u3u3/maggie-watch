import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    // Sharp, crisp corners everywhere (hairline rounding, not pills) to match
    // the clean black/monospace aesthetic. `full` stays for dots + avatars.
    borderRadius: {
      none: "0",
      sm: "2px",
      DEFAULT: "2px",
      md: "2px",
      lg: "3px",
      xl: "3px",
      "2xl": "4px",
      "3xl": "6px",
      full: "9999px",
    },
    extend: {
      fontFamily: {
        sans: [
          "ui-monospace",
          "SF Mono",
          "JetBrains Mono",
          "Menlo",
          "Consolas",
          "monospace",
        ],
      },
      colors: {
        ink: "#000000",
        panel: "#141416",
        accent: "#ffffff",
      },
      keyframes: {
        floatUp: {
          "0%": { transform: "translateY(0) scale(0.8)", opacity: "0" },
          "15%": { transform: "translateY(-10px) scale(1.1)", opacity: "1" },
          "100%": { transform: "translateY(-240px) scale(1.5)", opacity: "0" },
        },
      },
      animation: {
        floatUp: "floatUp 2.4s cubic-bezier(0.22,1,0.36,1) forwards",
      },
    },
  },
  plugins: [],
};

export default config;
