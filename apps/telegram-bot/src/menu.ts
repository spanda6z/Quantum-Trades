import { InlineKeyboard } from "grammy";

/**
 * Telegram controls the actual button font, shape and color from the user's
 * client theme. Keep labels short and consistent so the interface feels calm
 * and deliberate across iOS, Android and Desktop.
 */
export const mainMenu = new InlineKeyboard()
  .text("Wallets", "menu:wallets").text("Trade", "menu:trade").row()
  .text("DCA Engine", "menu:dca").text("Copy Trading", "menu:copy").row()
  .text("Signal Wallets", "menu:signals").text("Active Orders", "menu:orders").row()
  .text("Positions", "menu:positions").text("Token Scanner", "menu:scanner").row()
  .text("Analytics", "menu:analytics").text("Quantum Guardian", "menu:guardian").row()
  .text("Referrals", "menu:referrals").text("Settings", "menu:settings").row()
  .text("Help & Support", "menu:help");

export const languageKeyboard = new InlineKeyboard()
  .text("English", "onboard:lang:en").text("Français", "onboard:lang:fr").row()
  .text("Español", "onboard:lang:es").text("Português", "onboard:lang:pt").row()
  .text("中文", "onboard:lang:zh");

export const walletChoiceKeyboard = new InlineKeyboard()
  .text("Create wallet", "onboard:create_wallet").text("Link wallet", "onboard:link_wallet").row()
  .text("Skip for now", "onboard:skip");

export const backupDoneKeyboard = new InlineKeyboard()
  .text("I've saved my recovery key", "onboard:backup_done");

export const walletMenu = new InlineKeyboard()
  .text("Generate wallet", "wallet:generate").text("Import wallet", "wallet:import").row()
  .text("Switch wallet", "wallet:switch").text("Wallet balances", "wallet:balances").row()
  .text("Send SOL", "wallet:send").text("Receive", "wallet:receive").row()
  .text("Copy address", "wallet:copy").text("Transactions", "wallet:transactions").row()
  .text("Security & backup", "wallet:security").row()
  .text("Rename wallet", "wallet:rename").text("Remove wallet", "wallet:remove").row()
  .text("Main menu", "menu:home");

export const guardianKeyboard = new InlineKeyboard()
  .text("Guardian overview", "guardian:dashboard").row()
  .text("Token security", "guardian:token").text("Liquidity monitor", "guardian:liquidity").row()
  .text("Wallet activity", "guardian:whales").text("Price protection", "guardian:price").row()
  .text("Slippage limits", "guardian:slippage").text("Suspicious activity", "guardian:transactions").row()
  .text("Auto-Protect", "guardian:auto").text("Alert history", "guardian:alerts").row()
  .text("Risk report", "guardian:report").text("Emergency stop", "guardian:stop").row()
  .text("Guardian settings", "guardian:settings").row()
  .text("Main menu", "menu:home");

const divider = "────────────────────";

export const introText = (language: string, displayName: string) => {
  const copy: Record<string, [string, string, string]> = {
    en: ["Welcome", "Choose your language to get started.", "A Solana trading workspace for wallets, swaps, strategies and portfolio tools."],
    fr: ["Bienvenue", "Choisissez votre langue pour commencer.", "Un espace Solana pour les portefeuilles, swaps, stratégies et outils de portefeuille."],
    es: ["Bienvenido", "Elige tu idioma para comenzar.", "Un espacio Solana para wallets, intercambios, estrategias y herramientas de cartera."],
    pt: ["Bem-vindo", "Escolha seu idioma para começar.", "Um espaço Solana para carteiras, swaps, estratégias e ferramentas de portfólio."],
    zh: ["欢迎", "请选择语言以开始。", "用于钱包、兑换、策略和投资组合工具的 Solana 工作区。"]
  };
  const [welcome, prompt, description] = copy[language] ?? copy.en!;
  return [
    "<b>QUANTUM TRADES</b>",
    divider,
    `${welcome}, ${escapeHtml(displayName)}.`,
    description,
    "",
    `<b>${prompt}</b>`
  ].join("\n");
};

export const walletChoiceText = (language: string) => {
  const copy: Record<string, string> = {
    en: "<b>WALLET SETUP</b>\nCreate a Solana wallet, link an existing public address in watch-only mode, or continue without a wallet.",
    fr: "<b>CONFIGURATION DU PORTEFEUILLE</b>\nCréez un portefeuille Solana, associez une adresse publique en lecture seule ou continuez sans portefeuille.",
    es: "<b>CONFIGURACIÓN DE WALLET</b>\nCrea una wallet Solana, vincula una dirección pública en modo de solo lectura o continúa sin wallet.",
    pt: "<b>CONFIGURAÇÃO DA CARTEIRA</b>\nCrie uma carteira Solana, vincule um endereço público em modo somente leitura ou continue sem carteira.",
    zh: "<b>钱包设置</b>\n创建 Solana 钱包、以只读方式关联现有公钥，或暂时不添加钱包。"
  };
  return copy[language] ?? copy.en!;
};

export const dashboardText = (displayName: string) =>
  [
    "<b>QUANTUM TRADES</b>",
    divider,
    `Welcome, ${escapeHtml(displayName)}`,
    "",
    "<b>PORTFOLIO</b>",
    "Wallet: <b>Not connected</b>",
    "Network: Solana Mainnet",
    "Trading mode: Manual approval",
    "",
    "Choose a workspace below."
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
