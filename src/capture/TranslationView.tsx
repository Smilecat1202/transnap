import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OcrBlock } from "./types";

interface TranslationViewProps {
  imageUrl: string;
  blocks: OcrBlock[];
  translations: string[];
}

interface PixelSize {
  width: number;
  height: number;
}

function BlockItem({
  block,
  translation,
  viewport,
}: {
  block: OcrBlock;
  translation: string;
  viewport: PixelSize;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const maxFontSize = Math.max(8, viewport.height * block.height * 0.72);
  const [fontSize, setFontSize] = useState(maxFontSize);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let size = maxFontSize;
    element.style.fontSize = `${size}px`;
    // Shrink until the text fits the block width, down to a readable floor.
    while (element.scrollWidth > element.clientWidth && size > 8) {
      size -= 1;
      element.style.fontSize = `${size}px`;
    }
    setFontSize(size);
  }, [maxFontSize, translation, viewport.width]);

  return (
    <div
      ref={ref}
      className="translation-block"
      style={{
        left: `${block.x * 100}%`,
        top: `${block.y * 100}%`,
        width: `${block.width * 100}%`,
        height: `${block.height * 100}%`,
        fontSize,
      }}
    >
      {translation}
    </div>
  );
}

export default function TranslationView({
  imageUrl,
  blocks,
  translations,
}: TranslationViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<PixelSize>({ width: 0, height: 0 });

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize({ width: rect.width, height: rect.height });
    });
    observer.observe(element);
    return observer.disconnect();
  }, []);

  return (
    <div className="translation-view" ref={containerRef}>
      <img src={imageUrl} alt="captured region" className="translation-image" />
      <div className="translation-overlay">
        {blocks.map((block, index) => (
          <BlockItem
            key={index}
            block={block}
            translation={translations[index] ?? block.text}
            viewport={size}
          />
        ))}
      </div>
    </div>
  );
}
