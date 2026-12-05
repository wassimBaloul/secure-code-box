import { z } from "zod";
import { DEFAULT_PROFILE, getProfile } from "./profiles";
import { ENGINES, LANGUAGES } from "./types";

export const MAX_SOURCE_BYTES = 64 * 1024;

/** strictObject rejects unknown keys, such as a client-supplied "timeoutMs". */
export const submissionSchema = z
  .strictObject({
    language: z.enum(LANGUAGES),
    engine: z.enum(ENGINES),
    profile: z.string().max(64).default(DEFAULT_PROFILE),
    sourceCode: z
      .string()
      .min(1, "Source code is empty")
      .refine(
        (code) => new TextEncoder().encode(code).length <= MAX_SOURCE_BYTES,
        `Source code exceeds ${MAX_SOURCE_BYTES} bytes`,
      )
      .refine((code) => !code.includes("\0"), "Source code contains a null byte"),
  })
  .superRefine((value, ctx) => {
    const profile = getProfile(value.profile);
    if (!profile) {
      ctx.addIssue({ code: "custom", path: ["profile"], message: "Unknown profile" });
    } else if (profile.language !== value.language) {
      ctx.addIssue({
        code: "custom",
        path: ["profile"],
        message: "Profile does not match the language",
      });
    }
  });

export type Submission = z.infer<typeof submissionSchema>;
