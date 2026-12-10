import { InlineKeyboard } from "grammy";

export const mainMenu = new InlineKeyboard()
  .text("👛 WALLETS", "menu:wallets").text("⇄ TRADE", "menu:trade").row()
  .text("DCA ENGINE", "menu:dca").text("COPY TRADING", "menu:copy").row()
  .text("SIGNAL WALLETS", "menu:signals").text("ACTIVE ORDERS", "menu:orders").row()
  .text("POSITIONS", "menu:positions").text("TOKEN SCANNER", "menu:scanner").row()
  .text("ANALYTICS", "menu:analytics").text("QUANTUM GUARDIAN", "menu:guardian").row()
  .text("REFERRALS", "menu:referrals").text("SETTINGS", "menu:settings").row()
  .text("HELP & SUPPORT", "menu:help");

export const languageKeyboard = new InlineKeyboard()
  .text("English", "onboard:lang:en").text("Français", "onboard:lang:fr").row()
  .text("Español", "onboard:lang:es").text("Português", "onboard:lang:pt").row()
  .text("中文", "onboard:lang:zh");

export const walletChoiceKeyboard = new InlineKeyboard()
  .text("Create a new wallet", "onboard:create_wallet").row()
  .text("Link an existing wallet", "onboard:link_wallet").row()
  .text("Skip for now", "onboard:skip");

export const backupDoneKeyboard = new InlineKeyboard()
  .text("I've saved my recovery key", "onboard:backup_done");

export const walletMenu = new InlineKeyboard()
  .text("＋ GENERATE NEW WALLET", "wallet:generate").row()
  .text("📥 IMPORT WALLET", "wallet:import").text("🔄 SWITCH WALLET", "wallet:switch").row()
  .text("💰 WALLET BALANCES", "wallet:balances").row()
  .text("📤 SEND SOL", "wallet:send").text("📥 RECEIVE", "wallet:receive").row()
  .text("📋 COPY ADDRESS", "wallet:copy").text("📜 TRANSACTIONS", "wallet:transactions").row()
  .text("🔐 SECURITY & BACKUP", "wallet:security").row()
  .text("✏️ RENAME WALLET", "wallet:rename").text("🗑 REMOVE WALLET", "wallet:remove").row()
  .text("⬅ MAIN MENU", "menu:home");

export const guardianKeyboard = new InlineKeyboard()
  .text("🛡 GUARDIAN DASHBOARD", "guardian:dashboard").row()
  .text("🔎 TOKEN SECURITY", "guardian:token").text("💧 LIQUIDITY GUARD", "guardian:liquidity").row()
  .text("🐋 WHALE ACTIVITY MONITOR", "guardian:whales").row()
  .text("📉 PRICE PROTECTION", "guardian:price").text("⚙️ SLIPPAGE GUARD", "guardian:slippage").row()
  .text("🚨 SUSPICIOUS TRANSACTIONS", "guardian:transactions").row()
  .text("🤖 AUTO-PROTECT SETTINGS", "guardian:auto").row()
  .text("🔔 ALERT HISTORY", "guardian:alerts").text("📊 RISK REPORT", "guardian:report").row()
  .text("⛔ EMERGENCY STOP", "guardian:stop").row()
  .text("⚙️ GUARDIAN SETTINGS", "guardian:settings").row()
  .text("⬅ MAIN MENU", "menu:home");

export const introText = (language: string, displayName: string) => {
  const copy: Record<string, [string, string, string]> = {
    en: ["Welcome", "Choose your language to get started.", "A Solana trading workspace for wallets, swaps, strategies and portfolio tools."],
    fr: ["Bienvenue", "Choisissez votre langue pour commencer.", "Un espace Solana pour les portefeuilles, swaps, stratégies et outils de portefeuille."],
    es: ["Bienvenido", "Elige tu idioma para comenzar.", "Un espacio Solana para wallets, intercambios, estrategias y herramientas de cartera."],
    pt: ["Bem-vindo", "Escolha seu idioma para começar.", "Um espaço Solana para carteiras, swaps, estratégias e ferramentas de portfólio."],
    zh: ["欢迎", "请选择语言以开始。", "用于钱包、兑换、策略和投资组合工具的 Solana 工作区。"]
  };
  const [welcome, prompt, description] = copy[language] ?? copy.en!;
  return `<b>⚡ QUANTUM TRADES</b>\n━━━━━━━━━━━━━━━━━━\n${welcome}, ${escapeHtml(displayName)}.\n${description}\n\n<b>${prompt}</b>`;
};

export const walletChoiceText = (language: string) => {
  const copy: Record<string, string> = {
    en: "<b>WALLET SETUP</b>\nCreate a new Solana wallet, link an existing public address in watch-only mode, or skip this step.",
    fr: "<b>CONFIGURATION DU PORTEFEUILLE</b>\nCréez un portefeuille Solana, associez une adresse publique en lecture seule ou ignorez cette étape.",
    es: "<b>CONFIGURACIÓN DE WALLET</b>\nCrea una wallet Solana, vincula una dirección pública en modo de solo lectura u omite este paso.",
    pt: "<b>CONFIGURAÇÃO DA CARTEIRA</b>\nCrie uma carteira Solana, vincule um endereço público somente para leitura ou ignore esta etapa.",
    zh: "<b>钱包设置</b>\n创建新的 Solana 钱包、以只读方式关联现有公钥，或暂时跳过。"
  };
  return copy[language] ?? copy.en!;
};

export const dashboardText = (displayName: string) =>
  [
    "<b>⚡ QUANTUM TRADES</b>",
    "━━━━━━━━━━━━━━━━━━",
    `Welcome, ${escapeHtml(displayName)}`,
    "",
    "<b>PORTFOLIO OVERVIEW</b>",
    "Portfolio: <b>Connect a wallet to view</b>",
    "Network: Solana Mainnet",
    "Execution: Manual approval",
    "",
    "Select a module below."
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
