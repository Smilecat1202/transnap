// AI (OCR/translation) types were removed together with the post-capture AI
// views while the product is focused on reliable base capture. They will be
// reintroduced alongside the AI module rather than kept as unused code.

export interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
}

export interface ProviderConfig {
  providerId: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface AppSettings {
  provider: ProviderConfig;
  targetLanguage: string;
  sourceLanguage: string;
  translationStyle: string;
  translationDomain: string;
  translationTemperature: number;
  translationInstructions: string;
  captureShortcut: string;
  historyShortcut: string;
  plainTextShortcut: string;
  plainTextEnabled: boolean;
  selectionShortcut: string;
  theme: string;
  ignoredApps: string[];
  shelfEdgeLength: number;
  shelfEdgeOrigin: number;
  shelfEdgeThickness: number;
  disabledTools: string[];
  showAdvancedTools: boolean;
  captureDefaultAction: string;
  captureShutterSound: boolean;
  captureKeepShadow: boolean;
  lastAnnotationTool: string;
  rememberAnnotationTool: boolean;
  shelfEnabled: boolean;
  boyenoteTargetFolder: string | null;
}

export interface OcrBlock {
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
}
