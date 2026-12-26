import { cn } from "@/lib/utils";

const usd = (n: number) => (n > 0 && n < 0.01 ? n.toFixed(3) : n.toFixed(2));

// What a paid button may cost, from typical to most: one amount when both
// round alike.
export function PriceRange({
  price,
  className,
}: {
  price: { typical: number; max: number };
  className?: string;
}) {
  const [low, high] = [usd(price.typical), usd(price.max)];
  return (
    <span className={cn("font-mono font-normal opacity-85", className)}>
      ≈ ${low === high ? low : `${low}–${high}`}
    </span>
  );
}
