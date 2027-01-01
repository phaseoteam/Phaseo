---
"@phaseo/java-sdk": major
"@phaseo/csharp-sdk": major
"@phaseo/php-sdk": patch
---

Speech and generated binary downloads now preserve response bytes. Java callers should use `byte[]` for `createSpeech` and recompile against the new signatures. C# callers should use `Task<byte[]>` for `CreateSpeech` and generated binary operations. PHP returns raw strings for binary downloads, including empty files and single-line batch JSONL.
