/**
 * A bookmark on a video's timeline, as any host can describe it: the Nucleum
 * app from a note's clips, or a browser extension from the page it runs on.
 */
export type ClipsTimelineItem = {
  id: string;
  /** Seconds from the start of the video. */
  timestamp: number;
  /** A title, the captured text or a note, shown as the frame's tooltip. */
  label?: string;
  /** File id of a frame grabbed at the timestamp, when there is one. */
  thumbnailFileId?: string;
};
