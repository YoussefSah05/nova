//! Plain-language reasons for a stream that failed to open or stopped. The
//! engine's own message is kept as the detail line, never hidden.

export interface PlaybackErrorCopy {
  title: string;
  reason: string;
  /// The engine's message, when it adds anything beyond the reason.
  detail: string | null;
}

const RULES: { test: RegExp; title: string; reason: string }[] = [
  {
    test: /\b(401|403|forbidden|unauthori[sz]ed|geo|not allowed|entitle)/i,
    title: "This stream isn't available to you",
    reason: "The provider refused access. It may be limited to your subscription or region.",
  },
  {
    test: /\b(404|not found|no such file|gone)\b/i,
    title: "This stream is no longer there",
    reason: "The provider no longer lists this address. Refreshing the playlist may bring it back.",
  },
  {
    test: /(timed? ?out|timeout|network|connection|resolve|dns|unreachable|refused|reset)/i,
    title: "Couldn't reach the provider",
    reason:
      "The connection to the stream dropped or never opened. Check the network and try again.",
  },
  {
    test: /(codec|decod|unsupported|format|demux|unrecognized|no video|no audio)/i,
    title: "This stream couldn't be played",
    reason: "The provider sent video Nova can't decode.",
  },
  {
    test: /(loading failed|failed to open|could not open|cannot open|end of file|eof)/i,
    title: "This stream didn't open",
    reason: "The provider didn't send playable video. It may be offline right now.",
  },
];

export function describePlaybackError(raw: string): PlaybackErrorCopy {
  const message = raw.trim();
  const rule = RULES.find((candidate) => candidate.test.test(message));
  const title = rule?.title ?? "Playback stopped";
  const reason = rule?.reason ?? "Something went wrong while playing this title.";
  const detail = message && message.toLowerCase() !== reason.toLowerCase() ? message : null;
  return { title, reason, detail };
}
