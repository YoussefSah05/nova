import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/// Nova's button: an Open Geometry action (styles/open-geometry.css).
///
/// No button draws a container. A glyph and a tracked label carry the
/// action; the hit area stays at least 44 px whatever is drawn.
///
/// - `default` / `primary`: amber geometry and label, the main action of a
///   dialog or row. (A hero's Play uses `PrimaryAction`, inside its orbit.)
/// - `secondary` / `glass` / `outline` / `tinted`: ivory, the usual action.
/// - `ghost`: quiet, sentence case, for low-key actions.
/// - `destructive`: red, for removing or deleting.
/// - `link`: inline text.
///
/// Selected or saved state is `aria-pressed`, which adds the amber underline.
const buttonVariants = cva("og-action [&_svg]:pointer-events-none", {
  variants: {
    variant: {
      default: "is-accent",
      secondary: "",
      tinted: "",
      outline: "",
      ghost: "is-quiet",
      destructive: "is-danger",
      link: "is-inline is-accent !min-h-0 !min-w-0 !p-0 underline-offset-4 hover:underline",
    },
    size: {
      default: "",
      sm: "is-small",
      lg: "is-large",
      icon: "is-icon",
      iconSm: "is-icon is-small",
      iconLg: "is-icon is-large",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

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
