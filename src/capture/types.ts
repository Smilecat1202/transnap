export interface OcrBlock {
  text: string;
  confidence: number;
  /** Normalized coordinates in [0, 1] with a top-left origin. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TranslationResponse {
  blocks: OcrBlock[];
  translations: string[];
}

export interface ProgressPayload {
  stage: "ocr" | "connecting" | "translating" | "done";
  progress: number;
}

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
}

export const STAGE_LABELS: Record<ProgressPayload["stage"], string> = {
  ocr: "正在识别文字…",
  connecting: "正在连接翻译服务…",
  translating: "正在翻译…",
  done: "翻译完成",
};
