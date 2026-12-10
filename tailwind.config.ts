import type { Config } from "tailwindcss";
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: { bg: "#F3F5FF", surface: "#FFFFFF", border: "#DDE2F3", text: "#1C2640", muted: "#526078", success: "#16866B", danger: "#D92D20", warn: "#B54708", accent: "#4F46E5" },
      fontFamily: { sans: ["var(--font-cairo)", "system-ui", "sans-serif"] },
    },
  },
  plugins: [],
} satisfies Config;
