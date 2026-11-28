import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("nova-shimmer rounded-[var(--radius-control)] bg-white/[0.05]", className)}
      {...props}
    />
  );
}

export { Skeleton };
