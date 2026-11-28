import * as React from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";

import { cn } from "@/lib/utils";

const Slider = React.forwardRef<
  React.ElementRef<typeof SliderPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SliderPrimitive.Root
    ref={ref}
    className={cn(
      "relative flex w-full touch-none select-none items-center group/slider",
      className
    )}
    {...props}
  >
    {/* Open Geometry: a hairline track, the filled part in amber, and an
        open ring for the thumb (filled while held). */}
    <SliderPrimitive.Track className="relative h-px w-full grow bg-white/30">
      <SliderPrimitive.Range className="absolute h-full bg-[var(--og-accent)]" />
    </SliderPrimitive.Track>
    <SliderPrimitive.Thumb
      className="block h-3.5 w-3.5 rounded-full border-[1.5px] border-[var(--og-accent)] bg-[var(--nova-bg)] transition-colors hover:bg-[var(--og-accent-soft)] active:bg-[var(--og-accent)] focus-visible:outline focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--og-accent)] disabled:pointer-events-none"
      aria-label="Value"
    />
  </SliderPrimitive.Root>
));
Slider.displayName = SliderPrimitive.Root.displayName;

export { Slider };
