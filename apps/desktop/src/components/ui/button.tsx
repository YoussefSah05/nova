import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  // Tactile transport controls: one static edge light, immediate press feedback.
  "group/btn relative inline-flex cursor-pointer touch-manipulation items-center justify-center gap-2 overflow-hidden whitespace-nowrap rounded-xl text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-enter)] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        // Brand: token-driven amber gradient + inset top highlight + a glow that
        // blooms on hover.
        default:
          "bg-[linear-gradient(to_bottom,var(--color-brand-hi),var(--color-brand-lo))] text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.3),var(--shadow-elev-1)] hover:brightness-110",
        // Glass pill.
        secondary:
          "border border-white/15 bg-white/[0.08] text-secondary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] hover:border-white/25 hover:bg-white/[0.14]",
        outline:
          "border border-border bg-transparent before:hidden hover:border-primary/50 hover:bg-white/[0.04] hover:text-foreground",
        ghost: "before:hidden hover:bg-white/5 hover:text-foreground",
        destructive: "bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90",
        link: "before:hidden text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-5 py-2",
        sm: "h-9 px-4",
        lg: "h-11 px-6",
        icon: "h-10 w-10",
        iconSm: "h-8 w-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
