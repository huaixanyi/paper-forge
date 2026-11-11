import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        paper: {
          darkest: "#0B0F19",
          darker: "#0D111F",
          dark: "#111726",
          panel: "#13192B",
          surface: "#161D31",
          card: "#1A233A",
          hover: "#202B48",
          border: "#1C2640",
          "border-bright": "#2A385C",
          "border-subtle": "#222E4D",
          muted: "#94A3B8",
          dim: "#64748B",
          light: "#EFF5FF",
          purple: "#A855F7",
          "purple-hover": "#9333EA",
          "purple-dark": "#2A1745",
          "purple-light": "#C084FC",
          gold: "#A855F7", // gracefully aliased so existing paper-gold references become the new purple theme
          "gold-light": "#C084FC",
          cyan: "#38BDF8",
          "cyan-bright": "#7DD3FC",
          teal: "#0284C7",
          success: "#10B981",
          warning: "#F59E0B",
          danger: "#EF4444"
        }
      },
      fontFamily: {
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"],
        sans: ["var(--font-sans)", "system-ui", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "Roboto", "sans-serif"],
      }
    },
  },
  plugins: [],
};
export default config;
