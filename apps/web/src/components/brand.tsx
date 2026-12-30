import { BRAND } from '@oxcloud/config/brand';

/** The wordmark in the variant that reads on the current theme. */
export function Wordmark({ height = 28 }: { height?: number }) {
  return (
    <>
      {/* biome-ignore lint/performance/noImgElement: static brand file served as is */}
      <img
        src="/brand/wordmark-on-light.png"
        alt={BRAND.name}
        style={{ height }}
        className="block w-auto dark-hidden"
      />
      {/* biome-ignore lint/performance/noImgElement: static brand file served as is */}
      <img
        src="/brand/wordmark-on-dark.png"
        alt={BRAND.name}
        style={{ height }}
        className="hidden w-auto dark-only"
      />
    </>
  );
}

export function Mark({ size = 28 }: { size?: number }) {
  // biome-ignore lint/performance/noImgElement: static brand file served as is
  return <img src="/brand/mark.png" alt={BRAND.name} width={size} height={size} className="block" />;
}
