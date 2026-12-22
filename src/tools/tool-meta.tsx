import type { ReactNode } from "react";

export type ToolKey =
  | "qr"
  | "batch"
  | "ocr"
  | "text"
  | "security"
  | "sleep"
  | "rename";

export interface ToolMeta {
  key: ToolKey;
  label: string;
  desc: string;
  usage: string;
  icon: ReactNode;
}

const iconProps = {
  width: 22,
  height: 22,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export const TOOLS: ToolMeta[] = [
  {
    key: "qr",
    label: "二维码",
    desc: "文本生成二维码，识别图片中的码",
    usage: "可从托盘菜单打开",
    icon: (
      <svg {...iconProps}>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <path d="M14 14h3v3M21 14v7M14 21h3" />
      </svg>
    ),
  },
  {
    key: "batch",
    label: "图片批处理",
    desc: "批量压缩、转换格式、调整尺寸",
    usage: "可从托盘菜单打开",
    icon: (
      <svg {...iconProps}>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <circle cx="9" cy="11" r="1.6" />
        <path d="M21 16l-5-5L6 20" />
      </svg>
    ),
  },
  {
    key: "ocr",
    label: "文字识别",
    desc: "离线 OCR，提取图片中的文字",
    usage: "可从托盘菜单打开",
    icon: (
      <svg {...iconProps}>
        <path d="M4 7V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v2M20 17v2a1 1 0 01-1 1h-3M7 20H5a1 1 0 01-1-1v-2" />
        <path d="M8 12h8M8 15h5" />
      </svg>
    ),
  },
  {
    key: "text",
    label: "文本工具",
    desc: "JSON、Base64、URL、简繁转换",
    usage: "在本页点击打开",
    icon: (
      <svg {...iconProps}>
        <path d="M4 6h7M7.5 6v12M14 18l4-12 4 12M15.5 14.5h5" />
      </svg>
    ),
  },
  {
    key: "security",
    label: "安全工具",
    desc: "密码生成，文件哈希校验",
    usage: "在本页点击打开",
    icon: (
      <svg {...iconProps}>
        <path d="M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" />
        <path d="M9 12l2 2 4-4" />
      </svg>
    ),
  },
  {
    key: "sleep",
    label: "防休眠",
    desc: "阻止系统睡眠或屏幕熄灭",
    usage: "在本页点击打开",
    icon: (
      <svg {...iconProps}>
        <path d="M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z" />
      </svg>
    ),
  },
  {
    key: "rename",
    label: "批量重命名",
    desc: "规则化批量改名，可预览",
    usage: "在本页点击打开",
    icon: (
      <svg {...iconProps}>
        <path d="M12 20h9" />
        <path d="M16.5 3.5l4 4L7 21l-4 1 1-4 12.5-14.5z" />
      </svg>
    ),
  },
];

export function getTool(key: string): ToolMeta | undefined {
  return TOOLS.find((tool) => tool.key === key);
}
