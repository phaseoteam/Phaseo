export interface ChatInputImagePart {
  image_url:
    | string
    | {
        detail?: "auto" | "low" | "high" | "original";
        url: string;
      };
  type: "image_url";
}
