/**
 * A bookmark on a video's timeline, as any host can describe it: the Nucleum
 * app from a note's clips, or a browser extension from the page it runs on.
 */
export type ClipsTimelineItem = {
  id: string;
  /** Seconds from the start of the video. */
  timestamp: number;
  /** Text shown beside the frame: a title, the captured text or a note. */
  label?: string;
  /** File id of a frame grabbed at the timestamp, when there is one. */
  thumbnailFileId?: string;
  hasNotes?: boolean;
  linkCount?: number;
};
