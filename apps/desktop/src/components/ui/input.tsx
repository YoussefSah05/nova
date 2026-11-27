import * as React from "react";

import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn(
        "flex h-9 w-full rounded-[var(--radius-control)] border-0 bg-white/[0.06] px-3 text-[14px] text-foreground shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)] outline-none transition-[box-shadow,background-color] placeholder:text-text-tertiary hover:bg-white/[0.08] focus-visible:bg-white/[0.08] focus-visible:shadow-[inset_0_0_0_1px_var(--color-primary),0_0_0_3px_color-mix(in_srgb,var(--color-primary)_28%,transparent)] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45",
        className
      )}
      {...props}
    />
  )
);
Input.displayName = "Input";

export { Input };
