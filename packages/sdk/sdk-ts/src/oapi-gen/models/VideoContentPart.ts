export interface VideoContentPart {
  type: "input_video" | "video_url";
  video_url:
    | string
    | {
        url: string;
      };
}
