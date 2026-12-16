/**
 * PDF input for Google AI Studio Decisions routes. Supply exactly one of file_data as an application/pdf base64 data URL or file_url as a public HTTPS URL. Inline PDF data is limited to 50 MiB per request. Uploaded file IDs are not supported.
 */
export type DecisionInputFile =
  | {
      file_data: string;
      type: "input_file";
    }
  | {
      file_url: string;
      type: "input_file";
    };
