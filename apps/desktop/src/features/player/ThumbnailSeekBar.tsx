//! The seek bar with thumbnails for the item that is playing. The tiles live
//! here rather than in the player, so each arriving tile re-renders only the
//! bar.

import { useCallback, type ComponentProps } from "react";

import { SeekBar } from "./SeekBar";
import { nearestTile } from "./seekThumbnails";
import { useSeekThumbnails } from "./useSeekThumbnails";
import type { PlayMediaKind } from "./playerTypes";

export function ThumbnailSeekBar({
  profileId,
  mediaKind,
  mediaId,
  ready,
  ...props
}: Omit<ComponentProps<typeof SeekBar>, "thumbnailAt"> & {
  profileId: string;
  mediaKind: PlayMediaKind;
  mediaId: number;
  /// The player has started; thumbnails wait for it.
  ready: boolean;
}) {
  const { clock } = props;
  const tiles = useSeekThumbnails({ profileId, mediaKind, mediaId, clock, enabled: ready });
  const thumbnailAt = useCallback(
    (sec: number) => nearestTile(tiles, sec, clock.get().durationSec),
    [clock, tiles]
  );
  return <SeekBar {...props} thumbnailAt={thumbnailAt} />;
}
