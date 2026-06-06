import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        ink: "#07070b",
        panel: "#121219",
        accent: "#7c5cff",
      },
      keyframes: {
        floatUp: {
          "0%": { transform: "translateY(0) scale(0.8)", opacity: "0" },
          "15%": { transform: "translateY(-10px) scale(1.1)", opacity: "1" },
          "100%": { transform: "translateY(-240px) scale(1.5)", opacity: "0" },
        },
        slideUp: {
          "0%": { transform: "translateY(6px)", opacity: "0" },
          "100%": { transform: "translateY(0)", opacity: "1" },
        },
        pop: {
          "0%": { transform: "scale(0.9)", opacity: "0" },
          "100%": { transform: "scale(1)", opacity: "1" },
        },
      },
      animation: {
        floatUp: "floatUp 2.4s cubic-bezier(0.22,1,0.36,1) forwards",
        slideUp: "slideUp 0.18s ease-out",
        pop: "pop 0.15s ease-out",
      },
    },
  },
  plugins: [],
};

export default config;
