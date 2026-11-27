//! Hero titles that rise in word by word behind a mask — React Bits
//! "SplitText" (DavidHDev/react-bits, MIT + Commons Clause) adapted to GSAP's
//! SplitText plugin and Nova's effects gate. Plays once per `text`; static text
//! when effects are off. The full title stays in the accessibility tree.

import { useLayoutEffect, useRef, type ElementType } from "react";
import { gsap } from "gsap";
import { SplitText } from "gsap/SplitText";

import { useEffectsAllowed } from "@/lib/effects";
import { cn } from "@/lib/utils";

gsap.registerPlugin(SplitText);

export function SplitTitle({
  text,
  as: Tag = "h1",
  className,
  delay = 0.05,
}: {
  text: string;
  as?: ElementType;
  className?: string;
  delay?: number;
}) {
  const ref = useRef<HTMLElement>(null);
  const allowed = useEffectsAllowed();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !allowed) return;
    let split: SplitText | null = null;
    const ctx = gsap.context(() => {
      split = new SplitText(el, { type: "words", mask: "words", wordsClass: "nova-split-word" });
      gsap.from(split.words, {
        yPercent: 110,
        opacity: 0,
        duration: 0.9,
        ease: "expo.out",
        stagger: 0.06,
        delay,
      });
    }, el);
    return () => {
      ctx.revert();
      split?.revert();
    };
  }, [text, allowed, delay]);

  return (
    <Tag ref={ref} aria-label={text} className={cn(className)}>
      {text}
    </Tag>
  );
}
