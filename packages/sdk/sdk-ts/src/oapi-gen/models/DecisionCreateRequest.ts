/**
 * OpenAI-compatible input and ordered questions are the preferred format. Legacy state and named question maps remain supported. The response format follows the request format; do not mix the two.
 */
export type DecisionCreateRequest =
  | {
      debug?: {
        enabled?: boolean;
        return_upstream_request?: boolean;
        return_upstream_response?: boolean;
        trace?: boolean;
        trace_level?: "summary" | "full";
      };
      echo_upstream_request?: boolean;
      input:
        | string
        | {
            content:
              | string
              | (
                  | {
                      text: string;
                      type: "input_text";
                    }
                  | {
                      detail?: "low" | "high" | "auto" | "original" | null;
                      image_url: string;
                      type: "input_image";
                    }
                  | {
                      input_audio: {
                        data?: string;
                        format?: "wav" | "mp3";
                        url?: string;
                      };
                      type: "input_audio";
                    }
                  | {
                      type: "input_video";
                      video_url:
                        | string
                        | {
                            url: string;
                          };
                    }
                  | {
                      file_data: string;
                      type: "input_file";
                    }
                  | {
                      file_url: string;
                      type: "input_file";
                    }
                )[];
            role: "user";
            type?: "message";
          }[];
      meta?: boolean;
      metadata?: {
        [key: string]: unknown;
      };
      model: string;
      models?: string[];
      provider?: {
        allow_fallbacks?: boolean | null;
        data_collection?: "allow" | "deny" | null;
        enforce_distillable_text?: boolean | null;
        ignore?: string[];
        include_alpha?: boolean;
        max_price?: {
          audio?: number | string;
          completion?: number | string;
          image?: number | string;
          prompt?: number | string;
          request?: number | string;
        };
        only?: string[];
        order?: string[];
        preferred_max_latency?:
          | number
          | {
              [key: string]: number;
            };
        preferred_min_throughput?:
          | number
          | {
              [key: string]: number;
            };
        quantizations?: string[] | null;
        require_parameters?: boolean | null;
        require_trusted_execution?: boolean | null;
        require_zero_data_retention?: boolean | null;
        required_data_region?: string | null;
        required_execution_region?: string | null;
        sort?:
          | string
          | {
              [key: string]: unknown;
            };
        tee?: boolean | null;
        zdr?: boolean | null;
      };
      provider_options?: {
        typesafe?: {
          long_context?: boolean;
        };
      };
      questions: (
        | {
            instructions: string;
            name?: string;
            type: "predicate";
          }
        | {
            choices: {
              description?: string;
              value: string | boolean;
            }[];
            instructions: string;
            name?: string;
            type: "choice";
          }
        | {
            instructions: string;
            levels: {
              description?: string;
              label: string;
            }[];
            name?: string;
            type: "score";
          }
        | {
            instructions: string;
            name?: string;
            type: "box";
          }
        | {
            instructions: string;
            name?: string;
            type: "locate";
          }
      )[];
      routing?: {
        allow_fallbacks?: boolean | null;
        data_collection?: "allow" | "deny" | null;
        enforce_distillable_text?: boolean | null;
        ignore?: string[];
        include_alpha?: boolean;
        max_price?: {
          audio?: number | string;
          completion?: number | string;
          image?: number | string;
          prompt?: number | string;
          request?: number | string;
        };
        only?: string[];
        order?: string[];
        preferred_max_latency?:
          | number
          | {
              [key: string]: number;
            };
        preferred_min_throughput?:
          | number
          | {
              [key: string]: number;
            };
        quantizations?: string[] | null;
        require_parameters?: boolean | null;
        require_trusted_execution?: boolean | null;
        require_zero_data_retention?: boolean | null;
        required_data_region?: string | null;
        required_execution_region?: string | null;
        sort?:
          | string
          | {
              [key: string]: unknown;
            };
        tee?: boolean | null;
        zdr?: boolean | null;
      };
      safety_identifier?: string | null;
    }
  | {
      audio?: string[];
      debug?: {
        enabled?: boolean;
        return_upstream_request?: boolean;
        return_upstream_response?: boolean;
        trace?: boolean;
        trace_level?: "summary" | "full";
      };
      echo_upstream_request?: boolean;
      images?: (
        | string
        | {
            base64: string;
            content_type: "image/png" | "image/jpeg" | "image/webp";
          }
      )[];
      meta?: boolean;
      metadata?: {
        [key: string]: unknown;
      };
      model: string;
      models?: string[];
      provider?: {
        allow_fallbacks?: boolean | null;
        data_collection?: "allow" | "deny" | null;
        enforce_distillable_text?: boolean | null;
        ignore?: string[];
        include_alpha?: boolean;
        max_price?: {
          audio?: number | string;
          completion?: number | string;
          image?: number | string;
          prompt?: number | string;
          request?: number | string;
        };
        only?: string[];
        order?: string[];
        preferred_max_latency?:
          | number
          | {
              [key: string]: number;
            };
        preferred_min_throughput?:
          | number
          | {
              [key: string]: number;
            };
        quantizations?: string[] | null;
        require_parameters?: boolean | null;
        require_trusted_execution?: boolean | null;
        require_zero_data_retention?: boolean | null;
        required_data_region?: string | null;
        required_execution_region?: string | null;
        sort?:
          | string
          | {
              [key: string]: unknown;
            };
        tee?: boolean | null;
        zdr?: boolean | null;
      };
      provider_options?: {
        typesafe?: {
          long_context?: boolean;
        };
      };
      questions: {
        [key: string]:
          | {
              criteria?: {
                false?: string;
                true?: string;
                [key: string]: unknown;
              };
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              type: "noul";
            }
          | {
              criteria: {
                [key: string]: string | null;
              };
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              multiple?: boolean;
              type: "choice";
            }
          | {
              criteria: string[];
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              type: "score";
            }
          | {
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              type: "box";
            }
          | {
              instructions: string;
              type: "locate";
            }
          | {
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              type: "text";
            }
          | {
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              range?: number[];
              step?: number;
              type: "number";
              unit?: string;
            }
          | {
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              type: "date";
            }
          | {
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              type: "spans";
            }
          | {
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              max?: number;
              type: "boxes";
            }
          | {
              criteria: {
                [key: string]: string | null;
              };
              instructions:
                | string
                | {
                    [key: string]: unknown;
                  }
                | unknown[];
              top_k?: number;
              type: "ranking";
            };
      };
      routing?: {
        allow_fallbacks?: boolean | null;
        data_collection?: "allow" | "deny" | null;
        enforce_distillable_text?: boolean | null;
        ignore?: string[];
        include_alpha?: boolean;
        max_price?: {
          audio?: number | string;
          completion?: number | string;
          image?: number | string;
          prompt?: number | string;
          request?: number | string;
        };
        only?: string[];
        order?: string[];
        preferred_max_latency?:
          | number
          | {
              [key: string]: number;
            };
        preferred_min_throughput?:
          | number
          | {
              [key: string]: number;
            };
        quantizations?: string[] | null;
        require_parameters?: boolean | null;
        require_trusted_execution?: boolean | null;
        require_zero_data_retention?: boolean | null;
        required_data_region?: string | null;
        required_execution_region?: string | null;
        sort?:
          | string
          | {
              [key: string]: unknown;
            };
        tee?: boolean | null;
        zdr?: boolean | null;
      };
      state:
        | string
        | {
            [key: string]: unknown;
          }
        | unknown[];
    };
