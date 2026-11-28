import * as React from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";

import { cn } from "@/lib/utils";

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn(
      // Open Geometry: a hairline with a ring that travels along it and fills
      // in amber when on. 44 px tall target, 36 × 14 drawing.
      "og-switch peer relative inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center bg-transparent text-[var(--og-muted)] focus-visible:rounded-[4px] focus-visible:outline-[1.5px] focus-visible:outline-offset-0 focus-visible:outline-[var(--og-accent)] disabled:cursor-not-allowed disabled:opacity-40 data-[state=checked]:text-[var(--og-accent)]",
      className
    )}
    {...props}
  >
    <SwitchPrimitive.Thumb
      className={cn(
        "og-switch-thumb pointer-events-none block h-3 w-3 rounded-full border-[1.5px] border-current bg-[var(--nova-bg)] transition-[transform,background-color] duration-200 ease-[var(--nova-ease)] data-[state=checked]:translate-x-[11px] data-[state=checked]:bg-current data-[state=unchecked]:-translate-x-[11px] motion-reduce:transition-none"
      )}
    />
  </SwitchPrimitive.Root>
));
Switch.displayName = SwitchPrimitive.Root.displayName;

export { Switch };
