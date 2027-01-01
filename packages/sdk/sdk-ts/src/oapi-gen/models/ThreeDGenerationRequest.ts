/**
 * Supply exactly one of prompt and image_url. Additional views require image_url.
 */
export interface ThreeDGenerationRequest {
  enable_pbr?: boolean;
  face_count?: number;
  image_url?: string;
  images?: {
    role: "back_view" | "left_view" | "right_view";
    url: string;
  }[];
  model: string;
  output_format?: "glb";
  prompt?: string;
}
