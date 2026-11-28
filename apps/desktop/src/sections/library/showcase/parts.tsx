//! Pieces the My Universe showcases share: the view switch, a channel logo
//! plate that adapts to the logo, a title banner (text-free backdrop + title
//! logo, falling back to a blurred poster), and arrow-key handling.

import type { CSSProperties, ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Globe2,
  LayoutGrid,
  Orbit,
  PanelTop,
  Rows3,
} from "@/components/icons";

import { Artwork } from "@/components/Artwork";
import type { BrowseItem, BrowseTab } from "@/features/browse/queries";
import { TitleLogo } from "@/features/browse/TitleLogo";
import { useTitleArt } from "@/features/browse/titleArt";
import { tmdbSized } from "@/lib/artwork";
import { useLogoTone } from "@/lib/logoTone";
import { cn } from "@/lib/utils";
import { initials, showcaseOptions, titleBackdrop, type ShowcaseView } from "./model";

const ICONS: Record<ShowcaseView, typeof Globe2> = {
  sphere: Globe2,
  shelf: Rows3,
  ring: Orbit,
  gallery: Film,
  hero: PanelTop,
  grid: LayoutGrid,
};

export function ShowcaseSwitch({
  tab,
  view,
  onView,
}: {
  tab: BrowseTab;
  view: ShowcaseView;
  onView: (view: ShowcaseView) => void;
}) {
  return (
    <div className="universe-switch" role="group" aria-label="Presentation">
      {showcaseOptions(tab).map(({ value, label }) => {
        const Icon = ICONS[value];
        return (
          <button
            key={value}
            type="button"
            className="universe-switch-option"
            aria-pressed={view === value}
            onClick={() => onView(value)}
          >
            <Icon size={15} strokeWidth={1.6} aria-hidden />
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function StepButtons({
  label,
  onPrev,
  onNext,
  disabled,
}: {
  label: string;
  onPrev: () => void;
  onNext: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex gap-2">
      <button
        type="button"
        className="universe-step"
        aria-label={`Previous ${label}`}
        onClick={onPrev}
        disabled={disabled}
      >
        <ChevronLeft size={18} strokeWidth={1.6} aria-hidden />
      </button>
      <button
        type="button"
        className="universe-step"
        aria-label={`Next ${label}`}
        onClick={onNext}
        disabled={disabled}
      >
        <ChevronRight size={18} strokeWidth={1.6} aria-hidden />
      </button>
    </div>
  );
}

/// A channel logo on a plate that suits it: porcelain for dark ink, the
/// logo's own colour for boxed logos, deep glass for light ink, and a
/// monogram when the channel has no usable logo.
export function ChannelPlate({
  item,
  className,
  style,
  round,
}: {
  item: BrowseItem;
  className?: string;
  style?: CSSProperties;
  round?: boolean;
}) {
  const tone = useLogoTone(item.posterUrl);
  const mode = tone?.mode ?? "light";
  const monogram = (
    <span className="universe-monogram" aria-hidden>
      {initials(item.title)}
    </span>
  );
  return (
    <span
      className={cn(
        "universe-plate",
        `is-${item.posterUrl ? mode : "none"}`,
        round && "is-round",
        className
      )}
      style={{
        ...(mode === "fill" || mode === "tint" ? { background: tone?.background } : {}),
        ...style,
      }}
    >
      <Artwork
        src={item.posterUrl}
        alt=""
        decoding="async"
        draggable={false}
        className={mode === "cover" ? "universe-plate-cover" : "universe-plate-logo"}
        fallback={monogram}
      />
    </span>
  );
}

/// A title's wide banner. `rich` asks for the TMDB title art (text-free
/// backdrop and title logo); otherwise the summary's backdrop is used. With
/// no backdrop at all the poster fills the frame, blurred, under the title.
export function TitleBanner({
  item,
  profileId,
  rich,
  size = "w780",
  showLogo = true,
  children,
  className,
}: {
  item: BrowseItem;
  profileId: string;
  rich?: boolean;
  size?: `w${number}`;
  showLogo?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const art = useTitleArt(profileId, rich ? item : null);
  const backdrop = tmdbSized(art?.backdropUrl ?? titleBackdrop(item), size);
  const poster = tmdbSized(item.posterUrl, "w342");
  return (
    <span className={cn("universe-banner", className)}>
      <Artwork
        src={backdrop}
        alt=""
        decoding="async"
        draggable={false}
        className="universe-banner-art"
        fallback={
          <Artwork
            src={poster}
            alt=""
            decoding="async"
            draggable={false}
            className="universe-banner-art is-poster"
            fallback={<span className="universe-banner-empty" aria-hidden />}
          />
        }
      />
      <span className="universe-banner-shade" aria-hidden />
      {showLogo ? (
        <TitleLogo
          as="span"
          title={item.title}
          logoUrl={art?.logoUrl}
          className="universe-banner-title"
          logoClassName="universe-banner-logo"
        />
      ) : null}
      {children}
    </span>
  );
}

/// The large title logo (or title) for the selected film or show.
export function SelectedTitle({ item, profileId }: { item: BrowseItem; profileId: string }) {
  const art = useTitleArt(profileId, item);
  return (
    <TitleLogo
      as="h3"
      title={item.title}
      logoUrl={art?.logoUrl}
      className="universe-selected-title"
      logoClassName="universe-selected-logo"
    />
  );
}
