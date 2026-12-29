// Whoop Whoop mark — variant A "double-W one stroke" (recommended of the
// five directions rendered 2026-12-20; Raymond picks the final, swap the
// path here and nothing else changes). One W whose middle peak splits in
// two: the double whoop in a single stroke. currentColor, no fill.
export function WhoopMark({ size = 22 }: { size?: number }) {
  return (
    <svg
      className="whoop-mark"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth={4.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M5 13 L12 35 L19 15 L24 29 L29 15 L36 35 L43 13" />
    </svg>
  );
}
