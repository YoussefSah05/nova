import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/// Nova's button family.
///
/// - `default` / `primary`: solid amber — the one main action of a view.
/// - `secondary` / `glass`: frosted glass, for actions laid over artwork.
/// - `tinted`: an amber-tinted fill, the Apple "tinted" style for second actions
///   on plain surfaces.
/// - `outline`, `ghost`, `link`, `destructive`: quiet and destructive actions.
///
/// Icon sizes are round. Every variant presses to 0.97 and shows the same
/// focus ring; reduced motion drops the press scale.
const buttonVariants = cva(
  "group/btn relative inline-flex cursor-pointer touch-manipulation select-none items-center justify-center gap-2 overflow-hidden whitespace-nowrap font-semibold tracking-[-0.005em] transition-[color,background-color,border-color,box-shadow,transform,filter] duration-150 ease-[var(--ease-enter)] active:scale-[0.97] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-[1.1em] [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(0,0,0,0.4)] hover:brightness-[1.08] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.28),var(--shadow-brand-glow)] active:brightness-95",
        secondary: "nova-glass-control text-foreground",
        tinted:
          "bg-[color-mix(in_srgb,var(--color-primary)_16%,transparent)] text-[var(--color-amber-300)] hover:bg-[color-mix(in_srgb,var(--color-primary)_24%,transparent)]",
        outline:
          "border border-[var(--color-border-strong)] bg-transparent text-foreground hover:border-white/30 hover:bg-white/[0.05]",
        ghost: "font-medium text-text-secondary hover:bg-white/[0.07] hover:text-foreground",
        destructive:
          "bg-destructive text-destructive-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] hover:brightness-110",
        link: "h-auto px-0 font-medium text-primary underline-offset-4 hover:underline active:scale-100",
      },
      size: {
        default: "h-10 rounded-[var(--radius-control)] px-5 text-[14px]",
        sm: "h-8 rounded-[9px] px-3.5 text-[13px]",
        lg: "h-12 rounded-[12px] px-6 text-[15px] [&_svg]:size-[18px]",
        icon: "h-10 w-10 rounded-full",
        iconSm: "h-8 w-8 rounded-full",
        iconLg: "h-11 w-11 rounded-full [&_svg]:size-5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

type Variant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;

/// Friendlier names that read better at call sites.
const ALIASES = { primary: "default", glass: "secondary" } as const satisfies Record<
  string,
  Variant
>;

export interface ButtonProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    Omit<VariantProps<typeof buttonVariants>, "variant"> {
  variant?: Variant | keyof typeof ALIASES;
  asChild?: boolean;
}

function resolveVariant(variant: ButtonProps["variant"]): Variant | undefined {
  if (variant === undefined || variant === null) return undefined;
  return variant in ALIASES ? ALIASES[variant as keyof typeof ALIASES] : (variant as Variant);
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant: resolveVariant(variant), size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
