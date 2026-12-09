import { InlineKeyboard } from "grammy";

export const mainMenu = new InlineKeyboard()
  .text("Wallets", "menu:wallets").text("Trade", "menu:trade").row()
  .text("DCA Engine", "menu:dca").text("Copy Trading", "menu:copy").row()
  .text("Signal Wallets", "menu:signals").text("Active Orders", "menu:orders").row()
  .text("Positions", "menu:positions").text("Token Scanner", "menu:scanner").row()
  .text("Analytics", "menu:analytics").text("Quantum Guardian", "menu:guardian").row()
  .text("Referrals", "menu:referrals").text("Settings", "menu:settings").row()
  .text("Help & Support", "menu:help");

export const dashboardText = (displayName: string) =>
  [
    "<b>⚡ QUANTUM TRADES</b>",
    "━━━━━━━━━━━━━━━━━━",
    `Welcome, ${escapeHtml(displayName)}`,
    "",
    "<b>PORTFOLIO OVERVIEW</b>",
    "Portfolio: <b>Not connected</b>",
    "Network: Solana Mainnet",
    "Execution: Manual approval",
    "",
    "Choose a module to continue."
  ].join("\n");

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char] ?? char);
}

export const moduleLabels: Record<string, string> = {
  wallets: "Wallets", trade: "Trade Terminal", dca: "DCA Engine",
  copy: "Copy Trading", signals: "Signal Wallets", orders: "Active Orders",
  positions: "Positions", scanner: "Token Scanner", analytics: "Analytics",
  guardian: "Quantum Guardian", referrals: "Referrals", settings: "Settings",
  help: "Help & Support"
};
