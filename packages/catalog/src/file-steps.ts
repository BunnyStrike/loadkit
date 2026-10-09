import { z } from "zod";

// Shared file-step grammar. Private editing retains its original pin bounds;
// versioned public formats supply their own stricter pin schema.
export const artifactRefSchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
  })
  .strict();
const relative = z
  .string()
  .max(1024)
  .refine(
    (value) =>
      value.length > 0 &&
      !/^[\\/]/.test(value) &&
      !/[:<>\u0000-\u001f\u007f]/.test(value) &&
      value
        .split(/[\\/]/)
        .every(
          (part) =>
            part !== "" && part !== "." && part !== ".." && !/[. ]$/.test(part),
        ),
    "Expected a relative installation path",
  );
const directory = z.union([z.literal(""), z.literal("."), relative]);
const destination = z.union([
  relative,
  z
    .string()
    .refine(
      (value) =>
        value.startsWith("<downloads>/") &&
        relative.safeParse(value.slice(12)).success,
      "Expected a relative file path or <downloads>/file",
    ),
]);
export const unresolvedWorkingDirectorySchema = z
  .object({
    kind: z.literal("unresolved-instruction"),
    text: z
      .string()
      .max(2000)
      .regex(/^<[^<>\\/:\u0000-\u001f\u007f]+>$/),
  })
  .strict();
const note = { note: z.string().max(2000).optional() };
export function fileStepSchemas(ref = artifactRefSchema) {
  return [
    z
      .object({
        kind: z.literal("artifact"),
        artifact: ref,
        artifactDest: destination,
        ...note,
      })
      .strict(),
    z
      .object({
        kind: z.literal("archive"),
        artifact: ref,
        artifactDest: directory,
        ...note,
      })
      .strict(),
    z
      .object({
        kind: z.literal("prefix-exec"),
        prefixExecArtifact: ref,
        prefixExecArgs: z.string().max(20000).nullable(),
        prefixExecWorkingDir: z
          .union([directory, unresolvedWorkingDirectorySchema])
          .nullable(),
        ...note,
      })
      .strict(),
  ] as const;
}
