// AI (OCR/translation) types were removed together with the post-capture AI
// views while the product is focused on reliable base capture. They will be
// reintroduced alongside the AI module rather than kept as unused code.

export interface ProviderConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface AppSettings {
  provider: ProviderConfig;
  targetLanguage: string;
  sourceLanguage: string;
  captureShortcut: string;
  historyShortcut: string;
  plainTextShortcut: string;
  plainTextEnabled: boolean;
  theme: string;
  ignoredApps: string[];
  shelfEdgeLength: number;
  shelfEdgeOrigin: number;
  shelfEdgeThickness: number;
  disabledTools: string[];
}

export interface OcrBlock {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}
